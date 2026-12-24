// Bridge to the compiled WebAssembly audio engine (`engine.wasm`).
// Features: memoized single-promise AudioContext guard, synchronous iOS/iPadOS gesture unlock,
// automatic Main-Thread ScriptProcessorNode WASM fallback for non-HTTPS LAN/mesh origins
// (where AudioWorklet is unavailable), held-note stack (zero stuck notes),
// batched single-message state sync, and native WASM WAV / stem export.

class MainThreadSynthDriver {
  constructor(ctx, onMessage) {
    this.ctx = ctx;
    this.onMessage = onMessage;
    this.e = null;
    this.handle = 0n;
    this.ready = false;
    this.audioPtr = 0;
    this.audioFloats = 4096;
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
    this.scriptNode = null;
    this.gainNode = null;
    this.port = {
      postMessage: (msg) => this.handleMessage(msg),
    };
  }

  alloc(bytes) {
    const ptr = this.e.blood_alloc(Math.max(4, bytes), 16) >>> 0;
    if (!ptr) throw new Error(`Compat WASM alloc(${bytes}) failed`);
    return ptr;
  }

  async initWasm(wasmBytes) {
    const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this.e = instance.exports;
    if (typeof this.e.__wasm_call_ctors === 'function') {
      this.e.__wasm_call_ctors();
    }
    const sr = Math.round(this.ctx.sampleRate || 48000);
    this.handle = this.e.synth_create(sr);
    const isCoarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches;
    const bufFrames = isCoarse ? 2048 : 1024;
    this.audioFloats = bufFrames * 2;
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

    if (typeof this.ctx.createScriptProcessor !== 'function') {
      throw new Error('Browser lacks both AudioWorklet (requires HTTPS) and ScriptProcessorNode');
    }
    const sp = this.ctx.createScriptProcessor(bufFrames, 0, 2);
    const gain = this.ctx.createGain();
    gain.gain.value = 1.0;
    sp.onaudioprocess = (ev) => this.renderBlock(ev);
    sp.connect(gain);
    gain.connect(this.ctx.destination);
    this.scriptNode = sp;
    this.gainNode = gain;
    this.ready = true;
    this.onMessage({ type: 'ready', sampleRate: sr });
  }

