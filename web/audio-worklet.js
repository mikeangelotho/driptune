// Real-time Web Audio AudioWorkletProcessor running the compiled WebAssembly DSP engine (`engine.wasm`).
// Streams 128-frame stereo audio + oscilloscope + 24-float extended telemetry + 36-float stereo levels.

class StudioSynthWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.e = null;
    this.handle = 0n;
    this.ready = false;

    this.audioPtr = 0;
    this.audioFloats = 256;
    this.scopePtr = 0;
    this.telemPtr = 0;
    this.levelsPtr = 0;
    this.modsPtr = 0;
    this.cablesPtr = 0;
    this.patPtr = 0;
    this.metaPtr = 0;
    this.sfxPtr = 0;
    this.wavePtr = 0;
    this.tablesPtr = 0;
    this.smpMetaPtr = 0;
    this.gbaSynthPtr = 0;
    this.frameCounter = 0;

    this.port.onmessage = (ev) => this.handleMessage(ev.data);
  }

  alloc(bytes) {
    const ptr = this.e.blood_alloc(bytes, 16) >>> 0;
    if (!ptr) throw new Error(`WASM alloc(${bytes}) failed`);
    return ptr;
  }

  async initWasm(wasmBytes) {
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    this.e = instance.exports;
    if (typeof this.e.__wasm_call_ctors === 'function') {
      this.e.__wasm_call_ctors();
    }
    this.handle = this.e.synth_create(Math.round(sampleRate));
    this.audioPtr = this.alloc(this.audioFloats * 4);
    this.scopePtr = this.alloc(256 * 4);
    this.telemPtr = this.alloc(24 * 4);
    this.levelsPtr = this.alloc(36 * 4);
    this.modsPtr = this.alloc(24 * 10 * 4);
    this.cablesPtr = this.alloc(64 * 6 * 4);
    this.patPtr = this.alloc(6 * 32 * 7);
    this.metaPtr = this.alloc(106 * 4);
    this.sfxPtr = this.alloc(20 * 4);
    this.wavePtr = this.alloc(32);
    this.tablesPtr = this.alloc(256);
    this.smpMetaPtr = this.alloc(104 * 4);
    this.gbaSynthPtr = this.alloc(38 * 4);
    this.ready = true;
    this.port.postMessage({ type: 'ready', sampleRate });
  }

  readRackSnapshot() {
    const e = this.e;
    e.synth_read_rack_state(this.handle, this.modsPtr, 240, this.cablesPtr, 384);
    const mods = Array.from(new Float32Array(e.memory.buffer, this.modsPtr, 240));
    const cables = Array.from(new Float32Array(e.memory.buffer, this.cablesPtr, 384));
    const waves = {};
    for (let i = 0; i < 24; i++) {
      if (mods[i * 10] > 0.5 && Math.round(mods[i * 10 + 1]) === 3) {
        e.synth_read_wave_ram(this.handle, i, this.wavePtr, 32);
        waves[i] = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
      }
    }
    return { mods, cables, waves };
  }

  readSongSnapshot() {
    const e = this.e;
    e.synth_read_song_meta(this.handle, this.metaPtr, 106);
    const meta = Array.from(new Float32Array(e.memory.buffer, this.metaPtr, 106));
    const patterns = [];
    for (let p = 0; p < 8; p++) {
      e.synth_read_pattern(this.handle, p, this.patPtr, 1344);
      patterns.push(Array.from(new Uint8Array(e.memory.buffer, this.patPtr, 1344)));
    }
    e.synth_read_tables(this.handle, this.tablesPtr, 256);
    const tables = Array.from(new Uint8Array(e.memory.buffer, this.tablesPtr, 256));
    e.synth_read_ch3_wave_ram(this.handle, this.wavePtr, 32);
    const ch3Wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
    return { meta, patterns, tables, ch3Wave };
  }

  readSfxSnapshot() {
    const e = this.e;
    e.synth_sfx_read_params(this.handle, this.sfxPtr, 20);
    return Array.from(new Float32Array(e.memory.buffer, this.sfxPtr, 20));
  }

  readSamplesMeta() {
    const e = this.e;
    e.synth_sample_read_meta(this.handle, this.smpMetaPtr, 104);
    return Array.from(new Float32Array(e.memory.buffer, this.smpMetaPtr, 104));
  }

  readGbaSynthSnapshot() {
    const e = this.e;
    e.synth_gba_read_params(this.handle, this.gbaSynthPtr, 38);
    const params = Array.from(new Float32Array(e.memory.buffer, this.gbaSynthPtr, 38));
    e.synth_gba_read_wave_ram(this.handle, this.wavePtr, 32);
    const wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
    return { params, wave };
  }

  applyFullSong(song) {
    const e = this.e;
    const h = this.handle;
    for (let p = 0; p < 8; p++) {
      const grid = song.patterns?.[p];
      if (!grid) continue;
      for (let t = 0; t < 6; t++) {
        const row = grid[t];
        if (!row) continue;
        for (let s = 0; s < 32; s++) {
          const c = row[s];
          if (!c) continue;
          e.synth_seq_set_step(h, p, t, s, c.active ? 1 : 0, c.note || 60, c.vel || 100, c.gate || 1, c.accent ? 1 : 0);
          e.synth_seq_set_step_fx(h, p, t, s, c.fxCmd || 0, c.fxVal || 0);
        }
      }
    }
    for (let t = 0; t < 6; t++) {
      const tr = song.tracks?.[t];
      if (!tr) continue;
      e.synth_seq_set_track_param(h, t, 0, tr.volume ?? 0.78);
      e.synth_seq_set_track_param(h, t, 1, tr.pan ?? 0);
      e.synth_seq_set_track_param(h, t, 2, tr.mute ? 1 : 0);
      e.synth_seq_set_track_param(h, t, 3, tr.solo ? 1 : 0);
      e.synth_seq_set_track_param(h, t, 4, tr.rackLink ? 1 : 0);
      e.synth_seq_set_track_param(h, t, 5, tr.p0 ?? 0);
      e.synth_seq_set_track_param(h, t, 6, tr.p1 ?? 0);
      e.synth_seq_set_track_param(h, t, 7, tr.p2 ?? 0);
      e.synth_seq_set_track_param(h, t, 8, tr.p3 ?? 200);
      e.synth_seq_set_track_param(h, t, 9, tr.p4 ?? 0.45);
      e.synth_seq_set_track_param(h, t, 10, tr.defaultTable ?? -1);
    }
    if (Array.isArray(song.ch3Wave) && song.ch3Wave.length === 32) {
      for (let i = 0; i < 32; i++) e.synth_seq_set_ch3_wave_ram(h, i, song.ch3Wave[i] & 15);
    }
    const slen = Math.max(1, Math.min(32, song.songLen || 4));
    for (let b = 0; b < 32; b++) {
      e.synth_seq_set_song_slot(h, b, song.songOrder?.[b] || 0, slen);
    }
    if (Array.isArray(song.tables)) {
      for (let ti = 0; ti < 4; ti++) {
        const tbl = song.tables[ti];
        if (!tbl) continue;
        for (let ri = 0; ri < 16; ri++) {
          const r = tbl[ri];
          if (!r) continue;
          e.synth_seq_set_table_row(h, ti, ri, r.vol ?? 255, r.transpose ?? 0, r.shape ?? 255, r.hop ?? 255);
        }
      }
    }
  }

  applyFullRack(rack) {
    const e = this.e;
    const h = this.handle;
    e.synth_rack_clear(h);
    for (const m of rack.modules || []) {
      e.synth_rack_add_module(h, m.slot, m.kind);
      for (let p = 0; p < (m.params?.length || 0); p++) {
        e.synth_rack_set_param(h, m.slot, p, m.params[p]);
      }
      if (m.kind === 3 && Array.isArray(m.wave)) {
        for (let i = 0; i < 32; i++) {
          e.synth_rack_set_wave_ram(h, m.slot, i, (m.wave[i] ?? 8) & 15);
        }
      }
    }
    for (const c of rack.cables || []) {
      e.synth_rack_connect(h, c.srcMod, c.srcPort, c.dstMod, c.dstPort, c.amount ?? 1.0);
    }
  }

  handleMessage(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'init') {
      this.initWasm(msg.wasmBytes).catch((err) => {
        this.port.postMessage({ type: 'error', message: String(err) });
      });
      return;
    }
    if (!this.ready) return;
    const e = this.e;
    const h = this.handle;

    switch (msg.type) {
      case 'set_key_target':
        e.synth_set_key_target(h, msg.target >>> 0);
        break;
      case 'note_on':
        e.synth_note_on(h, msg.note, msg.velocity ?? 0.9);
        break;
      case 'note_off':
        e.synth_note_off(h, msg.note);
        break;
      case 'panic':
        e.synth_panic(h);
        break;
      case 'set_master':
        e.synth_set_master(h, msg.gain, msg.echoMix, msg.gbaBits, msg.gbaRate);
        break;
      case 'set_workspace_mode':
        e.synth_set_workspace_mode(h, msg.rackAudible ? 1 : 0, msg.seqAudible ? 1 : 0);
        break;
      case 'sync_full_song':
        this.applyFullSong(msg.song);
        if (msg.reqId) this.port.postMessage({ type: 'ok', reqId: msg.reqId });
        break;
      case 'sync_full_rack':
        this.applyFullRack(msg.rack);
        if (msg.reqId) this.port.postMessage({ type: 'ok', reqId: msg.reqId });
        break;
      case 'sync_full_sfx':
        if (Array.isArray(msg.params)) {
          for (let i = 0; i < Math.min(20, msg.params.length); i++) {
            e.synth_sfx_set_param(h, i, msg.params[i]);
          }
        }
        break;
      case 'rack_clear':
        e.synth_rack_clear(h);
        break;
      case 'rack_add_module': {
        const slot = e.synth_rack_add_module(h, msg.slot ?? 255, msg.kind);
        if (msg.reqId) {
          this.port.postMessage({ type: 'rack_snapshot', reqId: msg.reqId, addedSlot: slot, ...this.readRackSnapshot() });
        }
        break;
      }
      case 'rack_remove_module':
        e.synth_rack_remove_module(h, msg.slot);
        break;
      case 'rack_set_param':
        e.synth_rack_set_param(h, msg.slot, msg.paramIdx, msg.value);
        if (msg.readWave) {
          e.synth_read_wave_ram(h, msg.slot, this.wavePtr, 32);
          const wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
          this.port.postMessage({ type: 'wave_ram', slot: msg.slot, wave });
        }
        break;
      case 'rack_set_wave_ram':
        e.synth_rack_set_wave_ram(h, msg.slot, msg.stepIdx, msg.val4);
        break;
      case 'rack_wave_op': {
        e.synth_rack_wave_op(h, msg.slot, msg.op, (msg.seed ?? 1) >>> 0);
        e.synth_read_wave_ram(h, msg.slot, this.wavePtr, 32);
        const wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
        this.port.postMessage({ type: 'wave_ram', slot: msg.slot, wave });
        break;
      }
      case 'rack_connect':
        e.synth_rack_connect(h, msg.srcMod, msg.srcPort, msg.dstMod, msg.dstPort, msg.amount ?? 1.0);
        break;
      case 'rack_disconnect_pair':
        e.synth_rack_disconnect_pair(h, msg.srcMod, msg.srcPort, msg.dstMod, msg.dstPort);
        break;
      case 'load_factory_patch':
        e.synth_load_factory_patch(h, msg.presetId);
        this.port.postMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'load_init_patch':
        e.synth_load_init_patch(h);
        this.port.postMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'seq_set_transport':
        e.synth_seq_set_transport_ex(
          h,
          msg.playing ? 1 : 0,
          msg.resetOnPlay ? 1 : 0,
          msg.songMode ? 1 : 0,
          msg.loopEnabled ? 1 : 0,
          msg.activePattern ?? 0,
          msg.stepCount ?? 16,
          msg.bpm ?? 136,
          msg.swing ?? 0,
          msg.loopStartBar ?? 0,
          msg.loopEndBar ?? 32
        );
        break;
      case 'seq_seek':
        e.synth_seq_seek(h, msg.bar ?? 0, msg.step ?? 0);
        break;
      case 'seq_preview_step':
        e.synth_seq_preview_step(h, msg.pat ?? 0, msg.trk ?? 0, msg.stp ?? 0, msg.durMs ?? 170);
        break;
      case 'seq_preview_note':
        e.synth_seq_preview_note(h, msg.trk ?? 0, msg.note ?? 60, msg.vel ?? 0.85, msg.durMs ?? 170);
        break;
      case 'seq_set_ch3_wave_ram':
        e.synth_seq_set_ch3_wave_ram(h, msg.stepIdx, msg.val4);
        break;
      case 'seq_ch3_wave_op': {
        e.synth_seq_ch3_wave_op(h, msg.op, (msg.seed ?? 1) >>> 0);
        e.synth_read_ch3_wave_ram(h, this.wavePtr, 32);
        const wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
        this.port.postMessage({ type: 'ch3_wave_ram', wave });
        break;
      }
      case 'seq_set_step':
        e.synth_seq_set_step(
          h, msg.pat, msg.trk, msg.stp,
          msg.active ? 1 : 0, msg.note, msg.vel, msg.gateSteps, msg.accent ? 1 : 0
        );
        break;
      case 'seq_set_step_fx':
        e.synth_seq_set_step_fx(h, msg.pat, msg.trk, msg.stp, msg.fxCmd, msg.fxVal);
        break;
      case 'seq_set_table_row':
        e.synth_seq_set_table_row(h, msg.tid, msg.row, msg.vol, msg.transpose, msg.shape, msg.hop);
        break;
      case 'seq_set_track_param':
        e.synth_seq_set_track_param(h, msg.trk, msg.param, msg.value);
        if (msg.trk === 2 && msg.param === 5) {
          e.synth_read_ch3_wave_ram(h, this.wavePtr, 32);
          const wave = Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32));
          this.port.postMessage({ type: 'ch3_wave_ram', wave });
        }
        break;
      case 'seq_set_song_slot':
        e.synth_seq_set_song_slot(h, msg.bar, msg.pat, msg.songLen);
        break;
      case 'seq_copy_pattern':
        e.synth_seq_copy_pattern(h, msg.src, msg.dst);
        this.port.postMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'seq_clear_pattern':
        e.synth_seq_clear_pattern(h, msg.pat);
        this.port.postMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'load_factory_song':
        e.synth_load_factory_song(h, msg.songId);
        this.port.postMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'seq_new_blank_song':
        e.synth_seq_new_blank_song(h, msg.bpm ?? 128);
        this.port.postMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'sfx_load_preset':
        e.synth_sfx_load_preset(h, msg.presetId);
        this.port.postMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_set_param':
        e.synth_sfx_set_param(h, msg.paramId, msg.value);
        break;
      case 'sfx_mutate':
        e.synth_sfx_mutate(h, msg.seed >>> 0);
        this.port.postMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_randomize':
        e.synth_sfx_randomize(h, msg.seed >>> 0);
        this.port.postMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_trigger':
        e.synth_sfx_trigger(h);
        break;
      case 'sfx_send_to_rack':
        e.synth_sfx_send_to_rack(h);
        this.port.postMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'sample_set_active':
        e.synth_sample_set_active(h, msg.slot >>> 0);
        break;
      case 'sample_load_pcm': {
        const arr = msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(msg.pcm || []);
        const bytes = Math.max(4, arr.length * 4);
        const ptr = this.alloc(bytes);
        new Float32Array(e.memory.buffer, ptr, arr.length).set(arr);
        e.synth_sample_load_pcm(h, msg.slot >>> 0, ptr, arr.length, msg.sampleRate || 22050);
        e.blood_free(ptr, bytes);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      }
      case 'sample_generate':
        e.synth_sample_generate(h, msg.slot >>> 0, msg.kind >>> 0);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      case 'sample_bounce_sfx':
        e.synth_sample_bounce_sfx(h, msg.slot >>> 0);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      case 'sample_bounce_rack':
        e.synth_sample_bounce_rack(h, msg.slot >>> 0, msg.midiNote ?? 60);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      case 'sample_set_param':
        e.synth_sample_set_param(h, msg.slot >>> 0, msg.paramId >>> 0, msg.value);
        break;
      case 'sample_process':
        e.synth_sample_process(h, msg.slot >>> 0, msg.op >>> 0);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      case 'sample_trigger':
        e.synth_sample_trigger(h, msg.slot >>> 0, msg.note ?? 60);
        break;
      case 'sync_full_gba_synth':
        if (Array.isArray(msg.params)) {
          // Set profile last or set custom bits/rate AFTER profile so custom overrides stick!
          for (let i = 0; i < Math.min(38, msg.params.length); i++) {
            if (i === 34 || i === 35) continue;
            e.synth_gba_set_param(h, i, msg.params[i]);
          }
          if (msg.params.length > 34) e.synth_gba_set_param(h, 34, msg.params[34]);
          if (msg.params.length > 35) e.synth_gba_set_param(h, 35, msg.params[35]);
        }
        if (Array.isArray(msg.wave) && msg.wave.length === 32) {
          for (let i = 0; i < 32; i++) e.synth_gba_set_wave_ram(h, i, msg.wave[i] & 15);
        }
        break;
      case 'gba_load_preset':
        e.synth_gba_load_preset(h, msg.presetId >>> 0);
        this.port.postMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_set_param':
        e.synth_gba_set_param(h, msg.paramId >>> 0, msg.value);
        if (msg.readBack) {
          this.port.postMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        }
        break;
      case 'gba_set_wave_ram':
        e.synth_gba_set_wave_ram(h, msg.stepIdx >>> 0, msg.val4 & 15);
        break;
      case 'gba_wave_op':
        e.synth_gba_wave_op(h, msg.op >>> 0, (msg.seed ?? 1) >>> 0);
        this.port.postMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_trigger':
        e.synth_gba_trigger(h, msg.note ?? 0);
        break;
      case 'gba_set_hold':
        e.synth_gba_set_hold(h, msg.on ? 1 : 0);
        break;
      case 'gba_mutate':
        e.synth_gba_mutate(h, (msg.seed ?? 1) >>> 0);
        this.port.postMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_randomize':
        e.synth_gba_randomize(h, (msg.seed ?? 1) >>> 0);
        this.port.postMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_bounce_sample':
        e.synth_gba_bounce_sample(h, msg.slot >>> 0);
        if (msg.reqId) {
          this.port.postMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        }
        break;
      case 'batch':
        if (Array.isArray(msg.commands)) {
          for (const sub of msg.commands) this.handleMessage(sub);
        }
        break;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const frames = outL.length;

    if (!this.ready || !this.e) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const e = this.e;
    if (frames * 2 > this.audioFloats) {
      e.blood_free(this.audioPtr, this.audioFloats * 4);
      this.audioFloats = frames * 2;
      this.audioPtr = this.alloc(this.audioFloats * 4);
    }

    e.synth_render(this.handle, this.audioPtr, frames * 2);
    const interleaved = new Float32Array(e.memory.buffer, this.audioPtr, frames * 2);
    for (let i = 0; i < frames; i++) {
      outL[i] = interleaved[i * 2];
      if (outR) outR[i] = interleaved[i * 2 + 1];
    }

    this.frameCounter++;
    if ((this.frameCounter & 3) === 0) {
      e.synth_read_scope(this.handle, this.scopePtr, 256);
      e.synth_read_telemetry(this.handle, this.telemPtr, 24);
      e.synth_read_live_levels(this.handle, this.levelsPtr, 36);
      const scope = new Float32Array(e.memory.buffer, this.scopePtr, 256).slice();
      const telem = new Float32Array(e.memory.buffer, this.telemPtr, 24).slice();
      const levels = new Float32Array(e.memory.buffer, this.levelsPtr, 36).slice();
      this.port.postMessage({ type: 'telemetry', scope, telem, levels }, [scope.buffer, telem.buffer, levels.buffer]);
    }
    return true;
  }
}

registerProcessor('studio-synth-worklet', StudioSynthWorklet);
