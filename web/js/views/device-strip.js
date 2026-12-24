// Docked Bottom Track Device Strip.
// Automatically binds to `store.selectedTrack` — including live Vector ADSR, CH3 Drawable Wave RAM,
// CH1 Modular Rack Macros, and CH5/CH6 Inline Quick Sampler Waveform!

import {
  ARP_LABELS,
  DUTY_LABELS,
  getDmaVoiceLabels,
  MODULE_SPECS,
  TRACK_SPECS,
  WAVE_PRESET_LABELS,
} from '../core/specs.js';
import {
  attachInfoHover,
  createKnob,
  createSegmented,
  createSelect,
  createWaveRamEditor,
  drawAdsrGraphic,
  el,
} from '../ui/controls.js';

export class DeviceStrip {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView !== 'compose') return;
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.render();
    };
    this.store.on('selection', refresh);
    this.store.on('song', refresh);
    this.store.on('rack', refresh);
    this.store.on('samples', refresh);
    this.store.on('layout', refresh);
    this.store.on('theme', refresh);
    this.store.on('view', refresh);
    this.store.on('all', refresh);
  }

  render() {
    const s = this.store;
    if (!s.song) return;
    if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
    const trk = s.selectedTrack;
    const spec = TRACK_SPECS[trk];
    const tr = s.song.tracks[trk];

    this.mount.className = `device-strip${s.deviceStripOpen ? '' : ' collapsed'}`;
    this.mount.innerHTML = '';

    const setTrack = (param, val, key, commit = false) => {
      tr[key] = val;
      this.bridge.send({ type: 'seq_set_track_param', trk, param, value: typeof val === 'boolean' ? (val ? 1 : 0) : val });
      if (commit) {
        s.markDirty(`${spec.code} ${key}`, { coalesceKey: `dev_${trk}_${key}` });
        s.emit('song');
      }
    };

    // Strip header bar (always visible even when collapsed!)
    const bar = el(
      'div',
      { class: 'pane-bar', onClick: () => s.toggleDeviceStrip() },
      el(
        'div',
        { class: 'pane-bar-group' },
        el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)' } }, s.deviceStripOpen ? '▾' : '▸'),
        el('span', { class: 'badge-hw' }, `${spec.code} · ${spec.hw}`),
        el('span', { style: { fontWeight: 600, fontSize: '11.5px' } }, `${spec.name} Device Chain`),
        tr.rackLink ? el('span', { class: 'badge-hw', style: { borderColor: 'var(--signal-cyan)', color: 'var(--signal-cyan)' } }, 'MODULAR RACK ACTIVE') : null
      ),
      el(
        'div',
        { class: 'pane-bar-group', onClick: (e) => e.stopPropagation() },
        el('button', {
          type: 'button',
          class: `btn btn-sm${tr.rackLink ? ' sig-cyan-on' : ''}`,
          onClick: () => {
            s.setRackLinkedTrack(tr.rackLink ? -1 : trk);
            this.render();
          },
        }, tr.rackLink ? `Modular Rack: On (${spec.code})` : `Route ${spec.code} → Modular`),
        el('button', {
          type: 'button',
          class: 'btn btn-sm btn-ghost',
          title: 'Audition Track Voice',
          onClick: () => this.bridge.fireLive({ type: 'seq_preview_note', trk, note: spec.defaultNote, vel: 0.9, durMs: 240 }),
        }, '▶ Test'),
        el('span', { class: 'mono hdr-hide-mobile', style: { fontSize: '10px', color: 'var(--ink-muted)' } }, 'Shift+Tab')
      )
    );

    const body = el('div', { class: 'device-strip-body' });

    if (tr.rackLink) {
      // Linked to Modular Rack -> Macro Front Panel + 1-click Expand!
      const macroControls = [];
      const flt = s.rack.modules.find((m) => m.kind === 8);
      const dly = s.rack.modules.find((m) => m.kind === 10);
      const env = s.rack.modules.find((m) => m.kind === 6);
      const p1 = s.rack.modules.find((m) => m.kind === 1);

      const bindModParam = (mod, pIdx, label, cfg) => {
        if (!mod) return null;
        return createKnob({
          label,
          value: mod.params[pIdx],
          size: 'sm',
          ...cfg,
          store: s,
          onChange: (v) => {
            mod.params[pIdx] = v;
            this.bridge.send({ type: 'rack_set_param', slot: mod.slot, paramIdx: pIdx, value: v });
          },
          onCommit: (v) => {
            mod.params[pIdx] = v;
            s.markDirty(`Rack Macro: ${label}`, { coalesceKey: `rmac_${mod.slot}_${pIdx}` });
          },
        }).el;
      };

      if (p1) macroControls.push(bindModParam(p1, 5, 'Pulse Grit', { min: 0, max: 1, step: 0.01, def: 0.35, fmt: (v) => `${Math.round(v * 100)}%` }));
      if (flt) {
        macroControls.push(bindModParam(flt, 1, 'Cutoff', { min: 80, max: 12000, step: 10, def: 3200, log: true, fmt: (v) => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}` }));
        macroControls.push(bindModParam(flt, 2, 'Reso', { min: 0.5, max: 9.5, step: 0.1, def: 2.0, fmt: (v) => v.toFixed(1) }));
      }
      if (env) {
        macroControls.push(bindModParam(env, 1, 'Env Decay', { min: 10, max: 1800, step: 5, def: 210, fmt: (v) => `${Math.round(v)}ms` }));
        macroControls.push(bindModParam(env, 3, 'Release', { min: 10, max: 2200, step: 5, def: 240, fmt: (v) => `${Math.round(v)}ms` }));
      }
      if (dly) {
        macroControls.push(bindModParam(dly, 3, 'Echo Mix', { min: 0, max: 1, step: 0.01, def: 0.36, fmt: (v) => `${Math.round(v * 100)}%` }));
      }

      body.appendChild(
        el(
          'div',
          { class: 'device-card', style: { flex: 1, minWidth: '480px' } },
          el(
            'div',
            { class: 'device-card-title' },
            el('span', {}, `Modular Rack Macros (${s.rack.modules.length} nodes · ${s.rack.cables.length} wires)`),
            el('button', { type: 'button', class: 'btn btn-sm sig-cyan-on', onClick: () => s.setView('modular') }, 'Open Full Modular Grid ⤢')
          ),
          el('div', { class: 'knob-row', style: { justifyContent: 'flex-start', gap: '14px' } },
            macroControls.length > 0
              ? macroControls
              : el('span', { style: { color: 'var(--ink-secondary)' } }, 'Add modules in Modular Grid to control live macros here.')
          )
        )
      );
    } else if (trk === 0 || trk === 1) {
      // Pulse 1 / Pulse 2 Oscillator + Live Vector ADSR + Hardware Rotary Knobs
      const adsrCanvas = el('canvas', { class: 'vec-canvas', width: 140, height: 64 });
      const paintAdsr = () => drawAdsrGraphic(adsrCanvas, { attack: 3, decay: tr.p3, sustain: tr.p4, release: 65, stepped: true });

      const oscCard = el(
        'div',
        { class: 'device-card' },
        el('div', { class: 'device-card-title' }, el('span', {}, trk === 0 ? 'DMG Pulse 1 Oscillator' : 'DMG Pulse 2 + Arp')),
        el(
          'div',
          { class: 'device-controls-row' },
          el(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '144px' } },
            createSegmented({ label: 'Duty Cycle', labels: DUTY_LABELS, value: tr.p0, store: s, onChange: (v) => { setTrack(5, v, 'p0', true); } }).el,
            trk === 1
              ? createSelect({ label: 'Chord Arp', options: ARP_LABELS, value: Math.round(tr.p1), store: s, onChange: (v) => setTrack(6, Number(v), 'p1', true) }).el
              : null
          ),
          el(
            'div',
            { class: 'knob-row' },
            trk === 0
              ? createKnob({ label: 'Sweep', value: tr.p1, min: -36, max: 36, step: 1, def: 0, bipolar: true, size: 'sm', store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}st`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el
              : null,
            trk === 0
              ? createKnob({ label: 'Swp Time', value: tr.p2, min: 15, max: 1200, step: 5, def: 140, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el
              : createKnob({ label: 'Arp Rate', value: tr.p2, min: 8, max: 60, step: 1, def: 30, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}Hz`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el
          )
        )
      );

      const envCard = el(
        'div',
        { class: 'device-card', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
        el('div', { class: 'vec-box', style: { width: '140px', height: '64px', flexShrink: 0 } }, adsrCanvas),
        el(
          'div',
          { class: 'knob-row' },
          createKnob({ label: 'Decay', value: tr.p3, min: 15, max: 1800, step: 5, def: 180, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => { setTrack(8, v, 'p3', false); paintAdsr(); }, onCommit: (v) => setTrack(8, v, 'p3', true) }).el,
          createKnob({ label: 'Sustain', value: tr.p4, min: 0, max: 1, step: 0.01, def: 0.5, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => { setTrack(9, v, 'p4', false); paintAdsr(); }, onCommit: (v) => setTrack(9, v, 'p4', true) }).el
        )
      );
      body.append(oscCard, envCard);
      requestAnimationFrame(paintAdsr);
    } else if (trk === 2) {
      // CH3: LIVE DRAWABLE 32x4-BIT WAVE RAM RIGHT INSIDE COMPOSE!
      const waveEd = createWaveRamEditor({
        wave: s.song.ch3Wave,
        store: s,
        onDraw: (idx, val4, full) => {
          s.song.ch3Wave = full;
          this.bridge.send({ type: 'seq_set_ch3_wave_ram', stepIdx: idx, val4 });
        },
        onOp: (op) => {
          const seed = (Date.now() & 0xffff) >>> 0;
          this.bridge.send({ type: 'seq_ch3_wave_op', op, seed });
          s.markDirty('Wave RAM Transform');
        },
        onCommit: () => s.markDirty('Draw CH3 Wave RAM'),
      });

      const waveCard = el(
        'div',
        { class: 'device-card', style: { width: '286px' } },
        el('div', { class: 'device-card-title' }, el('span', {}, 'CH3 Drawable 4-Bit Wave RAM (32 Steps)')),
        waveEd.el
      );

      const paramCard = el(
        'div',
        { class: 'device-card', style: { flex: 1 } },
        el('div', { class: 'device-card-title' }, el('span', {}, 'Wave Tone & Envelope')),
        el(
          'div',
          { class: 'device-controls-row' },
          el('div', { style: { minWidth: '116px' } },
            createSelect({ label: 'Preset Bank', options: WAVE_PRESET_LABELS, value: Math.round(tr.p0), store: s, onChange: (v) => setTrack(5, Number(v), 'p0', true) }).el
          ),
          el(
            'div',
            { class: 'knob-row' },
            createKnob({ label: '4-Bit Step', value: tr.p1, min: 0, max: 1, step: 0.01, def: 0.75, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
            createKnob({ label: 'Sub Oct', value: tr.p2, min: 0, max: 1, step: 0.01, def: 0.3, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
            createKnob({ label: 'Decay', value: tr.p3, min: 15, max: 1800, step: 5, def: 210, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el,
            createKnob({ label: 'Sustain', value: tr.p4, min: 0, max: 1, step: 0.01, def: 0.65, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(9, v, 'p4', false), onCommit: (v) => setTrack(9, v, 'p4', true) }).el
          )
        )
      );
      body.append(waveCard, paramCard);
    } else if (trk === 3) {
      body.appendChild(
        el(
          'div',
          { class: 'device-card', style: { flex: 1 } },
          el('div', { class: 'device-card-title' }, el('span', {}, 'GBA LFSR Noise Percussion Generator')),
          el(
            'div',
            { class: 'device-controls-row' },
            el('div', { style: { minWidth: '170px' } },
              createSegmented({ label: 'Register Mode', labels: ['15-Bit White', '7-Bit Metal'], value: tr.p0 > 0.5 ? 1 : 0, store: s, onChange: (v) => setTrack(5, v, 'p0', true) }).el
            ),
            el(
              'div',
              { class: 'knob-row' },
              createKnob({ label: 'Clock Tone', value: tr.p1, min: 0.02, max: 1, step: 0.01, def: 0.72, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
              createKnob({ label: 'Clock Sweep', value: tr.p2, min: -1, max: 1, step: 0.02, def: -0.25, bipolar: true, size: 'sm', store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
              createKnob({ label: 'Decay', value: tr.p3, min: 15, max: 2000, step: 5, def: 110, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el
            )
          )
        )
      );
    } else {
      // CH5 / CH6: Direct DMA Voice OR Inline Quick Sampler Waveform!
      const vm = Math.round(tr.p0);
      const isSample = vm >= 6;
      const smpIdx = Math.max(0, Math.min(7, vm - 6));
      const smp = s.samples[smpIdx];

      const srcCard = el(
        'div',
        { class: 'device-card', style: { width: '210px' } },
        el('div', { class: 'device-card-title' }, el('span', {}, trk === 4 ? 'Direct Sound DMA A' : 'Direct Sound DMA B')),
        createSelect({
          label: 'Voice / Sample Slot',
          options: getDmaVoiceLabels(s.samples),
          value: vm,
          store: s,
          onChange: (v) => { setTrack(5, Number(v), 'p0', true); this.render(); },
        }).el
      );

      if (isSample && smp) {
        // Inline Quick Sampler Waveform right inside Compose!
        const qCanvas = el('canvas', { class: 'vec-canvas', width: 320, height: 64 });
        const preview = this.bridge.readSamplePreview(smpIdx, 160);
        const drawQuickWave = () => {
          const ctx = qCanvas.getContext('2d');
          const cs = getComputedStyle(document.documentElement);
          const w = qCanvas.width;
          const h = qCanvas.height;
          const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
          const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
          const bloodDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';
          ctx.fillStyle = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
          ctx.fillRect(0, 0, w, h);
          const tsX = (smp.trimStart || 0) * w;
          const teX = (smp.trimEnd ?? 1) * w;
          const bw = w / preview.length;
          for (let i = 0; i < preview.length; i++) {
            const x = i * bw;
            const inTrim = x >= tsX && x <= teX;
            ctx.fillStyle = inTrim ? (i % 3 === 0 ? accHi : acc) : bloodDark;
            ctx.globalAlpha = inTrim ? 0.92 : 0.25;
            const amp = Math.abs(preview[i]) * (h * 0.45);
            ctx.fillRect(x, h / 2 - amp, Math.max(1, bw - 0.5), Math.max(1, amp * 2));
          }
          ctx.globalAlpha = 1;
          ctx.fillStyle = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
          ctx.fillRect(tsX, 0, 2, h);
          ctx.fillRect(teX - 2, 0, 2, h);
        };
        requestAnimationFrame(drawQuickWave);

        const quickCard = el(
          'div',
          { class: 'device-card', style: { flex: 1, minWidth: '340px' } },
          el(
            'div',
            { class: 'device-card-title' },
            el('span', {}, `Quick Sampler · SMP-0${smpIdx + 1} ${smp.name}`),
            el('button', { type: 'button', class: 'btn btn-sm sig-cyan-on', onClick: () => s.selectSample(smpIdx, { switchView: true }) }, 'Expand Sampler ⤢')
          ),
          el('div', { class: 'vec-box', style: { height: '64px' } }, qCanvas)
        );
        body.append(srcCard, quickCard);
      } else {
        const dmaCard = el(
          'div',
          { class: 'device-card', style: { flex: 1 } },
          el('div', { class: 'device-card-title' }, el('span', {}, trk === 4 ? 'DMA Procedural Drum / Synth' : 'DMA FM / Brass Engine')),
          el(
            'div',
            { class: 'device-controls-row' },
            el('div', { style: { minWidth: '180px' } },
              createSegmented({ label: 'DMA Rate', labels: ['10.5k', '16.4k', '32.8k', '44.1k'], value: Math.round(tr.p3), store: s, onChange: (v) => setTrack(8, v, 'p3', true) }).el
            ),
            el(
              'div',
              { class: 'knob-row' },
              createKnob({ label: 'Tone', value: tr.p1, min: 0, max: 1, step: 0.01, def: 0.5, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
              createKnob({ label: 'Decay', value: tr.p2, min: 20, max: 2200, step: 10, def: 240, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el
            )
          )
        );
        body.append(srcCard, dmaCard);
      }
    }

    this.mount.append(bar, body);
  }
}
