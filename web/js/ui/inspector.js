// Collapsible Right Context Inspector + Always-Reachable Quick Master Bus.
// Dynamically surfaces Track settings, Step FX/P-Locks (real 00..FF hex!), Modular Cable Attenuverters,
// Module details, SFX routing, Sample routing, and Global Master Bus (Echo / DAC / Rate / Swing).

import {
  ARP_LABELS,
  classifyGbaHardware,
  DMA_RATE_LABELS,
  DUTY_LABELS,
  FX_SPEC,
  getDmaVoiceLabels,
  hex2,
  midiToName,
  MODULE_SPECS,
  SFX_TAGS,
  TABLE_NAMES,
  TRACK_SPECS,
  WAVE_PRESET_LABELS,
} from '../core/specs.js';
import { createKnob, createSegmented, createSelect, el } from './controls.js';

export class ContextInspector {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.renderShell();
    this.bindStore();
  }

  renderShell() {
    this.mount.innerHTML = '';
    this.titleEl = el('span', { class: 'rail-title' }, 'Inspector');
    this.badgeEl = el('span', { class: 'badge-hw' }, 'CH1');
    const head = el('div', { class: 'rail-header' }, this.titleEl, this.badgeEl);

    this.bodyEl = el('div', { class: 'inspector-scroll' });
    this.masterDockEl = el('div', { class: 'insp-master-dock' });
    this.mount.append(head, this.bodyEl, this.masterDockEl);
  }

  bindStore() {
    const refresh = () => {
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.renderContext();
      this.renderMasterDock();
    };
    this.store.on('selection', refresh);
    this.store.on('view', refresh);
    this.store.on('song', refresh);
    this.store.on('pattern', refresh);
    this.store.on('rack', refresh);
    this.store.on('gbaSynth', refresh);
    this.store.on('sfx', refresh);
    this.store.on('samples', refresh);
    this.store.on('all', refresh);
    refresh();
  }

  renderContext() {
    const s = this.store;
    this.bodyEl.innerHTML = '';

    if (s.inspectorMode === 'step' && s.selectedStep && s.song) {
      this.renderStepInspector(s.selectedStep);
    } else if (s.inspectorMode === 'cable' && s.selectedCableKey) {
      this.renderCableInspector(s.selectedCableKey);
    } else if (s.inspectorMode === 'module' && s.selectedModuleSlot !== null) {
      this.renderModuleInspector(s.selectedModuleSlot);
    } else if (s.inspectorMode === 'gbaSynth' && s.gbaSynth?.params?.length === 38) {
      this.renderGbaSynthInspector();
    } else if (s.inspectorMode === 'sfx' && s.sfxBank[s.activeSfxIdx]) {
      this.renderSfxInspector();
    } else if (s.inspectorMode === 'sample' && s.samples[s.activeSampleSlot]) {
      this.renderSampleInspector();
    } else if (s.song) {
      this.renderTrackInspector(s.selectedTrack);
    }
  }

  renderTrackInspector(trkIdx) {
    const s = this.store;
    const spec = TRACK_SPECS[trkIdx];
    const tr = s.song.tracks[trkIdx];
    this.titleEl.textContent = spec.name;
    this.badgeEl.textContent = `${spec.code} · ${spec.hw}`;

    const setTrack = (param, val, key, commit = false) => {
      tr[key] = val;
      this.bridge.send({ type: 'seq_set_track_param', trk: trkIdx, param, value: typeof val === 'boolean' ? (val ? 1 : 0) : val });
      if (commit) {
        s.markDirty(`${spec.code} ${key}`, { coalesceKey: `trk_${trkIdx}_${key}` });
        s.emit('song');
      }
    };

    const mixSec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'Channel Mix & Routing')),
      el(
        'div',
        { style: { display: 'flex', gap: '4px' } },
        el('button', {
          type: 'button',
          class: `btn btn-sm${tr.mute ? ' is-on' : ''}`,
          style: { flex: 1 },
          onClick: () => setTrack(2, !tr.mute, 'mute', true),
        }, tr.mute ? 'Muted' : 'Mute'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${tr.solo ? ' sig-amber-on' : ''}`,
          style: { flex: 1 },
          onClick: () => setTrack(3, !tr.solo, 'solo', true),
        }, tr.solo ? 'Soloed' : 'Solo'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${tr.rackLink ? ' sig-cyan-on' : ''}`,
          style: { flex: 1.3 },
          onClick: () => {
            s.setRackLinkedTrack(tr.rackLink ? -1 : trkIdx);
          },
        }, tr.rackLink ? 'Rack: On' : 'Rack: Off')
      ),
      el(
        'div',
        { class: 'knob-grid-2' },
        createKnob({
          label: 'Volume', value: tr.volume, min: 0, max: 1.4, step: 0.01, def: 0.8, size: 'md', store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setTrack(0, v, 'volume', false),
          onCommit: (v) => setTrack(0, v, 'volume', true),
        }).el,
        createKnob({
          label: 'Stereo Pan', value: tr.pan, min: -1, max: 1, step: 0.02, def: 0, bipolar: true, size: 'md', store: s,
          fmt: (v) => (Math.abs(v) < 0.03 ? 'Center' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`),
          onChange: (v) => setTrack(1, v, 'pan', false),
          onCommit: (v) => setTrack(1, v, 'pan', true),
        }).el
      ),
      createSelect({
        label: 'Default Tick Table',
        value: tr.defaultTable,
        store: s,
        options: [{ value: -1, label: 'Off (None)' }, ...TABLE_NAMES.map((n, i) => ({ value: i, label: n }))],
        onChange: (val) => setTrack(10, Number(val), 'defaultTable', true),
      }).el
    );

    const dspSec = el('div', { class: 'insp-section' }, el('div', { class: 'insp-section-title' }, el('span', {}, `${spec.hw} Synth Parameters`)));

    if (trkIdx === 0) {
      dspSec.append(
        createSegmented({ label: 'Pulse Duty', labels: DUTY_LABELS, value: tr.p0, disabled: tr.rackLink, store: s, onChange: (v) => setTrack(5, v, 'p0', true) }).el,
        el(
          'div',
          { class: 'knob-grid-2' },
          createKnob({ label: 'Pitch Sweep', value: tr.p1, min: -36, max: 36, step: 1, def: 0, bipolar: true, size: 'sm', disabled: tr.rackLink, store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} st`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
          createKnob({ label: 'Sweep Time', value: tr.p2, min: 15, max: 1200, step: 5, def: 140, size: 'sm', disabled: tr.rackLink, store: s, fmt: (v) => `${Math.round(v)} ms`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
          createKnob({ label: 'ADSR Decay', value: tr.p3, min: 15, max: 1800, step: 5, def: 180, size: 'sm', disabled: tr.rackLink, store: s, fmt: (v) => `${Math.round(v)} ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el,
          createKnob({ label: 'ADSR Sustain', value: tr.p4, min: 0, max: 1, step: 0.01, def: 0.55, size: 'sm', disabled: tr.rackLink, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(9, v, 'p4', false), onCommit: (v) => setTrack(9, v, 'p4', true) }).el
        )
      );
      if (tr.rackLink) {
        dspSec.append(
          el('button', { type: 'button', class: 'btn btn-sm sig-cyan-on', onClick: () => s.setView('modular') }, 'Open Modular Grid ↗')
        );
      }
    } else if (trkIdx === 1) {
      dspSec.append(
        createSegmented({ label: 'Pulse Duty', labels: DUTY_LABELS, value: tr.p0, store: s, onChange: (v) => setTrack(5, v, 'p0', true) }).el,
        createSelect({ label: 'Chord Arpeggio', options: ARP_LABELS, value: Math.round(tr.p1), store: s, onChange: (v) => setTrack(6, Number(v), 'p1', true) }).el,
        el(
          'div',
          { class: 'knob-grid-3' },
          createKnob({ label: 'Arp Speed', value: tr.p2, min: 8, max: 60, step: 1, def: 30, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}Hz`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
          createKnob({ label: 'ADSR Decay', value: tr.p3, min: 15, max: 1800, step: 5, def: 150, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el,
          createKnob({ label: 'ADSR Sustain', value: tr.p4, min: 0, max: 1, step: 0.01, def: 0.35, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(9, v, 'p4', false), onCommit: (v) => setTrack(9, v, 'p4', true) }).el
        )
      );
    } else if (trkIdx === 2) {
      dspSec.append(
        createSelect({ label: 'Wave RAM Preset', options: WAVE_PRESET_LABELS, value: Math.round(tr.p0), store: s, onChange: (v) => setTrack(5, Number(v), 'p0', true) }).el,
        el(
          'div',
          { class: 'knob-grid-2' },
          createKnob({ label: '4-Bit Step', value: tr.p1, min: 0, max: 1, step: 0.01, def: 0.75, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
          createKnob({ label: 'Sub-Oct', value: tr.p2, min: 0, max: 1, step: 0.01, def: 0.3, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
          createKnob({ label: 'ADSR Decay', value: tr.p3, min: 15, max: 1800, step: 5, def: 210, size: 'sm', store: s, fmt: (v) => `${Math.round(v)} ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el,
          createKnob({ label: 'ADSR Sustain', value: tr.p4, min: 0, max: 1, step: 0.01, def: 0.65, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(9, v, 'p4', false), onCommit: (v) => setTrack(9, v, 'p4', true) }).el
        )
      );
    } else if (trkIdx === 3) {
      dspSec.append(
        createSegmented({ label: 'LFSR Shift Register', labels: ['15-Bit White', '7-Bit Metal'], value: tr.p0 > 0.5 ? 1 : 0, store: s, onChange: (v) => setTrack(5, v, 'p0', true) }).el,
        el(
          'div',
          { class: 'knob-grid-3' },
          createKnob({ label: 'Clock Tone', value: tr.p1, min: 0.02, max: 1, step: 0.01, def: 0.72, size: 'sm', store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
          createKnob({ label: 'Clock Sweep', value: tr.p2, min: -1, max: 1, step: 0.02, def: -0.25, bipolar: true, size: 'sm', store: s, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el,
          createKnob({ label: 'Decay Time', value: tr.p3, min: 15, max: 2000, step: 5, def: 110, size: 'sm', store: s, fmt: (v) => `${Math.round(v)}ms`, onChange: (v) => setTrack(8, v, 'p3', false), onCommit: (v) => setTrack(8, v, 'p3', true) }).el
        )
      );
    } else {
      const dmaLabels = getDmaVoiceLabels(s.samples);
      const isSample = Math.round(tr.p0) >= 6;
      dspSec.append(
        createSelect({ label: 'Voice / User Sample', options: dmaLabels, value: Math.round(tr.p0), store: s, onChange: (v) => setTrack(5, Number(v), 'p0', true) }).el,
        createSegmented({ label: 'DMA Mixer Rate', labels: ['10.5k', '16.4k', '32.8k', '44.1k'], value: Math.round(tr.p3), disabled: isSample, store: s, onChange: (v) => setTrack(8, v, 'p3', true) }).el,
        el(
          'div',
          { class: 'knob-grid-2' },
          createKnob({ label: 'Voice Tone', value: tr.p1, min: 0, max: 1, step: 0.01, def: 0.5, size: 'sm', disabled: isSample, store: s, fmt: (v) => `${Math.round(v * 100)}%`, onChange: (v) => setTrack(6, v, 'p1', false), onCommit: (v) => setTrack(6, v, 'p1', true) }).el,
          createKnob({ label: 'Voice Decay', value: tr.p2, min: 20, max: 2200, step: 10, def: 240, size: 'sm', disabled: isSample, store: s, fmt: (v) => `${Math.round(v)} ms`, onChange: (v) => setTrack(7, v, 'p2', false), onCommit: (v) => setTrack(7, v, 'p2', true) }).el
        ),
        isSample
          ? el('button', { type: 'button', class: 'btn btn-sm sig-cyan-on', onClick: () => s.selectSample(Math.round(tr.p0) - 6, { switchView: true }) }, `Open SMP-0${Math.round(tr.p0) - 5} in Sampler ↗`)
          : null
      );
    }

    this.bodyEl.append(mixSec, dspSec);
  }

  renderStepInspector({ pat, trk, stp }) {
    const s = this.store;
    const cell = s.song.patterns[pat]?.[trk]?.[stp];
    if (!cell) { this.renderTrackInspector(s.selectedTrack); return; }

    this.titleEl.textContent = `Step ${String(stp + 1).padStart(2, '0')} Lock`;
    this.badgeEl.textContent = `${TRACK_SPECS[trk].code} · ${String.fromCharCode(65 + pat)}`;

    const pushStep = (label, coalesceKey = null, emitNow = true) => {
      this.bridge.send({
        type: 'seq_set_step', pat, trk, stp,
        active: cell.active, note: cell.note, vel: cell.vel, gateSteps: cell.gate, accent: cell.accent,
      });
      this.bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: cell.fxCmd, fxVal: cell.fxVal });
      if (emitNow) s.emit('pattern');
      if (label) s.markDirty(label, { coalesceKey });
    };

    const noteSec = el(
      'div',
      { class: 'insp-section' },
      el(
        'div',
        { class: 'insp-section-title' },
        el('span', {}, 'Note & Timing'),
        el('button', {
          type: 'button',
          class: 'btn btn-sm btn-ghost',
          onClick: () => { s.selectedStep = null; s.inspectorMode = 'track'; s.emit('selection'); },
        }, '← Track')
      ),
      el(
        'div',
        { style: { display: 'flex', gap: '4px' } },
        el('button', {
          type: 'button',
          class: `btn btn-sm${cell.active ? ' is-on' : ''}`,
          style: { flex: 1 },
          onClick: () => { cell.active = !cell.active; pushStep('Toggle Step'); },
        }, cell.active ? 'Active' : 'Muted'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${cell.accent ? ' sig-amber-on' : ''}`,
          style: { flex: 1 },
          onClick: () => { cell.accent = !cell.accent; pushStep('Toggle Accent'); },
        }, 'Accent'),
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          title: 'Audition this step with FX & Table',
          onClick: () => this.bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp, durMs: 220 }),
        }, '▶')
      ),
      el(
        'div',
        { class: 'knob-grid-3' },
        createKnob({
          label: 'Pitch', value: cell.note, min: 24, max: 96, step: 1, def: TRACK_SPECS[trk].defaultNote, size: 'sm', store: s,
          fmt: (v) => midiToName(v),
          onChange: (v) => { cell.note = Math.round(v); cell.active = true; pushStep(null, null, false); },
          onCommit: () => {
            pushStep('Change Step Pitch', 'stp_pitch');
            this.bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp, durMs: 180 });
          },
        }).el,
        createKnob({
          label: 'Velocity', value: cell.vel, min: 1, max: 127, step: 1, def: 100, size: 'sm', store: s,
          fmt: (v) => `${Math.round(v)}`,
          onChange: (v) => { cell.vel = Math.round(v); pushStep(null, null, false); },
          onCommit: () => pushStep('Change Step Velocity', 'stp_vel'),
        }).el,
        createKnob({
          label: 'Gate', value: cell.gate, min: 1, max: 16, step: 1, def: 1, size: 'sm', store: s,
          fmt: (v) => `${Math.round(v)} stp`,
          onChange: (v) => { cell.gate = Math.round(v); pushStep(null, null, false); },
          onCommit: () => pushStep('Change Gate Length', 'stp_gate'),
        }).el
      )
    );

    const fxSpec = FX_SPEC[cell.fxCmd] || FX_SPEC[0];
    let fxValKnob = null;
    const hexInput = el('input', {
      type: 'text',
      class: 'daw-input sm mono',
      value: hex2(cell.fxVal),
      maxlength: 2,
      style: { width: '54px', textAlign: 'center' },
      disabled: cell.fxCmd === 0,
      onChange: () => {
        const parsed = parseInt(hexInput.value.trim(), 16);
        if (!Number.isNaN(parsed)) {
          cell.fxVal = Math.max(0, Math.min(255, parsed));
          hexInput.value = hex2(cell.fxVal);
          if (fxValKnob) fxValKnob.setValue(cell.fxVal);
          pushStep(`Set Step FX ${fxSpec.code}${hex2(cell.fxVal)}`);
        }
      },
    });

    if (cell.fxCmd > 0 && cell.fxCmd !== 7) {
      fxValKnob = createKnob({
        label: 'FX Value (00–FF)', value: cell.fxVal, min: 0, max: 255, step: 1, def: fxSpec.defaultVal, size: 'md', store: s,
        fmt: (v) => `0x${hex2(v)}`,
        onChange: (v) => { cell.fxVal = Math.round(v); hexInput.value = hex2(cell.fxVal); pushStep(null, null, false); },
        onCommit: () => pushStep(`Tune FX ${fxSpec.code}${hex2(cell.fxVal)}`, 'stp_fxv'),
      });
    }

    const fxSec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'LSDJ Per-Step FX / Lock'), el('span', { class: 'mono', style: { color: 'var(--signal-cyan)' } }, cell.fxCmd ? `${fxSpec.code}${hex2(cell.fxVal)}` : '---')),
      createSelect({
        label: 'Command',
        value: cell.fxCmd,
        store: s,
        options: FX_SPEC.map((f) => ({ value: f.id, label: f.id === 0 ? 'None (---)' : `${f.code} · ${f.name}` })),
        onChange: (v) => {
          cell.fxCmd = Number(v);
          if (cell.fxCmd > 0 && cell.fxVal === 0) cell.fxVal = FX_SPEC[cell.fxCmd].defaultVal;
          pushStep(`Set Step FX ${FX_SPEC[cell.fxCmd].name}`);
          this.renderContext();
        },
      }).el,
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
        el('span', { class: 'pfader-label' }, `Hex Value (${fxSpec.hint})`),
        hexInput
      ),
      cell.fxCmd === 7
        ? createSegmented({
            label: 'Tick Table Slot (T00..T03)',
            labels: ['T0', 'T1', 'T2', 'T3'],
            value: cell.fxVal & 3,
            store: s,
            onChange: (idx) => {
              cell.fxVal = idx;
              pushStep(`Assign Table T0${idx}`);
              this.renderContext();
            },
          }).el
        : fxValKnob
          ? el('div', { class: 'knob-row', style: { padding: '2px 0' } }, fxValKnob.el)
          : null,
      el('p', { style: { fontSize: '11px', color: 'var(--ink-muted)' } }, fxSpec.desc)
    );

    this.bodyEl.append(noteSec, fxSec);
  }

  renderCableInspector(cableKey) {
    const s = this.store;
    const cable = s.rack.cables.find((c) => `${c.srcMod}:${c.srcPort}->${c.dstMod}:${c.dstPort}` === cableKey);
    if (!cable) { this.renderTrackInspector(s.selectedTrack); return; }

    const srcMod = s.rack.modules.find((m) => m.slot === cable.srcMod);
    const dstMod = s.rack.modules.find((m) => m.slot === cable.dstMod);
    const srcSpec = MODULE_SPECS[srcMod?.kind];
    const dstSpec = MODULE_SPECS[dstMod?.kind];
    const srcPort = srcSpec?.outputs.find((p) => p.port === cable.srcPort);
    const dstPort = dstSpec?.inputs.find((p) => p.port === cable.dstPort);

    this.titleEl.textContent = 'Patch Cable';
    this.badgeEl.textContent = (srcPort?.sig || 'SIG').toUpperCase();

    const sec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'Signal Routing')),
      el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-primary)' } }, `${srcSpec?.name || '?'} [${srcPort?.name}]`),
      el('div', { style: { fontSize: '11px', color: 'var(--signal-cyan)' } }, '↓'),
      el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-primary)' } }, `${dstSpec?.name || '?'} [${dstPort?.name}]`),
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'center', padding: '6px 0' } },
        createKnob({
          label: 'Attenuverter / Gain', value: cable.amount ?? 1.0, min: -2.0, max: 2.0, step: 0.02, def: 1.0, bipolar: true, size: 'lg', store: s,
          fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`,
          onChange: (v) => {
            cable.amount = v;
            this.bridge.send({ type: 'rack_connect', srcMod: cable.srcMod, srcPort: cable.srcPort, dstMod: cable.dstMod, dstPort: cable.dstPort, amount: v });
          },
          onCommit: (v) => {
            cable.amount = v;
            s.markDirty('Adjust Cable Attenuverter', { coalesceKey: `cab_${cableKey}` });
            s.emit('rack');
          },
        }).el
      ),
      el('button', {
        type: 'button',
        class: 'btn btn-sm btn-danger',
        onClick: () => {
          this.bridge.send({ type: 'rack_disconnect_pair', srcMod: cable.srcMod, srcPort: cable.srcPort, dstMod: cable.dstMod, dstPort: cable.dstPort });
          s.rack.cables = s.rack.cables.filter((c) => c !== cable);
          s.selectedCableKey = null;
          s.inspectorMode = 'master';
          s.markDirty('Disconnect Cable');
          s.emit('rack');
          s.emit('selection');
        },
      }, 'Disconnect Cable')
    );

    this.bodyEl.append(sec);
  }

  renderModuleInspector(slot) {
    const s = this.store;
    const mod = s.rack.modules.find((m) => m.slot === slot);
    if (!mod) { this.renderTrackInspector(s.selectedTrack); return; }
    const spec = MODULE_SPECS[mod.kind];
    this.titleEl.textContent = spec.name;
    this.badgeEl.textContent = `M${String(slot).padStart(2, '0')} · ${spec.code}`;

    const connected = s.rack.cables.filter((c) => c.srcMod === slot || c.dstMod === slot);
    const sec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'Node Summary'), el('span', { class: 'mono' }, `${connected.length} wires`)),
      el('p', { style: { fontSize: '11px', color: 'var(--ink-secondary)' } }, `Lane: ${spec.category} · Inputs: ${spec.inputs.length} · Outputs: ${spec.outputs.length}`),
      el(
        'div',
        { style: { display: 'flex', gap: '6px' } },
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          style: { flex: 1 },
          onClick: () => {
            s.bounceRackToSample();
          },
        }, 'Bounce → Sample'),
        el('button', {
          type: 'button',
          class: 'btn btn-sm btn-danger',
          onClick: () => {
            this.bridge.send({ type: 'rack_remove_module', slot });
            s.rack.modules = s.rack.modules.filter((m) => m.slot !== slot);
            s.rack.cables = s.rack.cables.filter((c) => c.srcMod !== slot && c.dstMod !== slot);
            s.selectedModuleSlot = null;
            s.inspectorMode = 'master';
            s.markDirty(`Remove ${spec.name}`);
            s.emit('rack');
            s.emit('selection');
          },
        }, 'Remove')
      )
    );
    this.bodyEl.append(sec);
  }

  renderGbaSynthInspector() {
    const s = this.store;
    const gs = s.gbaSynth;
    const hw = classifyGbaHardware(gs.params);
    this.titleEl.textContent = gs.name || 'GBA Synth';
    this.badgeEl.textContent = hw.mode === 'PSG' ? 'PSG · 4B' : 'DMA · 8B';

    const nameIn = el('input', {
      type: 'text',
      class: 'daw-input sm',
      value: gs.name || 'GBA Noise',
      onChange: () => {
        gs.name = nameIn.value.trim() || gs.name;
        s.markDirty(`Rename GBA Synth: ${gs.name}`);
        s.emit('gbaSynth');
      },
    });

    const sec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'GBA Hardware Replication'), el('span', { class: 'badge-hw' }, hw.mode)),
      el('div', { class: 'form-row' }, el('span', {}, 'Sound Name'), nameIn),
      el('div', { style: { padding: '8px', background: 'var(--surface-0)', border: '1px solid var(--border-subtle)', fontSize: '11px', color: 'var(--ink-secondary)', lineHeight: '1.45' } },
        el('div', { style: { color: 'var(--ink-primary)', fontWeight: 600, marginBottom: '3px' } }, hw.badge),
        el('div', { class: 'mono', style: { fontSize: '10.5px' } }, hw.summary)
      ),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: () => s.saveGbaSynthToBank(gs.name),
      }, 'Save to Project Library'),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: () => s.bounceGbaSynthToSample().then((slot) => s.selectSample(slot, { switchView: true })),
      }, 'Bake → 8-Bit Sample Slot'),
      el('div', { style: { display: 'flex', gap: '4px' } },
        el('button', { type: 'button', class: 'btn btn-sm', style: { flex: 1 }, onClick: () => s.bounceGbaSynthToSample(null, 4).then(() => s.setView('compose')) }, 'Bake → CH5'),
        el('button', { type: 'button', class: 'btn btn-sm', style: { flex: 1 }, onClick: () => s.bounceGbaSynthToSample(null, 5).then(() => s.setView('compose')) }, 'Bake → CH6')
      ),
      el('button', {
        type: 'button',
        class: 'btn btn-sm btn-solid',
        onClick: () => this.actions.openExport('synth'),
      }, 'Export Synth .WAV ↗')
    );

    this.bodyEl.append(sec);
  }

  renderSfxInspector() {
    const s = this.store;
    const fx = s.sfxBank[s.activeSfxIdx];
    this.titleEl.textContent = fx.name;
    this.badgeEl.textContent = `FX${String(s.activeSfxIdx + 1).padStart(2, '0')}`;

    const nameIn = el('input', {
      type: 'text', class: 'daw-input sm', value: fx.name,
      onChange: () => {
        fx.name = nameIn.value.trim() || fx.name;
        s.markDirty(`Rename SFX: ${fx.name}`);
        s.emit('sfx');
      },
    });

    const sec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'SFX Metadata & Routing')),
      el('div', { class: 'form-row' }, el('span', {}, 'Effect Name'), nameIn),
      createSelect({
        label: 'Category Tag',
        options: SFX_TAGS.map((t) => ({ value: t, label: t })),
        value: fx.tag,
        store: s,
        onChange: (val) => {
          fx.tag = val;
          s.markDirty(`Tag SFX: ${val}`);
          s.emit('sfx');
        },
      }).el,
      el('button', { type: 'button', class: 'btn btn-sm', onClick: () => s.bounceSfxToSample().then((slot) => s.selectSample(slot, { switchView: true })) }, 'Bounce → 8-Bit Sample'),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: async () => {
          const snap = await this.bridge.request({ type: 'sfx_send_to_rack' });
          if (snap) {
            const { unpackRackSnapshot } = await import('../core/specs.js');
            s.rack = unpackRackSnapshot(snap);
            s.markDirty(`Send SFX "${fx.name}" → Modular`);
            s.setView('modular');
            s.toast(`Built Modular Patch from "${fx.name}"`, 'success');
          }
        },
      }, 'Convert → Modular Patch'),
      el('button', { type: 'button', class: 'btn btn-sm btn-solid', onClick: () => this.actions.openExport('sfx') }, 'Export Engine WAV / Pack ↗')
    );

    this.bodyEl.append(sec);
  }

  renderSampleInspector() {
    const s = this.store;
    const slot = s.activeSampleSlot;
    const smp = s.samples[slot];
    this.titleEl.textContent = smp.name;
    this.badgeEl.textContent = `SMP-0${slot + 1}`;

    const nameIn = el('input', {
      type: 'text', class: 'daw-input sm', value: smp.name,
      onChange: () => {
        smp.name = nameIn.value.trim() || smp.name;
        s.markDirty(`Rename Sample: ${smp.name}`);
        s.emit('samples');
        s.emit('song');
      },
    });

    const assignToTrack = (trk) => {
      s.song.tracks[trk].p0 = 6 + slot;
      this.bridge.send({ type: 'seq_set_track_param', trk, param: 5, value: 6 + slot });
      s.markDirty(`Assign SMP-0${slot + 1} → CH${trk + 1}`);
      s.selectTrack(trk);
      s.setView('compose');
      s.toast(`Assigned "${smp.name}" to CH${trk + 1}`, 'success');
    };

    const sec = el(
      'div',
      { class: 'insp-section' },
      el('div', { class: 'insp-section-title' }, el('span', {}, 'Sample Routing & Info')),
      el('div', { class: 'form-row' }, el('span', {}, 'Slot Name'), nameIn),
      el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)' } },
        smp.active ? `${smp.durationMs} ms · ${smp.len.toLocaleString()} smps · ${Math.round(smp.gbaBits)}b / ${(smp.gbaRate / 1000).toFixed(1)}k` : 'Empty Slot'
      ),
      el('div', { style: { display: 'flex', gap: '4px' } },
        el('button', { type: 'button', class: 'btn btn-sm', style: { flex: 1 }, disabled: !smp.active, onClick: () => assignToTrack(4) }, '→ CH5 DMA A'),
        el('button', { type: 'button', class: 'btn btn-sm', style: { flex: 1 }, disabled: !smp.active, onClick: () => assignToTrack(5) }, '→ CH6 DMA B')
      ),
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        disabled: !smp.active,
        onClick: async () => {
          const existing = s.rack.modules.find((m) => m.kind === 5);
          if (existing) {
            existing.params[0] = 6 + slot;
            this.bridge.send({ type: 'rack_set_param', slot: existing.slot, paramIdx: 0, value: 6 + slot });
            s.selectModule(existing.slot);
          } else {
            const snap = await this.bridge.request({ type: 'rack_add_module', slot: 255, kind: 5 });
            if (snap) {
              const { unpackRackSnapshot } = await import('../core/specs.js');
              s.rack = unpackRackSnapshot(snap, s.rack.positions);
              const added = s.rack.modules.find((m) => m.slot === snap.addedSlot);
              if (added) {
                added.params[0] = 6 + slot;
                this.bridge.send({ type: 'rack_set_param', slot: added.slot, paramIdx: 0, value: 6 + slot });
              }
            }
          }
          s.markDirty(`Route SMP-0${slot + 1} → Modular`);
          s.setView('modular');
          s.toast(`Loaded "${smp.name}" into Modular DMA module`, 'success');
        },
      }, '→ Use in Modular Patchbay'),
      el('button', { type: 'button', class: 'btn btn-sm btn-solid', disabled: !smp.active, onClick: () => this.actions.openExport('sample') }, 'Export Sample .WAV ↗')
    );
    this.bodyEl.append(sec);
  }

  renderMasterDock() {
    const s = this.store;
    if (!s.song) return;
    this.masterDockEl.innerHTML = '';
    const applyMaster = (commit = false) => {
      s.syncMasterToEngine();
      if (commit) s.markDirty('Adjust Master Bus', { coalesceKey: 'master_bus' });
    };

    this.masterDockEl.append(
      el(
        'div',
        { class: 'insp-section-title' },
        el('span', {}, 'Master Bus'),
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onClick: () => s.setView('mixer') }, 'Mixer ↗')
      ),
      el(
        'div',
        { class: 'knob-grid-4' },
        createKnob({
          label: 'Master', value: s.masterGain, min: 0, max: 1.35, step: 0.01, def: 0.9, size: 'sm', store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => { s.masterGain = v; applyMaster(false); },
          onCommit: (v) => { s.masterGain = v; applyMaster(true); },
        }).el,
        createKnob({
          label: 'Echo', value: s.song.echoMix, min: 0, max: 0.65, step: 0.01, def: 0.16, size: 'sm', store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => { s.song.echoMix = v; applyMaster(false); },
          onCommit: (v) => { s.song.echoMix = v; applyMaster(true); },
        }).el,
        createKnob({
          label: 'DAC', value: s.song.gbaBits, min: 4, max: 16, step: 0.5, def: 12, size: 'sm', store: s,
          fmt: (v) => `${v.toFixed(0)}b`,
          onChange: (v) => { s.song.gbaBits = v; applyMaster(false); },
          onCommit: (v) => { s.song.gbaBits = v; applyMaster(true); },
        }).el,
        createKnob({
          label: 'Swing', value: s.song.swing, min: 0, max: 0.45, step: 0.01, def: 0, size: 'sm', store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => { s.song.swing = v; s.syncTransportToEngine(false); },
          onCommit: (v) => { s.song.swing = v; s.syncTransportToEngine(false); s.markDirty('Set Swing', { coalesceKey: 'swing' }); },
        }).el
      )
    );
  }
}