  renderBlock(ev) {
    const out = ev.outputBuffer;
    const outL = out.getChannelData(0);
    const outR = out.numberOfChannels > 1 ? out.getChannelData(1) : null;
    const frames = outL.length;
    if (!this.ready || !this.e) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return;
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
    e.synth_read_scope(this.handle, this.scopePtr, 256);
    e.synth_read_telemetry(this.handle, this.telemPtr, 24);
    e.synth_read_live_levels(this.handle, this.levelsPtr, 36);
    const scope = new Float32Array(e.memory.buffer, this.scopePtr, 256).slice();
    const telem = new Float32Array(e.memory.buffer, this.telemPtr, 24).slice();
    const levels = new Float32Array(e.memory.buffer, this.levelsPtr, 36).slice();
    this.onMessage({ type: 'telemetry', scope, telem, levels });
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
    for (let b = 0; b < 32; b++) e.synth_seq_set_song_slot(h, b, song.songOrder?.[b] || 0, slen);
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
      for (let p = 0; p < (m.params?.length || 0); p++) e.synth_rack_set_param(h, m.slot, p, m.params[p]);
      if (m.kind === 3 && Array.isArray(m.wave)) {
        for (let i = 0; i < 32; i++) e.synth_rack_set_wave_ram(h, m.slot, i, (m.wave[i] ?? 8) & 15);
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
        this.onMessage({ type: 'error', message: String(err) });
      });
      return;
    }
    if (!this.ready) return;
    const e = this.e;
    const h = this.handle;

    switch (msg.type) {
      case 'set_key_target': e.synth_set_key_target(h, msg.target >>> 0); break;
      case 'note_on': e.synth_note_on(h, msg.note, msg.velocity ?? 0.9); break;
      case 'note_off': e.synth_note_off(h, msg.note); break;
      case 'panic': e.synth_panic(h); break;
      case 'set_master': e.synth_set_master(h, msg.gain, msg.echoMix, msg.gbaBits, msg.gbaRate); break;
      case 'set_workspace_mode': e.synth_set_workspace_mode(h, msg.rackAudible ? 1 : 0, msg.seqAudible ? 1 : 0); break;
      case 'sync_full_song':
        this.applyFullSong(msg.song);
        if (msg.reqId) this.onMessage({ type: 'ok', reqId: msg.reqId });
        break;
      case 'sync_full_rack':
        this.applyFullRack(msg.rack);
        if (msg.reqId) this.onMessage({ type: 'ok', reqId: msg.reqId });
        break;
      case 'sync_full_sfx':
        if (Array.isArray(msg.params)) {
          for (let i = 0; i < Math.min(20, msg.params.length); i++) e.synth_sfx_set_param(h, i, msg.params[i]);
        }
        break;
      case 'rack_clear': e.synth_rack_clear(h); break;
      case 'rack_add_module': {
        const slot = e.synth_rack_add_module(h, msg.slot ?? 255, msg.kind);
        if (msg.reqId) this.onMessage({ type: 'rack_snapshot', reqId: msg.reqId, addedSlot: slot, ...this.readRackSnapshot() });
        break;
      }
      case 'rack_remove_module': e.synth_rack_remove_module(h, msg.slot); break;
      case 'rack_set_param':
        e.synth_rack_set_param(h, msg.slot, msg.paramIdx, msg.value);
        if (msg.readWave) {
          e.synth_read_wave_ram(h, msg.slot, this.wavePtr, 32);
          this.onMessage({ type: 'wave_ram', slot: msg.slot, wave: Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32)) });
        }
        break;
      case 'rack_set_wave_ram': e.synth_rack_set_wave_ram(h, msg.slot, msg.stepIdx, msg.val4); break;
      case 'rack_wave_op':
        e.synth_rack_wave_op(h, msg.slot, msg.op, (msg.seed ?? 1) >>> 0);
        e.synth_read_wave_ram(h, msg.slot, this.wavePtr, 32);
        this.onMessage({ type: 'wave_ram', slot: msg.slot, wave: Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32)) });
        break;
      case 'rack_connect': e.synth_rack_connect(h, msg.srcMod, msg.srcPort, msg.dstMod, msg.dstPort, msg.amount ?? 1.0); break;
      case 'rack_disconnect_pair': e.synth_rack_disconnect_pair(h, msg.srcMod, msg.srcPort, msg.dstMod, msg.dstPort); break;
      case 'load_factory_patch':
        e.synth_load_factory_patch(h, msg.presetId);
        this.onMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'load_init_patch':
        e.synth_load_init_patch(h);
        this.onMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'seq_set_transport':
        e.synth_seq_set_transport_ex(
          h, msg.playing ? 1 : 0, msg.resetOnPlay ? 1 : 0, msg.songMode ? 1 : 0,
          msg.loopEnabled ? 1 : 0, msg.activePattern ?? 0, msg.stepCount ?? 16,
          msg.bpm ?? 136, msg.swing ?? 0, msg.loopStartBar ?? 0, msg.loopEndBar ?? 32
        );
        break;
      case 'seq_seek': e.synth_seq_seek(h, msg.bar ?? 0, msg.step ?? 0); break;
      case 'seq_preview_step': e.synth_seq_preview_step(h, msg.pat ?? 0, msg.trk ?? 0, msg.stp ?? 0, msg.durMs ?? 170); break;
      case 'seq_preview_note': e.synth_seq_preview_note(h, msg.trk ?? 0, msg.note ?? 60, msg.vel ?? 0.85, msg.durMs ?? 170); break;
      case 'seq_set_ch3_wave_ram': e.synth_seq_set_ch3_wave_ram(h, msg.stepIdx, msg.val4); break;
      case 'seq_ch3_wave_op':
        e.synth_seq_ch3_wave_op(h, msg.op, (msg.seed ?? 1) >>> 0);
        e.synth_read_ch3_wave_ram(h, this.wavePtr, 32);
        this.onMessage({ type: 'ch3_wave_ram', wave: Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32)) });
        break;
      case 'seq_set_step':
        e.synth_seq_set_step(h, msg.pat, msg.trk, msg.stp, msg.active ? 1 : 0, msg.note, msg.vel, msg.gateSteps, msg.accent ? 1 : 0);
        break;
      case 'seq_set_step_fx': e.synth_seq_set_step_fx(h, msg.pat, msg.trk, msg.stp, msg.fxCmd, msg.fxVal); break;
      case 'seq_set_table_row': e.synth_seq_set_table_row(h, msg.tid, msg.row, msg.vol, msg.transpose, msg.shape, msg.hop); break;
      case 'seq_set_track_param':
        e.synth_seq_set_track_param(h, msg.trk, msg.param, msg.value);
        if (msg.trk === 2 && msg.param === 5) {
          e.synth_read_ch3_wave_ram(h, this.wavePtr, 32);
          this.onMessage({ type: 'ch3_wave_ram', wave: Array.from(new Uint8Array(e.memory.buffer, this.wavePtr, 32)) });
        }
        break;
      case 'seq_set_song_slot': e.synth_seq_set_song_slot(h, msg.bar, msg.pat, msg.songLen); break;
      case 'seq_copy_pattern':
        e.synth_seq_copy_pattern(h, msg.src, msg.dst);
        this.onMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'seq_clear_pattern':
        e.synth_seq_clear_pattern(h, msg.pat);
        this.onMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'load_factory_song':
        e.synth_load_factory_song(h, msg.songId);
        this.onMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'seq_new_blank_song':
        e.synth_seq_new_blank_song(h, msg.bpm ?? 128);
        this.onMessage({ type: 'song_snapshot', reqId: msg.reqId, ...this.readSongSnapshot() });
        break;
      case 'sfx_load_preset':
        e.synth_sfx_load_preset(h, msg.presetId);
        this.onMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_set_param': e.synth_sfx_set_param(h, msg.paramId, msg.value); break;
      case 'sfx_mutate':
        e.synth_sfx_mutate(h, msg.seed >>> 0);
        this.onMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_randomize':
        e.synth_sfx_randomize(h, msg.seed >>> 0);
        this.onMessage({ type: 'sfx_snapshot', reqId: msg.reqId, params: this.readSfxSnapshot() });
        break;
      case 'sfx_trigger': e.synth_sfx_trigger(h); break;
      case 'sfx_send_to_rack':
        e.synth_sfx_send_to_rack(h);
        this.onMessage({ type: 'rack_snapshot', reqId: msg.reqId, ...this.readRackSnapshot() });
        break;
      case 'sample_set_active': e.synth_sample_set_active(h, msg.slot >>> 0); break;
      case 'sample_load_pcm': {
        const arr = msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(msg.pcm || []);
        const bytes = Math.max(4, arr.length * 4);
        const ptr = this.alloc(bytes);
        new Float32Array(e.memory.buffer, ptr, arr.length).set(arr);
        e.synth_sample_load_pcm(h, msg.slot >>> 0, ptr, arr.length, msg.sampleRate || 22050);
        e.blood_free(ptr, bytes);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      }
      case 'sample_generate':
        e.synth_sample_generate(h, msg.slot >>> 0, msg.kind >>> 0);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      case 'sample_bounce_sfx':
        e.synth_sample_bounce_sfx(h, msg.slot >>> 0);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      case 'sample_bounce_rack':
        e.synth_sample_bounce_rack(h, msg.slot >>> 0, msg.midiNote ?? 60);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      case 'sample_set_param': e.synth_sample_set_param(h, msg.slot >>> 0, msg.paramId >>> 0, msg.value); break;
      case 'sample_process':
        e.synth_sample_process(h, msg.slot >>> 0, msg.op >>> 0);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      case 'sample_trigger': e.synth_sample_trigger(h, msg.slot >>> 0, msg.note ?? 60); break;
      case 'sync_full_gba_synth':
        if (Array.isArray(msg.params)) {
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
        this.onMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_set_param':
        e.synth_gba_set_param(h, msg.paramId >>> 0, msg.value);
        if (msg.readBack) this.onMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_set_wave_ram': e.synth_gba_set_wave_ram(h, msg.stepIdx >>> 0, msg.val4 & 15); break;
      case 'gba_wave_op':
        e.synth_gba_wave_op(h, msg.op >>> 0, (msg.seed ?? 1) >>> 0);
        this.onMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_trigger': e.synth_gba_trigger(h, msg.note ?? 0); break;
      case 'gba_set_hold': e.synth_gba_set_hold(h, msg.on ? 1 : 0); break;
      case 'gba_mutate':
        e.synth_gba_mutate(h, (msg.seed ?? 1) >>> 0);
        this.onMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_randomize':
        e.synth_gba_randomize(h, (msg.seed ?? 1) >>> 0);
        this.onMessage({ type: 'gba_synth_snapshot', reqId: msg.reqId, ...this.readGbaSynthSnapshot() });
        break;
      case 'gba_bounce_sample':
        e.synth_gba_bounce_sample(h, msg.slot >>> 0);
        if (msg.reqId) this.onMessage({ type: 'samples_snapshot', reqId: msg.reqId, meta: this.readSamplesMeta() });
        break;
      case 'batch':
        if (Array.isArray(msg.commands)) {
          for (const sub of msg.commands) this.handleMessage(sub);
        }
        break;
    }
  }
}

