// Single reactive studio store with coalesced 50-step Undo/Redo (covering ALL assets including samples!),
// IndexedDB binary autosave, unified SFX/Patch/Song/Sample lifecycle, and live telemetry bus.

import {
  BLANK_SFX_PARAMS,
  DEFAULT_SAMPLE_NAMES,
  FACTORY_SONGS,
  GBA_SYNTH_PRESETS,
  SFX_PRESETS,
  unpackRackSnapshot,
  unpackSamplesMeta,
  unpackSongSnapshot,
} from './specs.js';
import {
  clearAutosaveSession,
  decodeLegacyPcm8Base64,
  decodePcm16Base64,
  encodePcm16Base64,
  loadAutosaveSession,
  loadPrefs,
  saveAutosaveSession,
  savePrefs,
} from './storage.js';

const MAX_UNDO = 50;

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class StudioStore {
  constructor(bridge) {
    this.bridge = bridge;
    this.listeners = new Map();
    const prefs = loadPrefs();

    // Workspace & Shell State
    this.projectName = 'untitled_01';
    this.activeView = 'compose'; // compose | synth | modular | sfx | sampler | mixer
    this.noteLens = 'piano';     // piano | step | tracker
    this.theme = prefs.theme === 'light' ? 'light' : 'dark';
    const isOverlayViewport = typeof window !== 'undefined' && window.innerWidth <= 1100;
    this.browserOpen = isOverlayViewport ? false : (prefs.browserOpen !== undefined ? prefs.browserOpen : true);
    this.inspectorOpen = isOverlayViewport ? false : (prefs.inspectorOpen !== undefined ? prefs.inspectorOpen : window.innerWidth >= 1360);
    this.deviceStripOpen = typeof window !== 'undefined' ? window.innerWidth > 700 : true;
    this.pianoDrawerOpen = false;
    this.typingPianoArmed = true;
    this.browserTab = 'all'; // all | songs | patches | sfx | samples
    this.browserQuery = '';
    this.sfxTagFilter = 'All';

    // Transport & Editing Controls
    this.playing = false;
    this.songMode = false;
    this.loopEnabled = true;
    this.followPlayhead = true;
    this.keyOctave = 3; // C3..B4
    this.scaleName = 'D Minor';
    this.foldScale = false;
    this.showGhostNotes = true;
    this.paintBrushMode = false;
    this.pianoEraseMode = false;
    this.pianoSubLane = 'vel'; // vel | fx | none
    this.lastGateSteps = 1;
    this.editStep = 1;
    this.autoAuditionSfx = true;
    this.masterGain = 0.90;

    // Selection State (Drives Right Context Inspector & Bottom Device Strip)
    this.selectedTrack = 0;
    this.selectedStep = null;       // { pat, trk, stp } | null
    this.selectedModuleSlot = null; // number | null
    this.selectedCableKey = null;   // "srcM:srcP->dstM:dstP" | null
    this.activeSampleSlot = 0;
    this.activeSfxIdx = 0;
    this.selectedTable = 0;
    this.inspectorMode = 'track';   // track | step | module | cable | sfx | sample | master

    // Project Data
    this.rack = { modules: [], cables: [], positions: {} };
    this.song = null;
    this.sfxBank = [];
    this.sfxHistory = []; // 8-take clickable mutation strip: [{ params, label, ts }]
    this.gbaSynth = {
      name: 'Init Pulse',
      presetId: 0,
      params: [],
      wave: [],
      holdDrone: false,
      autoAudition: true,
    };
    this.gbaSynthHistory = []; // 8-take clickable history strip for GBA Synth Studio
    this.userGbaSynths = [];   // Saved user GBA synth noises/patches
    this.samples = [];
    this.samplePcm = new Array(8).fill(null); // Cached Float32Array per slot for lossless undo + IndexedDB
    this.userPatches = [];
    this.userSongs = [];

    // History & Status
    this.undoStack = [];
    this.redoStack = [];
    this.saveStatus = 'Ready';
    this.audioArmed = false;
    this.audioMode = 'standby';
    this.audioSampleRate = 48000;
    this.wasmSizeBytes = 0;
    this.clipHoldL = false;
    this.clipHoldR = false;

    // High-frequency live telemetry (read by 60fps RAF loop — never triggers full DOM rebuilds)
    this.telemetry = {
      scope: new Float32Array(256),
      telem: new Float32Array(24),
      levels: new Float32Array(36),
    };

    this._autosaveTimer = null;
    this._coalesceTimers = new Map();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }

  emit(event, payload) {
    const set = this.listeners.get(event);
    if (set) for (const fn of set) fn(payload);
  }

  setInfo(text) {
    this.emit('info', text);
  }

  toast(message, tone = 'neutral') {
    this.emit('toast', { message, tone });
  }

  // ── Boot & Hydration ────────────────────────────────────────────────────────────────────────

  async initFromWasm(boot) {
    this.wasmSizeBytes = boot.wasmSizeBytes;
    this.rack = unpackRackSnapshot(boot.rack);
    this.song = unpackSongSnapshot(boot.song);
    this.samples = unpackSamplesMeta(boot.samplesMeta, DEFAULT_SAMPLE_NAMES);
    this.refreshAllSamplePcmFromLocal();
    if (boot.gbaSynth) {
      this.gbaSynth.params = [...boot.gbaSynth.params];
      this.gbaSynth.wave = [...boot.gbaSynth.wave];
      this.gbaSynth.name = GBA_SYNTH_PRESETS[0].name;
      this.gbaSynth.presetId = 0;
      this.pushGbaSynthHistory(this.gbaSynth.params, this.gbaSynth.wave, this.gbaSynth.name);
    }

    // Seed all 12 SFX archetypes cleanly from WASM engine
    this.sfxBank = [];
    for (const p of SFX_PRESETS) {
      this.bridge.applyLocal({ type: 'sfx_load_preset', presetId: p.id });
      this.sfxBank.push({
        id: `fx_${p.id}_${Date.now()}`,
        name: p.name,
        tag: p.tag,
        params: this.bridge.readLocalSfx(),
      });
    }
    this.activeSfxIdx = 0;
    this.bridge.send({ type: 'sync_full_sfx', params: this.sfxBank[0].params });
    this.pushSfxHistory(this.sfxBank[0].params, this.sfxBank[0].name);

    // Check IndexedDB for saved session (restores lossless samples too!)
    const saved = await loadAutosaveSession();
    if (saved && (saved.version === 5 || saved.version === 6) && saved.song && saved.rack) {
      // Seamless v5 -> v6 migration: wire CH1 to Modular Rack by default if unlinked or empty from earlier test
      if (saved.version === 5) {
        const anyLinked = saved.song.tracks?.some((t) => t.rackLink);
        if (!anyLinked && saved.song.tracks?.[0]) saved.song.tracks[0].rackLink = true;
        if (!saved.rack.modules || saved.rack.modules.length === 0) {
          saved.rack = unpackRackSnapshot(boot.rack);
        }
        saved.version = 6;
      }
      this.restoreSnapshot(saved, { pushHistory: false, skipAutosave: false });
      this.saveStatus = 'Restored';
    } else {
      this.syncMasterToEngine();
      this.syncTransportToEngine(false);
    }

    // Wire bridge callbacks
    this.bridge.onTelemetry = (scope, telem, levels) => {
      this.telemetry.scope = scope;
      this.telemetry.telem = telem;
      this.telemetry.levels = levels;
      if (telem[18] > 0.995) this.clipHoldL = true;
      if (telem[19] > 0.995) this.clipHoldR = true;
      // Sync engine-side play stop (non-loop end)
      if (this.playing && telem[4] < 0.5 && this._playSyncGrace <= 0) {
        this.playing = false;
        this.emit('transport');
      }
      if (this._playSyncGrace > 0) this._playSyncGrace--;
    };

    this.bridge.onStatusChange = (armed, sr, mode = 'worklet') => {
      this.audioArmed = armed;
      this.audioSampleRate = sr;
      this.audioMode = mode || this.audioMode;
      this.emit('audio');
    };

    this.bridge.onWaveRam = (slot, wave) => {
      const m = this.rack.modules.find((x) => x.slot === slot);
      if (m) {
        m.wave = [...wave];
        this.emit('rack');
      }
    };

    this.bridge.onCh3WaveRam = (wave) => {
      if (this.song) {
        this.song.ch3Wave = [...wave];
        this.emit('song');
      }
    };

    this.syncKeyTarget();
    this.pushUndoState('Initial Session');
  }

  refreshAllSamplePcmFromLocal() {
    for (let i = 0; i < 8; i++) {
      const s = this.samples[i];
      if (s && s.active && s.len > 0) {
        this.samplePcm[i] = this.bridge.readSamplePcm(i, s.len);
      } else {
        this.samplePcm[i] = null;
      }
    }
  }

  refreshSampleSlotFromLocal(slot, customName = null) {
    const names = this.samples.map((s) => s.name);
    if (customName) names[slot] = customName;
    this.samples = unpackSamplesMeta(this.bridge.readLocalSamplesMeta(), names);
    const s = this.samples[slot];
    this.samplePcm[slot] = s && s.active && s.len > 0 ? this.bridge.readSamplePcm(slot, s.len) : null;
  }

  // ── Snapshot, Coalesced Undo/Redo & IndexedDB Autosave ──────────────────────────────────────

  captureSnapshot() {
    return {
      version: 6,
      savedAt: Date.now(),
      projectName: this.projectName,
      masterGain: this.masterGain,
      scaleName: this.scaleName,
      rack: deepClone(this.rack),
      song: deepClone(this.song),
      sfxBank: deepClone(this.sfxBank),
      activeSfxIdx: this.activeSfxIdx,
      gbaSynth: deepClone({
        name: this.gbaSynth.name,
        presetId: this.gbaSynth.presetId,
        params: this.gbaSynth.params,
        wave: this.gbaSynth.wave,
      }),
      userGbaSynths: deepClone(this.userGbaSynths),
      activeSampleSlot: this.activeSampleSlot,
      userPatches: deepClone(this.userPatches),
      userSongs: deepClone(this.userSongs),
      samples: deepClone(this.samples),
      // Keep Float32Array references intact (immutable per edit) for fast in-memory undo & native IndexedDB structured clone!
      samplePcm: this.samplePcm.map((p) => (p ? p : null)),
    };
  }

  pushUndoState(label = 'Edit') {
    const snap = this.captureSnapshot();
    this.undoStack.push({ label, ts: Date.now(), snap });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.emit('history');
  }

  markDirty(label = 'Edit', { coalesceKey = null } = {}) {
    this.saveStatus = 'Unsaved';
    this.emit('saveStatus');

    if (coalesceKey) {
      clearTimeout(this._coalesceTimers.get(coalesceKey));
      this._coalesceTimers.set(
        coalesceKey,
        setTimeout(() => {
          this._coalesceTimers.delete(coalesceKey);
          this.pushUndoState(label);
        }, 420)
      );
    } else {
      this.pushUndoState(label);
    }

    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = setTimeout(async () => {
      this.saveStatus = 'Saving…';
      this.emit('saveStatus');
      const ok = await saveAutosaveSession(this.captureSnapshot());
      this.saveStatus = ok ? 'Saved' : 'Local Only';
      this.emit('saveStatus');
    }, 900);
  }

  undo() {
    if (this.undoStack.length <= 1) {
      this.toast('Nothing to undo');
      return;
    }
    const popped = this.undoStack.pop();
    this.redoStack.push(popped);
    const prev = this.undoStack[this.undoStack.length - 1];
    this.restoreSnapshot(prev.snap, { pushHistory: false });
    this.toast(`Undid: ${popped.label}`);
    this.emit('history');
  }

  redo() {
    if (this.redoStack.length === 0) {
      this.toast('Nothing to redo');
      return;
    }
    const next = this.redoStack.pop();
    this.undoStack.push(next);
    this.restoreSnapshot(next.snap, { pushHistory: false });
    this.toast(`Redid: ${next.label}`);
    this.emit('history');
  }

  jumpToHistory(index) {
    if (index < 0 || index >= this.undoStack.length) return;
    while (this.undoStack.length - 1 > index) {
      this.redoStack.push(this.undoStack.pop());
    }
    const target = this.undoStack[this.undoStack.length - 1];
    this.restoreSnapshot(target.snap, { pushHistory: false });
    this.toast(`Jumped to: ${target.label}`);
    this.emit('history');
  }

  restoreSnapshot(data, { pushHistory = true, skipAutosave = false } = {}) {
    if (!data) return;
    this.projectName = data.projectName || 'untitled_01';
    this.masterGain = data.masterGain ?? 0.90;
    if (data.scaleName) this.scaleName = data.scaleName;
    if (data.rack) this.rack = deepClone(data.rack);
    if (data.song) {
      this.song = deepClone(data.song);
      if (this.song.loopStartBar === undefined) this.song.loopStartBar = 0;
      if (this.song.loopEndBar === undefined) this.song.loopEndBar = this.song.songLen || 4;
      if (!Array.isArray(this.song.ch3Wave) || this.song.ch3Wave.length !== 32) {
        this.song.ch3Wave = [15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
      }
    }
    if (Array.isArray(data.sfxBank) && data.sfxBank.length > 0) {
      this.sfxBank = deepClone(data.sfxBank);
      this.activeSfxIdx = Math.max(0, Math.min(this.sfxBank.length - 1, data.activeSfxIdx || 0));
    }
    if (data.gbaSynth && Array.isArray(data.gbaSynth.params) && data.gbaSynth.params.length === 38) {
      this.gbaSynth.name = data.gbaSynth.name || 'Custom GBA Sound';
      this.gbaSynth.presetId = data.gbaSynth.presetId ?? -1;
      this.gbaSynth.params = [...data.gbaSynth.params];
      this.gbaSynth.wave = Array.isArray(data.gbaSynth.wave) && data.gbaSynth.wave.length === 32
        ? [...data.gbaSynth.wave]
        : this.gbaSynth.wave;
      this.gbaSynth.holdDrone = false;
    }
    if (Array.isArray(data.userGbaSynths)) this.userGbaSynths = deepClone(data.userGbaSynths);
    if (Array.isArray(data.userPatches)) this.userPatches = deepClone(data.userPatches);
    if (Array.isArray(data.userSongs)) this.userSongs = deepClone(data.userSongs);

    // Restore Sample Bank PCM + Metadata cleanly to WASM engine!
    if (Array.isArray(data.samples)) {
      const names = data.samples.map((s, i) => s?.name || DEFAULT_SAMPLE_NAMES[i]);
      const cmds = [];
      for (let i = 0; i < 8; i++) {
        const s = data.samples[i];
        const pcmRaw = data.samplePcm?.[i]
          || (s?.pcm16b64 ? decodePcm16Base64(s.pcm16b64) : null)
          || (s?.pcm8b64 ? decodeLegacyPcm8Base64(s.pcm8b64) : null);

        if (s && s.active && pcmRaw && pcmRaw.length > 0) {
          const f32 = pcmRaw instanceof Float32Array ? pcmRaw : new Float32Array(pcmRaw);
          this.samplePcm[i] = f32;
          cmds.push({ type: 'sample_load_pcm', slot: i, pcm: f32, sampleRate: s.sampleRate || 22050 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 0, value: s.trimStart ?? 0 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 1, value: s.trimEnd ?? 1 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 2, value: s.loopEnabled ? 1 : 0 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 3, value: s.loopStart ?? 0 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 4, value: s.loopEnd ?? 1 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 5, value: s.rootNote ?? 60 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 6, value: s.gbaBits ?? 8 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 7, value: s.gbaRate ?? 16384 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 8, value: s.gain ?? 1 });
          cmds.push({ type: 'sample_set_param', slot: i, paramId: 9, value: s.reverse ? 1 : 0 });
        } else if (s && !s.active) {
          this.samplePcm[i] = null;
          cmds.push({ type: 'sample_process', slot: i, op: 3 });
        }
      }
      for (const c of cmds) this.bridge.send(c);
      this.samples = unpackSamplesMeta(this.bridge.readLocalSamplesMeta(), names);
      if (data.activeSampleSlot !== undefined) this.activeSampleSlot = data.activeSampleSlot & 7;
    }

    // Single-message batched sync for Song, Rack, SFX, Master & Transport!
    this.bridge.send({ type: 'sync_full_rack', rack: this.rack });
    this.bridge.send({ type: 'sync_full_song', song: this.song });
    const curSfx = this.sfxBank[this.activeSfxIdx];
    if (curSfx) this.bridge.send({ type: 'sync_full_sfx', params: curSfx.params });
    if (this.gbaSynth.params.length === 38) {
      this.bridge.send({ type: 'sync_full_gba_synth', params: this.gbaSynth.params, wave: this.gbaSynth.wave });
    }
    this.syncMasterToEngine();
    this.syncTransportToEngine(false);

    if (pushHistory) this.pushUndoState('Load Project');
    if (!skipAutosave) {
      saveAutosaveSession(this.captureSnapshot()).then(() => {
        this.saveStatus = 'Saved';
        this.emit('saveStatus');
      });
    }
    this.emit('all');
  }

  exportProjectJson() {
    const snap = this.captureSnapshot();
    const portableSamples = snap.samples.map((s, i) => ({
      ...s,
      pcm16b64: s.active && snap.samplePcm[i] ? encodePcm16Base64(snap.samplePcm[i]) : '',
    }));
    delete snap.samplePcm;
    snap.samples = portableSamples;
    snap.app = 'AUDIO_SEQUENCER_STUDIO';
    return JSON.stringify(snap, null, 2);
  }

  async resetAutosave() {
    await clearAutosaveSession();
    this.toast('Cleared browser autosave');
  }

  // ── Engine Synchronization Helpers ──────────────────────────────────────────────────────────

  syncMasterToEngine() {
    if (!this.song) return;
    this.bridge.send({
      type: 'set_master',
      gain: this.masterGain,
      echoMix: this.song.echoMix ?? 0.16,
      gbaBits: this.song.gbaBits ?? 12,
      gbaRate: this.song.gbaRate ?? 32768,
    });
  }

  syncTransportToEngine(resetOnPlay = false) {
    if (!this.song) return;
    this._playSyncGrace = 10;
    this.bridge.send({
      type: 'seq_set_transport',
      playing: this.playing,
      resetOnPlay,
      songMode: this.songMode,
      loopEnabled: this.loopEnabled,
      activePattern: this.song.activePattern,
      stepCount: this.song.stepCount,
      bpm: this.song.bpm,
      swing: this.song.swing,
      loopStartBar: this.song.loopStartBar ?? 0,
      loopEndBar: this.song.loopEndBar ?? this.song.songLen ?? 4,
    });
    this.emit('transport');
  }

  syncKeyTarget() {
    let target = 1 + this.selectedTrack;
    if (this.activeView === 'modular') target = 0;
    else if (this.activeView === 'synth') target = 9;
    else if (this.activeView === 'sfx') target = 7;
    else if (this.activeView === 'sampler') target = 8;
    this.bridge.send({ type: 'set_key_target', target });
    this.emit('keyTarget', target);
  }

  getRackLinkedTrack() {
    if (!this.song?.tracks) return -1;
    return this.song.tracks.findIndex((t) => t.rackLink);
  }

  setRackLinkedTrack(trkIdx) {
    if (!this.song?.tracks) return;
    const prev = this.getRackLinkedTrack();
    for (let t = 0; t < 6; t++) {
      this.song.tracks[t].rackLink = t === trkIdx;
    }
    if (trkIdx >= 0 && trkIdx < 6) {
      this.bridge.send({ type: 'seq_set_track_param', trk: trkIdx, param: 4, value: 1 });
    } else if (prev >= 0) {
      this.bridge.send({ type: 'seq_set_track_param', trk: prev, param: 4, value: 0 });
    }
    this.syncKeyTarget();
    this.markDirty(trkIdx >= 0 ? `Route CH${trkIdx + 1} → Modular Rack` : 'Unlink Modular Rack (Keys Only)');
    this.emit('song');
    this.emit('rack');
  }

  getKeyTargetLabel() {
    if (this.activeView === 'modular') {
      const lt = this.getRackLinkedTrack();
      return lt >= 0 ? `Modular (CH${lt + 1})` : 'Modular Rack';
    }
    if (this.activeView === 'synth') return `GBA Synth · ${this.gbaSynth.name || 'Custom'}`;
    if (this.activeView === 'sfx') return `SFX · ${this.sfxBank[this.activeSfxIdx]?.name || 'Custom'}`;
    if (this.activeView === 'sampler') return `SMP-0${this.activeSampleSlot + 1} · ${this.samples[this.activeSampleSlot]?.name || ''}`;
    const names = ['CH1 Pulse 1', 'CH2 Pulse 2', 'CH3 Wave RAM', 'CH4 Noise', 'CH5 DMA A', 'CH6 DMA B'];
    if (this.song?.tracks[this.selectedTrack]?.rackLink) return `CH${this.selectedTrack + 1} → Modular`;
    return names[this.selectedTrack] || 'CH1';
  }

  // ── View & Panel Navigation ─────────────────────────────────────────────────────────────────

  setView(view) {
    if (!['compose', 'synth', 'modular', 'sfx', 'sampler', 'mixer'].includes(view)) return;
    if (this.activeView === 'synth' && view !== 'synth' && this.gbaSynth.holdDrone) {
      this.gbaSynth.holdDrone = false;
      this.bridge.fireLive({ type: 'gba_set_hold', on: false });
    }
    this.activeView = view;
    if (view === 'modular') this.inspectorMode = this.selectedCableKey ? 'cable' : (this.selectedModuleSlot !== null ? 'module' : 'master');
    else if (view === 'synth') this.inspectorMode = 'gbaSynth';
    else if (view === 'sfx') this.inspectorMode = 'sfx';
    else if (view === 'sampler') this.inspectorMode = 'sample';
    else if (view === 'mixer') this.inspectorMode = 'master';
    else this.inspectorMode = this.selectedStep ? 'step' : 'track';
    this.syncKeyTarget();
    this.emit('view', view);
    this.emit('selection');
  }

  setNoteLens(lens) {
    if (!['piano', 'step', 'tracker'].includes(lens)) return;
    this.noteLens = lens;
    this.emit('view', this.activeView);
  }

  toggleTheme() {
    this.theme = this.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', this.theme);
    savePrefs({ theme: this.theme });
    this.emit('theme', this.theme);
  }

  toggleBrowser(force = null) {
    const next = force === null ? !this.browserOpen : !!force;
    this.browserOpen = next;
    const isOverlay = typeof window !== 'undefined' && window.innerWidth <= 1100;
    if (isOverlay && next) this.inspectorOpen = false;
    if (!isOverlay) savePrefs({ browserOpen: this.browserOpen });
    this.emit('layout');
  }

  toggleInspector(force = null) {
    const next = force === null ? !this.inspectorOpen : !!force;
    this.inspectorOpen = next;
    const isOverlay = typeof window !== 'undefined' && window.innerWidth <= 1100;
    if (isOverlay && next) this.browserOpen = false;
    if (!isOverlay) savePrefs({ inspectorOpen: this.inspectorOpen });
    this.emit('layout');
  }

  toggleDeviceStrip(force = null) {
    this.deviceStripOpen = force === null ? !this.deviceStripOpen : !!force;
    this.emit('layout');
  }

  togglePianoDrawer(force = null) {
    this.pianoDrawerOpen = force === null ? !this.pianoDrawerOpen : !!force;
    this.emit('layout');
  }

  toggleTypingPiano(force = null) {
    this.typingPianoArmed = force === null ? !this.typingPianoArmed : !!force;
    if (!this.typingPianoArmed) this.bridge.releaseAllNotes();
    this.emit('layout');
  }

  // ── Transport Actions ───────────────────────────────────────────────────────────────────────

  async togglePlay() {
    this.bridge.unlockAudioGesture();
    try {
      await this.bridge.ensureAudio();
    } catch (err) {
      console.error('[Audio Sequencer] Audio arm failed:', err);
      this.toast(`Audio failed to start: ${err?.message || err}`, 'danger');
      return;
    }
    this.playing = !this.playing;
    this.syncTransportToEngine(false);
  }

  async stopAndReturn() {
    this.bridge.unlockAudioGesture();
    try {
      await this.bridge.ensureAudio();
    } catch (err) {
      console.error('[Audio Sequencer] Audio arm failed:', err);
    }
    this.playing = false;
    const startBar = this.songMode ? (this.song.loopStartBar ?? 0) : 0;
    this.bridge.send({ type: 'seq_seek', bar: startBar, step: 0 });
    this.syncTransportToEngine(false);
  }

  seekTo(bar, step = 0) {
    this.bridge.send({ type: 'seq_seek', bar, step });
    if (this.songMode && this.song) {
      const pat = this.song.songOrder[bar] ?? 0;
      if (pat !== this.song.activePattern) {
        this.song.activePattern = pat;
        this.emit('pattern');
      }
    }
  }

  panic() {
    this.playing = false;
    this.gbaSynth.holdDrone = false;
    this.bridge.releaseAllNotes();
    this.bridge.send({ type: 'panic' });
    this.clipHoldL = false;
    this.clipHoldR = false;
    this.emit('transport');
    this.emit('gbaSynth');
    this.toast('Panic — all voices silenced', 'danger');
  }

  // ── Selection Actions ───────────────────────────────────────────────────────────────────────

  selectTrack(trk) {
    this.selectedTrack = Math.max(0, Math.min(5, trk));
    this.selectedStep = null;
    this.inspectorMode = 'track';
    this.syncKeyTarget();
    this.emit('selection');
  }

  selectStep(pat, trk, stp) {
    this.selectedTrack = trk;
    this.selectedStep = { pat, trk, stp };
    this.inspectorMode = 'step';
    this.syncKeyTarget();
    this.emit('selection');
  }

  selectModule(slot) {
    this.selectedModuleSlot = slot;
    this.selectedCableKey = null;
    this.inspectorMode = slot !== null ? 'module' : 'master';
    this.emit('selection');
  }

  selectCable(key) {
    this.selectedCableKey = key;
    this.selectedModuleSlot = null;
    this.inspectorMode = key ? 'cable' : 'master';
    this.emit('selection');
  }

  selectSample(slot, { switchView = false } = {}) {
    this.activeSampleSlot = Math.max(0, Math.min(7, slot));
    this.bridge.send({ type: 'sample_set_active', slot: this.activeSampleSlot });
    if (switchView) {
      this.setView('sampler');
    } else {
      this.inspectorMode = 'sample';
      this.syncKeyTarget();
      this.emit('selection');
    }
  }

  selectSfx(idx, { switchView = false, fire = false } = {}) {
    if (idx < 0 || idx >= this.sfxBank.length) return;
    this.activeSfxIdx = idx;
    const item = this.sfxBank[idx];
    this.bridge.send({ type: 'sync_full_sfx', params: item.params });
    if (fire) this.bridge.fireLive({ type: 'sfx_trigger' });
    if (switchView) {
      this.setView('sfx');
    } else {
      this.emit('sfx');
      this.emit('selection');
    }
  }

  pushSfxHistory(params, label = 'Take') {
    this.sfxHistory.unshift({ params: [...params], label, ts: Date.now() });
    if (this.sfxHistory.length > 8) this.sfxHistory.pop();
    this.emit('sfx');
  }

  pushGbaSynthHistory(params, wave, label = 'Take') {
    this.gbaSynthHistory.unshift({ params: [...params], wave: [...wave], label, ts: Date.now() });
    if (this.gbaSynthHistory.length > 8) this.gbaSynthHistory.pop();
    this.emit('gbaSynth');
  }

  async loadGbaSynthPreset(presetId, { fire = true, switchView = false } = {}) {
    const res = await this.bridge.request({ type: 'gba_load_preset', presetId });
    if (!res?.params) return;
    const meta = GBA_SYNTH_PRESETS[presetId] || GBA_SYNTH_PRESETS[0];
    this.gbaSynth.name = meta.name;
    this.gbaSynth.presetId = presetId;
    this.gbaSynth.params = [...res.params];
    this.gbaSynth.wave = [...res.wave];
    this.pushGbaSynthHistory(res.params, res.wave, meta.name);
    this.markDirty(`GBA Synth Preset: ${meta.name}`);
    if (switchView) this.setView('synth');
    else this.emit('gbaSynth');
    if (fire) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
  }

  saveGbaSynthToBank(name) {
    const clean = (name || `GBA Noise ${this.userGbaSynths.length + 1}`).trim();
    this.gbaSynth.name = clean;
    this.userGbaSynths.push({
      id: `ugs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      params: [...this.gbaSynth.params],
      wave: [...this.gbaSynth.wave],
    });
    this.markDirty(`Save GBA Synth: ${clean}`);
    this.emit('gbaSynth');
    this.toast(`Saved "${clean}" to GBA Synth Library`, 'success');
  }

  loadUserGbaSynth(id, { fire = true, switchView = true } = {}) {
    const item = this.userGbaSynths.find((x) => x.id === id);
    if (!item) return;
    this.gbaSynth.name = item.name;
    this.gbaSynth.presetId = -1;
    this.gbaSynth.params = [...item.params];
    this.gbaSynth.wave = [...item.wave];
    this.bridge.send({ type: 'sync_full_gba_synth', params: this.gbaSynth.params, wave: this.gbaSynth.wave });
    this.pushGbaSynthHistory(item.params, item.wave, item.name);
    this.markDirty(`Load GBA Synth: ${item.name}`);
    if (switchView) this.setView('synth');
    else this.emit('gbaSynth');
    if (fire) this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
  }

  async bounceGbaSynthToSample(targetSlot = null, assignTrack = null) {
    const slot = targetSlot !== null ? targetSlot : this.findFreeSampleSlot();
    const label = (this.gbaSynth.name || 'GBA Noise').slice(0, 18);
    await this.bridge.request({ type: 'gba_bounce_sample', slot });
    this.refreshSampleSlotFromLocal(slot, label);
    this.activeSampleSlot = slot;
    this.bridge.send({ type: 'sample_set_active', slot });
    if (assignTrack === 4 || assignTrack === 5) {
      this.song.tracks[assignTrack].p0 = 6 + slot;
      this.bridge.send({ type: 'seq_set_track_param', trk: assignTrack, param: 5, value: 6 + slot });
      this.markDirty(`Bake GBA Synth → SMP-0${slot + 1} (CH${assignTrack + 1})`);
      this.toast(`Baked "${label}" to SMP-0${slot + 1} & assigned to CH${assignTrack + 1}!`, 'success');
    } else {
      this.markDirty(`Bake GBA Synth → SMP-0${slot + 1}`);
      this.toast(`Baked "${label}" into SMP-0${slot + 1} (ready for Sampler / CH5 / CH6)`, 'success');
    }
    this.emit('samples');
    this.emit('song');
    return slot;
  }

  // ── High-Level Asset Creators ───────────────────────────────────────────────────────────────

  async loadFactorySong(songId) {
    const snap = await this.bridge.request({ type: 'load_factory_song', songId });
    this.song = unpackSongSnapshot(snap);
    const meta = FACTORY_SONGS[songId];
    if (meta?.key) this.scaleName = meta.key;
    this.selectedStep = null;
    this.syncMasterToEngine();
    this.syncTransportToEngine(true);
    this.markDirty(`Load Song: ${meta?.name || songId}`);
    this.emit('song');
    this.emit('selection');
  }

  async newBlankSong(bpm = 132) {
    const snap = await this.bridge.request({ type: 'seq_new_blank_song', bpm });
    this.song = unpackSongSnapshot(snap);
    this.selectedStep = null;
    this.syncMasterToEngine();
    this.syncTransportToEngine(true);
    this.markDirty('New Blank Song');
    this.emit('song');
    this.emit('selection');
  }

  saveCurrentSongToBank(name) {
    const clean = (name || `Song ${this.userSongs.length + 1}`).trim();
    this.userSongs.push({
      id: `usng_${Date.now()}`,
      name: clean,
      scaleName: this.scaleName,
      song: deepClone(this.song),
    });
    this.markDirty(`Save Song: ${clean}`);
    this.emit('song');
    this.toast(`Saved song "${clean}"`, 'success');
  }

  loadUserSong(id) {
    const entry = this.userSongs.find((s) => s.id === id);
    if (!entry) return;
    this.song = deepClone(entry.song);
    if (entry.scaleName) this.scaleName = entry.scaleName;
    this.bridge.send({ type: 'sync_full_song', song: this.song });
    this.syncMasterToEngine();
    this.syncTransportToEngine(true);
    this.markDirty(`Load Song: ${entry.name}`);
    this.emit('song');
    this.emit('selection');
  }

  async loadFactoryPatch(presetId) {
    const snap = await this.bridge.request({ type: 'load_factory_patch', presetId });
    this.rack = unpackRackSnapshot(snap);
    this.selectedModuleSlot = null;
    this.selectedCableKey = null;
    this.markDirty(`Load Patch #${presetId + 1}`);
    this.emit('rack');
    this.emit('selection');
  }

  async loadInitPatch() {
    const snap = await this.bridge.request({ type: 'load_init_patch' });
    this.rack = unpackRackSnapshot(snap);
    this.selectedModuleSlot = null;
    this.selectedCableKey = null;
    this.markDirty('New Init Patch');
    this.emit('rack');
    this.emit('selection');
  }

  saveCurrentPatchToBank(name) {
    const clean = (name || `Patch ${this.userPatches.length + 1}`).trim();
    this.userPatches.push({
      id: `upat_${Date.now()}`,
      name: clean,
      rack: deepClone(this.rack),
    });
    this.markDirty(`Save Patch: ${clean}`);
    this.emit('rack');
    this.toast(`Saved patch "${clean}"`, 'success');
  }

  loadUserPatch(id) {
    const entry = this.userPatches.find((p) => p.id === id);
    if (!entry) return;
    this.rack = deepClone(entry.rack);
    this.bridge.send({ type: 'sync_full_rack', rack: this.rack });
    this.selectedModuleSlot = null;
    this.selectedCableKey = null;
    this.markDirty(`Load Patch: ${entry.name}`);
    this.emit('rack');
    this.emit('selection');
  }

  createNewSfx({ presetId = null, random = false, name = null, tag = 'Custom' } = {}) {
    let params;
    let finalName = name;
    let finalTag = tag;
    if (random) {
      const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
      const res = this.bridge.applyLocal({ type: 'sfx_randomize', seed });
      params = res.params;
      finalName = finalName || `GBA FX ${this.sfxBank.length + 1}`;
    } else if (presetId !== null) {
      const meta = SFX_PRESETS[presetId] || SFX_PRESETS[0];
      const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
      this.bridge.applyLocal({ type: 'sfx_load_preset', presetId });
      const res = this.bridge.applyLocal({ type: 'sfx_mutate', seed });
      params = res.params;
      finalName = finalName || `${meta.name} ${this.sfxBank.length + 1}`;
      finalTag = meta.tag;
    } else {
      params = [...BLANK_SFX_PARAMS];
      finalName = finalName || `Blank SFX ${this.sfxBank.length + 1}`;
    }
    this.sfxBank.push({ id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: finalName, tag: finalTag, params });
    this.activeSfxIdx = this.sfxBank.length - 1;
    this.bridge.send({ type: 'sync_full_sfx', params });
    this.bridge.fireLive({ type: 'sfx_trigger' });
    this.pushSfxHistory(params, finalName);
    this.markDirty(`Create SFX: ${finalName}`);
    this.emit('sfx');
    this.emit('selection');
  }

  findFreeSampleSlot() {
    const empty = this.samples.findIndex((s) => !s.active);
    return empty !== -1 ? empty : this.activeSampleSlot;
  }

  async bounceSfxToSample(targetSlot = null) {
    const slot = targetSlot !== null ? targetSlot : this.findFreeSampleSlot();
    const sfxName = this.sfxBank[this.activeSfxIdx]?.name || 'SFX';
    await this.bridge.request({ type: 'sample_bounce_sfx', slot });
    this.refreshSampleSlotFromLocal(slot, `${sfxName} Smp`);
    this.activeSampleSlot = slot;
    this.bridge.send({ type: 'sample_set_active', slot });
    this.markDirty(`Bounce SFX → SMP-0${slot + 1}`);
    this.emit('samples');
    this.emit('song'); // refreshes DMA dropdown labels
    this.toast(`Bounced "${sfxName}" to SMP-0${slot + 1}`, 'success');
    return slot;
  }

  async bounceRackToSample(targetSlot = null, midiNote = 60) {
    const slot = targetSlot !== null ? targetSlot : this.findFreeSampleSlot();
    await this.bridge.request({ type: 'sample_bounce_rack', slot, midiNote });
    this.refreshSampleSlotFromLocal(slot, `Rack Bounce ${slot + 1}`);
    this.activeSampleSlot = slot;
    this.bridge.send({ type: 'sample_set_active', slot });
    this.markDirty(`Bounce Modular → SMP-0${slot + 1}`);
    this.emit('samples');
    this.emit('song');
    this.toast(`Bounced Modular Rack to SMP-0${slot + 1}`, 'success');
    return slot;
  }

  // ── Bulk Pattern Utilities (UI + MCP) ───────────────────────────────────────────────────────

  transposeTrack(pat, trk, semitones) {
    if (!this.song) return 0;
    const p = Math.max(0, Math.min(7, Math.round(pat)));
    const t = Math.max(0, Math.min(5, Math.round(trk)));
    const st = Math.round(semitones || 0);
    if (st === 0) return 0;
    const row = this.song.patterns[p]?.[t];
    if (!row) return 0;
    let changed = 0;
    for (let s = 0; s < 32; s++) {
      const c = row[s];
      if (!c?.active) continue;
      c.note = Math.max(24, Math.min(96, (c.note || 60) + st));
      this.bridge.send({
        type: 'seq_set_step', pat: p, trk: t, stp: s,
        active: true, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent,
      });
      changed++;
    }
    if (changed > 0) {
      this.markDirty(`Transpose CH${t + 1} (${st > 0 ? '+' : ''}${st} st)`);
      this.emit('pattern');
    }
    return changed;
  }

  clearTrack(pat, trk) {
    if (!this.song) return 0;
    const p = Math.max(0, Math.min(7, Math.round(pat)));
    const t = Math.max(0, Math.min(5, Math.round(trk)));
    const row = this.song.patterns[p]?.[t];
    if (!row) return 0;
    let cleared = 0;
    for (let s = 0; s < 32; s++) {
      const c = row[s];
      if (!c) continue;
      if (c.active || c.fxCmd || c.fxVal) cleared++;
      c.active = false;
      c.fxCmd = 0;
      c.fxVal = 0;
      this.bridge.send({
        type: 'seq_set_step', pat: p, trk: t, stp: s,
        active: false, note: c.note || 60, vel: c.vel || 100, gateSteps: c.gate || 1, accent: false,
      });
      this.bridge.send({ type: 'seq_set_step_fx', pat: p, trk: t, stp: s, fxCmd: 0, fxVal: 0 });
    }
    this.markDirty(`Clear CH${t + 1} Pattern`);
    this.emit('pattern');
    return cleared;
  }

  mutatePattern(pat, trk, density = 0.35) {
    if (!this.song) return 0;
    const p = Math.max(0, Math.min(7, Math.round(pat)));
    const t = Math.max(0, Math.min(5, Math.round(trk)));
    const row = this.song.patterns[p]?.[t];
    if (!row) return 0;
    const stepCount = this.song.stepCount || 16;
    const dens = Math.max(0.05, Math.min(1, Number(density) || 0.35));
    const scaleOffsets = [0, 2, 3, 5, 7, 8, 10, 12];
    const baseNote = t === 2 ? 38 : t === 4 ? 36 : 62;
    let touched = 0;
    for (let s = 0; s < stepCount; s++) {
      const c = row[s];
      if (Math.random() < dens) {
        if (c.active && Math.random() < 0.35) {
          c.active = false;
        } else {
          c.active = true;
          const off = scaleOffsets[Math.floor(Math.random() * scaleOffsets.length)];
          c.note = Math.max(24, Math.min(96, baseNote + off));
          c.vel = Math.max(60, Math.min(127, 84 + Math.floor(Math.random() * 40)));
          c.gate = 1;
          c.accent = Math.random() < 0.2;
        }
        this.bridge.send({
          type: 'seq_set_step', pat: p, trk: t, stp: s,
          active: c.active, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent,
        });
        touched++;
      }
    }
    if (touched > 0) {
      this.markDirty(`Mutate CH${t + 1} Pattern`);
      this.emit('pattern');
    }
    return touched;
  }

  async newBlankProject() {
    this.playing = false;
    this.projectName = 'untitled_01';
    await this.loadInitPatch();
    await this.newBlankSong(128);
    this.sfxBank = [{ id: `fx_blank_${Date.now()}`, name: 'Blank SFX 1', tag: 'Custom', params: [...BLANK_SFX_PARAMS] }];
    this.activeSfxIdx = 0;
    this.bridge.send({ type: 'sync_full_sfx', params: this.sfxBank[0].params });
    this.userPatches = [];
    this.userSongs = [];
    this.markDirty('New Blank Project');
    this.emit('all');
    this.toast('Created blank project', 'success');
  }

  async newDemoProject() {
    this.playing = false;
    this.projectName = 'demo_01';
    await this.loadFactoryPatch(0);
    await this.loadFactorySong(0);
    this.sfxBank = [];
    for (const p of SFX_PRESETS) {
      this.bridge.applyLocal({ type: 'sfx_load_preset', presetId: p.id });
      this.sfxBank.push({ id: `fx_${p.id}_${Date.now()}`, name: p.name, tag: p.tag, params: this.bridge.readLocalSfx() });
    }
    this.activeSfxIdx = 0;
    this.bridge.send({ type: 'sync_full_sfx', params: this.sfxBank[0].params });
    this.markDirty('Load Demo Project');
    this.emit('all');
    this.toast('Loaded demo project', 'success');
  }
}
