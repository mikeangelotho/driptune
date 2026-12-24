// Dedicated 8-Bit GBA Direct Sound DMA Sampler Studio:
// - Directly draggable Trim Start/End & Loop Start/End handles ON the waveform (clamped non-crossing!)
// - Drag-and-drop WAV/MP3/OGG import + Live Mic Recorder w/ input VU meter & 2.0s countdown bar
// - Non-destructive GBA Bit/Rate presets + clearly separated destructive Process tools
// - Lossless IndexedDB persistence & Undo coverage

import { midiToName, SAMPLE_GEN_PRESETS, SAMPLE_HW_PRESETS } from '../core/specs.js';
import { attachInfoHover, createFader, createKnob, createToggleSwitch, el } from '../ui/controls.js';

export class SamplerStudioView {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.waveBins = new Float32Array(280);
    this.dragHandle = null; // 'trimStart' | 'trimEnd' | 'loopStart' | 'loopEnd'
    this.recording = false;
    this.recProgress = 0;
    this.recLevel = 0;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView !== 'sampler') return;
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.render();
    };
    this.store.on('samples', refresh);
    this.store.on('selection', refresh);
    this.store.on('view', refresh);
    this.store.on('theme', refresh);
    this.store.on('all', refresh);
  }

  async importAudioBlob(file) {
    const s = this.store;
    try {
      await this.bridge.ensureAudio();
      const buf = await file.arrayBuffer();
      const decoded = await this.bridge.ctx.decodeAudioData(buf);
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : null;
      const mono = new Float32Array(ch0.length);
      for (let i = 0; i < ch0.length; i++) mono[i] = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];

      const slot = s.findFreeSampleSlot();
      const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 22) || `Import ${slot + 1}`;
      await this.bridge.request({ type: 'sample_load_pcm', slot, pcm: mono, sampleRate: decoded.sampleRate });
      s.refreshSampleSlotFromLocal(slot, cleanName);
      s.activeSampleSlot = slot;
      this.bridge.send({ type: 'sample_set_active', slot });
      s.markDirty(`Import Sample: ${cleanName}`);
      s.emit('samples');
      s.emit('song');
      this.bridge.fireLive({ type: 'sample_trigger', slot, note: 60 });
      s.toast(`Imported "${cleanName}" into SMP-0${slot + 1}`, 'success');
    } catch (err) {
      s.toast(`Audio import failed: ${err.message}`, 'danger');
    }
  }

  async recordMic() {
    const s = this.store;
    if (this.recording) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      s.toast('Microphone access unavailable in this browser context', 'danger');
      return;
    }
    try {
      await this.bridge.ensureAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = this.bridge.ctx;
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      const chunks = [];
      let totalSamps = 0;
      const maxSamps = Math.floor(ctx.sampleRate * 2.0);
      this.recording = true;
      this.recProgress = 0;
      this.recLevel = 0;
      this.render();

      proc.onaudioprocess = (ev) => {
        if (!this.recording) return;
        const input = ev.inputBuffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]));
        this.recLevel = peak;
        chunks.push(new Float32Array(input));
        totalSamps += input.length;
        this.recProgress = Math.min(1, totalSamps / maxSamps);
        if (this.recFillEl) this.recFillEl.style.width = `${Math.round(this.recLevel * 100)}%`;
        if (this.recTimeEl) this.recTimeEl.textContent = `${(this.recProgress * 2.0).toFixed(1)}s / 2.0s`;
        if (totalSamps >= maxSamps) finish();
      };

      const finish = async () => {
        if (!this.recording) return;
        this.recording = false;
        proc.disconnect();
        silentGain.disconnect();
        src.disconnect();
        stream.getTracks().forEach((t) => t.stop());

        const merged = new Float32Array(Math.min(totalSamps, maxSamps));
        let off = 0;
        for (const c of chunks) {
          const take = Math.min(c.length, merged.length - off);
          merged.set(c.subarray(0, take), off);
          off += take;
        }
        const slot = s.findFreeSampleSlot();
        await this.bridge.request({ type: 'sample_load_pcm', slot, pcm: merged, sampleRate: ctx.sampleRate });
        await this.bridge.request({ type: 'sample_process', slot, op: 0 }); // Normalize
        s.refreshSampleSlotFromLocal(slot, `Mic Take ${slot + 1}`);
        s.activeSampleSlot = slot;
        this.bridge.send({ type: 'sample_set_active', slot });
        s.markDirty(`Record Mic → SMP-0${slot + 1}`);
        s.emit('samples');
        s.emit('song');
        this.bridge.fireLive({ type: 'sample_trigger', slot, note: 60 });
        s.toast(`Recorded 8-bit sample into SMP-0${slot + 1}`, 'success');
      };

      this._stopMicNow = finish;
      src.connect(proc);
      proc.connect(silentGain);
      silentGain.connect(ctx.destination);
    } catch (err) {
      this.recording = false;
      s.toast(`Mic record canceled: ${err.message}`, 'danger');
      this.render();
    }
  }

  render() {
    const s = this.store;
    const slot = s.activeSampleSlot;
    const smp = s.samples[slot];
    if (!smp) return;

    this.waveBins = this.bridge.readSamplePreview(slot, 280);
    this.mount.innerHTML = '';

    const setSmpParam = (pid, val, key, commit = false) => {
      smp[key] = val;
      this.bridge.send({ type: 'sample_set_param', slot, paramId: pid, value: typeof val === 'boolean' ? (val ? 1 : 0) : val });
      this.drawWaveform(-1);
      if (commit) {
        s.markDirty(`Edit SMP-0${slot + 1} ${key}`, { coalesceKey: `smp_${slot}_${key}` });
        s.emit('samples');
      }
    };

    // 1. Slot Picker Strip (SMP-01..08)
    const slotStrip = el(
      'div',
      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
      el(
        'div',
        { class: 'seg-group smp-pads-grid' },
        s.samples.map((x, idx) =>
          el('button', {
            type: 'button',
            class: `seg-btn${idx === slot ? ' active' : ''}`,
            style: { opacity: x.active || idx === slot ? 1 : 0.45 },
            onClick: () => s.selectSample(idx),
          }, `S0${idx + 1}`)
        )
      ),
      el(
        'div',
        { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
        el('button', { type: 'button', class: 'btn btn-sm btn-solid', onClick: () => this.actions.importSampleFile() }, '+ Import Audio'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${this.recording ? ' btn-danger-solid' : ''}`,
          onClick: () => (this.recording ? this._stopMicNow?.() : this.recordMic()),
        }, this.recording ? '■ Stop Rec' : '● Record Mic'),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => s.bounceSfxToSample() }, 'Bounce SFX'),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => s.bounceRackToSample() }, 'Bounce Modular')
      )
    );

    // Optional live Mic Recording VU bar
    let recBar = null;
    if (this.recording) {
      this.recFillEl = el('div', { class: 'vu-fill-h is-clip', style: { width: '0%' } });
      this.recTimeEl = el('span', { class: 'mono', style: { fontSize: '11px' } }, '0.0s / 2.0s');
      recBar = el(
        'div',
        { class: 'mic-meter-wrap' },
        el('span', { class: 'led-dot red' }),
        el('span', { style: { fontWeight: 600 } }, 'Recording 8-Bit Mic Input'),
        el('div', { class: 'vu-track-h', style: { flex: 1, height: '8px' } }, this.recFillEl),
        this.recTimeEl
      );
    }

    // 2. GBA Procedural Kit Generator Strip (asks gently before overwriting occupied slot, or targets free slot!)
    const genStrip = el(
      'div',
      { class: 'sfx-seed-strip' },
      el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', marginRight: '4px' } }, 'GENERATE HIT'),
      SAMPLE_GEN_PRESETS.map((g) =>
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          onClick: async () => {
            const target = smp.active ? s.findFreeSampleSlot() : slot;
            await this.bridge.request({ type: 'sample_generate', slot: target, kind: g.kind });
            s.refreshSampleSlotFromLocal(target, g.name);
            s.activeSampleSlot = target;
            this.bridge.send({ type: 'sample_set_active', slot: target });
            s.markDirty(`Generate ${g.name} → SMP-0${target + 1}`);
            s.emit('samples');
            s.emit('song');
            this.bridge.fireLive({ type: 'sample_trigger', slot: target, note: 60 });
          },
        }, `+ ${g.label}`)
      )
    );

    // 3. Direct-Manipulation Waveform Card (Draggable Trim & Loop Flags + File Drop!)
    this.waveCanvas = el('canvas', { class: 'smp-wave-canvas', width: 840, height: 152, style: { touchAction: 'none' } });
    this.dropHint = el('div', { class: 'smp-drop-hint', hidden: true }, 'Drop .WAV / .MP3 / .OGG to load as 8-Bit GBA DMA Sample');
    const waveBox = el('div', { class: 'smp-wave-box', style: { touchAction: 'none' } }, this.waveCanvas, this.dropHint);
    attachInfoHover(waveBox, s, 'Direct Waveform Editor — Drag ivory Trim Start/End handles or crimson Loop handles directly · Drop any audio file here');

    this.bindWaveformInteractions(waveBox, smp, setSmpParam);

    const processOp = async (op, label) => {
      await this.bridge.request({ type: 'sample_process', slot, op });
      s.refreshSampleSlotFromLocal(slot);
      s.markDirty(`${label} SMP-0${slot + 1}`);
      s.emit('samples');
      s.emit('song');
    };

    const waveCard = el(
      'div',
      { class: 'sfx-hero' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          el('span', { class: 'badge-hw' }, `SMP-0${slot + 1}`),
          el('strong', { style: { fontSize: '13px' } }, smp.name)
        ),
        el('span', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)' } },
          smp.active ? `${smp.durationMs} ms · ${smp.len.toLocaleString()} smps · ${smp.gbaBits.toFixed(0)}b / ${(smp.gbaRate / 1000).toFixed(1)} kHz` : 'Empty Slot — Import, Record, Bounce, or Generate'
        )
      ),
      waveBox,
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' } },
        el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          el('button', {
            type: 'button',
            class: 'btn btn-solid',
            disabled: !smp.active,
            onClick: () => this.bridge.fireLive({ type: 'sample_trigger', slot, note: smp.rootNote || 60 }),
          }, `▶ Audition (${midiToName(smp.rootNote || 60)})`),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: !smp.active, onClick: () => processOp(0, 'Normalize') }, 'Normalize'),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: !smp.active, onClick: () => processOp(2, 'Crop to Trim') }, 'Crop to Trim'),
          el('button', { type: 'button', class: 'btn btn-sm', disabled: !smp.active, onClick: () => processOp(1, 'Bake Reverse') }, 'Bake Reverse'),
          el('button', { type: 'button', class: 'btn btn-sm btn-danger', disabled: !smp.active, onClick: () => processOp(3, 'Clear') }, 'Clear')
        ),
        el('button', { type: 'button', class: 'btn btn-sm', disabled: !smp.active, onClick: () => this.actions.openExport('sample') }, 'Export .WAV ↗')
      )
    );

    // 4. Playback & GBA Hardware Parameter Panels
    const trimLoopPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'Playback, Trim & Loop Markers')),
      el('div', { class: 'fader-grid-2', style: { padding: '2px 0' } },
        createToggleSwitch({
          label: 'Loop Hold',
          checked: !!smp.loopEnabled,
          onLabel: 'LOOP',
          offLabel: '1-SH',
          store: s,
          info: 'Toggle continuous loop sustain between LP S and LP E markers',
          onChange: (on) => { setSmpParam(2, on, 'loopEnabled', true); this.render(); },
        }).el,
        createToggleSwitch({
          label: 'Reverse',
          checked: !!smp.reverse,
          onLabel: 'REV',
          offLabel: 'FWD',
          store: s,
          info: 'Non-destructive reverse playback direction',
          onChange: (on) => setSmpParam(9, on, 'reverse', true),
        }).el
      ),
      el('div', { class: 'fader-grid-2' },
        createFader({
          label: 'Trim Start', value: smp.trimStart, min: 0, max: 0.96, step: 0.005, def: 0, store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setSmpParam(0, Math.min(v, smp.trimEnd - 0.03), 'trimStart', false),
          onCommit: (v) => setSmpParam(0, Math.min(v, smp.trimEnd - 0.03), 'trimStart', true),
        }).el,
        createFader({
          label: 'Trim End', value: smp.trimEnd, min: 0.04, max: 1, step: 0.005, def: 1, store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setSmpParam(1, Math.max(v, smp.trimStart + 0.03), 'trimEnd', false),
          onCommit: (v) => setSmpParam(1, Math.max(v, smp.trimStart + 0.03), 'trimEnd', true),
        }).el,
        createFader({
          label: 'Loop Start', value: smp.loopStart, min: 0, max: 0.96, step: 0.005, def: 0, disabled: !smp.loopEnabled, store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setSmpParam(3, Math.min(v, smp.loopEnd - 0.02), 'loopStart', false),
          onCommit: (v) => setSmpParam(3, Math.min(v, smp.loopEnd - 0.02), 'loopStart', true),
        }).el,
        createFader({
          label: 'Loop End', value: smp.loopEnd, min: 0.04, max: 1, step: 0.005, def: 1, disabled: !smp.loopEnabled, store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setSmpParam(4, Math.max(v, smp.loopStart + 0.02), 'loopEnd', false),
          onCommit: (v) => setSmpParam(4, Math.max(v, smp.loopStart + 0.02), 'loopEnd', true),
        }).el
      )
    );

    const hwPanel = el(
      'div',
      { class: 'panel-block' },
      el('div', { class: 'panel-block-title' }, el('span', {}, 'Hardware Sampler Engine & Quantization')),
      el(
        'div',
        { class: 'sfx-seed-strip' },
        SAMPLE_HW_PRESETS.map((pr) =>
          el('button', {
            type: 'button',
            class: 'btn btn-sm',
            onClick: () => {
              setSmpParam(6, pr.bits, 'gbaBits', false);
              setSmpParam(7, pr.rate, 'gbaRate', true);
              this.render();
            },
          }, pr.label)
        )
      ),
      el('div', { class: 'knob-grid-4', style: { padding: '4px 0' } },
        createKnob({
          label: 'Gain', value: smp.gain, min: 0.1, max: 2.0, step: 0.02, def: 1.0, size: 'md', store: s,
          fmt: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => setSmpParam(8, v, 'gain', false),
          onCommit: (v) => setSmpParam(8, v, 'gain', true),
        }).el,
        createKnob({
          label: 'Bit Depth', value: smp.gbaBits, min: 3, max: 16, step: 0.5, def: 8, size: 'md', store: s,
          fmt: (v) => `${v.toFixed(1)}b`,
          onChange: (v) => setSmpParam(6, v, 'gbaBits', false),
          onCommit: (v) => setSmpParam(6, v, 'gbaBits', true),
        }).el,
        createKnob({
          label: 'Mix Rate', value: smp.gbaRate, min: 4000, max: 44100, step: 250, def: 16384, log: true, size: 'md', store: s,
          fmt: (v) => `${(v / 1000).toFixed(1)}k`,
          onChange: (v) => setSmpParam(7, v, 'gbaRate', false),
          onCommit: (v) => setSmpParam(7, v, 'gbaRate', true),
        }).el,
        createKnob({
          label: 'Root Note', value: smp.rootNote, min: 24, max: 96, step: 1, def: 60, size: 'md', store: s,
          fmt: (v) => midiToName(v),
          onChange: (v) => setSmpParam(5, Math.round(v), 'rootNote', false),
          onCommit: (v) => setSmpParam(5, Math.round(v), 'rootNote', true),
        }).el
      ),
      el('p', { style: { fontSize: '11px', color: 'var(--ink-secondary)' } },
        'All 8 sample slots persist losslessly in IndexedDB autosave and are immediately playable in Compose (CH5 / CH6) and Modular (DMA module). Export writes standard RIFF smpl loop points and root unity note.'
      )
    );

    this.mount.appendChild(
      el('div', { class: 'sampler-stage' }, slotStrip, recBar, genStrip, waveCard, el('div', { class: 'sfx-params-grid' }, trimLoopPanel, hwPanel))
    );
    this.drawWaveform(-1);
  }

  bindWaveformInteractions(waveBox, smp, setSmpParam) {
    // Drag-and-drop audio files directly onto waveform
    waveBox.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        this.dropHint.hidden = false;
      }
    });
    waveBox.addEventListener('dragleave', () => { this.dropHint.hidden = true; });
    waveBox.addEventListener('drop', (e) => {
      this.dropHint.hidden = true;
      const file = e.dataTransfer.files?.[0];
      if (file) {
        e.preventDefault();
        this.importAudioBlob(file);
      }
    });

    // Direct handle dragging ON the waveform (no hidden Shift+Click!)
    waveBox.addEventListener('pointerdown', (e) => {
      if (!smp.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      const r = waveBox.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      const yFrac = (e.clientY - r.top) / Math.max(1, r.height);

      // Candidate handles (Loop handles sit along lower half when enabled; Trim handles along upper/full)
      const cands = [
        { id: 'trimStart', pos: smp.trimStart ?? 0, prio: 0 },
        { id: 'trimEnd',   pos: smp.trimEnd ?? 1,   prio: 0 },
      ];
      if (smp.loopEnabled) {
        cands.push(
          { id: 'loopStart', pos: smp.loopStart ?? 0, prio: yFrac > 0.55 ? -0.04 : 0.02 },
          { id: 'loopEnd',   pos: smp.loopEnd ?? 1,   prio: yFrac > 0.55 ? -0.04 : 0.02 }
        );
      }
      cands.sort((a, b) => (Math.abs(a.pos - frac) + a.prio) - (Math.abs(b.pos - frac) + b.prio));
      const hitTol = e.pointerType === 'touch' ? 0.11 : 0.07;
      if (Math.abs(cands[0].pos - frac) < hitTol) {
        this.dragHandle = cands[0].id;
        try { waveBox.setPointerCapture(e.pointerId); } catch {}
      } else {
        this.bridge.fireLive({ type: 'sample_trigger', slot: this.store.activeSampleSlot, note: smp.rootNote || 60 });
      }
    });

    waveBox.addEventListener('pointermove', (e) => {
      if (!this.dragHandle) return;
      const r = waveBox.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      if (this.dragHandle === 'trimStart') setSmpParam(0, Math.min(f, (smp.trimEnd ?? 1) - 0.03), 'trimStart', false);
      else if (this.dragHandle === 'trimEnd') setSmpParam(1, Math.max(f, (smp.trimStart ?? 0) + 0.03), 'trimEnd', false);
      else if (this.dragHandle === 'loopStart') setSmpParam(3, Math.min(f, (smp.loopEnd ?? 1) - 0.02), 'loopStart', false);
      else if (this.dragHandle === 'loopEnd') setSmpParam(4, Math.max(f, (smp.loopStart ?? 0) + 0.02), 'loopEnd', false);
    });

    const endDrag = () => {
      if (!this.dragHandle) return;
      const h = this.dragHandle;
      this.dragHandle = null;
      this.store.markDirty(`Adjust Sample ${h}`);
      this.render();
    };
    waveBox.addEventListener('pointerup', endDrag);
    waveBox.addEventListener('pointercancel', endDrag);
  }

  drawWaveform(playheadProg = -1) {
    if (!this.waveCanvas) return;
    const smp = this.store.samples[this.store.activeSampleSlot];
    const ctx = this.waveCanvas.getContext('2d');
    const w = this.waveCanvas.width;
    const h = this.waveCanvas.height;
    const cs = getComputedStyle(document.documentElement);
    const canvasBg = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
    const canvasInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
    const canvasGrid = cs.getPropertyValue('--canvas-grid').trim() || 'rgba(255, 255, 255, 0.055)';
    const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
    const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
    const bloodDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';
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

    if (!smp || !smp.active) return;

    const ts = smp.trimStart ?? 0;
    const te = smp.trimEnd ?? 1;
    const ls = smp.loopStart ?? 0;
    const le = smp.loopEnd ?? 1;

    // Loop region subtle arterial crimson wash
    if (smp.loopEnabled) {
      ctx.fillStyle = 'rgba(212, 21, 43, 0.22)';
      ctx.fillRect(ls * w, 0, Math.max(2, (le - ls) * w), h);
    }

    // Waveform bars (rich arterial crimson on dark CRT glass; trimmed-out zones cleanly dimmed)
    const n = this.waveBins.length;
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      const f = i / n;
      const inTrim = f >= ts && f <= te;
      const amp = Math.abs(this.waveBins[i]) * (h * 0.43);
      ctx.fillStyle = inTrim ? (i % 4 === 0 ? accHi : acc) : bloodDark;
      ctx.globalAlpha = inTrim ? 0.92 : 0.28;
      ctx.fillRect(i * bw, h / 2 - amp, Math.max(1.5, bw - 0.8), Math.max(1.5, amp * 2));
    }
    ctx.globalAlpha = 1;

    // Draw Draggable Trim Flags (Warm-ivory top flags, Arterial Crimson bottom loop flags)
    const drawFlag = (x, label, color, textCol, bottom = false) => {
      const cx = Math.max(1, Math.min(w - 1, x));
      ctx.fillStyle = color;
      ctx.fillRect(cx - 1, 0, 2, h);
      const fw = 30, fh = 15;
      const fx = cx + fw > w ? cx - fw : cx;
      const fy = bottom ? h - fh : 0;
      ctx.fillRect(fx, fy, fw, fh);
      ctx.fillStyle = textCol;
      ctx.font = `700 9px ${cs.getPropertyValue('--font-mono')}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, fx + fw / 2, fy + fh / 2 + 0.5);
    };

    drawFlag(ts * w, 'IN', canvasInk, '#0b090a', false);
    drawFlag(te * w, 'OUT', canvasInk, '#0b090a', false);
    if (smp.loopEnabled) {
      drawFlag(ls * w, 'LP S', acc, '#fff4f5', true);
      drawFlag(le * w, 'LP E', acc, '#fff4f5', true);
    }

    if (playheadProg >= 0 && playheadProg <= 1) {
      ctx.fillStyle = amber;
      ctx.fillRect(playheadProg * w - 1, 0, 2, h);
    }
  }

  tickTelemetry() {
    if (this.store.activeView !== 'sampler') return;
    const prog = this.store.telemetry.telem[13] ?? -1;
    if (prog >= 0 || this._wasPlaying) {
      this._wasPlaying = prog >= 0;
      this.drawWaveform(prog);
    }
  }
}
