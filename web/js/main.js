// Main bootstrap for Audio Sequencer.
// Wires SynthEngineBridge, StudioStore, InputRouter, Persistent 3-Zone Shell, 6 Studio Views,
// Twin PQC Security Modal, Live SSE MCP Action Bridge (100% parity with headless MCP), and 60fps Telemetry.

import { InputRouter } from './core/input.js';
import { startLiveBridge } from './core/live-bridge.js';
import {
  autoLayoutPositions,
  FACTORY_PATCHES,
  FACTORY_SONGS,
  GBA_HW_PROFILES,
  GBA_SYNTH_PRESETS,
  MODULE_SPECS,
  PAT_NAMES,
  SAMPLE_GEN_PRESETS,
  SFX_PRESETS,
  TRACK_SPECS,
  unpackRackSnapshot,
  unpackSongSnapshot,
} from './core/specs.js';
import { StudioStore } from './core/store.js';
import { SynthEngineBridge } from './core/wasm-bridge.js';
import { buildZip, triggerDownload } from './core/zip.js';
import { ProjectBrowser } from './ui/browser.js';
import { el } from './ui/controls.js';
import { ExportModal } from './ui/export-modal.js';
import { HeaderBar } from './ui/header.js';
import { ContextInspector } from './ui/inspector.js';
import { PianoDrawer } from './ui/keyboard.js';
import { CommandPalette } from './ui/palette.js';
import { createPqcSecurityModal } from './ui/pqc-modal.js';
import { ComposeView } from './views/compose-view.js';
import { MixerView } from './views/mixer-view.js';
import { ModularView } from './views/modular-view.js';
import { SamplerStudioView } from './views/sampler-view.js';
import { SfxStudioView } from './views/sfx-view.js';
import { SynthStudioView } from './views/synth-view.js';

const $ = (id) => document.getElementById(id);

function slug(str) {
  return String(str || 'audio').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'audio';
}

function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + chunk)));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeWavBytesToMonoFloat32(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 44) throw new Error('WAV buffer too small');
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 22050;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;
  let pos = 12;
  while (pos + 8 <= u8.byteLength) {
    const id = String.fromCharCode(u8[pos], u8[pos + 1], u8[pos + 2], u8[pos + 3]);
    const size = dv.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ' && body + 16 <= u8.byteLength) {
      audioFormat = dv.getUint16(body, true);
      numChannels = Math.max(1, dv.getUint16(body + 2, true));
      sampleRate = dv.getUint32(body + 4, true) || 22050;
      bitsPerSample = dv.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, u8.byteLength - body);
      break;
    }
    pos = body + size + (size & 1);
  }
  if (dataOffset < 0 || dataSize <= 0) throw new Error('WAV missing data chunk');
  const bps = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = bps * numChannels;
  const frames = Math.floor(dataSize / frameBytes);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const off = dataOffset + i * frameBytes + ch * bps;
      let v = 0;
      if (audioFormat === 3 && bitsPerSample === 32) v = dv.getFloat32(off, true);
      else if (bitsPerSample === 8) v = (u8[off] - 128) / 128;
      else if (bitsPerSample === 16) v = dv.getInt16(off, true) / 32768;
      else if (bitsPerSample === 24) {
        let s = u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16);
        if (s & 0x800000) s |= ~0xffffff;
        v = s / 8388608;
      } else if (bitsPerSample === 32) v = dv.getInt32(off, true) / 2147483648;
      sum += v;
    }
    mono[i] = Math.max(-1, Math.min(1, sum / numChannels));
  }
  return { pcm: mono, sampleRate };
}

function resolveSampleOp(op) {
  if (typeof op === 'number') return Math.round(op);
  const s = String(op || '').toLowerCase();
  if (s === 'normalize' || s === 'norm') return 0;
  if (s === 'reverse' || s === 'rev') return 1;
  if (s === 'crop' || s === 'trim') return 2;
  if (s === 'clear') return 3;
  if (s === 'fadeout' || s === 'fade_out' || s === 'fade') return 4;
  return 0;
}

const EXPORT_MODE_MAP = { sfx: 0, pattern: 1, song: 2, modular: 3, sample: 4, stem: 5, synth: 6 };

