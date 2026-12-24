// Dedicated Hardware Noise & Sound Synthesizer ("Synth" Studio):
// - Zero-cable immediate synthesis grounded in PSG 4-bit Pulse/WaveRAM/LFSR + Direct Sound 8-bit DMA FM/Ring-Mod/SVF/LFO
// - Live Hardware Replication classifier (DMG PSG Native vs Direct Sound DMA ROM footprint)
// - Dual Hero Visualizers: Rendered Waveform + 60fps Live Oscilloscope
// - Play immediately via Trigger (Enter), latched Hold Drone, built-in 1-octave keystrip, or QWERTY
// - Zero-jank slider dragging + Live Vector ADSR & Filter curves
// - 1-Click Bake to Sample (SMP-01..08), Bake & Assign CH5/CH6, Save Preset, and Export .WAV

import {
  ARP_LABELS,
  classifyGbaHardware,
  DUTY_LABELS,
  GBA_HW_PROFILES,
  GBA_SYNTH_FLT_MODES,
  GBA_SYNTH_LFO_TARGETS,
  GBA_SYNTH_NOISE_MODES,
  GBA_SYNTH_PRESETS,
  GBA_SYNTH_TONE_MODES,
  isBlackKey,
  LFO_SHAPE_LABELS,
  midiToName,
  WAVE_PRESET_LABELS,
} from '../core/specs.js';
import {
  attachInfoHover,
  createKnob,
  createSegmented,
  createSelect,
  createToggleSwitch,
  createWaveRamEditor,
  drawAdsrGraphic,
  drawDacQuantGraphic,
  drawFilterGraphic,
  drawLfoGraphic,
  drawNoiseRegGraphic,
  drawOscPreviewGraphic,
  drawPitchArpGraphic,
  drawScope,
  el,
} from '../ui/controls.js';

