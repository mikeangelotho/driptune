// Dedicated Game-Audio SFX Studio:
// - Archetype Seed Strip + 8-Take Clickable Mutation History Strip
// - Hero Waveform Canvas with overlaid Pitch-Sweep trajectory & Amplitude Envelope + Live Amber Playhead
// - Debounced 11kHz preview (ZERO drag lag!) + Auto-Audition on fader release
// - Conditional disabling of irrelevant parameters per oscillator source

import { ARP_LABELS, midiToName, SFX_OSC_LABELS, SFX_PRESETS, WAVE_PRESET_LABELS } from '../core/specs.js';
import { attachInfoHover, createKnob, createSegmented, createSelect, createToggleSwitch, el } from '../ui/controls.js';

const SEED_BAR = [
  { id: null, label: '+ Blank' },
  { id: 0,    label: 'Laser' },
  { id: 2,    label: 'Explosion' },
  { id: 5,    label: 'Blip' },
  { id: 4,    label: 'Powerup' },
  { id: 3,    label: 'Hit' },
  { id: 7,    label: 'Warp' },
  { id: 9,    label: 'Pickup' },
];

export class SfxStudioView {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.waveData = new Float32Array(240);
    this.metaStats = { durationMs: 0, estWavBytes: 0 };
    this._previewTimer = null;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView !== 'sfx') return;
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.render();
    };
    this.store.on('sfx', refresh);
    this.store.on('view', refresh);
    this.store.on('theme', refresh);
    this.store.on('all', refresh);
  }

  schedulePreview() {
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => {
      const res = this.bridge.renderSfxPreview(240);
      this.waveData = res.wave;
      this.metaStats = res;
      if (this.statsEl) {
        this.statsEl.textContent = `${res.durationMs} ms · ${(res.estWavBytes / 1024).toFixed(1)} KB (32.8k mono)`;
      }
      this.drawWaveform(-1);
    }, 55);
  }

  render() {
    const s = this.store;
    const fx = s.sfxBank[s.activeSfxIdx];
    if (!fx) return;
    const p = fx.params;
    const oscType = Math.round(p[0] || 0);
    const isPulse = oscType === 0;
    const isWave = oscType === 1;
    const isNoiseOnly = oscType === 2;
    const hasNoise = isNoiseOnly || (p[8] || 0) > 0.01;
    const hasArp = isPulse && Math.round(p[6] || 0) > 0;
    const hasVib = (p[14] || 0) > 0.01;

    this.mount.innerHTML = '';

    const setParam = (pid, val, commit = false, structural = false) => {
      fx.params[pid] = val;
      this.bridge.send({ type: 'sfx_set_param', paramId: pid, value: val });
      this.schedulePreview();
      if (commit) {
        s.markDirty(`Tune SFX "${fx.name}"`, { coalesceKey: `sfx_${s.activeSfxIdx}_${pid}` });
        if (s.autoAuditionSfx) this.bridge.fireLive({ type: 'sfx_trigger' });
        if (structural) this.render();
      }
    };

    // 1. Archetype Seed Bar
    const seedStrip = el(
      'div',
      { class: 'sfx-seed-strip' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', marginRight: '4px' } }, 'SEEDS'),
      SEED_BAR.map((sd) =>
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          onClick: () => s.createNewSfx({ presetId: sd.id, random: false }),
        }, sd.label)
      ),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: () => s.createNewSfx({ random: true }),
      }, 'Random Seed')
    );

    // 2. Hero Waveform & Take Strip
    this.waveCanvas = el('canvas', { class: 'sfx-wave-canvas', width: 820, height: 112 });
    this.statsEl = el('span', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)' } }, '');

    const fireBtn = el('button', {
      type: 'button',
      class: 'btn btn-solid',
      onClick: () => this.bridge.fireLive({ type: 'sfx_trigger' }),
    }, '▶ Fire SFX (Enter)');

    const mutateBtn = el('button', {
      type: 'button',
      class: 'btn',
      onClick: async () => {
        const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
        const res = await this.bridge.request({ type: 'sfx_mutate', seed });
        if (res?.params) {
          fx.params = [...res.params];
          s.pushSfxHistory(fx.params, `Mutate #${s.sfxHistory.length + 1}`);
          s.markDirty(`Mutate SFX: ${fx.name}`);
          this.bridge.fireLive({ type: 'sfx_trigger' });
          this.render();
        }
      },
    }, 'Mutate');

    const randBtn = el('button', {
      type: 'button',
      class: 'btn',
      onClick: async () => {
        const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
        const res = await this.bridge.request({ type: 'sfx_randomize', seed });
        if (res?.params) {
          fx.params = [...res.params];
          s.pushSfxHistory(fx.params, `Rand #${s.sfxHistory.length + 1}`);
          s.markDirty(`Randomize SFX: ${fx.name}`);
          this.bridge.fireLive({ type: 'sfx_trigger' });
          this.render();
        }
      },
    }, 'Randomize');

    const autoSwitch = createToggleSwitch({
      label: 'Auto-Fire',
      checked: !!s.autoAuditionSfx,
      onLabel: 'AUTO',
      offLabel: 'OFF',
      store: s,
      info: 'Automatically fire SFX when releasing any knob',
      onChange: (on) => { s.autoAuditionSfx = on; },
    });

    const historyStrip = el(
      'div',
      { class: 'sfx-history-strip' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', flexShrink: 0 } }, 'TAKES'),
      s.sfxHistory.map((take, idx) =>
        el('button', {
          type: 'button',
          class: `sfx-take-chip${idx === 0 ? ' active' : ''}`,
          title: 'Click to A/B audition and restore this take',
          onClick: () => {
            fx.params = [...take.params];
            this.bridge.send({ type: 'sync_full_sfx', params: fx.params });
            this.bridge.fireLive({ type: 'sfx_trigger' });
            s.markDirty(`Recall Take: ${take.label}`);
            this.render();
          },
        }, `${idx + 1}. ${take.label}`)
      )
    );

    const hero = el(
      'div',
      { class: 'sfx-hero' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          el('span', { class: 'badge-hw' }, `FX${String(s.activeSfxIdx + 1).padStart(2, '0')}`),
          el('strong', { style: { fontSize: '13px' } }, fx.name),
          el('span', { class: 'badge-hw' }, fx.tag)
        ),
        this.statsEl
      ),
      this.waveCanvas,
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' } },
        el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, fireBtn, mutateBtn, randBtn, autoSwitch.el),
        el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => s.bounceSfxToSample() }, '→ Sample'),
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => this.actions.openExport('sfx') }, 'Export Pack (.zip)')
        )
      ),
      historyStrip
    );

    // 3. Structured 2x2 Parameter Grid (with conditional disabling!)
    const oscBlock = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'Oscillator & Pitch Kinematics')),
      createSegmented({ label: 'Source Engine', labels: SFX_OSC_LABELS, value: oscType, store: s, onChange: (v) => setParam(0, v, true, true) }).el,
      createSegmented({ label: 'Pulse Duty', labels: ['12.5%', '25%', '50%', '75%'], value: Math.round(p[1] || 0), disabled: !isPulse, store: s, onChange: (v) => setParam(1, v, true) }).el,
      createSelect({ label: 'Wave RAM Bank', options: WAVE_PRESET_LABELS, value: Math.round(p[2] || 0), disabled: !isWave, store: s, onChange: (v) => setParam(2, Number(v), true) }).el,
      el('div', { class: 'knob-grid-3' },
        createKnob({ label: 'Base Pitch', value: p[3], min: 24, max: 108, step: 1, def: 69, size: 'sm', disabled: isNoiseOnly, store: s, fmt: (v) => midiToName(v), onChange: (v) => setParam(3, v), onCommit: (v) => setParam(3, v, true) }).el,
        createKnob({ label: 'Pitch Sweep', value: p[4], min: -48, max: 48, step: 1, def: 0, bipolar: true, size: 'sm', disabled: isNoiseOnly, store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}st`, onChange: (v) => setParam(4, v), onCommit: (v) => setParam(4, v, true) }).el,
        createKnob({ label: 'Sweep Time', value: p[5], min: 10, max: 2000, step: 5, def: 150, size: 'sm', disabled: isNoiseOnly, store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(5, v), onCommit: (v) => setParam(5, v, true) }).el
      )
    );

    const noiseArpBlock = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'LFSR Noise & Tracker Arpeggio')),
      createSegmented({ label: 'LFSR Register', labels: ['15-Bit White', '7-Bit Metal'], value: (p[9] || 0) > 0.5 ? 1 : 0, disabled: !hasNoise, store: s, onChange: (v) => setParam(9, v, true) }).el,
      createSelect({ label: 'Chord Arp (Pulse)', options: ARP_LABELS, value: Math.round(p[6] || 0), disabled: !isPulse, store: s, onChange: (v) => setParam(6, Number(v), true, true) }).el,
      el('div', { class: 'knob-grid-3' },
        createKnob({ label: 'Noise Mix', value: p[8], min: 0, max: 1, step: 0.01, def: 0, size: 'sm', disabled: isNoiseOnly, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(8, v), onCommit: (v) => setParam(8, v, true, true) }).el,
        createKnob({ label: 'Noise Clk', value: p[10], min: 0.02, max: 1, step: 0.01, def: 0.5, size: 'sm', disabled: !hasNoise, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(10, v), onCommit: (v) => setParam(10, v, true) }).el,
        createKnob({ label: 'Arp Speed', value: p[7], min: 4, max: 80, step: 1, def: 24, size: 'sm', disabled: !hasArp, store: s, fmt: (v) => `${Math.round(v)}Hz`, onChange: (v) => setParam(7, v), onCommit: (v) => setParam(7, v, true) }).el
      )
    );

    const envBlock = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'Amplitude Envelope & Vibrato')),
      createToggleSwitch({
        label: '4-Bit Stepped Amp',
        checked: (p[19] || 0) > 0.5,
        onLabel: '4-BIT',
        offLabel: 'SMTH',
        store: s,
        info: 'Quantize SFX amplitude envelope to authentic 16-level 4-bit hardware steps',
        onChange: (on) => setParam(19, on ? 1 : 0, true),
      }).el,
      el('div', { class: 'knob-grid-3' },
        createKnob({ label: 'Attack', value: p[11], min: 1, max: 400, step: 1, def: 2, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(11, v), onCommit: (v) => setParam(11, v, true) }).el,
        createKnob({ label: 'Decay', value: p[12], min: 15, max: 2200, step: 5, def: 220, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(12, v), onCommit: (v) => setParam(12, v, true) }).el,
        createKnob({ label: 'Duration', value: p[18], min: 50, max: 2500, step: 10, def: 280, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setParam(18, v), onCommit: (v) => setParam(18, v, true) }).el,
        createKnob({ label: 'Vib Depth', value: p[14], min: 0, max: 1, step: 0.01, def: 0, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setParam(14, v), onCommit: (v) => setParam(14, v, true, true) }).el,
        createKnob({ label: 'Vib Rate', value: p[13], min: 0, max: 50, step: 0.5, def: 8, size: 'sm', disabled: !hasVib, store: s, fmt: (v) => `${v.toFixed(1)}Hz`, onChange: (v) => setParam(13, v), onCommit: (v) => setParam(13, v, true) }).el
      )
    );

    const dacBlock = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'Low-Pass Filter & GBA Hardware DAC')),
      el('div', { class: 'knob-grid-3', style: { padding: '8px 0' } },
        createKnob({ label: 'LP Cutoff', value: p[15], min: 150, max: 14000, step: 25, def: 12000, log: true, size: 'md', store: s, fmt: (v) => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`, onChange: (v) => setParam(15, v), onCommit: (v) => setParam(15, v, true) }).el,
        createKnob({ label: 'DAC Bits', value: p[16], min: 3, max: 16, step: 0.5, def: 10, size: 'md', store: s, fmt: (v) => `${v.toFixed(1)}b`, onChange: (v) => setParam(16, v), onCommit: (v) => setParam(16, v, true) }).el,
        createKnob({ label: 'Mix Rate', value: p[17], min: 2000, max: 44100, step: 250, def: 32768, log: true, size: 'md', store: s, fmt: (v) => `${(v / 1000).toFixed(1)}k`, onChange: (v) => setParam(17, v), onCommit: (v) => setParam(17, v, true) }).el
      )
    );

    const stage = el(
      'div',
      { class: 'sfx-stage' },
      seedStrip,
      hero,
      el('div', { class: 'sfx-params-grid' }, oscBlock, noiseArpBlock, envBlock, dacBlock)
    );
    this.mount.appendChild(stage);
    this.schedulePreview();
  }

  drawWaveform(playheadProg = -1) {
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
    const amber = cs.getPropertyValue('--signal-amber').trim() || '#f59e0b';

    ctx.fillStyle = canvasBg;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = canvasGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 1; g < 12; g++) {
      const gx = Math.round((g / 12) * w) + 0.5;
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    ctx.moveTo(0, Math.round(h / 2) + 0.5);
    ctx.lineTo(w, Math.round(h / 2) + 0.5);
    ctx.stroke();

    // Waveform bars (Arterial crimson phosphor on dark glass)
    const n = this.waveData.length;
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      const frac = i / n;
      const amp = Math.abs(this.waveData[i]) * (h * 0.44);
      const swept = playheadProg >= 0 && frac <= playheadProg;
      if (swept) {
        ctx.fillStyle = accHi;
        ctx.globalAlpha = 0.96;
      } else {
        ctx.fillStyle = i % 3 === 0 ? acc : accDark;
        ctx.globalAlpha = 0.86;
      }
      ctx.fillRect(i * bw, h / 2 - amp, Math.max(1.5, bw - 1), Math.max(1.5, amp * 2));
    }
    ctx.globalAlpha = 1;

    // Subtle Pitch-Sweep trajectory guide (always uses theme-safe --canvas-ink on CRT glass!)
    const fx = this.store.sfxBank[this.store.activeSfxIdx];
    if (fx) {
      const sweepSt = fx.params[4] || 0;
      const sweepMs = fx.params[5] || 150;
      const durMs = Math.max(50, fx.params[18] || 280);
      if (Math.abs(sweepSt) > 0.5) {
        const endFrac = Math.min(1, sweepMs / durMs);
        const yStart = h * 0.5;
        const yEnd = Math.max(10, Math.min(h - 10, h * 0.5 - (sweepSt / 48) * (h * 0.42)));
        ctx.strokeStyle = canvasInk;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(0, yStart);
        ctx.quadraticCurveTo(w * endFrac * 0.5, yStart, w * endFrac, yEnd);
        ctx.lineTo(w, yEnd);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (playheadProg >= 0 && playheadProg <= 1) {
      const px = playheadProg * w;
      ctx.fillStyle = amber;
      ctx.fillRect(px - 1, 0, 2, h);
    }
  }

  tickTelemetry() {
    if (this.store.activeView !== 'sfx') return;
    const prog = this.store.telemetry.telem[12] ?? -1;
    if (prog >= 0 || this._wasPlaying) {
      this._wasPlaying = prog >= 0;
      this.drawWaveform(prog);
    }
  }
}