function buildLiveActions({ store, bridge, modularView, composeView }) {
  const getStateSummary = () => {
    const activePat = store.song.activePattern;
    const patGrid = store.song.patterns[activePat];
    const activeNotesPerTrack = patGrid.map((row) => row.slice(0, store.song.stepCount).filter((c) => c.active).length);
    return {
      mode: 'live-ui',
      projectName: store.projectName,
      ui: {
        activeView: store.activeView,
        noteLens: store.noteLens,
        theme: store.theme,
        browserOpen: store.browserOpen,
        inspectorOpen: store.inspectorOpen,
        deviceStripOpen: store.deviceStripOpen,
        pianoDrawerOpen: store.pianoDrawerOpen,
        typingPianoArmed: store.typingPianoArmed,
        keyOctave: store.keyOctave,
        scaleName: store.scaleName,
        foldScale: store.foldScale,
        showGhostNotes: store.showGhostNotes,
        pianoSubLane: store.pianoSubLane,
      },
      selection: {
        selectedTrack: store.selectedTrack,
        selectedStep: store.selectedStep,
        selectedModuleSlot: store.selectedModuleSlot,
        selectedCableKey: store.selectedCableKey,
        activeSampleSlot: store.activeSampleSlot,
        activeSfxIdx: store.activeSfxIdx,
        selectedTable: store.selectedTable,
      },
      transport: {
        playing: store.playing,
        songMode: store.songMode,
        loopEnabled: store.loopEnabled,
        bpm: store.song.bpm,
        swing: store.song.swing,
        activePattern: activePat,
        activePatternName: PAT_NAMES[activePat],
        stepCount: store.song.stepCount,
        songLen: store.song.songLen,
        loopStartBar: store.song.loopStartBar,
        loopEndBar: store.song.loopEndBar,
        songOrder: store.song.songOrder.slice(0, store.song.songLen),
      },
      master: {
        masterGain: store.masterGain,
        echoMix: store.song.echoMix,
        gbaBits: store.song.gbaBits,
        gbaRate: store.song.gbaRate,
      },
      counts: {
        activeNotesPerTrack,
        rackModules: store.rack.modules.length,
        rackCables: store.rack.cables.length,
        sfxCount: store.sfxBank.length,
        activeSamples: store.samples.filter((s) => s.active).length,
        userSongs: store.userSongs.length,
        userPatches: store.userPatches.length,
        userSynths: store.userGbaSynths.length,
        undoDepth: store.undoStack.length,
        redoDepth: store.redoStack.length,
      },
      activeSfx: store.sfxBank[store.activeSfxIdx]
        ? { idx: store.activeSfxIdx, name: store.sfxBank[store.activeSfxIdx].name, tag: store.sfxBank[store.activeSfxIdx].tag }
        : null,
      activeSynth: { name: store.gbaSynth.name, presetId: store.gbaSynth.presetId, holdDrone: store.gbaSynth.holdDrone },
      activeSample: store.samples[store.activeSampleSlot] || null,
    };
  };

  return {
    __read_resource: ({ uri }) => {
      if (uri === 'sequencer://state') return getStateSummary();
      if (uri === 'sequencer://song') return store.song;
      if (uri === 'sequencer://rack') return store.rack;
      if (uri === 'sequencer://sfx') return { activeSfxIdx: store.activeSfxIdx, bank: store.sfxBank, history: store.sfxHistory };
      if (uri === 'sequencer://samples') return { activeSampleSlot: store.activeSampleSlot, slots: store.samples };
      if (uri === 'sequencer://synth') return store.gbaSynth;
      throw new Error(`Unknown resource URI: ${uri}`);
    },

    // ── State & Project ─────────────────────────────────────────────────────
    get_state: () => getStateSummary(),
    new_blank_project: async (args) => {
      await store.newBlankProject();
      if (args.projectName) store.projectName = String(args.projectName);
      if (args.bpm) {
        store.song.bpm = Math.max(40, Math.min(240, Number(args.bpm)));
        store.syncTransportToEngine(false);
      }
      store.emit('all');
      return { ok: true, state: getStateSummary() };
    },
    load_demo_project: async (args) => {
      await store.newDemoProject();
      if (args.projectName) store.projectName = String(args.projectName);
      store.emit('all');
      return { ok: true, state: getStateSummary() };
    },
    rename_project: (args) => {
      store.projectName = String(args.name || '').trim() || 'untitled_01';
      store.markDirty('Rename Project');
      store.emit('all');
      return { ok: true, projectName: store.projectName };
    },
    export_project_json: () => ({
      ok: true,
      projectName: store.projectName,
      filename: `${slug(store.projectName)}.seq.json`,
      json: store.exportProjectJson(),
    }),
    load_project_json: (args) => {
      const parsed = typeof args.json === 'string' ? JSON.parse(args.json) : (args.project || args.json);
      if (!parsed || typeof parsed !== 'object') throw new Error('Invalid project JSON');
      store.restoreSnapshot(parsed, { pushHistory: true });
      return { ok: true, state: getStateSummary() };
    },
    undo: () => {
      if (store.undoStack.length <= 1) return { ok: false, reason: 'Nothing to undo', undoDepth: store.undoStack.length };
      const popped = store.undoStack[store.undoStack.length - 1]?.label;
      store.undo();
      return { ok: true, undone: popped, undoDepth: store.undoStack.length, redoDepth: store.redoStack.length };
    },
    redo: () => {
      if (store.redoStack.length === 0) return { ok: false, reason: 'Nothing to redo', redoDepth: 0 };
      const next = store.redoStack[store.redoStack.length - 1]?.label;
      store.redo();
      return { ok: true, redone: next, undoDepth: store.undoStack.length, redoDepth: store.redoStack.length };
    },
    get_history: () => ({
      ok: true,
      undoStack: store.undoStack.map((x, idx) => ({ index: idx, label: x.label, ts: x.ts })),
      redoCount: store.redoStack.length,
    }),
    jump_to_history: (args) => {
      const idx = Math.round(Number(args.index));
      if (!Number.isFinite(idx) || idx < 0 || idx >= store.undoStack.length) {
        throw new Error(`Invalid history index: ${args.index}`);
      }
      store.jumpToHistory(idx);
      return { ok: true, index: idx, label: store.undoStack[store.undoStack.length - 1]?.label };
    },

    // ── UI & Navigation ─────────────────────────────────────────────────────
    ui_set_view: ({ view }) => {
      store.setView(view);
      return { ok: true, activeView: store.activeView };
    },
    ui_set_note_lens: ({ lens }) => {
      store.setNoteLens(lens);
      return { ok: true, noteLens: store.noteLens };
    },
    ui_set_theme: ({ theme }) => {
      const target = theme === 'light' ? 'light' : 'dark';
      if (store.theme !== target) store.toggleTheme();
      return { ok: true, theme: store.theme };
    },
    ui_toggle_browser: ({ open }) => {
      store.toggleBrowser(open === undefined ? null : !!open);
      return { ok: true, browserOpen: store.browserOpen };
    },
    ui_toggle_inspector: ({ open }) => {
      store.toggleInspector(open === undefined ? null : !!open);
      return { ok: true, inspectorOpen: store.inspectorOpen };
    },
    ui_toggle_device_strip: ({ open }) => {
      store.toggleDeviceStrip(open === undefined ? null : !!open);
      return { ok: true, deviceStripOpen: store.deviceStripOpen };
    },
    ui_toggle_piano_drawer: ({ open }) => {
      store.togglePianoDrawer(open === undefined ? null : !!open);
      return { ok: true, pianoDrawerOpen: store.pianoDrawerOpen };
    },
    ui_set_typing_piano: ({ armed }) => {
      store.toggleTypingPiano(!!armed);
      return { ok: true, typingPianoArmed: store.typingPianoArmed };
    },
    ui_set_piano_options: (args) => {
      if (args.scaleName !== undefined) store.scaleName = String(args.scaleName);
      if (args.foldScale !== undefined) store.foldScale = !!args.foldScale;
      if (args.showGhostNotes !== undefined) store.showGhostNotes = !!args.showGhostNotes;
      if (args.pianoSubLane !== undefined && ['vel', 'fx', 'none'].includes(args.pianoSubLane)) {
        store.pianoSubLane = args.pianoSubLane;
      }
      composeView.pianoRoll?.updateLaneButtons?.();
      composeView.pianoRoll?.draw?.();
      composeView.renderEditorBar?.();
      return {
        ok: true,
        scaleName: store.scaleName,
        foldScale: store.foldScale,
        showGhostNotes: store.showGhostNotes,
        pianoSubLane: store.pianoSubLane,
      };
    },
    ui_select_track: ({ trk }) => {
      store.selectTrack(Math.round(Number(trk) || 0));
      return { ok: true, selectedTrack: store.selectedTrack };
    },
    ui_select_step: (args) => {
      if (args.clear) {
        store.selectedStep = null;
        store.inspectorMode = 'track';
        store.emit('selection');
        return { ok: true, selectedStep: null };
      }
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
      store.selectStep(pat, trk, stp);
      return { ok: true, selectedStep: store.selectedStep };
    },
    ui_select_module: ({ slot }) => {
      store.selectModule(slot === null || slot === undefined ? null : Math.round(Number(slot)));
      return { ok: true, selectedModuleSlot: store.selectedModuleSlot };
    },
    ui_select_cable: ({ key }) => {
      store.selectCable(key ? String(key) : null);
      return { ok: true, selectedCableKey: store.selectedCableKey };
    },
    ui_set_octave: ({ octave }) => {
      store.keyOctave = Math.max(1, Math.min(6, Math.round(Number(octave) || 3)));
      store.emit('layout');
      return { ok: true, keyOctave: store.keyOctave };
    },

    // ── Transport & Live Performance ────────────────────────────────────────
    transport_set: (args) => {
      if (args.playing !== undefined) store.playing = !!args.playing;
      if (args.songMode !== undefined) store.songMode = !!args.songMode;
      if (args.loopEnabled !== undefined) store.loopEnabled = !!args.loopEnabled;
      if (args.bpm !== undefined) store.song.bpm = Math.max(40, Math.min(240, Number(args.bpm)));
      if (args.swing !== undefined) store.song.swing = Math.max(0, Math.min(0.45, Number(args.swing)));
      if (args.activePattern !== undefined) store.song.activePattern = Math.max(0, Math.min(7, Math.round(Number(args.activePattern))));
      if (args.stepCount !== undefined) store.song.stepCount = Math.max(4, Math.min(32, Math.round(Number(args.stepCount))));
      if (args.loopStartBar !== undefined) store.song.loopStartBar = Math.max(0, Math.min(31, Math.round(Number(args.loopStartBar))));
      if (args.loopEndBar !== undefined) store.song.loopEndBar = Math.max(1, Math.min(32, Math.round(Number(args.loopEndBar))));
      if (store.playing) bridge.ensureAudio().catch(() => {});
      store.syncTransportToEngine(!!args.resetOnPlay);
      store.markDirty('Transport Settings', { coalesceKey: 'mcp_transport' });
      store.emit('pattern');
      return { ok: true, transport: getStateSummary().transport };
    },
    transport_play: async (args) => {
      if (args.songMode !== undefined) store.songMode = !!args.songMode;
      try { await bridge.ensureAudio(); } catch {}
      store.playing = true;
      store.syncTransportToEngine(!!args.reset);
      return { ok: true, playing: true, songMode: store.songMode };
    },
    transport_stop: async (args) => {
      if (args.returnToStart === false) {
        store.playing = false;
        store.syncTransportToEngine(false);
      } else {
        try { await store.stopAndReturn(); } catch {
          store.playing = false;
          store.syncTransportToEngine(false);
        }
      }
      return { ok: true, playing: false };
    },
    transport_seek: ({ bar = 0, step = 0 }) => {
      const b = Math.max(0, Math.min(31, Math.round(Number(bar) || 0)));
      const st = Math.max(0, Math.min(31, Math.round(Number(step) || 0)));
      store.seekTo(b, st);
      return { ok: true, bar: b, step: st };
    },
    transport_panic: () => {
      store.panic();
      return { ok: true, playing: false };
    },
    live_note_on: ({ note = 60, velocity = 0.9 }) => {
      bridge.noteDown(`mcp_${Math.round(note)}`, Number(note), Number(velocity));
      return { ok: true, note: Number(note) };
    },
    live_note_off: ({ note = -1 }) => {
      if (note < 0) bridge.releaseAllNotes();
      else bridge.noteUp(`mcp_${Math.round(note)}`);
      return { ok: true };
    },
    live_preview_step: (args) => {
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
      bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp, durMs: Number(args.durMs ?? 180) });
      return { ok: true, pat, trk, stp };
    },
    live_preview_note: (args) => {
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const note = Number(args.note ?? 60);
      bridge.fireLive({ type: 'seq_preview_note', trk, note, vel: Number(args.vel ?? 0.85), durMs: Number(args.durMs ?? 180) });
      return { ok: true, trk, note };
    },

    // ── Song, Arrangement, Patterns & Notes ─────────────────────────────────
    song_load_factory: async ({ songId = 0 }) => {
      const id = Math.max(0, Math.min(FACTORY_SONGS.length - 1, Math.round(Number(songId) || 0)));
      await store.loadFactorySong(id);
      return { ok: true, song: FACTORY_SONGS[id], transport: getStateSummary().transport };
    },
    song_new_blank: async ({ bpm = 132 }) => {
      await store.newBlankSong(Number(bpm) || 132);
      return { ok: true, bpm: store.song.bpm, transport: getStateSummary().transport };
    },
    song_save_to_bank: ({ name }) => {
      store.saveCurrentSongToBank(name);
      const last = store.userSongs[store.userSongs.length - 1];
      return { ok: true, id: last?.id, name: last?.name, count: store.userSongs.length };
    },
    song_load_from_bank: (args) => {
      const entry = store.userSongs.find((s, i) => s.id === args.id || s.name === args.name || i === args.index);
      if (!entry) throw new Error('Saved song not found');
      store.loadUserSong(entry.id);
      return { ok: true, id: entry.id, name: entry.name };
    },
    song_set_order_slot: (args) => {
      const bar = Math.max(0, Math.min(31, Math.round(Number(args.bar) || 0)));
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat) || 0)));
      const songLen = args.songLen !== undefined ? Math.max(1, Math.min(32, Math.round(Number(args.songLen)))) : store.song.songLen;
      store.song.songOrder[bar] = pat;
      store.song.songLen = songLen;
      bridge.send({ type: 'seq_set_song_slot', bar, pat, songLen });
      store.markDirty(`Bar ${bar + 1} → ${PAT_NAMES[pat]}`);
      store.emit('song');
      return { ok: true, bar, pat, patName: PAT_NAMES[pat], songLen };
    },
    song_set_length: ({ songLen = 4 }) => {
      const len = Math.max(1, Math.min(32, Math.round(Number(songLen) || 4)));
      store.song.songLen = len;
      store.song.loopEndBar = Math.min(store.song.loopEndBar, len);
      if (store.song.loopStartBar >= store.song.loopEndBar) store.song.loopStartBar = 0;
      bridge.send({ type: 'seq_set_song_slot', bar: 0, pat: store.song.songOrder[0] || 0, songLen: len });
      store.syncTransportToEngine(false);
      store.markDirty(`Set Song Length ${len}`);
      store.emit('song');
      return { ok: true, songLen: len };
    },
    song_set_loop_bars: ({ startBar = 0, endBar = 4 }) => {
      const s0 = Math.max(0, Math.min(store.song.songLen - 1, Math.round(Number(startBar) || 0)));
      const s1 = Math.max(s0 + 1, Math.min(store.song.songLen, Math.round(Number(endBar) || store.song.songLen)));
      store.song.loopStartBar = s0;
      store.song.loopEndBar = s1;
      store.syncTransportToEngine(false);
      store.markDirty(`Set Loop Bars ${s0 + 1}-${s1}`);
      store.emit('song');
      return { ok: true, loopStartBar: s0, loopEndBar: s1 };
    },
    pattern_copy: async ({ src, dst }) => {
      const s0 = Math.max(0, Math.min(7, Math.round(Number(src ?? store.song.activePattern))));
      const d0 = Math.max(0, Math.min(7, Math.round(Number(dst ?? ((s0 + 1) % 8)))));
      const snap = await bridge.request({ type: 'seq_copy_pattern', src: s0, dst: d0 });
      if (snap) {
        const prevLoop = { ls: store.song.loopStartBar, le: store.song.loopEndBar };
        store.song = unpackSongSnapshot(snap);
        store.song.activePattern = d0;
        store.song.loopStartBar = prevLoop.ls;
        store.song.loopEndBar = prevLoop.le;
        store.syncTransportToEngine(false);
        store.markDirty(`Copy Pattern ${PAT_NAMES[s0]} → ${PAT_NAMES[d0]}`);
        store.emit('song');
      }
      return { ok: true, src: s0, dst: d0 };
    },
    pattern_clear: async ({ pat }) => {
      const p = Math.max(0, Math.min(7, Math.round(Number(pat ?? store.song.activePattern))));
      const snap = await bridge.request({ type: 'seq_clear_pattern', pat: p });
      if (snap) {
        store.song = unpackSongSnapshot(snap);
        store.song.activePattern = p;
        store.markDirty(`Clear Pattern ${PAT_NAMES[p]}`);
        store.emit('song');
      }
      return { ok: true, pat: p };
    },
    track_clear: ({ pat, trk }) => {
      const p = Math.max(0, Math.min(7, Math.round(Number(pat ?? store.song.activePattern))));
      const t = Math.max(0, Math.min(5, Math.round(Number(trk ?? store.selectedTrack))));
      const cleared = store.clearTrack(p, t);
      return { ok: true, pat: p, trk: t, cleared };
    },
    track_transpose: ({ pat, trk, semitones = 0 }) => {
      const p = Math.max(0, Math.min(7, Math.round(Number(pat ?? store.song.activePattern))));
      const t = Math.max(0, Math.min(5, Math.round(Number(trk ?? store.selectedTrack))));
      const changed = store.transposeTrack(p, t, semitones);
      return { ok: true, pat: p, trk: t, semitones: Math.round(semitones), changed };
    },
    pattern_mutate: ({ pat, trk, density = 0.35 }) => {
      const p = Math.max(0, Math.min(7, Math.round(Number(pat ?? store.song.activePattern))));
      const t = Math.max(0, Math.min(5, Math.round(Number(trk ?? store.selectedTrack))));
      const touched = store.mutatePattern(p, t, density);
      return { ok: true, pat: p, trk: t, touched };
    },
    step_set: (args) => {
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
      const c = store.song.patterns[pat][trk][stp];
      c.active = args.active !== undefined ? !!args.active : true;
      if (args.note !== undefined) c.note = Math.max(0, Math.min(127, Math.round(Number(args.note))));
      if (args.vel !== undefined) c.vel = Math.max(1, Math.min(127, Math.round(Number(args.vel))));
      if (args.gate !== undefined) c.gate = Math.max(1, Math.min(16, Math.round(Number(args.gate))));
      if (args.accent !== undefined) c.accent = !!args.accent;
      bridge.send({ type: 'seq_set_step', pat, trk, stp, active: c.active, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent });
      if (args.fxCmd !== undefined || args.fxVal !== undefined) {
        c.fxCmd = args.fxCmd !== undefined ? Math.max(0, Math.min(7, Math.round(Number(args.fxCmd)))) : c.fxCmd;
        c.fxVal = args.fxVal !== undefined ? Math.max(0, Math.min(255, Math.round(Number(args.fxVal)))) : c.fxVal;
        bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal });
      }
      store.markDirty(`Set Step ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
      store.emit('pattern');
      return { ok: true, pat, trk, stp, cell: { ...c } };
    },
    step_set_batch: (args) => {
      const items = Array.isArray(args.steps) ? args.steps : [];
      const defPat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const defTrk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      let updated = 0;
      for (const it of items) {
        const pat = Math.max(0, Math.min(7, Math.round(Number(it.pat ?? defPat))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(it.trk ?? defTrk))));
        const stp = Math.max(0, Math.min(31, Math.round(Number(it.stp ?? 0))));
        const c = store.song.patterns[pat][trk][stp];
        c.active = it.active !== undefined ? !!it.active : true;
        if (it.note !== undefined) c.note = Math.max(0, Math.min(127, Math.round(Number(it.note))));
        if (it.vel !== undefined) c.vel = Math.max(1, Math.min(127, Math.round(Number(it.vel))));
        if (it.gate !== undefined) c.gate = Math.max(1, Math.min(16, Math.round(Number(it.gate))));
        if (it.accent !== undefined) c.accent = !!it.accent;
        bridge.send({ type: 'seq_set_step', pat, trk, stp, active: c.active, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent });
        if (it.fxCmd !== undefined || it.fxVal !== undefined) {
          c.fxCmd = it.fxCmd !== undefined ? Math.max(0, Math.min(7, Math.round(Number(it.fxCmd)))) : c.fxCmd;
          c.fxVal = it.fxVal !== undefined ? Math.max(0, Math.min(255, Math.round(Number(it.fxVal)))) : c.fxVal;
          bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal });
        }
        updated++;
      }
      store.markDirty(`Batch Set ${updated} Steps`);
      store.emit('pattern');
      return { ok: true, updated };
    },
    step_clear: (args) => {
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
      const c = store.song.patterns[pat][trk][stp];
      c.active = false;
      c.fxCmd = 0;
      c.fxVal = 0;
      bridge.send({ type: 'seq_set_step', pat, trk, stp, active: false, note: c.note, vel: c.vel, gateSteps: c.gate, accent: false });
      bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: 0, fxVal: 0 });
      store.markDirty(`Clear Step ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
      store.emit('pattern');
      return { ok: true, pat, trk, stp };
    },
    step_set_fx: (args) => {
      const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? store.song.activePattern))));
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
      const c = store.song.patterns[pat][trk][stp];
      c.fxCmd = Math.max(0, Math.min(7, Math.round(Number(args.fxCmd ?? 0))));
      c.fxVal = Math.max(0, Math.min(255, Math.round(Number(args.fxVal ?? 0))));
      bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal });
      store.markDirty(`Set Step FX ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
      store.emit('pattern');
      return { ok: true, pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal };
    },
    table_set_row: (args) => {
      const tid = Math.max(0, Math.min(3, Math.round(Number(args.tid ?? store.selectedTable))));
      const row = Math.max(0, Math.min(15, Math.round(Number(args.row ?? 0))));
      const r = store.song.tables[tid][row];
      if (args.vol !== undefined) r.vol = Math.max(0, Math.min(255, Math.round(Number(args.vol))));
      if (args.transpose !== undefined) r.transpose = Math.max(-24, Math.min(24, Math.round(Number(args.transpose))));
      if (args.shape !== undefined) r.shape = Math.max(0, Math.min(255, Math.round(Number(args.shape))));
      if (args.hop !== undefined) r.hop = Math.max(0, Math.min(255, Math.round(Number(args.hop))));
      bridge.send({ type: 'seq_set_table_row', tid, row, vol: r.vol, transpose: r.transpose, shape: r.shape, hop: r.hop });
      store.markDirty(`Edit Table T${tid} Row ${row}`);
      store.emit('song');
      return { ok: true, tid, row, data: { ...r } };
    },
    track_set_params: (args) => {
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const tr = store.song.tracks[trk];
      const map = [
        ['volume', 0], ['pan', 1], ['mute', 2], ['solo', 3], ['rackLink', 4],
        ['p0', 5], ['p1', 6], ['p2', 7], ['p3', 8], ['p4', 9], ['defaultTable', 10],
      ];
      for (const [key, pid] of map) {
        if (args[key] === undefined) continue;
        if (key === 'rackLink') {
          store.setRackLinkedTrack(args.rackLink ? trk : -1);
        } else if (key === 'mute' || key === 'solo') {
          tr[key] = !!args[key];
          bridge.send({ type: 'seq_set_track_param', trk, param: pid, value: tr[key] ? 1 : 0 });
        } else {
          tr[key] = Number(args[key]);
          bridge.send({ type: 'seq_set_track_param', trk, param: pid, value: tr[key] });
        }
      }
      store.markDirty(`Track CH${trk + 1} Params`);
      store.emit('song');
      return { ok: true, trk, track: { ...tr } };
    },
    ch3_set_wave_ram: (args) => {
      if (Array.isArray(args.wave) && args.wave.length === 32) {
        for (let i = 0; i < 32; i++) {
          const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
          store.song.ch3Wave[i] = v;
          bridge.send({ type: 'seq_set_ch3_wave_ram', stepIdx: i, val4: v });
        }
      } else if (args.stepIdx !== undefined) {
        const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
        const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
        store.song.ch3Wave[i] = v;
        bridge.send({ type: 'seq_set_ch3_wave_ram', stepIdx: i, val4: v });
      }
      store.markDirty('Set CH3 Wave RAM');
      store.emit('song');
      return { ok: true, ch3Wave: [...store.song.ch3Wave] };
    },
    ch3_wave_op: ({ op = 0, seed }) => {
      const o = Math.max(0, Math.min(4, Math.round(Number(op) || 0)));
      bridge.send({ type: 'seq_ch3_wave_op', op: o, seed: ((seed ?? Date.now()) & 0xffffffff) >>> 0 });
      store.markDirty('CH3 Wave RAM Op');
      store.emit('song');
      return { ok: true, op: o, ch3Wave: [...store.song.ch3Wave] };
    },

    // ── Dedicated Synth ─────────────────────────────────────────────────────
    synth_load_preset: async ({ presetId = 0, trigger = true }) => {
      const pid = Math.max(0, Math.min(GBA_SYNTH_PRESETS.length - 1, Math.round(Number(presetId) || 0)));
      await store.loadGbaSynthPreset(pid, { fire: trigger !== false, switchView: false });
      return { ok: true, preset: GBA_SYNTH_PRESETS[pid], params: [...store.gbaSynth.params], wave: [...store.gbaSynth.wave] };
    },
    synth_set_param: ({ paramId, value }) => {
      const pid = Math.max(0, Math.min(37, Math.round(Number(paramId))));
      const val = Number(value);
      store.gbaSynth.params[pid] = val;
      if (pid === 33 && Math.round(val) < 6) {
        const prof = GBA_HW_PROFILES[Math.round(val)];
        if (prof) {
          store.gbaSynth.params[34] = prof.bits;
          store.gbaSynth.params[35] = prof.rate;
        }
      } else if (pid === 34 || pid === 35) {
        store.gbaSynth.params[33] = 6;
      }
      bridge.send({ type: 'gba_set_param', paramId: pid, value: val });
      if (pid === 2) {
        const snap = bridge.readLocalGbaSynth();
        if (snap?.wave) store.gbaSynth.wave = [...snap.wave];
      }
      store.markDirty(`Synth Param ${pid}`, { coalesceKey: `mcp_gs_${pid}` });
      store.emit('gbaSynth');
      return { ok: true, paramId: pid, value: val };
    },
    synth_set_params_batch: ({ params }) => {
      if (Array.isArray(params)) {
        for (let i = 0; i < Math.min(38, params.length); i++) {
          if (params[i] !== undefined && params[i] !== null) store.gbaSynth.params[i] = Number(params[i]);
        }
        bridge.send({ type: 'sync_full_gba_synth', params: store.gbaSynth.params, wave: store.gbaSynth.wave });
      } else if (params && typeof params === 'object') {
        for (const [k, v] of Object.entries(params)) {
          const idx = Math.round(Number(k));
          if (idx >= 0 && idx < 38) {
            store.gbaSynth.params[idx] = Number(v);
            bridge.send({ type: 'gba_set_param', paramId: idx, value: Number(v) });
          }
        }
      }
      store.markDirty('Synth Batch Params');
      store.emit('gbaSynth');
      return { ok: true, params: [...store.gbaSynth.params] };
    },
    synth_set_wave_ram: (args) => {
      if (Array.isArray(args.wave) && args.wave.length === 32) {
        for (let i = 0; i < 32; i++) {
          const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
          store.gbaSynth.wave[i] = v;
          bridge.send({ type: 'gba_set_wave_ram', stepIdx: i, val4: v });
        }
      } else if (args.stepIdx !== undefined) {
        const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
        const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
        store.gbaSynth.wave[i] = v;
        bridge.send({ type: 'gba_set_wave_ram', stepIdx: i, val4: v });
      }
      store.markDirty('Synth Wave RAM');
      store.emit('gbaSynth');
      return { ok: true, wave: [...store.gbaSynth.wave] };
    },
    synth_wave_op: async ({ op = 0, seed }) => {
      const o = Math.max(0, Math.min(4, Math.round(Number(op) || 0)));
      const res = await bridge.request({ type: 'gba_wave_op', op: o, seed: ((seed ?? Date.now()) & 0xffffffff) >>> 0 });
      if (res?.wave) store.gbaSynth.wave = [...res.wave];
      store.markDirty('Synth Wave RAM Op');
      store.emit('gbaSynth');
      return { ok: true, op: o, wave: [...store.gbaSynth.wave] };
    },
    synth_mutate: async ({ seed }) => {
      const s0 = ((seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
      const res = await bridge.request({ type: 'gba_mutate', seed: s0 });
      if (res?.params) {
        store.gbaSynth.params = [...res.params];
        store.gbaSynth.wave = [...res.wave];
        store.gbaSynth.presetId = -1;
        store.pushGbaSynthHistory(res.params, res.wave, `Mutate #${store.gbaSynthHistory.length + 1}`);
        store.markDirty('Mutate Synth');
        store.emit('gbaSynth');
      }
      return { ok: true, seed: s0, params: [...store.gbaSynth.params], wave: [...store.gbaSynth.wave] };
    },
    synth_randomize: async ({ seed }) => {
      const s0 = ((seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
      const res = await bridge.request({ type: 'gba_randomize', seed: s0 });
      if (res?.params) {
        store.gbaSynth.params = [...res.params];
        store.gbaSynth.wave = [...res.wave];
        store.gbaSynth.presetId = -1;
        store.gbaSynth.name = `Synth ${store.gbaSynthHistory.length + 1}`;
        store.pushGbaSynthHistory(res.params, res.wave, store.gbaSynth.name);
        store.markDirty('Randomize Synth');
        store.emit('gbaSynth');
      }
      return { ok: true, seed: s0, name: store.gbaSynth.name, params: [...store.gbaSynth.params], wave: [...store.gbaSynth.wave] };
    },
    synth_trigger: ({ note = 0 }) => {
      bridge.fireLive({ type: 'gba_trigger', note: Number(note) || 0 });
      return { ok: true, note: Number(note) || 0 };
    },
    synth_set_hold: ({ on }) => {
      store.gbaSynth.holdDrone = !!on;
      bridge.fireLive({ type: 'gba_set_hold', on: store.gbaSynth.holdDrone });
      store.emit('gbaSynth');
      return { ok: true, holdDrone: store.gbaSynth.holdDrone };
    },
    synth_save_to_bank: ({ name }) => {
      store.saveGbaSynthToBank(name);
      const last = store.userGbaSynths[store.userGbaSynths.length - 1];
      return { ok: true, id: last?.id, name: last?.name, count: store.userGbaSynths.length };
    },
    synth_load_from_bank: (args) => {
      const entry = store.userGbaSynths.find((x, i) => x.id === args.id || x.name === args.name || i === args.index);
      if (!entry) throw new Error('Saved synth sound not found');
      store.loadUserGbaSynth(entry.id, { fire: false, switchView: false });
      return { ok: true, id: entry.id, name: entry.name };
    },
    synth_bounce_to_sample: async ({ slot = null, assignTrack = null }) => {
      const target = await store.bounceGbaSynthToSample(slot, assignTrack);
      return { ok: true, slot: target, sample: store.samples[target], assignTrack };
    },

    // ── Modular Patchbay ────────────────────────────────────────────────────
    modular_load_factory: async ({ presetId = 0 }) => {
      const pid = Math.max(0, Math.min(FACTORY_PATCHES.length - 1, Math.round(Number(presetId) || 0)));
      await store.loadFactoryPatch(pid);
      return { ok: true, patch: FACTORY_PATCHES[pid], modules: store.rack.modules.length, cables: store.rack.cables.length };
    },
    modular_load_init: async () => {
      await store.loadInitPatch();
      return { ok: true, modules: store.rack.modules.length, cables: store.rack.cables.length };
    },
    modular_clear: () => {
      bridge.send({ type: 'rack_clear' });
      store.rack = { modules: [], cables: [], positions: {} };
      store.selectModule(null);
      store.selectCable(null);
      store.markDirty('Clear Modular Rack');
      store.emit('rack');
      return { ok: true };
    },
    modular_add_module: async ({ kind = 0, slot = null, x, y }) => {
      const k = Math.max(0, Math.min(11, Math.round(Number(kind) || 0)));
      const customPos = x !== undefined && y !== undefined ? { x: Number(x), y: Number(y) } : null;
      const addedSlot = slot !== null && slot !== undefined
        ? await (async () => {
            const snap = await bridge.request({ type: 'rack_add_module', slot: Math.round(Number(slot)), kind: k });
            if (!snap || snap.addedSlot >= 24) throw new Error('Rack full');
            const nextPos = customPos ? { ...store.rack.positions, [snap.addedSlot]: customPos } : store.rack.positions;
            store.rack = unpackRackSnapshot(snap, nextPos);
            store.selectModule(snap.addedSlot);
            store.markDirty(`Add Module: ${MODULE_SPECS[k]?.name || k}`);
            store.emit('rack');
            return snap.addedSlot;
          })()
        : await modularView.addModule(k, customPos);
      if (addedSlot === null || addedSlot === undefined) throw new Error('Rack full');
      return { ok: true, slot: addedSlot, kind: k, position: store.rack.positions[addedSlot], module: store.rack.modules.find((m) => m.slot === addedSlot) };
    },
    modular_remove_module: ({ slot }) => {
      const sl = Math.max(0, Math.min(23, Math.round(Number(slot))));
      bridge.send({ type: 'rack_remove_module', slot: sl });
      store.rack.modules = store.rack.modules.filter((m) => m.slot !== sl);
      store.rack.cables = store.rack.cables.filter((c) => c.srcMod !== sl && c.dstMod !== sl);
      delete store.rack.positions[sl];
      if (store.selectedModuleSlot === sl) store.selectModule(null);
      store.markDirty(`Remove Module M${sl}`);
      store.emit('rack');
      return { ok: true, slot: sl };
    },
    modular_move_module: ({ slot, x = 28, y = 40 }) => {
      const sl = Math.max(0, Math.min(23, Math.round(Number(slot))));
      store.rack.positions[sl] = { x: Math.max(8, Math.round(Number(x))), y: Math.max(30, Math.round(Number(y))) };
      store.markDirty(`Move Module M${sl}`);
      store.emit('rack');
      return { ok: true, slot: sl, ...store.rack.positions[sl] };
    },
    modular_set_param: ({ slot, paramIdx, value }) => {
      const sl = Math.max(0, Math.min(23, Math.round(Number(slot))));
      const pi = Math.max(0, Math.min(7, Math.round(Number(paramIdx))));
      const val = Number(value);
      const m = store.rack.modules.find((x) => x.slot === sl);
      if (!m) throw new Error(`Module slot ${sl} not active`);
      m.params[pi] = val;
      bridge.send({ type: 'rack_set_param', slot: sl, paramIdx: pi, value: val, readWave: m.kind === 3 && pi === 0 });
      store.markDirty(`Module M${sl} Param ${pi}`);
      store.emit('rack');
      return { ok: true, slot: sl, paramIdx: pi, value: val };
    },
    modular_set_wave_ram: (args) => {
      const sl = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
      const m = store.rack.modules.find((x) => x.slot === sl);
      if (!m) throw new Error(`Module slot ${sl} not active`);
      if (!Array.isArray(m.wave)) m.wave = new Array(32).fill(8);
      if (Array.isArray(args.wave) && args.wave.length === 32) {
        for (let i = 0; i < 32; i++) {
          const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
          m.wave[i] = v;
          bridge.send({ type: 'rack_set_wave_ram', slot: sl, stepIdx: i, val4: v });
        }
      } else if (args.stepIdx !== undefined) {
        const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
        const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
        m.wave[i] = v;
        bridge.send({ type: 'rack_set_wave_ram', slot: sl, stepIdx: i, val4: v });
      }
      store.markDirty(`Module M${sl} Wave RAM`);
      store.emit('rack');
      return { ok: true, slot: sl, wave: [...m.wave] };
    },
    modular_wave_op: ({ slot, op = 0, seed }) => {
      const sl = Math.max(0, Math.min(23, Math.round(Number(slot))));
      const o = Math.max(0, Math.min(4, Math.round(Number(op) || 0)));
      bridge.send({ type: 'rack_wave_op', slot: sl, op: o, seed: ((seed ?? Date.now()) & 0xffffffff) >>> 0 });
      store.markDirty(`Module M${sl} Wave Op`);
      store.emit('rack');
      const m = store.rack.modules.find((x) => x.slot === sl);
      return { ok: true, slot: sl, op: o, wave: m?.wave ? [...m.wave] : null };
    },
    modular_connect: ({ srcMod, srcPort = 0, dstMod, dstPort = 0, amount = 1.0 }) => {
      const sM = Math.round(Number(srcMod));
      const sP = Math.round(Number(srcPort));
      const dM = Math.round(Number(dstMod));
      const dP = Math.round(Number(dstPort));
      const amt = Number(amount);
      bridge.send({ type: 'rack_connect', srcMod: sM, srcPort: sP, dstMod: dM, dstPort: dP, amount: amt });
      const existing = store.rack.cables.find((c) => c.srcMod === sM && c.srcPort === sP && c.dstMod === dM && c.dstPort === dP);
      if (existing) existing.amount = amt;
      else store.rack.cables.push({ id: store.rack.cables.length, srcMod: sM, srcPort: sP, dstMod: dM, dstPort: dP, amount: amt });
      const key = `${sM}:${sP}->${dM}:${dP}`;
      store.selectCable(key);
      store.markDirty(`Connect ${key}`);
      store.emit('rack');
      return { ok: true, key, amount: amt, cables: store.rack.cables.length };
    },
    modular_disconnect: ({ srcMod, srcPort = 0, dstMod, dstPort = 0 }) => {
      const sM = Math.round(Number(srcMod));
      const sP = Math.round(Number(srcPort));
      const dM = Math.round(Number(dstMod));
      const dP = Math.round(Number(dstPort));
      bridge.send({ type: 'rack_disconnect_pair', srcMod: sM, srcPort: sP, dstMod: dM, dstPort: dP });
      store.rack.cables = store.rack.cables.filter((c) => !(c.srcMod === sM && c.srcPort === sP && c.dstMod === dM && c.dstPort === dP));
      const key = `${sM}:${sP}->${dM}:${dP}`;
      if (store.selectedCableKey === key) store.selectCable(null);
      store.markDirty(`Disconnect ${key}`);
      store.emit('rack');
      return { ok: true, key, cables: store.rack.cables.length };
    },
    modular_auto_layout: () => {
      store.rack.positions = autoLayoutPositions(store.rack.modules);
      store.markDirty('Auto Layout Modular');
      store.emit('rack');
      return { ok: true, positions: store.rack.positions };
    },
    modular_save_to_bank: ({ name }) => {
      store.saveCurrentPatchToBank(name);
      const last = store.userPatches[store.userPatches.length - 1];
      return { ok: true, id: last?.id, name: last?.name, count: store.userPatches.length };
    },
    modular_load_from_bank: (args) => {
      const entry = store.userPatches.find((p, i) => p.id === args.id || p.name === args.name || i === args.index);
      if (!entry) throw new Error('Saved patch not found');
      store.loadUserPatch(entry.id);
      return { ok: true, id: entry.id, name: entry.name };
    },
    modular_bounce_to_sample: async ({ slot = null, midiNote = 60 }) => {
      const target = await store.bounceRackToSample(slot, Number(midiNote) || 60);
      return { ok: true, slot: target, midiNote: Number(midiNote) || 60, sample: store.samples[target] };
    },

    // ── SFX Studio ──────────────────────────────────────────────────────────
    sfx_select: ({ index = 0, trigger = false }) => {
      const idx = Math.max(0, Math.min(store.sfxBank.length - 1, Math.round(Number(index) || 0)));
      store.selectSfx(idx, { switchView: false, fire: !!trigger });
      return { ok: true, index: idx, sfx: store.sfxBank[idx] };
    },
    sfx_create: (args) => {
      store.createNewSfx({
        presetId: args.presetId !== undefined ? args.presetId : null,
        random: !!args.random,
        name: args.name || null,
        tag: args.tag || 'Custom',
      });
      return { ok: true, index: store.activeSfxIdx, sfx: store.sfxBank[store.activeSfxIdx] };
    },
    sfx_delete: ({ index }) => {
      if (store.sfxBank.length <= 1) throw new Error('Cannot delete the last SFX');
      const idx = Math.max(0, Math.min(store.sfxBank.length - 1, Math.round(Number(index ?? store.activeSfxIdx))));
      const [removed] = store.sfxBank.splice(idx, 1);
      store.activeSfxIdx = Math.max(0, Math.min(store.sfxBank.length - 1, store.activeSfxIdx));
      bridge.send({ type: 'sync_full_sfx', params: store.sfxBank[store.activeSfxIdx].params });
      store.markDirty(`Delete SFX: ${removed.name}`);
      store.emit('sfx');
      return { ok: true, deleted: removed.name, activeSfxIdx: store.activeSfxIdx, count: store.sfxBank.length };
    },
    sfx_rename: ({ index, name, tag }) => {
      const idx = Math.max(0, Math.min(store.sfxBank.length - 1, Math.round(Number(index ?? store.activeSfxIdx))));
      const fx = store.sfxBank[idx];
      if (name !== undefined) fx.name = String(name).trim() || fx.name;
      if (tag !== undefined) fx.tag = String(tag).trim() || fx.tag;
      store.markDirty(`Rename SFX: ${fx.name}`);
      store.emit('sfx');
      return { ok: true, index: idx, name: fx.name, tag: fx.tag };
    },
    sfx_set_param: ({ paramId, value }) => {
      const pid = Math.max(0, Math.min(19, Math.round(Number(paramId))));
      const val = Number(value);
      const fx = store.sfxBank[store.activeSfxIdx];
      fx.params[pid] = val;
      bridge.send({ type: 'sfx_set_param', paramId: pid, value: val });
      store.markDirty(`SFX Param ${pid}`, { coalesceKey: `mcp_sfx_${pid}` });
      store.emit('sfx');
      return { ok: true, paramId: pid, value: val };
    },
    sfx_set_params_batch: ({ params }) => {
      const fx = store.sfxBank[store.activeSfxIdx];
      if (Array.isArray(params)) {
        for (let i = 0; i < Math.min(20, params.length); i++) {
          if (params[i] !== undefined && params[i] !== null) {
            fx.params[i] = Number(params[i]);
            bridge.send({ type: 'sfx_set_param', paramId: i, value: Number(params[i]) });
          }
        }
      } else if (params && typeof params === 'object') {
        for (const [k, v] of Object.entries(params)) {
          const idx = Math.round(Number(k));
          if (idx >= 0 && idx < 20) {
            fx.params[idx] = Number(v);
            bridge.send({ type: 'sfx_set_param', paramId: idx, value: Number(v) });
          }
        }
      }
      store.markDirty('SFX Batch Params');
      store.emit('sfx');
      return { ok: true, params: [...fx.params] };
    },
    sfx_load_preset: async ({ presetId = 0 }) => {
      const pid = Math.max(0, Math.min(SFX_PRESETS.length - 1, Math.round(Number(presetId) || 0)));
      const res = await bridge.request({ type: 'sfx_load_preset', presetId: pid });
      const fx = store.sfxBank[store.activeSfxIdx];
      if (res?.params) {
        fx.params = [...res.params];
        fx.name = SFX_PRESETS[pid].name;
        fx.tag = SFX_PRESETS[pid].tag;
        store.pushSfxHistory(fx.params, fx.name);
        store.markDirty(`Load SFX Preset: ${fx.name}`);
        store.emit('sfx');
      }
      return { ok: true, preset: SFX_PRESETS[pid], params: [...fx.params] };
    },
    sfx_mutate: async ({ seed }) => {
      const s0 = ((seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
      const res = await bridge.request({ type: 'sfx_mutate', seed: s0 });
      const fx = store.sfxBank[store.activeSfxIdx];
      if (res?.params) {
        fx.params = [...res.params];
        store.pushSfxHistory(fx.params, `Mutate #${store.sfxHistory.length + 1}`);
        store.markDirty(`Mutate SFX: ${fx.name}`);
        store.emit('sfx');
      }
      return { ok: true, seed: s0, params: [...fx.params] };
    },
    sfx_randomize: async ({ seed }) => {
      const s0 = ((seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
      const res = await bridge.request({ type: 'sfx_randomize', seed: s0 });
      const fx = store.sfxBank[store.activeSfxIdx];
      if (res?.params) {
        fx.params = [...res.params];
        store.pushSfxHistory(fx.params, `Rand #${store.sfxHistory.length + 1}`);
        store.markDirty(`Randomize SFX: ${fx.name}`);
        store.emit('sfx');
      }
      return { ok: true, seed: s0, params: [...fx.params] };
    },
    sfx_trigger: () => {
      bridge.fireLive({ type: 'sfx_trigger' });
      return { ok: true, activeSfxIdx: store.activeSfxIdx };
    },
    sfx_bounce_to_sample: async ({ slot = null }) => {
      const target = await store.bounceSfxToSample(slot);
      return { ok: true, slot: target, sample: store.samples[target] };
    },
    sfx_send_to_rack: async () => {
      const snap = await bridge.request({ type: 'sfx_send_to_rack' });
      if (snap) {
        store.rack = unpackRackSnapshot(snap);
        store.markDirty('Send SFX → Modular');
        store.emit('rack');
      }
      return { ok: true, modules: store.rack.modules.length, cables: store.rack.cables.length };
    },

    // ── 8-Bit Sampler ───────────────────────────────────────────────────────
    sampler_select_slot: ({ slot = 0 }) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(slot) || 0)));
      store.selectSample(sl, { switchView: false });
      return { ok: true, slot: sl, sample: store.samples[sl] };
    },
    sampler_rename: ({ slot, name }) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(slot ?? store.activeSampleSlot))));
      store.samples[sl].name = String(name || '').trim() || store.samples[sl].name;
      store.markDirty(`Rename SMP-0${sl + 1}`);
      store.emit('samples');
      store.emit('song');
      return { ok: true, slot: sl, name: store.samples[sl].name };
    },
    sampler_generate: async ({ slot, kind = 0, name }) => {
      const sl = slot !== undefined && slot !== null ? Math.max(0, Math.min(7, Math.round(Number(slot)))) : store.activeSampleSlot;
      const k = Math.max(0, Math.min(SAMPLE_GEN_PRESETS.length - 1, Math.round(Number(kind) || 0)));
      await bridge.request({ type: 'sample_generate', slot: sl, kind: k });
      store.refreshSampleSlotFromLocal(sl, name || SAMPLE_GEN_PRESETS[k].name);
      store.activeSampleSlot = sl;
      bridge.send({ type: 'sample_set_active', slot: sl });
      store.markDirty(`Generate ${SAMPLE_GEN_PRESETS[k].name}`);
      store.emit('samples');
      store.emit('song');
      return { ok: true, slot: sl, kind: k, sample: store.samples[sl] };
    },
    sampler_load_pcm: async (args) => {
      const sl = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : store.activeSampleSlot;
      let f32;
      let sr = Number(args.sampleRate) || 22050;
      if (typeof args.wavBase64 === 'string' && args.wavBase64.length > 0) {
        const decoded = decodeWavBytesToMonoFloat32(base64ToBytes(args.wavBase64));
        f32 = decoded.pcm;
        sr = decoded.sampleRate;
      } else if (Array.isArray(args.pcm)) {
        f32 = new Float32Array(args.pcm);
      } else {
        throw new Error('Provide wavBase64 or pcm float array');
      }
      await bridge.request({ type: 'sample_load_pcm', slot: sl, pcm: f32, sampleRate: sr });
      store.refreshSampleSlotFromLocal(sl, args.name || `Sample ${sl + 1}`);
      store.activeSampleSlot = sl;
      bridge.send({ type: 'sample_set_active', slot: sl });
      store.markDirty(`Load PCM → SMP-0${sl + 1}`);
      store.emit('samples');
      store.emit('song');
      return { ok: true, slot: sl, frames: f32.length, sampleRate: sr, sample: store.samples[sl] };
    },
    sampler_set_param: (args) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? store.activeSampleSlot))));
      const smp = store.samples[sl];
      const keyToPid = [
        ['trimStart', 0], ['trimEnd', 1], ['loopEnabled', 2], ['loopStart', 3], ['loopEnd', 4],
        ['rootNote', 5], ['gbaBits', 6], ['gbaRate', 7], ['gain', 8], ['reverse', 9],
      ];
      if (args.paramId !== undefined && args.value !== undefined) {
        const pid = Math.max(0, Math.min(9, Math.round(Number(args.paramId))));
        const val = Number(args.value);
        bridge.send({ type: 'sample_set_param', slot: sl, paramId: pid, value: val });
        const entry = keyToPid.find(([, p]) => p === pid);
        if (entry) smp[entry[0]] = (pid === 2 || pid === 9) ? val > 0.5 : val;
      } else {
        for (const [key, pid] of keyToPid) {
          if (args[key] === undefined) continue;
          const raw = args[key];
          const num = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw);
          bridge.send({ type: 'sample_set_param', slot: sl, paramId: pid, value: num });
          smp[key] = (pid === 2 || pid === 9) ? num > 0.5 : num;
        }
      }
      store.markDirty(`Sample SMP-0${sl + 1} Params`);
      store.emit('samples');
      return { ok: true, slot: sl, sample: store.samples[sl] };
    },
    sampler_process: async ({ slot, op = 0 }) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(slot ?? store.activeSampleSlot))));
      const code = resolveSampleOp(op);
      if (code === 4) {
        const smp = store.samples[sl];
        const pcm = store.samplePcm[sl];
        if (smp?.active && pcm && pcm.length > 8) {
          const out = new Float32Array(pcm);
          const fadeStart = Math.floor(out.length * 0.65);
          const fadeLen = Math.max(1, out.length - fadeStart);
          for (let i = fadeStart; i < out.length; i++) out[i] *= 1 - (i - fadeStart) / fadeLen;
          await bridge.request({ type: 'sample_load_pcm', slot: sl, pcm: out, sampleRate: smp.sampleRate || 22050 });
        }
      } else {
        await bridge.request({ type: 'sample_process', slot: sl, op: code });
      }
      store.refreshSampleSlotFromLocal(sl);
      store.markDirty(`Process SMP-0${sl + 1}`);
      store.emit('samples');
      store.emit('song');
      return { ok: true, slot: sl, op: code, sample: store.samples[sl] };
    },
    sampler_trigger: ({ slot, note }) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(slot ?? store.activeSampleSlot))));
      const n = Number(note ?? store.samples[sl]?.rootNote ?? 60);
      bridge.fireLive({ type: 'sample_trigger', slot: sl, note: n });
      return { ok: true, slot: sl, note: n };
    },
    sampler_assign_to_track: ({ slot, trk = 4 }) => {
      const sl = Math.max(0, Math.min(7, Math.round(Number(slot ?? store.activeSampleSlot))));
      const t = trk === 5 ? 5 : 4;
      store.song.tracks[t].p0 = 6 + sl;
      bridge.send({ type: 'seq_set_track_param', trk: t, param: 5, value: 6 + sl });
      store.markDirty(`Assign SMP-0${sl + 1} → CH${t + 1}`);
      store.emit('song');
      return { ok: true, slot: sl, trk: t };
    },

    // ── Mixer & Master Bus ──────────────────────────────────────────────────
    mixer_set_master: (args) => {
      if (args.masterGain !== undefined) store.masterGain = Math.max(0, Math.min(1.5, Number(args.masterGain)));
      if (args.echoMix !== undefined) store.song.echoMix = Math.max(0, Math.min(0.65, Number(args.echoMix)));
      if (args.gbaBits !== undefined) store.song.gbaBits = Math.max(4, Math.min(16, Number(args.gbaBits)));
      if (args.gbaRate !== undefined) store.song.gbaRate = Math.max(6000, Math.min(44100, Number(args.gbaRate)));
      if (args.swing !== undefined) {
        store.song.swing = Math.max(0, Math.min(0.45, Number(args.swing)));
        store.syncTransportToEngine(false);
      }
      store.syncMasterToEngine();
      store.markDirty('Mixer Master Bus');
      store.emit('song');
      return { ok: true, master: getStateSummary().master, swing: store.song.swing };
    },
    mixer_set_channel: (args) => {
      const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? store.selectedTrack))));
      const tr = store.song.tracks[trk];
      if (args.volume !== undefined) { tr.volume = Number(args.volume); bridge.send({ type: 'seq_set_track_param', trk, param: 0, value: tr.volume }); }
      if (args.pan !== undefined) { tr.pan = Number(args.pan); bridge.send({ type: 'seq_set_track_param', trk, param: 1, value: tr.pan }); }
      if (args.mute !== undefined) { tr.mute = !!args.mute; bridge.send({ type: 'seq_set_track_param', trk, param: 2, value: tr.mute ? 1 : 0 }); }
      if (args.solo !== undefined) { tr.solo = !!args.solo; bridge.send({ type: 'seq_set_track_param', trk, param: 3, value: tr.solo ? 1 : 0 }); }
      store.markDirty(`Mixer CH${trk + 1}`);
      store.emit('song');
      return { ok: true, trk, volume: tr.volume, pan: tr.pan, mute: tr.mute, solo: tr.solo };
    },

    // ── Exports & Audio Render ──────────────────────────────────────────────
    export_wav: (args) => {
      const modeRaw = args.mode ?? 'pattern';
      const exportMode = typeof modeRaw === 'number' ? Math.round(modeRaw) : (EXPORT_MODE_MAP[String(modeRaw).toLowerCase()] ?? 1);
      const sampleRate = Math.round(Number(args.sampleRate) || 32768);
      const stereo = args.stereo !== undefined ? !!args.stereo : (exportMode === 1 || exportMode === 2 || exportMode === 5);
      const loopChunk = args.loopChunk !== undefined ? !!args.loopChunk : (exportMode === 1 || exportMode === 2);

      let noteOrArg = Number(args.noteOrArg ?? 62);
      if (exportMode === 4) noteOrArg = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? args.noteOrArg ?? store.activeSampleSlot))));
      else if (exportMode === 5) {
        const t = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? (noteOrArg & 7)))));
        const isSong = args.isSong !== undefined ? !!args.isSong : (noteOrArg >= 256);
        noteOrArg = (isSong ? 256 : 0) | t;
      } else if (exportMode === 6) {
        noteOrArg = Math.max(0, Math.min(127, Math.round(Number(args.noteOrArg ?? store.gbaSynth?.params?.[14] ?? 60))));
      }

      const wav = bridge.exportWav({ exportMode, sampleRate, stereo, loopChunk, noteOrArg });
      const modeNames = ['sfx', 'pattern', 'song', 'modular', 'sample', 'stem', 'synth'];
      return {
        ok: true,
        mode: modeNames[exportMode] || String(exportMode),
        filename: `${slug(store.projectName)}_${modeNames[exportMode] || 'audio'}.wav`,
        sampleRate,
        stereo,
        loopChunk,
        bytes: wav.byteLength,
        base64: bytesToBase64(wav),
      };
    },
    export_stems_zip: (args) => {
      const sr = Math.round(Number(args.sampleRate) || 32768);
      const stereo = args.stereo !== undefined ? !!args.stereo : true;
      const loop = args.loopChunk !== undefined ? !!args.loopChunk : true;
      const isSong = args.isSong !== undefined ? !!args.isSong : store.songMode;
      const pSlug = slug(store.projectName);
      const entries = [];
      for (let t = 0; t < 6; t++) {
        const arg = (isSong ? 256 : 0) | t;
        const wav = bridge.exportWav({ exportMode: 5, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: arg });
        entries.push({ name: `${pSlug}_${TRACK_SPECS[t].code.toLowerCase()}_${slug(TRACK_SPECS[t].name)}.wav`, data: wav });
      }
      const zipBytes = buildZip(entries);
      return {
        ok: true,
        filename: `${pSlug}_stems.zip`,
        trackCount: 6,
        sampleRate: sr,
        stereo,
        isSong,
        bytes: zipBytes.byteLength,
        base64: bytesToBase64(zipBytes),
      };
    },
    export_sfx_pack_zip: (args) => {
      const sr = Math.round(Number(args.sampleRate) || 32768);
      const stereo = args.stereo !== undefined ? !!args.stereo : false;
      const pSlug = slug(store.projectName);
      const entries = [];
      const savedIdx = store.activeSfxIdx;
      for (let i = 0; i < store.sfxBank.length; i++) {
        const fx = store.sfxBank[i];
        bridge.applyLocal({ type: 'sync_full_sfx', params: fx.params });
        const wav = bridge.exportWav({ exportMode: 0, sampleRate: sr, stereo, loopChunk: false, noteOrArg: 62 });
        entries.push({ name: `${String(i + 1).padStart(2, '0')}_${slug(fx.name)}.wav`, data: wav });
      }
      if (store.sfxBank[savedIdx]) bridge.applyLocal({ type: 'sync_full_sfx', params: store.sfxBank[savedIdx].params });
      const zipBytes = buildZip(entries);
      return {
        ok: true,
        filename: `${pSlug}_sfx_pack.zip`,
        sfxCount: entries.length,
        sampleRate: sr,
        stereo,
        bytes: zipBytes.byteLength,
        base64: bytesToBase64(zipBytes),
      };
    },
  };
}