export class SynthStudioView {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.waveData = new Float32Array(260);
    this.metaStats = { durationMs: 0, estRomBytes: 0 };
    this._previewTimer = null;
    this.scopeCanvas = null;
    this.waveCanvas = null;
    this.hwBadgeEl = null;
    this.hwSummaryEl = null;
    this.statsEl = null;
    this.pointerDownKey = false;
    this.activeStripMidi = null;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView !== 'synth') return;
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.render();
    };
    this.store.on('gbaSynth', refresh);
    this.store.on('view', refresh);
    this.store.on('theme', refresh);
    this.store.on('all', refresh);
  }

  schedulePreview() {
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => {
      const p = this.store.gbaSynth.params;
      const res = this.bridge.renderGbaSynthPreview(260, p[35] || 16384);
      this.waveData = res.wave;
      this.metaStats = res;
      this.updateHwReadout();
      this.drawWaveform();
    }, 55);
  }

  updateHwReadout() {
    const p = this.store.gbaSynth.params;
    const hw = classifyGbaHardware(p);
    if (this.hwBadgeEl) {
      this.hwBadgeEl.textContent = hw.badge;
      this.hwBadgeEl.className = `badge-hw ${hw.mode === 'PSG' ? 'gba-psg-badge' : 'gba-dma-badge'}`;
    }
    if (this.hwSummaryEl) {
      this.hwSummaryEl.textContent = hw.summary;
    }
    if (this.statsEl) {
      const dur = this.metaStats.durationMs || Math.round(p[37] || 480);
      const bits = (p[34] || 8).toFixed(0);
      const rateK = ((p[35] || 16384) / 1000).toFixed(1);
      this.statsEl.textContent = `${dur} ms · ${bits}-bit / ${rateK} kHz`;
    }
  }

  render() {
    const s = this.store;
    const gs = s.gbaSynth;
    if (!gs || !Array.isArray(gs.params) || gs.params.length < 38) return;
    const p = gs.params;

    const toneMode = Math.round(p[0] || 0);
    const noiseMode = Math.round(p[8] || 0);
    const fltMode = Math.round(p[24] || 0);
    const hasTone = toneMode > 0;
    const isPulse = toneMode === 1;
    const isWave = toneMode === 2;
    const isFmOrRing = toneMode === 3 || toneMode === 4;
    const hasNoise = noiseMode > 0;
    const hasFilter = fltMode > 0;
    const hasArp = Math.round(p[17] || 0) > 0;
    const hasLfo = (p[32] || 0) > 0.005;

    this.mount.innerHTML = '';

    let repaintOsc = () => {};
    let repaintNoise = () => {};
    let repaintPitch = () => {};
    let repaintAdsr = () => {};
    let repaintFilter = () => {};
    let repaintLfo = () => {};
    let repaintDac = () => {};

    const setParam = (pid, val, commit = false, structural = false) => {
      p[pid] = val;
      if (pid === 33 && Math.round(val) < 6) {
        const prof = GBA_HW_PROFILES[Math.round(val)];
        if (prof) {
          p[34] = prof.bits;
          p[35] = prof.rate;
        }
      } else if (pid === 34 || pid === 35) {
        p[33] = 6; // Custom DAC
      }
      this.bridge.send({ type: 'gba_set_param', paramId: pid, value: val });
      repaintOsc();
      repaintNoise();
      repaintPitch();
      repaintAdsr();
      repaintFilter();
      repaintLfo();
      repaintDac();
      this.updateHwReadout();
      this.schedulePreview();
      if (commit) {
        s.markDirty(`Tune GBA Synth (${gs.name})`, { coalesceKey: `gs_${pid}` });
        if (gs.autoAudition && !gs.holdDrone) {
          this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
        }
        if (structural) {
          // If wave preset changed, sync local wave RAM too
          if (pid === 2) {
            const snap = this.bridge.readLocalGbaSynth();
            if (snap?.wave) gs.wave = [...snap.wave];
          }
          this.render();
        }
      }
    };

    // 1. Curated GBA Noise & Sound Archetype Preset Strip (all 16 hardware-replicable patches)
    const presetStrip = el(
      'div',
      { class: 'synth-preset-strip' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', marginRight: '2px', flexShrink: 0 } }, 'GBA PRESETS'),
      GBA_SYNTH_PRESETS.map((pr) =>
        el('button', {
          type: 'button',
          class: `btn btn-sm${gs.presetId === pr.id ? ' is-on' : ''}`,
          title: `${pr.code} ${pr.name} (${pr.tag})`,
          onClick: () => s.loadGbaSynthPreset(pr.id, { fire: true }),
        }, pr.name)
      )
    );

    // 2. Hero Signal Display: Rendered GBA Waveform + Live 60fps Oscilloscope + Hardware Spec Readout
    const hw = classifyGbaHardware(p);
    this.hwBadgeEl = el('span', { class: `badge-hw ${hw.mode === 'PSG' ? 'gba-psg-badge' : 'gba-dma-badge'}` }, hw.badge);
    this.hwSummaryEl = el('span', { class: 'mono', style: { fontSize: '10.5px', color: 'var(--ink-secondary)' } }, hw.summary);
    this.statsEl = el('span', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)', flexShrink: 0 } }, '');

    this.waveCanvas = el('canvas', { class: 'synth-wave-canvas', width: 640, height: 98 });
    this.scopeCanvas = el('canvas', { class: 'synth-scope-canvas', width: 240, height: 98 });

    const fireBtn = el('button', {
      type: 'button',
      class: 'btn btn-solid',
      title: 'Fire synthesized GBA sound one-shot (Enter)',
      onClick: () => this.bridge.fireLive({ type: 'gba_trigger', note: 0 }),
    }, '▶ Trigger (Enter)');

    const holdSwitch = createToggleSwitch({
      label: 'Hold Drone',
      checked: !!gs.holdDrone,
      onLabel: 'HOLD',
      offLabel: 'OFF',
      store: s,
      info: 'Latch gate ON continuously so you can sweep noise clock, filter, FM & LFO live',
      onChange: (on) => {
        gs.holdDrone = on;
        this.bridge.fireLive({ type: 'gba_set_hold', on });
      },
    });

    const mutateBtn = el('button', {
      type: 'button',
      class: 'btn',
      title: 'Subtly mutate active parameters to explore variations',
      onClick: async () => {
        const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
        const res = await this.bridge.request({ type: 'gba_mutate', seed });
        if (res?.params) {
          gs.params = [...res.params];
          gs.wave = [...res.wave];
          gs.presetId = -1;
          s.pushGbaSynthHistory(gs.params, gs.wave, `Mutate #${s.gbaSynthHistory.length + 1}`);
          s.markDirty(`Mutate GBA Synth`);
          if (!gs.holdDrone) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
          this.render();
        }
      },
    }, 'Mutate');

    const randBtn = el('button', {
      type: 'button',
      class: 'btn',
      title: 'Synthesize a completely new random GBA-replicable noise or synth patch',
      onClick: async () => {
        const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
        const res = await this.bridge.request({ type: 'gba_randomize', seed });
        if (res?.params) {
          gs.params = [...res.params];
          gs.wave = [...res.wave];
          gs.presetId = -1;
          gs.name = `GBA Noise ${s.gbaSynthHistory.length + 1}`;
          s.pushGbaSynthHistory(gs.params, gs.wave, gs.name);
          s.markDirty('Randomize GBA Synth');
          if (!gs.holdDrone) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
          this.render();
        }
      },
    }, 'Random Noise');

    const autoSwitch = createToggleSwitch({
      label: 'Auto-Fire',
      checked: !!gs.autoAudition,
      onLabel: 'AUTO',
      offLabel: 'OFF',
      store: s,
      info: 'Automatically trigger sound when releasing any knob (while Hold is off)',
      onChange: (on) => { gs.autoAudition = on; },
    });

    const savePresetBtn = el('button', {
      type: 'button',
      class: 'btn btn-sm',
      title: 'Save this synthesized sound to Library',
      onClick: () => {
        s.saveGbaSynthToBank(gs.name || `Synth ${s.userGbaSynths.length + 1}`);
      },
    }, 'Save Sound');

    const historyStrip = el(
      'div',
      { class: 'sfx-history-strip' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', flexShrink: 0 } }, 'TAKES'),
      s.gbaSynthHistory.map((take, idx) =>
        el('button', {
          type: 'button',
          class: `sfx-take-chip${idx === 0 ? ' active' : ''}`,
          title: 'Click to A/B audition and restore this take',
          onClick: () => {
            gs.params = [...take.params];
            gs.wave = [...take.wave];
            gs.name = take.label;
            gs.presetId = -1;
            this.bridge.send({ type: 'sync_full_gba_synth', params: gs.params, wave: gs.wave });
            if (!gs.holdDrone) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
            s.markDirty(`Recall GBA Take: ${take.label}`);
            this.render();
          },
        }, `${idx + 1}. ${take.label}`)
      )
    );

    // Interactive 1-Octave Chromatic Audition Keystrip right inside the Synth Hero!
    const baseOct = Math.max(1, Math.min(6, Math.floor((p[14] || 60) / 12) - 1));
    const octMidi = (baseOct + 1) * 12;
    const keyBtns = [];
    const keystrip = el('div', { class: 'synth-keystrip', style: { touchAction: 'none' } });
    const pressStripKey = (m) => {
      if (this.activeStripMidi === m) return;
      keyBtns.forEach((x) => x.classList.toggle('pressed', Number(x.dataset.midi) === m));
      this.activeStripMidi = m;
      this.bridge.noteDown('synth_strip', m, 0.94);
    };
    const releaseStripKey = () => {
      if (!this.pointerDownKey) return;
      this.pointerDownKey = false;
      this.activeStripPointerId = null;
      this.activeStripMidi = null;
      this.bridge.noteUp('synth_strip');
      this.mount.querySelectorAll('.synth-key-btn.pressed').forEach((x) => x.classList.remove('pressed'));
    };

    for (let i = 0; i < 13; i++) {
      const m = octMidi + i;
      const black = isBlackKey(m);
      const b = el('button', {
        type: 'button',
        class: `synth-key-btn${black ? ' is-black' : ''}${Math.round(p[14]) === m ? ' is-root' : ''}`,
        'data-midi': String(m),
        onPointerdown: (e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          e.preventDefault();
          this.pointerDownKey = true;
          this.activeStripPointerId = e.pointerId;
          try { keystrip.setPointerCapture(e.pointerId); } catch {}
          pressStripKey(m);
        },
      }, midiToName(m));
      keyBtns.push(b);
      keystrip.appendChild(b);
    }

    keystrip.addEventListener('pointermove', (e) => {
      if (!this.pointerDownKey || e.pointerId !== this.activeStripPointerId) return;
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.synth-key-btn');
      if (target && keystrip.contains(target)) {
        pressStripKey(Number(target.dataset.midi));
      }
    });
    keystrip.addEventListener('pointerup', (e) => {
      if (e.pointerId === this.activeStripPointerId) releaseStripKey();
    });
    keystrip.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.activeStripPointerId) releaseStripKey();
    });

    if (!this._stripUpBound) {
      this._stripUpBound = true;
      const endGlobal = () => releaseStripKey();
      window.addEventListener('pointerup', endGlobal);
      window.addEventListener('pointercancel', endGlobal);
    }

    const keyStripRow = el(
      'div',
      { class: 'synth-keystrip-wrap' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', flexShrink: 0 } }, 'PLAY'),
      el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', title: 'Shift audition base octave down',
        onClick: () => setParam(14, Math.max(24, Math.round(p[14] - 12)), true, true),
      }, '−Oct'),
      keystrip,
      el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost', title: 'Shift audition base octave up',
        onClick: () => setParam(14, Math.min(96, Math.round(p[14] + 12)), true, true),
      }, '+Oct')
    );

    const hero = el(
      'div',
      { class: 'sfx-hero' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          this.hwBadgeEl,
          el('strong', { style: { fontSize: '13px' } }, gs.name),
          this.hwSummaryEl
        ),
        this.statsEl
      ),
      el(
        'div',
        { class: 'synth-hero-viz' },
        el('div', { class: 'synth-viz-pane' },
          el('span', { class: 'synth-viz-tag' }, 'GBA WAVEFORM + PITCH SWEEP'),
          this.waveCanvas
        ),
        el('div', { class: 'synth-viz-pane' },
          el('span', { class: 'synth-viz-tag' }, 'LIVE OSCILLOSCOPE'),
          this.scopeCanvas
        )
      ),
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' } },
        el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, fireBtn, mutateBtn, randBtn, holdSwitch.el, autoSwitch.el),
        el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
          savePresetBtn,
          el('button', { type: 'button', class: 'btn btn-sm', title: 'Render this sound into an 8-bit GBA Sample slot', onClick: () => s.bounceGbaSynthToSample() }, '→ Bake Sample'),
          el('button', { type: 'button', class: 'btn btn-sm', title: 'Bake to Sample AND assign immediately to CH5 (Direct A)', onClick: () => s.bounceGbaSynthToSample(null, 4) }, '→ CH5'),
          el('button', { type: 'button', class: 'btn btn-sm', title: 'Bake to Sample AND assign immediately to CH6 (Direct B)', onClick: () => s.bounceGbaSynthToSample(null, 5) }, '→ CH6'),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => this.actions.openExport('synth') }, 'Export .WAV ↗')
        )
      ),
      keyStripRow,
      historyStrip
    );

    // ── 6 Structured GBA Synthesis Modules (No Cables Required!) ──────────────────────────────

    // Panel 1: Layer A — Tone Oscillator (DMG Pulse / Drawable Wave RAM / 2-Op FM / Ring-Mod)
    let waveRamBox = null;
    if (isWave) {
      const waveEd = createWaveRamEditor({
        wave: gs.wave,
        store: s,
        onDraw: (idx, val4, full) => {
          gs.wave = full;
          this.bridge.send({ type: 'gba_set_wave_ram', stepIdx: idx, val4 });
          this.schedulePreview();
        },
        onOp: async (op) => {
          const seed = (Date.now() & 0xffff) >>> 0;
          const res = await this.bridge.request({ type: 'gba_wave_op', op, seed });
          if (res?.wave) {
            gs.wave = [...res.wave];
            s.markDirty('GBA Synth Wave RAM Transform');
            this.render();
          }
        },
        onCommit: () => {
          s.markDirty('Draw GBA Synth Wave RAM');
          if (gs.autoAudition && !gs.holdDrone) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
        },
      });
      waveRamBox = waveEd.el;
    } else {
      const oscCanvas = el('canvas', { class: 'vec-canvas', width: 280, height: 48 });
      repaintOsc = () => drawOscPreviewGraphic(oscCanvas, {
        toneMode: Math.round(p[0] || 0),
        dutyIdx: Math.round(p[1] || 0),
        fmRatio: p[3] || 2.0,
        fmIndex: p[4] || 1.8,
        subLevel: p[6] || 0,
      });
      waveRamBox = el('div', { class: 'vec-box', style: { height: '48px' } }, oscCanvas);
    }

    const tonePanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '01 · Tone Oscillator (Layer A)'), el('span', { class: 'badge-hw' }, GBA_SYNTH_TONE_MODES[toneMode])),
      createSegmented({ label: 'Oscillator Engine', labels: GBA_SYNTH_TONE_MODES, value: toneMode, store: s, onChange: (v) => setParam(0, v, true, true) }).el,
      waveRamBox,
      isPulse || toneMode === 4
        ? createSegmented({ label: 'DMG Pulse Duty', labels: DUTY_LABELS, value: Math.round(p[1] || 0), store: s, onChange: (v) => setParam(1, v, true) }).el
        : null,
      isWave
        ? createSelect({ label: 'Wave RAM Bank', options: WAVE_PRESET_LABELS, value: Math.round(p[2] || 0), store: s, onChange: (v) => setParam(2, Number(v), true, true) }).el
        : null,
      el('div', { class: 'knob-grid-3' },
        createKnob({ label: 'Tone Level', value: p[5], min: 0, max: 1.2, step: 0.01, def: 0.85, size: 'sm', disabled: !hasTone, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(5, v), onCommit: (v) => setParam(5, v, true) }).el,
        createKnob({ label: 'Sub Octave', value: p[6], min: 0, max: 1, step: 0.01, def: 0.15, size: 'sm', disabled: !hasTone, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(6, v), onCommit: (v) => setParam(6, v, true) }).el,
        createKnob({ label: 'Transpose', value: p[7], min: -24, max: 24, step: 1, def: 0, bipolar: true, size: 'sm', disabled: !hasTone, store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}st`, onChange: (v) => setParam(7, v), onCommit: (v) => setParam(7, v, true) }).el,
        createKnob({ label: 'FM Ratio', value: p[3], min: 0.5, max: 8.0, step: 0.5, def: 2.0, size: 'sm', disabled: !isFmOrRing, store: s, fmt: (v) => `${v.toFixed(1)}×`, onChange: (v) => setParam(3, v), onCommit: (v) => setParam(3, v, true) }).el,
        createKnob({ label: 'FM Index', value: p[4], min: 0, max: 6.0, step: 0.05, def: 1.8, size: 'sm', disabled: !isFmOrRing, store: s, fmt: (v) => v.toFixed(2), onChange: (v) => setParam(4, v), onCommit: (v) => setParam(4, v, true) }).el
      )
    );

    // Panel 2: Layer B — Authentic GBA Noise Generator (15-bit/7-bit LFSR Shift-Register CRT!)
    const noiseCanvas = el('canvas', { class: 'vec-canvas', width: 280, height: 50 });
    repaintNoise = () => drawNoiseRegGraphic(noiseCanvas, {
      noiseMode: Math.round(p[8] || 0),
      clock: p[10] || 0.65,
      sweep: p[11] || 0,
      color: p[13] || 0.65,
      burstHz: p[12] || 0,
    });
    const noisePanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '02 · GBA Noise Engine'), el('span', { class: 'badge-hw' }, GBA_SYNTH_NOISE_MODES[noiseMode])),
      el('div', { class: 'vec-box', style: { height: '50px' } }, noiseCanvas),
      createSelect({ label: 'Noise Generator Type', options: GBA_SYNTH_NOISE_MODES, value: noiseMode, store: s, onChange: (v) => setParam(8, Number(v), true, true) }).el,
      el('div', { class: 'knob-grid-3' },
        createKnob({ label: 'Noise Lvl', value: p[9], min: 0, max: 1.2, step: 0.01, def: 0.85, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(9, v), onCommit: (v) => setParam(9, v, true) }).el,
        createKnob({ label: 'LFSR Clk', value: p[10], min: 0.02, max: 1, step: 0.01, def: 0.65, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(10, v), onCommit: (v) => setParam(10, v, true) }).el,
        createKnob({ label: 'Clk Sweep', value: p[11], min: -1, max: 1, step: 0.02, def: 0, bipolar: true, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`, onChange: (v) => setParam(11, v), onCommit: (v) => setParam(11, v, true) }).el,
        createKnob({ label: 'Color', value: p[13], min: 0, max: 1, step: 0.01, def: 0.65, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(13, v), onCommit: (v) => setParam(13, v, true) }).el,
        createKnob({ label: 'Burst', value: p[12], min: 0, max: 48, step: 0.5, def: 0, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => v < 0.3 ? 'Cont' : `${v.toFixed(1)}Hz`, onChange: (v) => setParam(12, v), onCommit: (v) => setParam(12, v, true) }).el
      )
    );

    // Panel 3: Pitch Envelope & GBA 60Hz Chord Arpeggiator CRT
    const pitchCanvas = el('canvas', { class: 'vec-canvas', width: 280, height: 50 });
    repaintPitch = () => drawPitchArpGraphic(pitchCanvas, {
      sweepSt: p[15] || 0,
      sweepMs: p[16] || 180,
      arpMode: Math.round(p[17] || 0),
      arpHz: p[18] || 24,
    });
    const pitchPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '03 · Pitch Sweep & 60 Hz Arp')),
      el('div', { class: 'vec-box', style: { height: '50px' } }, pitchCanvas),
      createSelect({ label: 'GBA Chord Arpeggio', options: ARP_LABELS, value: Math.round(p[17] || 0), store: s, onChange: (v) => setParam(17, Number(v), true, true) }).el,
      el('div', { class: 'knob-grid-2' },
        createKnob({ label: 'Base Pitch', value: p[14], min: 24, max: 108, step: 1, def: 60, size: 'sm', store: s, fmt: (v) => midiToName(v), onChange: (v) => setParam(14, v), onCommit: (v) => setParam(14, v, true, true) }).el,
        createKnob({ label: 'Pitch Sweep', value: p[15], min: -48, max: 48, step: 1, def: 0, bipolar: true, size: 'sm', store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}st`, onChange: (v) => setParam(15, v), onCommit: (v) => setParam(15, v, true) }).el,
        createKnob({ label: 'Sweep Time', value: p[16], min: 10, max: 2000, step: 5, def: 180, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(16, v), onCommit: (v) => setParam(16, v, true) }).el,
        createKnob({ label: 'Arp Speed', value: p[18], min: 6, max: 60, step: 1, def: 24, size: 'sm', disabled: !hasArp, store: s, fmt: (v) => `${Math.round(v)}Hz`, onChange: (v) => setParam(18, v), onCommit: (v) => setParam(18, v, true) }).el
      )
    );

    // Panel 4: Amplitude ADSR Envelope + Live Vector Graphic
    const adsrCanvas = el('canvas', { class: 'vec-canvas', width: 280, height: 48 });
    repaintAdsr = () => drawAdsrGraphic(adsrCanvas, {
      attack: p[19], decay: p[20], sustain: p[21], release: p[22], stepped: (p[23] || 0) > 0.5,
    });
    const envPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '04 · Amp ADSR Envelope')),
      el('div', { class: 'vec-box', style: { height: '48px' } }, adsrCanvas),
      createToggleSwitch({
        label: '4-Bit Stepped Amp',
        checked: (p[23] || 0) > 0.5,
        onLabel: '4-BIT',
        offLabel: 'SMTH',
        store: s,
        info: 'Quantize amplitude envelope to authentic 16-level (4-bit) hardware register steps',
        onChange: (on) => setParam(23, on ? 1 : 0, true),
      }).el,
      el('div', { class: 'knob-grid-2' },
        createKnob({ label: 'Attack', value: p[19], min: 1, max: 1200, step: 1, def: 3, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(19, v), onCommit: (v) => setParam(19, v, true) }).el,
        createKnob({ label: 'Decay', value: p[20], min: 15, max: 2500, step: 5, def: 240, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(20, v), onCommit: (v) => setParam(20, v, true) }).el,
        createKnob({ label: 'Sustain', value: p[21], min: 0, max: 1, step: 0.01, def: 0.58, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(21, v), onCommit: (v) => setParam(21, v, true) }).el,
        createKnob({ label: 'Release', value: p[22], min: 15, max: 2500, step: 5, def: 180, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(22, v), onCommit: (v) => setParam(22, v, true) }).el
      )
    );

    // Panel 5: Resonant SVF Filter + Filter Envelope + LFO Modulator (Dual Side-by-Side CRTs!)
    const fltCanvas = el('canvas', { class: 'vec-canvas', width: 170, height: 48 });
    const lfoCanvas = el('canvas', { class: 'vec-canvas', width: 110, height: 48 });
    repaintFilter = () => {
      if (fltMode > 0) {
        drawFilterGraphic(fltCanvas, { mode: fltMode - 1, cutoff: p[25], reso: p[26], envAmt: p[27] });
      } else {
        const ctx = fltCanvas.getContext('2d');
        const cs = getComputedStyle(document.documentElement);
        ctx.fillStyle = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
        ctx.fillRect(0, 0, fltCanvas.width, fltCanvas.height);
        ctx.strokeStyle = 'rgba(212, 21, 43, 0.25)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, fltCanvas.height * 0.5);
        ctx.lineTo(fltCanvas.width, fltCanvas.height * 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    };
    repaintLfo = () => drawLfoGraphic(lfoCanvas, {
      shape: Math.round(p[29] || 0),
      rate: p[30] || 5.5,
      depth: Math.max(0.15, p[32] || 0),
      bipolar: true,
    });

    const filterLfoPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '05 · Filter & LFO Modulation')),
      el('div', { style: { display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: '6px' } },
        el('div', { class: 'vec-box', style: { height: '48px' } }, fltCanvas),
        el('div', { class: 'vec-box', style: { height: '48px' } }, lfoCanvas)
      ),
      createSegmented({ label: 'SVF Mode', labels: GBA_SYNTH_FLT_MODES, value: fltMode, store: s, onChange: (v) => setParam(24, v, true, true) }).el,
      el('div', { class: 'knob-grid-2' },
        createKnob({ label: 'Cutoff', value: p[25], min: 60, max: 14000, step: 15, def: 6800, log: true, size: 'sm', disabled: !hasFilter, store: s, fmt: (v) => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`, onChange: (v) => setParam(25, v), onCommit: (v) => setParam(25, v, true) }).el,
        createKnob({ label: 'Resonance', value: p[26], min: 0.5, max: 9.5, step: 0.1, def: 1.5, size: 'sm', disabled: !hasFilter, store: s, fmt: (v) => v.toFixed(1), onChange: (v) => setParam(26, v), onCommit: (v) => setParam(26, v, true) }).el,
        createKnob({ label: 'Filter Env', value: p[27], min: -1, max: 1, step: 0.02, def: 0.25, bipolar: true, size: 'sm', disabled: !hasFilter, store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, onChange: (v) => setParam(27, v), onCommit: (v) => setParam(27, v, true) }).el,
        createKnob({ label: 'Flt Decay', value: p[28], min: 15, max: 2000, step: 5, def: 240, size: 'sm', disabled: !hasFilter, store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(28, v), onCommit: (v) => setParam(28, v, true) }).el
      ),
      el('div', { class: 'fader-grid-2', style: { marginTop: '2px' } },
        createSegmented({ label: 'LFO Wave', labels: ['Sin', 'Tri', 'Sqr', 'S&H'], value: Math.round(p[29] || 0), store: s, onChange: (v) => setParam(29, v, true) }).el,
        createSelect({ label: 'LFO Target', options: GBA_SYNTH_LFO_TARGETS, value: Math.round(p[31] || 0), store: s, onChange: (v) => setParam(31, Number(v), true) }).el
      ),
      el('div', { class: 'knob-grid-2' },
        createKnob({ label: 'LFO Depth', value: p[32], min: 0, max: 1, step: 0.01, def: 0, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(32, v), onCommit: (v) => setParam(32, v, true, true) }).el,
        createKnob({ label: 'LFO Rate', value: p[30], min: 0.1, max: 40, step: 0.1, def: 5.5, size: 'sm', disabled: !hasLfo, store: s, fmt: (v) => `${v.toFixed(1)}Hz`, onChange: (v) => setParam(30, v), onCommit: (v) => setParam(30, v, true) }).el
      )
    );

    // Panel 6: Hardware DAC Staircase CRT & Acoustic Speaker Grille
    const dacCanvas = el('canvas', { class: 'vec-canvas', width: 220, height: 48 });
    const spkGrille = el(
      'div',
      { class: `gba-speaker-grille${(p[36] || 0) > 0.05 ? ' active' : ''}`, title: 'Acoustic Speaker Grille (responds to Speaker EQ)' },
      el('div', { class: 'gba-speaker-slit' }),
      el('div', { class: 'gba-speaker-slit' }),
      el('div', { class: 'gba-speaker-slit' }),
      el('div', { class: 'gba-speaker-slit' }),
      el('div', { class: 'gba-speaker-slit' })
    );
    repaintDac = () => {
      drawDacQuantGraphic(dacCanvas, { bits: p[34] || 8, rate: p[35] || 16384 });
      spkGrille.classList.toggle('active', (p[36] || 0) > 0.05);
    };

    const dacPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, '06 · Hardware DAC & Bake'), el('span', { class: 'badge-hw' }, 'DAC')),
      el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 54px', gap: '6px', alignItems: 'stretch' } },
        el('div', { class: 'vec-box', style: { height: '48px' } }, dacCanvas),
        spkGrille
      ),
      createSelect({
        label: 'GBA Hardware Target',
        options: GBA_HW_PROFILES.map((pr) => ({ value: pr.id, label: pr.label })),
        value: Math.round(p[33] ?? 3),
        store: s,
        info: 'Select authentic Game Boy Advance PSG 4-bit or Direct Sound DMA timer rate profile',
        onChange: (v) => setParam(33, Number(v), true, true),
      }).el,
      el('div', { class: 'knob-grid-2' },
        createKnob({ label: 'DAC Bits', value: p[34], min: 3, max: 16, step: 0.5, def: 8, size: 'sm', store: s, fmt: (v) => `${v.toFixed(1)}b`, onChange: (v) => setParam(34, v), onCommit: (v) => setParam(34, v, true) }).el,
        createKnob({ label: 'Mix Rate', value: p[35], min: 4000, max: 44100, step: 250, def: 16384, log: true, size: 'sm', store: s, fmt: (v) => `${(v / 1000).toFixed(1)}k`, onChange: (v) => setParam(35, v), onCommit: (v) => setParam(35, v, true) }).el,
        createKnob({ label: 'Speaker EQ', value: p[36], min: 0, max: 1, step: 0.01, def: 0.12, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(36, v), onCommit: (v) => setParam(36, v, true) }).el,
        createKnob({ label: 'Bake Len', value: p[37], min: 80, max: 2400, step: 10, def: 480, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(37, v), onCommit: (v) => setParam(37, v, true) }).el
      )
    );

    const stage = el(
      'div',
      { class: 'synth-stage' },
      presetStrip,
      hero,
      el('div', { class: 'synth-params-grid' }, tonePanel, noisePanel, pitchPanel, envPanel, filterLfoPanel, dacPanel)
    );
    this.mount.appendChild(stage);

    requestAnimationFrame(() => {
      repaintOsc();
      repaintNoise();
      repaintPitch();
      repaintAdsr();
      repaintFilter();
      repaintLfo();
      repaintDac();
      this.drawScopeFrame();
    });
    this.schedulePreview();
  }

  drawWaveform() {
    if (!this.waveCanvas) return;
    const ctx = this.waveCanvas.getContext('2d');
    const w = this.waveCanvas.width;
    const h = this.waveCanvas.height;
    const cs = getComputedStyle(document.documentElement);
    const canvasBg = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
    const canvasInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
    const canvasGrid = cs.getPropertyValue('--canvas-grid').trim() || 'rgba(255, 255, 255, 0.055)';
    const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
    const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
    const accDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';

    ctx.fillStyle = canvasBg;
    ctx.fillRect(0, 0, w, h);

    // CRT Graticule Divisions
    ctx.strokeStyle = canvasGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 1; g < 10; g++) {
      const gx = Math.round((g / 10) * w) + 0.5;
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    ctx.moveTo(0, Math.round(h / 2) + 0.5);
    ctx.lineTo(w, Math.round(h / 2) + 0.5);
    ctx.stroke();

    const n = this.waveData.length;
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      const amp = Math.abs(this.waveData[i]) * (h * 0.44);
      ctx.fillStyle = i % 5 === 0 ? accHi : (i % 2 === 0 ? acc : accDark);
      ctx.globalAlpha = 0.92;
      ctx.fillRect(i * bw, h / 2 - amp, Math.max(1.5, bw - 0.8), Math.max(1.5, amp * 2));
    }
    ctx.globalAlpha = 1;

    // Pitch-sweep trajectory overlay (always uses theme-safe --canvas-ink on CRT glass!)
    const p = this.store.gbaSynth.params;
    const sweepSt = p[15] || 0;
    const sweepMs = p[16] || 180;
    const durMs = Math.max(80, p[37] || 480);
    if (Math.abs(sweepSt) > 0.5) {
      const endFrac = Math.min(1, sweepMs / durMs);
      const yStart = h * 0.5;
      const yEnd = Math.max(10, Math.min(h - 10, h * 0.5 - (sweepSt / 48) * (h * 0.4)));
      ctx.strokeStyle = canvasInk;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(0, yStart);
      ctx.quadraticCurveTo(w * endFrac * 0.4, yEnd, w * endFrac, yEnd);
      ctx.lineTo(w, yEnd);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  drawScopeFrame() {
    if (!this.scopeCanvas) return;
    const { scope, telem } = this.store.telemetry;
    const active = (telem[0] || 0) > 0.01 || (telem[1] || 0) > 0.01;
    drawScope(this.scopeCanvas, scope, active);
  }

  tickTelemetry() {
    if (this.store.activeView !== 'synth') return;
    this.drawScopeFrame();
  }
}
