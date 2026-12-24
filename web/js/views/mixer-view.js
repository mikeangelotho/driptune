// Dedicated 6-Channel GBA Console Mixer + Master GBA Bus.
// Features tall precision vertical faders, Stereo Pan, true Post-Fader / Post-Mute Stereo L/R VU meters,
// Mute/Solo, and full Master Bus (Oscilloscope, Echo, GBA DAC Bits, Mix Rate, Swing).

import { formatDb, getTrackSourceLabel, TRACK_SPECS } from '../core/specs.js';
import { createKnob, drawScope, el, trackGlyphSvg } from '../ui/controls.js';

export class MixerView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.vuL = [];
    this.vuR = [];
    this.masterVuL = null;
    this.masterVuR = null;
    this.masterScope = null;
    this.clipBadge = null;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView === 'mixer' && !this.mount.querySelector('.dragging')) this.render();
    };
    this.store.on('view', refresh);
    this.store.on('song', refresh);
    this.store.on('selection', refresh);
    this.store.on('all', refresh);
  }

  createVerticalFader({ value, min = 0, max = 1.4, def = 0.8, onChange, onCommit }) {
    let cur = value;
    const fill = el('div', { class: 'vfader-fill' });
    const cap = el('div', { class: 'vfader-cap' });
    const track = el('div', { class: 'vfader-track', title: 'Drag vertically (Shift for fine, Double-click to reset)' }, fill, cap);

    const paint = () => {
      const pct = Math.max(0, Math.min(1, (cur - min) / (max - min))) * 100;
      fill.style.height = `calc(${pct}% - 4px)`;
      cap.style.bottom = `${pct}%`;
    };

    let drag = false;
    let startY = 0;
    let startNorm = 0;
    const toNorm = (v) => Math.max(0, Math.min(1, (v - min) / (max - min)));
    const applyNorm = (norm) => {
      const clamped = Math.max(0, Math.min(1, norm));
      cur = Number((min + clamped * (max - min)).toFixed(3));
      paint();
      onChange(cur);
    };
    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = true;
      track.classList.add('dragging');
      try { track.setPointerCapture(e.pointerId); } catch {}
      const r = track.getBoundingClientRect();
      startY = e.clientY;
      if (!e.shiftKey) {
        const norm = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
        startNorm = norm;
        applyNorm(norm);
      } else {
        startNorm = toNorm(cur);
      }
    });
    track.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const r = track.getBoundingClientRect();
      const h = Math.max(1, r.height);
      const norm = e.shiftKey
        ? startNorm + ((startY - e.clientY) / h) * 0.15
        : 1 - (e.clientY - r.top) / h;
      applyNorm(norm);
    });
    const done = (e) => {
      if (!drag) return;
      e.stopPropagation();
      drag = false;
      track.classList.remove('dragging');
      onCommit(cur);
    };
    track.addEventListener('pointerup', done);
    track.addEventListener('pointercancel', done);
    track.addEventListener('click', (e) => e.stopPropagation());
    track.addEventListener('dblclick', (e) => { e.stopPropagation(); cur = def; paint(); onChange(cur); onCommit(cur); });
    paint();
    return track;
  }

  render() {
    const s = this.store;
    if (!s.song) return;
    this.mount.innerHTML = '';
    this.vuL = [];
    this.vuR = [];

    const stage = el('div', { class: 'mixer-stage' });

    for (let t = 0; t < 6; t++) {
      const spec = TRACK_SPECS[t];
      const tr = s.song.tracks[t];
      const dbReadout = el('span', { class: 'mono', style: { fontSize: '10.5px', color: 'var(--ink-secondary)' } }, formatDb(tr.volume));

      const fL = el('div', { class: 'vvu-fill' });
      const fR = el('div', { class: 'vvu-fill' });
      this.vuL.push(fL);
      this.vuR.push(fR);

      const vf = this.createVerticalFader({
        value: tr.volume,
        min: 0, max: 1.4, def: 0.8,
        onChange: (v) => {
          tr.volume = v;
          dbReadout.textContent = formatDb(v);
          this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 0, value: v });
        },
        onCommit: (v) => {
          tr.volume = v;
          s.markDirty(`Mixer ${spec.code} Volume`, { coalesceKey: `mix_vol_${t}` });
        },
      });

      const panKnob = createKnob({
        label: 'Pan', value: tr.pan, min: -1, max: 1, step: 0.02, def: 0, bipolar: true, size: 'sm', store: s,
        fmt: (v) => (Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`),
        onChange: (v) => { tr.pan = v; this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 1, value: v }); },
        onCommit: (v) => { tr.pan = v; s.markDirty(`Mixer ${spec.code} Pan`, { coalesceKey: `mix_pan_${t}` }); },
      });

      const strip = el(
        'div',
        {
          class: `mixer-strip${s.selectedTrack === t ? ' selected' : ''}`,
          onClick: () => s.selectTrack(t),
        },
        el(
          'div',
          { style: { width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          el('span', { class: 'badge-hw' }, spec.code),
          trackGlyphSvg(spec.glyph)
        ),
        el('div', { style: { fontSize: '12px', fontWeight: 600, textAlign: 'center' } }, spec.name),
        el('div', { style: { fontSize: '10px', color: tr.rackLink ? 'var(--signal-cyan)' : 'var(--ink-muted)', textAlign: 'center' } }, getTrackSourceLabel(tr, t, s.samples)),
        el('div', { style: { display: 'flex', justifyContent: 'center', width: '100%' } }, panKnob.el),
        el(
          'div',
          { class: 'mixer-fader-well' },
          el(
            'div',
            { class: 'vfader-scale' },
            el('span', {}, '+3'),
            el('span', {}, '0'),
            el('span', {}, '-6'),
            el('span', {}, '-12'),
            el('span', {}, '-24'),
            el('span', {}, '-∞')
          ),
          vf,
          el('div', { class: 'vvu-pair' }, el('div', { class: 'vvu-col' }, fL), el('div', { class: 'vvu-col' }, fR))
        ),
        dbReadout,
        el(
          'div',
          { style: { display: 'flex', gap: '4px', width: '100%' } },
          el('button', {
            type: 'button',
            class: `btn btn-sm${tr.mute ? ' is-on' : ''}`,
            style: { flex: 1 },
            onClick: (e) => {
              e.stopPropagation();
              tr.mute = !tr.mute;
              this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 2, value: tr.mute ? 1 : 0 });
              s.markDirty(`${tr.mute ? 'Mute' : 'Unmute'} ${spec.code}`);
              s.emit('song');
            },
          }, 'M'),
          el('button', {
            type: 'button',
            class: `btn btn-sm${tr.solo ? ' sig-amber-on' : ''}`,
            style: { flex: 1 },
            onClick: (e) => {
              e.stopPropagation();
              tr.solo = !tr.solo;
              this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 3, value: tr.solo ? 1 : 0 });
              s.markDirty(`${tr.solo ? 'Solo' : 'Unsolo'} ${spec.code}`);
              s.emit('song');
            },
          }, 'S')
        )
      );
      stage.appendChild(strip);
    }

    // Master GBA Bus Strip (Console Knobs + Tall Master Vertical Fader + Stereo Master VU)
    this.masterScope = el('canvas', { class: 'vec-canvas', width: 196, height: 52 });
    this.masterVuL = el('div', { class: 'vvu-fill' });
    this.masterVuR = el('div', { class: 'vvu-fill' });
    this.clipBadge = el('button', {
      type: 'button',
      class: `btn btn-sm${s.clipHoldL || s.clipHoldR ? ' sig-red-on' : ' btn-ghost'}`,
      onClick: () => { s.clipHoldL = false; s.clipHoldR = false; this.clipBadge.classList.remove('sig-red-on'); this.clipBadge.textContent = '0 dB OK'; },
    }, s.clipHoldL || s.clipHoldR ? '! CLIP' : '0 dB OK');

    const applyMaster = (commit = false) => {
      s.syncMasterToEngine();
      if (commit) s.markDirty('Master Bus Mix', { coalesceKey: 'mixer_master' });
    };

    const masterDbReadout = el('span', { class: 'mono', style: { fontSize: '10.5px', color: 'var(--ink-secondary)', textAlign: 'center' } }, formatDb(s.masterGain));
    const masterFader = this.createVerticalFader({
      value: s.masterGain,
      min: 0, max: 1.35, def: 0.9,
      onChange: (v) => {
        s.masterGain = v;
        masterDbReadout.textContent = formatDb(v);
        applyMaster(false);
      },
      onCommit: (v) => {
        s.masterGain = v;
        applyMaster(true);
      },
    });

    const masterStrip = el(
      'div',
      { class: 'mixer-strip master-strip' },
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, el('span', { style: { fontWeight: 700 } }, 'MASTER BUS'), this.clipBadge),
      el('div', { class: 'vec-box', style: { height: '52px', flexShrink: 0 } }, this.masterScope),
      el(
        'div',
        { class: 'knob-grid-2' },
        createKnob({ label: 'Echo', value: s.song.echoMix, min: 0, max: 0.65, step: 0.01, def: 0.16, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => { s.song.echoMix = v; applyMaster(false); }, onCommit: (v) => { s.song.echoMix = v; applyMaster(true); } }).el,
        createKnob({ label: 'DAC Bits', value: s.song.gbaBits, min: 4, max: 16, step: 0.5, def: 12, size: 'sm', store: s, fmt: (v) => `${v.toFixed(1)}b`, onChange: (v) => { s.song.gbaBits = v; applyMaster(false); }, onCommit: (v) => { s.song.gbaBits = v; applyMaster(true); } }).el,
        createKnob({ label: 'Mix Rate', value: s.song.gbaRate, min: 6000, max: 44100, step: 250, def: 32768, log: true, size: 'sm', store: s, fmt: (v) => `${(v / 1000).toFixed(1)}k`, onChange: (v) => { s.song.gbaRate = v; applyMaster(false); }, onCommit: (v) => { s.song.gbaRate = v; applyMaster(true); } }).el,
        createKnob({ label: 'Swing', value: s.song.swing, min: 0, max: 0.45, step: 0.01, def: 0, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => { s.song.swing = v; s.syncTransportToEngine(false); }, onCommit: (v) => { s.song.swing = v; s.syncTransportToEngine(false); s.markDirty('Set Swing', { coalesceKey: 'mixer_swing' }); } }).el
      ),
      el(
        'div',
        { class: 'mixer-fader-well' },
        el(
          'div',
          { class: 'vfader-scale' },
          el('span', {}, '+3'),
          el('span', {}, '0'),
          el('span', {}, '-6'),
          el('span', {}, '-12'),
          el('span', {}, '-24'),
          el('span', {}, '-∞')
        ),
        masterFader,
        el('div', { class: 'vvu-pair', style: { gap: '4px' } },
          el('div', { class: 'vvu-col', style: { width: '11px' } }, this.masterVuL),
          el('div', { class: 'vvu-col', style: { width: '11px' } }, this.masterVuR)
        )
      ),
      masterDbReadout
    );

    stage.appendChild(masterStrip);
    this.mount.appendChild(stage);
  }

  tickTelemetry() {
    const s = this.store;
    if (s.activeView !== 'mixer') return;
    const { scope, telem, levels } = s.telemetry;

    const paintCol = (node, val, raw = 0) => {
      if (!node) return;
      const pct = Math.min(100, Math.round(Math.pow(Math.min(1.2, val), 0.72) * 100));
      node.style.height = `${pct}%`;
      node.classList.toggle('clip', raw > 0.995 || val > 0.98);
      node.classList.toggle('hot', raw <= 0.995 && val > 0.68 && val <= 0.98);
    };

    for (let t = 0; t < 6; t++) {
      paintCol(this.vuL[t], levels[24 + t] || 0);
      paintCol(this.vuR[t], levels[30 + t] || 0);
    }

    paintCol(this.masterVuL, telem[0] || 0, telem[18] || 0);
    paintCol(this.masterVuR, telem[1] || 0, telem[19] || 0);
    drawScope(this.masterScope, scope, (telem[0] || 0) > 0.015 || (telem[1] || 0) > 0.015);
    if (this.clipBadge && (s.clipHoldL || s.clipHoldR)) {
      this.clipBadge.classList.add('sig-red-on');
      this.clipBadge.textContent = '! CLIP';
    }
  }
}