async function bootstrap() {
  const bridge = new SynthEngineBridge();
  const store = new StudioStore(bridge);

  // Apply persisted polarity theme immediately
  document.documentElement.setAttribute('data-theme', store.theme);

  const boot = await bridge.load();
  await store.initFromWasm(boot);

  const shellEl = $('daw-shell');
  const syncShellLayout = () => {
    shellEl.classList.toggle('browser-closed', !store.browserOpen);
    shellEl.classList.toggle('inspector-closed', !store.inspectorOpen);
    const octLow = `C${store.keyOctave}`;
    const octHigh = `B${store.keyOctave + 1}`;
    $('footer-typing-label').textContent = store.typingPianoArmed
      ? `Keys: ${store.getKeyTargetLabel()} · ${octLow}–${octHigh}`
      : 'Keys: Muted (Shift+M)';
    $('footer-typing-dot').className = `led-dot ${store.typingPianoArmed ? 'cyan' : ''}`;
  };

  let pqcModal = null;
  let browser = null;
  let samplerView = null;

  // Actions shared across Header, Browser, Inspector, Palette & Shortcuts
  const actions = {
    openPalette: () => palette.openPalette(),
    openShortcuts: () => palette.openShortcuts(),
    openHistory: () => palette.openHistory(),
    openExport: (tab) => exportModal.open(tab),
    openPqcSecurity: (tab = 'keys') => pqcModal?.open(tab),
    saveProject: () => {
      const json = store.exportProjectJson();
      const fname = `${slug(store.projectName)}.seq.json`;
      triggerDownload(new TextEncoder().encode(json), fname, 'application/json');
      store.toast(`Saved ${fname} (lossless 16-bit samples included)`, 'success');
    },
    saveWorkspaceProject: async () => {
      try {
        const json = store.exportProjectJson();
        const fname = `${slug(store.projectName)}.seq.json`;
        const resp = await fetch('/api/workspace/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: [{ rel: fname, text: json }] }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        store.toast(`Saved ${fname} directly to workspace`, 'success');
        browser?.refreshWorkspace?.();
      } catch (err) {
        store.toast(`Workspace save unavailable: ${err.message}`, 'danger');
      }
    },
    openProject: () => $('project-file-input').click(),
    importSampleFile: () => $('sample-file-input').click(),
    importSampleBlob: (file) => samplerView?.importAudioBlob(file),
    newBlankProject: () => {
      store.newBlankProject();
    },
    newDemoProject: () => {
      store.newDemoProject();
    },
    addModularNode: (kind) => {
      store.setView('modular');
      modularView.addModule(kind);
    },
  };

  const inputRouter = new InputRouter(store, bridge, actions);
  const palette = new CommandPalette($('palette-modal'), $('shortcuts-modal'), $('history-modal'), store, bridge, inputRouter, actions);
  const exportModal = new ExportModal($('export-modal'), store, bridge, inputRouter, {
    onWorkspaceSaved: () => browser?.refreshWorkspace?.(),
  });
  pqcModal = createPqcSecurityModal({
    store,
    router: inputRouter,
    appName: 'Audio Sequencer',
    port: Number(window.location.port) || 4173,
    stdioScriptPath: 'mcp/stdio-server.mjs',
  });

  const headerBar = new HeaderBar($('daw-header'), store, bridge, actions);
  browser = new ProjectBrowser($('daw-browser'), store, bridge, actions);
  const inspector = new ContextInspector($('daw-inspector'), store, bridge, actions);
  const pianoDrawer = new PianoDrawer($('piano-drawer'), store, bridge);

  const composeView = new ComposeView($('view-compose'), store, bridge);
  const synthView = new SynthStudioView($('view-synth'), store, bridge, actions);
  const modularView = new ModularView($('view-modular'), store, bridge);
  const sfxView = new SfxStudioView($('view-sfx'), store, bridge, actions);
  samplerView = new SamplerStudioView($('view-sampler'), store, bridge, actions);
  const mixerView = new MixerView($('view-mixer'), store, bridge);

  inputRouter.onKeyVisual = (midi, active) => pianoDrawer.setKeyHighlight(midi, active);
  inputRouter.attach();

  // View switching
  const viewEls = {
    compose: $('view-compose'),
    synth:   $('view-synth'),
    modular: $('view-modular'),
    sfx:     $('view-sfx'),
    sampler: $('view-sampler'),
    mixer:   $('view-mixer'),
  };
  const syncActiveView = () => {
    for (const [id, node] of Object.entries(viewEls)) {
      node.classList.toggle('active', store.activeView === id);
    }
    syncShellLayout();
  };

  // Store Subscriptions for Shell & Footer
  store.on('view', syncActiveView);
  store.on('layout', syncShellLayout);
  store.on('selection', syncShellLayout);
  store.on('keyTarget', syncShellLayout);
  store.on('gbaSynth', syncShellLayout);
  store.on('all', () => { syncActiveView(); syncShellLayout(); });

  store.on('info', (txt) => {
    $('footer-info').textContent = txt;
  });

  store.on('saveStatus', () => {
    $('footer-save-status').textContent = store.saveStatus;
  });

  store.on('audio', () => {
    const modeTag = store.audioMode === 'compat' ? 'Compat' : 'Live';
    $('footer-audio-dot').className = `led-dot ${store.audioArmed ? 'green' : 'amber'}`;
    $('footer-audio-label').textContent = store.audioArmed
      ? `${(store.audioSampleRate / 1000).toFixed(1)}k ${modeTag}`
      : 'Standby';
  });

  store.on('toast', ({ message, tone }) => {
    const t = el('div', { class: `toast-item ${tone || ''}` }, message);
    $('toast-stack').appendChild(t);
    setTimeout(() => t.remove(), 3200);
  });

  // Footer controls & mobile/tablet drawer scrim
  const scrimEl = $('drawer-scrim');
  if (scrimEl) {
    scrimEl.addEventListener('click', () => {
      if (store.browserOpen) store.toggleBrowser(false);
      if (store.inspectorOpen) store.toggleInspector(false);
    });
  }
  let wasOverlay = window.innerWidth <= 1100;
  window.addEventListener('resize', () => {
    const isOverlay = window.innerWidth <= 1100;
    if (isOverlay && !wasOverlay) {
      if (store.browserOpen) store.browserOpen = false;
      if (store.inspectorOpen) store.inspectorOpen = false;
      store.emit('layout');
    }
    wasOverlay = isOverlay;
  });

  $('footer-wasm-badge').textContent = `WASM ${(store.wasmSizeBytes / 1024).toFixed(0)} KB`;
  $('footer-typing-btn').addEventListener('click', () => store.toggleTypingPiano());
  $('footer-mcp-btn').addEventListener('click', () => pqcModal.open('mcp'));
  $('footer-audio-btn').addEventListener('click', () => {
    bridge.unlockAudioGesture();
    bridge.ensureAudio().catch((err) => store.toast(`Audio error: ${err?.message || err}`, 'danger'));
  });

  // Live MCP SSE Bridge (drives this open browser tab in real time when agents invoke tools!)
  const liveActions = buildLiveActions({ store, bridge, modularView, composeView });
  const liveBridge = startLiveBridge({
    appKind: 'sequencer',
    actions: liveActions,
    onStatus: ({ connected }) => {
      const dot = $('footer-mcp-dot');
      const lbl = $('footer-mcp-label');
      if (dot) dot.className = `led-dot ${connected ? 'cyan' : 'amber'}`;
      if (lbl) lbl.textContent = connected ? 'MCP Live' : 'MCP Ready';
    },
  });

  // File Inputs
  $('project-file-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      store.restoreSnapshot(parsed, { pushHistory: true });
      store.toast(`Opened "${parsed.projectName || file.name}"`, 'success');
    } catch (err) {
      store.toast(`Failed to open project: ${err.message}`, 'danger');
    }
  });

  $('sample-file-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    await samplerView.importAudioBlob(file);
    store.setView('sampler');
  });

  // Synchronous iOS/iPadOS + desktop Web Audio auto-unlock on first touch/pointer gesture
  // and automatic resume if iOS suspends/interrupts AudioContext after switching tabs/apps
  const armOrResumeAudio = () => {
    bridge.unlockAudioGesture();
    if (!bridge.armed) {
      bridge.ensureAudio().catch(() => {});
    } else if (bridge.ctx && (bridge.ctx.state === 'suspended' || bridge.ctx.state === 'interrupted')) {
      bridge.ctx.resume().catch(() => {});
    }
  };
  window.addEventListener('touchstart', armOrResumeAudio, { passive: true, capture: true });
  window.addEventListener('pointerdown', armOrResumeAudio, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && bridge.armed && bridge.ctx && bridge.ctx.state !== 'running') {
      bridge.ctx.resume().catch(() => {});
    }
  });

  // Initial sync & render
  syncActiveView();
  syncShellLayout();
  store.emit('all');

  // Unified 60fps Telemetry & Playhead Animation Loop
  const rafLoop = () => {
    headerBar.tickTelemetry();
    composeView.tickTelemetry();
    synthView.tickTelemetry();
    modularView.tickTelemetry();
    sfxView.tickTelemetry();
    samplerView.tickTelemetry();
    mixerView.tickTelemetry();
    requestAnimationFrame(rafLoop);
  };
  requestAnimationFrame(rafLoop);

  // Expose studio handle for debugging & automation
  window.__STUDIO__ = { store, bridge, liveBridge, headerBar, browser, inspector, composeView, synthView, modularView, sfxView, samplerView, mixerView };
}

bootstrap().catch((err) => {
  console.error(err);
  const info = document.getElementById('footer-info');
  if (info) info.textContent = `Boot Error: ${err.message}`;
});