export class SynthEngineBridge {
  constructor() {
    this.wasmBytes = null;
    this.wasmSizeBytes = 0;
    this.local = null;
    this.localHandle = 0n;
    this.ctx = null;
    this.node = null;
    this.audioMode = 'standby'; // 'standby' | 'worklet' | 'compat'
    this._compatDriver = null;
    this._gestureUnlocked = false;
    this.armed = false;
    this._armPromise = null;
    this.pendingQueue = [];
    this.reqSeq = 1;
    this.pendingReqs = new Map();

    // Last-note-priority held-note stack: [{ id, midi, vel }]
    this.heldStack = [];

    this.onTelemetry = null;
    this.onRackSnapshot = null;
    this.onSongSnapshot = null;
    this.onSfxSnapshot = null;
    this.onSamplesSnapshot = null;
    this.onWaveRam = null;
    this.onCh3WaveRam = null;
    this.onGbaSynthSnapshot = null;
    this.onStatusChange = null;
  }

  async load() {
    const resp = await fetch('./engine.wasm', { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`Failed to fetch engine.wasm (${resp.status})`);
    const buf = await resp.arrayBuffer();
    this.wasmBytes = new Uint8Array(buf);
    this.wasmSizeBytes = this.wasmBytes.byteLength;

    const { instance } = await WebAssembly.instantiate(this.wasmBytes, {});
    this.local = instance.exports;
    if (typeof this.local.__wasm_call_ctors === 'function') {
      this.local.__wasm_call_ctors();
    }
    this.localHandle = this.local.synth_create(44100);
    return {
      wasmSizeBytes: this.wasmSizeBytes,
      rack: this.readLocalRack(),
      song: this.readLocalSong(),
      sfx: this.readLocalSfx(),
      gbaSynth: this.readLocalGbaSynth(),
      samplesMeta: this.readLocalSamplesMeta(),
    };
  }

  localAlloc(n) {
    const p = this.local.blood_alloc(Math.max(4, n), 16) >>> 0;
    if (!p) throw new Error(`WASM alloc(${n}) failed`);
    return p;
  }

  readLocalRack() {
    const e = this.local;
    const h = this.localHandle;
    const mp = this.localAlloc(240 * 4);
    const cp = this.localAlloc(384 * 4);
    const wp = this.localAlloc(32);
    e.synth_read_rack_state(h, mp, 240, cp, 384);
    const mods = Array.from(new Float32Array(e.memory.buffer, mp, 240));
    const cables = Array.from(new Float32Array(e.memory.buffer, cp, 384));
    const waves = {};
    for (let i = 0; i < 24; i++) {
      if (mods[i * 10] > 0.5 && Math.round(mods[i * 10 + 1]) === 3) {
        e.synth_read_wave_ram(h, i, wp, 32);
        waves[i] = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
      }
    }
    e.blood_free(mp, 240 * 4);
    e.blood_free(cp, 384 * 4);
    e.blood_free(wp, 32);
    return { mods, cables, waves };
  }

  readLocalSong() {
    const e = this.local;
    const h = this.localHandle;
    const mp = this.localAlloc(106 * 4);
    const pp = this.localAlloc(1344);
    const tp = this.localAlloc(256);
    const wp = this.localAlloc(32);
    e.synth_read_song_meta(h, mp, 106);
    const meta = Array.from(new Float32Array(e.memory.buffer, mp, 106));
    const patterns = [];
    for (let p = 0; p < 8; p++) {
      e.synth_read_pattern(h, p, pp, 1344);
      patterns.push(Array.from(new Uint8Array(e.memory.buffer, pp, 1344)));
    }
    e.synth_read_tables(h, tp, 256);
    const tables = Array.from(new Uint8Array(e.memory.buffer, tp, 256));
    e.synth_read_ch3_wave_ram(h, wp, 32);
    const ch3Wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
    e.blood_free(mp, 106 * 4);
    e.blood_free(pp, 1344);
    e.blood_free(tp, 256);
    e.blood_free(wp, 32);
    return { meta, patterns, tables, ch3Wave };
  }

  readLocalSfx() {
    const e = this.local;
    const h = this.localHandle;
    const sp = this.localAlloc(20 * 4);
    e.synth_sfx_read_params(h, sp, 20);
    const params = Array.from(new Float32Array(e.memory.buffer, sp, 20));
    e.blood_free(sp, 20 * 4);
    return params;
  }

  readLocalSamplesMeta() {
    const e = this.local;
    const h = this.localHandle;
    const sp = this.localAlloc(104 * 4);
    e.synth_sample_read_meta(h, sp, 104);
    const meta = Array.from(new Float32Array(e.memory.buffer, sp, 104));
    e.blood_free(sp, 104 * 4);
    return meta;
  }

  readLocalGbaSynth() {
    const e = this.local;
    const h = this.localHandle;
    const pp = this.localAlloc(38 * 4);
    const wp = this.localAlloc(32);
    e.synth_gba_read_params(h, pp, 38);
    const params = Array.from(new Float32Array(e.memory.buffer, pp, 38));
    e.synth_gba_read_wave_ram(h, wp, 32);
    const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
    e.blood_free(pp, 38 * 4);
    e.blood_free(wp, 32);
    return { params, wave };
  }

  readSamplePreview(slot, bins = 280) {
    const e = this.local;
    const h = this.localHandle;
    const ptr = this.localAlloc(bins * 4);
    e.synth_sample_read_preview(h, slot >>> 0, ptr, bins);
    const out = new Float32Array(e.memory.buffer, ptr, bins).slice();
    e.blood_free(ptr, bins * 4);
    return out;
  }

  readSamplePcm(slot, len) {
    if (!len || len <= 0) return new Float32Array(0);
    const e = this.local;
    const h = this.localHandle;
    const ptr = this.localAlloc(len * 4);
    const got = e.synth_sample_read_pcm(h, slot >>> 0, ptr, len) >>> 0;
    const out = new Float32Array(e.memory.buffer, ptr, got).slice();
    e.blood_free(ptr, len * 4);
    return out;
  }

  /**
   * Synchronously creates/resumes AudioContext and fires a 1-sample silent unlock buffer
   * inside a user gesture (required on iOS / iPadOS Safari so playback never stays suspended).
   */
  unlockAudioGesture() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      } catch {
        this.ctx = new AudioCtx();
      }
      this.ctx.addEventListener?.('statechange', () => {
        if (this.armed && this.onStatusChange) {
          this.onStatusChange(this.ctx.state === 'running', this.ctx.sampleRate, this.audioMode);
        }
      });
    }
    const ctx = this.ctx;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      try { ctx.resume().catch(() => {}); } catch {}
    }
    if (!this._gestureUnlocked) {
      try {
        const silent = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
        this._gestureUnlocked = true;
      } catch {}
    }
    return ctx;
  }

  _dispatchEngineMessage(msg) {
    if (!msg) return;
    if (msg.type === 'telemetry') {
      if (this.onTelemetry) this.onTelemetry(msg.scope, msg.telem, msg.levels);
      return;
    }
    if (msg.reqId && this.pendingReqs.has(msg.reqId)) {
      this.pendingReqs.get(msg.reqId)(msg);
      this.pendingReqs.delete(msg.reqId);
    }
    if (msg.type === 'rack_snapshot' && this.onRackSnapshot) this.onRackSnapshot(msg);
    else if (msg.type === 'song_snapshot' && this.onSongSnapshot) this.onSongSnapshot(msg);
    else if (msg.type === 'sfx_snapshot' && this.onSfxSnapshot) this.onSfxSnapshot(msg);
    else if (msg.type === 'samples_snapshot' && this.onSamplesSnapshot) this.onSamplesSnapshot(msg);
    else if (msg.type === 'wave_ram' && this.onWaveRam) this.onWaveRam(msg.slot, msg.wave);
    else if (msg.type === 'ch3_wave_ram' && this.onCh3WaveRam) this.onCh3WaveRam(msg.wave);
    else if (msg.type === 'gba_synth_snapshot' && this.onGbaSynthSnapshot) this.onGbaSynthSnapshot(msg);
  }

  /**
   * Single-promise guarded AudioContext initialization — impossible to spawn duplicate contexts.
   * Uses AudioWorklet in secure contexts (HTTPS/localhost) and seamlessly falls back to a
   * dedicated real-time MainThreadSynthDriver (ScriptProcessorNode + live WASM) over plain HTTP
   * LAN/mesh origins (e.g. iPad/mobile at http://100.96.0.2:4173).
   */
  ensureAudio() {
    // Always unlock synchronously inside the calling gesture before any await!
    const ctx = this.unlockAudioGesture();

    if (this.armed) {
      if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) {
        return this.ctx.resume().catch(() => {});
      }
      return Promise.resolve();
    }
    if (this._armPromise) return this._armPromise;

    this._armPromise = (async () => {
      if (!this.wasmBytes) throw new Error('WASM engine not loaded yet');
      if (!ctx) throw new Error('Web Audio API is unavailable in this browser');
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        await ctx.resume().catch(() => {});
      }

      let mountedWorklet = false;
      const canTryWorklet = typeof AudioWorkletNode !== 'undefined'
        && ctx.audioWorklet
        && typeof ctx.audioWorklet.addModule === 'function';

      if (canTryWorklet) {
        try {
          await ctx.audioWorklet.addModule('./audio-worklet.js');
          const node = new AudioWorkletNode(ctx, 'studio-synth-worklet', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          node.connect(ctx.destination);
          this.node = node;

          const readyPromise = new Promise((resolve, reject) => {
            node.port.onmessage = (ev) => {
              const msg = ev.data;
              if (!msg) return;
              if (msg.type === 'ready') { resolve(msg); return; }
              if (msg.type === 'error') { reject(new Error(msg.message)); return; }
              this._dispatchEngineMessage(msg);
            };
          });

          const copy = this.wasmBytes.slice();
          node.port.postMessage({ type: 'init', wasmBytes: copy.buffer }, [copy.buffer]);
          await readyPromise;
          this.audioMode = 'worklet';
          mountedWorklet = true;
        } catch (workletErr) {
          console.warn('[Audio Sequencer] AudioWorklet unavailable, falling back to live WASM compat driver:', workletErr);
          this.node = null;
        }
      }

      if (!mountedWorklet) {
        let resolveReady;
        let rejectReady;
        const readyPromise = new Promise((resolve, reject) => {
          resolveReady = resolve;
          rejectReady = reject;
        });
        const driver = new MainThreadSynthDriver(ctx, (msg) => {
          if (!msg) return;
          if (msg.type === 'ready') { resolveReady(msg); return; }
          if (msg.type === 'error') { rejectReady(new Error(msg.message)); return; }
          this._dispatchEngineMessage(msg);
        });
        this._compatDriver = driver;
        this.node = driver;
        driver.port.postMessage({ type: 'init', wasmBytes: this.wasmBytes.slice() });
        await readyPromise;
        this.audioMode = 'compat';
      }

      this.armed = true;
      if (this.pendingQueue.length > 0) {
        this.node.port.postMessage({ type: 'batch', commands: this.pendingQueue });
        this.pendingQueue = [];
      }
      if (this.onStatusChange) this.onStatusChange(true, ctx.sampleRate, this.audioMode);
    })().catch((err) => {
      this._armPromise = null;
      throw err;
    });

    return this._armPromise;
  }

  // Last-note-priority held-note stack — eliminates stuck notes on rapid tap or pre-arm click!
  noteDown(id, midi, vel = 0.9) {
    this.unlockAudioGesture();
    this.heldStack = this.heldStack.filter((x) => x.id !== id);
    this.heldStack.push({ id, midi, vel });
    const fire = () => {
      // Only fire if still held when audio finishes arming!
      const top = this.heldStack[this.heldStack.length - 1];
      if (top && top.id === id) {
        this.send({ type: 'note_on', note: midi, velocity: vel });
      }
    };
    if (this.armed) {
      fire();
    } else {
      this.ensureAudio().then(fire).catch(() => {});
    }
  }

  noteUp(id) {
    const idx = this.heldStack.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const removed = this.heldStack[idx];
    const wasTop = idx === this.heldStack.length - 1;
    this.heldStack.splice(idx, 1);
    if (!this.armed) return;
    if (this.heldStack.length > 0 && wasTop) {
      const next = this.heldStack[this.heldStack.length - 1];
      this.send({ type: 'note_on', note: next.midi, velocity: next.vel });
    } else if (this.heldStack.length === 0) {
      this.send({ type: 'note_off', note: removed.midi });
    }
  }

  releaseAllNotes() {
    if (this.heldStack.length > 0) {
      this.heldStack = [];
      if (this.armed) this.send({ type: 'note_off', note: -1 });
    }
  }

  applyLocal(cmd) {
    const e = this.local;
    const h = this.localHandle;
    if (!e || !h) return null;
    switch (cmd.type) {
      case 'set_key_target':
        e.synth_set_key_target(h, cmd.target >>> 0);
        break;
      case 'set_master':
        e.synth_set_master(h, cmd.gain, cmd.echoMix, cmd.gbaBits, cmd.gbaRate);
        break;
      case 'set_workspace_mode':
        e.synth_set_workspace_mode(h, cmd.rackAudible ? 1 : 0, cmd.seqAudible ? 1 : 0);
        break;
      case 'sync_full_song': {
        const song = cmd.song;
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
        for (let b = 0; b < 32; b++) e.synth_seq_set_song_slot(h, b, song.songOrder?.[b] || 0, slen);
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
        break;
      }
      case 'sync_full_rack': {
        const rack = cmd.rack;
        e.synth_rack_clear(h);
        for (const m of rack.modules || []) {
          e.synth_rack_add_module(h, m.slot, m.kind);
          for (let p = 0; p < (m.params?.length || 0); p++) e.synth_rack_set_param(h, m.slot, p, m.params[p]);
          if (m.kind === 3 && Array.isArray(m.wave)) {
            for (let i = 0; i < 32; i++) e.synth_rack_set_wave_ram(h, m.slot, i, (m.wave[i] ?? 8) & 15);
          }
        }
        for (const c of rack.cables || []) {
          e.synth_rack_connect(h, c.srcMod, c.srcPort, c.dstMod, c.dstPort, c.amount ?? 1.0);
        }
        break;
      }
      case 'sync_full_sfx':
        if (Array.isArray(cmd.params)) {
          for (let i = 0; i < Math.min(20, cmd.params.length); i++) e.synth_sfx_set_param(h, i, cmd.params[i]);
        }
        break;
      case 'rack_clear':
        e.synth_rack_clear(h);
        break;
      case 'rack_add_module': {
        const addedSlot = e.synth_rack_add_module(h, cmd.slot ?? 255, cmd.kind);
        return { addedSlot, ...this.readLocalRack() };
      }
      case 'rack_remove_module':
        e.synth_rack_remove_module(h, cmd.slot);
        break;
      case 'rack_set_param':
        e.synth_rack_set_param(h, cmd.slot, cmd.paramIdx, cmd.value);
        if (cmd.readWave) {
          const wp = this.localAlloc(32);
          e.synth_read_wave_ram(h, cmd.slot, wp, 32);
          const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
          e.blood_free(wp, 32);
          if (this.onWaveRam) this.onWaveRam(cmd.slot, wave);
        }
        break;
      case 'rack_set_wave_ram':
        e.synth_rack_set_wave_ram(h, cmd.slot, cmd.stepIdx, cmd.val4);
        break;
      case 'rack_wave_op': {
        e.synth_rack_wave_op(h, cmd.slot, cmd.op, (cmd.seed ?? 1) >>> 0);
        const wp = this.localAlloc(32);
        e.synth_read_wave_ram(h, cmd.slot, wp, 32);
        const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
        e.blood_free(wp, 32);
        if (this.onWaveRam) this.onWaveRam(cmd.slot, wave);
        break;
      }
      case 'rack_connect':
        e.synth_rack_connect(h, cmd.srcMod, cmd.srcPort, cmd.dstMod, cmd.dstPort, cmd.amount ?? 1.0);
        break;
      case 'rack_disconnect_pair':
        e.synth_rack_disconnect_pair(h, cmd.srcMod, cmd.srcPort, cmd.dstMod, cmd.dstPort);
        break;
      case 'load_factory_patch':
        e.synth_load_factory_patch(h, cmd.presetId);
        return this.readLocalRack();
      case 'load_init_patch':
        e.synth_load_init_patch(h);
        return this.readLocalRack();
      case 'seq_set_transport':
        e.synth_seq_set_transport_ex(
          h, cmd.playing ? 1 : 0, cmd.resetOnPlay ? 1 : 0, cmd.songMode ? 1 : 0,
          cmd.loopEnabled ? 1 : 0, cmd.activePattern ?? 0, cmd.stepCount ?? 16,
          cmd.bpm ?? 136, cmd.swing ?? 0, cmd.loopStartBar ?? 0, cmd.loopEndBar ?? 32
        );
        break;
      case 'seq_seek':
        e.synth_seq_seek(h, cmd.bar ?? 0, cmd.step ?? 0);
        break;
      case 'seq_set_ch3_wave_ram':
        e.synth_seq_set_ch3_wave_ram(h, cmd.stepIdx, cmd.val4);
        break;
      case 'seq_ch3_wave_op': {
        e.synth_seq_ch3_wave_op(h, cmd.op, (cmd.seed ?? 1) >>> 0);
        const wp = this.localAlloc(32);
        e.synth_read_ch3_wave_ram(h, wp, 32);
        const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
        e.blood_free(wp, 32);
        if (this.onCh3WaveRam) this.onCh3WaveRam(wave);
        break;
      }
      case 'seq_set_step':
        e.synth_seq_set_step(h, cmd.pat, cmd.trk, cmd.stp, cmd.active ? 1 : 0, cmd.note, cmd.vel, cmd.gateSteps, cmd.accent ? 1 : 0);
        break;
      case 'seq_set_step_fx':
        e.synth_seq_set_step_fx(h, cmd.pat, cmd.trk, cmd.stp, cmd.fxCmd, cmd.fxVal);
        break;
      case 'seq_set_table_row':
        e.synth_seq_set_table_row(h, cmd.tid, cmd.row, cmd.vol, cmd.transpose, cmd.shape, cmd.hop);
        break;
      case 'seq_set_track_param':
        e.synth_seq_set_track_param(h, cmd.trk, cmd.param, cmd.value);
        if (cmd.trk === 2 && cmd.param === 5) {
          const wp = this.localAlloc(32);
          e.synth_read_ch3_wave_ram(h, wp, 32);
          const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
          e.blood_free(wp, 32);
          if (this.onCh3WaveRam) this.onCh3WaveRam(wave);
        }
        break;
      case 'seq_set_song_slot':
        e.synth_seq_set_song_slot(h, cmd.bar, cmd.pat, cmd.songLen);
        break;
      case 'seq_copy_pattern':
        e.synth_seq_copy_pattern(h, cmd.src, cmd.dst);
        return this.readLocalSong();
      case 'seq_clear_pattern':
        e.synth_seq_clear_pattern(h, cmd.pat);
        return this.readLocalSong();
      case 'load_factory_song':
        e.synth_load_factory_song(h, cmd.songId);
        return this.readLocalSong();
      case 'seq_new_blank_song':
        e.synth_seq_new_blank_song(h, cmd.bpm ?? 128);
        return this.readLocalSong();
      case 'sfx_load_preset':
        e.synth_sfx_load_preset(h, cmd.presetId);
        return { params: this.readLocalSfx() };
      case 'sfx_set_param':
        e.synth_sfx_set_param(h, cmd.paramId, cmd.value);
        break;
      case 'sfx_mutate':
        e.synth_sfx_mutate(h, cmd.seed >>> 0);
        return { params: this.readLocalSfx() };
      case 'sfx_randomize':
        e.synth_sfx_randomize(h, cmd.seed >>> 0);
        return { params: this.readLocalSfx() };
      case 'sfx_send_to_rack':
        e.synth_sfx_send_to_rack(h);
        return this.readLocalRack();
      case 'sample_set_active':
        e.synth_sample_set_active(h, cmd.slot >>> 0);
        break;
      case 'sample_load_pcm': {
        const arr = cmd.pcm instanceof Float32Array ? cmd.pcm : new Float32Array(cmd.pcm || []);
        const bytes = Math.max(4, arr.length * 4);
        const ptr = this.localAlloc(bytes);
        new Float32Array(e.memory.buffer, ptr, arr.length).set(arr);
        e.synth_sample_load_pcm(h, cmd.slot >>> 0, ptr, arr.length, cmd.sampleRate || 22050);
        e.blood_free(ptr, bytes);
        return { meta: this.readLocalSamplesMeta() };
      }
      case 'sample_generate':
        e.synth_sample_generate(h, cmd.slot >>> 0, cmd.kind >>> 0);
        return { meta: this.readLocalSamplesMeta() };
      case 'sample_bounce_sfx':
        e.synth_sample_bounce_sfx(h, cmd.slot >>> 0);
        return { meta: this.readLocalSamplesMeta() };
      case 'sample_bounce_rack':
        e.synth_sample_bounce_rack(h, cmd.slot >>> 0, cmd.midiNote ?? 60);
        return { meta: this.readLocalSamplesMeta() };
      case 'sample_set_param':
        e.synth_sample_set_param(h, cmd.slot >>> 0, cmd.paramId >>> 0, cmd.value);
        break;
      case 'sample_process':
        e.synth_sample_process(h, cmd.slot >>> 0, cmd.op >>> 0);
        return { meta: this.readLocalSamplesMeta() };
      case 'sync_full_gba_synth':
        if (Array.isArray(cmd.params)) {
          for (let i = 0; i < Math.min(38, cmd.params.length); i++) {
            if (i === 34 || i === 35) continue;
            e.synth_gba_set_param(h, i, cmd.params[i]);
          }
          if (cmd.params.length > 34) e.synth_gba_set_param(h, 34, cmd.params[34]);
          if (cmd.params.length > 35) e.synth_gba_set_param(h, 35, cmd.params[35]);
        }
        if (Array.isArray(cmd.wave) && cmd.wave.length === 32) {
          for (let i = 0; i < 32; i++) e.synth_gba_set_wave_ram(h, i, cmd.wave[i] & 15);
        }
        break;
      case 'gba_load_preset':
        e.synth_gba_load_preset(h, cmd.presetId >>> 0);
        return this.readLocalGbaSynth();
      case 'gba_set_param':
        e.synth_gba_set_param(h, cmd.paramId >>> 0, cmd.value);
        if (cmd.readBack) return this.readLocalGbaSynth();
        break;
      case 'gba_set_wave_ram':
        e.synth_gba_set_wave_ram(h, cmd.stepIdx >>> 0, cmd.val4 & 15);
        break;
      case 'gba_wave_op':
        e.synth_gba_wave_op(h, cmd.op >>> 0, (cmd.seed ?? 1) >>> 0);
        return this.readLocalGbaSynth();
      case 'gba_mutate':
        e.synth_gba_mutate(h, (cmd.seed ?? 1) >>> 0);
        return this.readLocalGbaSynth();
      case 'gba_randomize':
        e.synth_gba_randomize(h, (cmd.seed ?? 1) >>> 0);
        return this.readLocalGbaSynth();
      case 'gba_bounce_sample':
        e.synth_gba_bounce_sample(h, cmd.slot >>> 0);
        return { meta: this.readLocalSamplesMeta() };
    }
    return null;
  }

  send(cmd) {
    this.applyLocal(cmd);
    if (this.armed && this.node) {
      this.node.port.postMessage(cmd);
    } else if (!['note_on', 'note_off', 'sfx_trigger', 'sample_trigger', 'gba_trigger', 'gba_set_hold', 'panic', 'seq_preview_step', 'seq_preview_note'].includes(cmd.type)) {
      this.pendingQueue.push(cmd);
    }
  }

  /**
   * Fires a short audition command, auto-arming Web Audio cleanly on first user interaction.
   */
  fireLive(cmd) {
    this.unlockAudioGesture();
    if (this.armed && this.node) {
      this.node.port.postMessage(cmd);
    } else {
      this.ensureAudio().then(() => {
        if (this.node) this.node.port.postMessage(cmd);
      }).catch(() => {});
    }
  }

  async request(cmd) {
    const localRes = this.applyLocal(cmd);
    if (this.armed && this.node) {
      const reqId = this.reqSeq++;
      const p = new Promise((resolve) => this.pendingReqs.set(reqId, resolve));
      this.node.port.postMessage({ ...cmd, reqId });
      return p;
    }
    if (!['sfx_trigger', 'sample_trigger'].includes(cmd.type)) {
      this.pendingQueue.push(cmd);
    }
    return localRes;
  }

  exportWav({ exportMode, sampleRate, stereo, loopChunk, noteOrArg = 62 }) {
    const e = this.local;
    const h = this.localHandle;
    const byteLen = e.synth_prepare_wav(
      h, exportMode, sampleRate, stereo ? 1 : 0, loopChunk ? 1 : 0, noteOrArg
    ) >>> 0;
    if (byteLen === 0) throw new Error('WASM WAV encoder returned 0 bytes');
    const ptr = this.localAlloc(byteLen);
    const got = e.synth_read_wav(h, ptr, byteLen) >>> 0;
    const wavBytes = new Uint8Array(e.memory.buffer, ptr, got).slice();
    e.blood_free(ptr, byteLen);
    return wavBytes;
  }

  /**
   * Fast 11.025 kHz mono preview waveform render for zero-lag SFX visual updates.
   */
  renderSfxPreview(points = 240) {
    const e = this.local;
    const h = this.localHandle;
    const prevSr = 11025;
    const byteLen = e.synth_prepare_wav(h, 0, prevSr, 0, 0, 62) >>> 0;
    if (byteLen <= 44) return { wave: new Float32Array(points), durationMs: 0, estWavBytes: 44 };
    const ptr = this.localAlloc(byteLen);
    e.synth_read_wav(h, ptr, byteLen);
    const raw = new Uint8Array(e.memory.buffer, ptr, byteLen).slice();
    e.blood_free(ptr, byteLen);

    const view = new DataView(raw.buffer);
    const dataBytes = view.getUint32(40, true);
    const sampleCount = Math.floor(dataBytes / 2);
    const out = new Float32Array(points);
    const step = Math.max(1, Math.floor(sampleCount / points));
    for (let i = 0; i < points; i++) {
      let peak = 0;
      const start = i * step;
      const end = Math.min(sampleCount, start + step);
      for (let j = start; j < end; j++) {
        const s = view.getInt16(44 + j * 2, true) / 32768;
        if (Math.abs(s) > Math.abs(peak)) peak = s;
      }
      out[i] = peak;
    }
    const durSec = sampleCount / prevSr;
    const estWavBytes = 44 + Math.round(durSec * 32768) * 2;
    return { wave: out, durationMs: Math.round(durSec * 1000), estWavBytes };
  }

  /**
   * Fast 11.025 kHz mono preview waveform render for zero-lag GBA Synth Studio visual updates.
   */
  renderGbaSynthPreview(points = 260, dacRate = 16384) {
    const e = this.local;
    const h = this.localHandle;
    const prevSr = 11025;
    const byteLen = e.synth_prepare_wav(h, 6, prevSr, 0, 0, 0) >>> 0;
    if (byteLen <= 44) return { wave: new Float32Array(points), durationMs: 0, estRomBytes: 0 };
    const ptr = this.localAlloc(byteLen);
    e.synth_read_wav(h, ptr, byteLen);
    const raw = new Uint8Array(e.memory.buffer, ptr, byteLen).slice();
    e.blood_free(ptr, byteLen);

    const view = new DataView(raw.buffer);
    const dataBytes = view.getUint32(40, true);
    const sampleCount = Math.floor(dataBytes / 2);
    const out = new Float32Array(points);
    const step = Math.max(1, Math.floor(sampleCount / points));
    for (let i = 0; i < points; i++) {
      let peak = 0;
      const start = i * step;
      const end = Math.min(sampleCount, start + step);
      for (let j = start; j < end; j++) {
        const s = view.getInt16(44 + j * 2, true) / 32768;
        if (Math.abs(s) > Math.abs(peak)) peak = s;
      }
      out[i] = peak;
    }
    const durSec = sampleCount / prevSr;
    // Authentic GBA Direct Sound DMA stores 8-bit signed PCM (1 byte/sample at target GBA DMA rate)
    const estRomBytes = Math.round(durSec * Math.max(4000, Math.min(32768, dacRate || 16384)));
    return { wave: out, durationMs: Math.round(durSec * 1000), estRomBytes };
  }
}
