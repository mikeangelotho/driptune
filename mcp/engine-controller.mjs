// Full-Parity Headless Audio Sequencer Engine Controller (Node.js + Native WebAssembly `web/engine.wasm`).
// Mirrors StudioStore 1:1 so every single user action can be executed headlessly OR via the live browser UI bridge.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  autoLayoutPositions,
  BLANK_SFX_PARAMS,
  DEFAULT_SAMPLE_NAMES,
  FACTORY_PATCHES,
  FACTORY_SONGS,
  findOpenLaneSpot,
  GBA_HW_PROFILES,
  GBA_SYNTH_PRESETS,
  MODULE_SPECS,
  PAT_NAMES,
  SAMPLE_GEN_PRESETS,
  SFX_PRESETS,
  TRACK_SPECS,
  unpackRackSnapshot,
  unpackSamplesMeta,
  unpackSongSnapshot,
} from '../web/js/core/specs.js';
import { buildZip } from '../web/js/core/zip.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_WASM_PATH = path.resolve(REPO_ROOT, 'web', 'engine.wasm');
const MAX_UNDO = 50;

export const ALLOWED_WORKSPACE_EXTS = new Set(['.wav', '.json', '.zip', '.ogg']);

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function slug(str) {
  return String(str || 'audio').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'audio';
}

function encodePcm16Base64(f32) {
  if (!f32 || f32.length === 0) return '';
  const i16 = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const c = Math.max(-1, Math.min(1, f32[i]));
    i16[i] = Math.round(c * 32767);
  }
  return Buffer.from(i16.buffer, i16.byteOffset, i16.byteLength).toString('base64');
}

function decodePcm16Base64(b64) {
  if (!b64) return new Float32Array(0);
  const buf = Buffer.from(b64, 'base64');
  const count = Math.floor(buf.byteLength / 2);
  const f32 = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    f32[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return f32;
}

export function decodeWavBufferToMonoFloat32(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 44) throw new Error('WAV buffer too small');
  const riff = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  const wave = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
  if (riff !== 'RIFF' || wave !== 'WAVE') throw new Error('Not a valid RIFF/WAVE file');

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

  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = bytesPerSample * numChannels;
  const frameCount = Math.floor(dataSize / frameBytes);
  const mono = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const off = dataOffset + i * frameBytes + ch * bytesPerSample;
      let v = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        v = dv.getFloat32(off, true);
      } else if (bitsPerSample === 8) {
        v = (u8[off] - 128) / 128;
      } else if (bitsPerSample === 16) {
        v = dv.getInt16(off, true) / 32768;
      } else if (bitsPerSample === 24) {
        let s = u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16);
        if (s & 0x800000) s |= ~0xffffff;
        v = s / 8388608;
      } else if (bitsPerSample === 32) {
        v = dv.getInt32(off, true) / 2147483648;
      }
      sum += v;
    }
    mono[i] = Math.max(-1, Math.min(1, sum / numChannels));
  }
  return { pcm: mono, sampleRate };
}

export function createWorkspaceHelpers(workspaceRoot = null) {
  const root = path.resolve(
    workspaceRoot || process.env.WORKSPACE_DIR || process.env.PROJECT_DIR || path.join(REPO_ROOT, 'workspace')
  );

  function ensureRoot() {
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  }

  function safePath(rel) {
    if (!rel || typeof rel !== 'string') return null;
    const cleaned = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..') || path.isAbsolute(cleaned)) return null;
    const full = path.resolve(root, cleaned);
    if (!full.startsWith(root + path.sep) && full !== root) return null;
    return full;
  }

  function list() {
    ensureRoot();
    const files = [];
    const walk = (dir, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, rel);
        } else {
          const ext = path.extname(entry.name).toLowerCase();
          if (!ALLOWED_WORKSPACE_EXTS.has(ext)) continue;
          const st = fs.statSync(full);
          files.push({ name: entry.name, rel, ext, bytes: st.size, mtimeMs: st.mtimeMs });
        }
      }
    };
    walk(root);
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { available: true, root, files };
  }

  function saveFiles(files) {
    ensureRoot();
    if (!Array.isArray(files) || files.length === 0) throw new Error('No files provided');
    const saved = [];
    for (const f of files) {
      const full = safePath(f.rel);
      if (!full) throw new Error(`Invalid workspace path: ${f.rel}`);
      const ext = path.extname(full).toLowerCase();
      if (!ALLOWED_WORKSPACE_EXTS.has(ext)) throw new Error(`Disallowed extension: ${ext} (allowed: ${[...ALLOWED_WORKSPACE_EXTS].join(', ')})`);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      let bytes = 0;
      if (typeof f.base64 === 'string') {
        const buf = Buffer.from(f.base64, 'base64');
        fs.writeFileSync(full, buf);
        bytes = buf.byteLength;
      } else if (typeof f.text === 'string') {
        const buf = Buffer.from(f.text, 'utf8');
        fs.writeFileSync(full, buf);
        bytes = buf.byteLength;
      } else {
        throw new Error(`Missing text or base64 content for ${f.rel}`);
      }
      saved.push({ rel: f.rel, fullPath: full, bytes });
    }
    return { ok: true, root, saved };
  }

  function readFile(rel, encoding = 'utf8') {
    const full = safePath(rel);
    if (!full || !fs.existsSync(full)) throw new Error(`Workspace file not found: ${rel}`);
    const buf = fs.readFileSync(full);
    const ext = path.extname(full).toLowerCase();
    return {
      ok: true,
      rel,
      ext,
      bytes: buf.byteLength,
      content: encoding === 'base64' ? buf.toString('base64') : buf.toString('utf8'),
      encoding,
    };
  }

  return { root, ensureRoot, safePath, list, saveFiles, readFile };
}

export const EXPORT_MODE_MAP = {
  sfx: 0,
  pattern: 1,
  song: 2,
  modular: 3,
  sample: 4,
  stem: 5,
  synth: 6,
};

export async function createSequencerController({ wasmPath = DEFAULT_WASM_PATH, workspaceRoot = null } = {}) {
  const wasmBytes = fs.readFileSync(wasmPath);
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === 'function') {
    e.__wasm_call_ctors();
  }
  const h = e.synth_create(44100);
  const workspace = createWorkspaceHelpers(workspaceRoot);

  function alloc(n) {
    const p = e.blood_alloc(Math.max(4, n), 16) >>> 0;
    if (!p) throw new Error(`WASM alloc(${n}) failed`);
    return p;
  }

  function readRackRaw() {
    const mp = alloc(240 * 4);
    const cp = alloc(384 * 4);
    const wp = alloc(32);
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

  function readSongRaw() {
    const mp = alloc(106 * 4);
    const pp = alloc(1344);
    const tp = alloc(256);
    const wp = alloc(32);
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

  function readSfxRaw() {
    const sp = alloc(20 * 4);
    e.synth_sfx_read_params(h, sp, 20);
    const params = Array.from(new Float32Array(e.memory.buffer, sp, 20));
    e.blood_free(sp, 20 * 4);
    return params;
  }

  function readSamplesMetaRaw() {
    const sp = alloc(104 * 4);
    e.synth_sample_read_meta(h, sp, 104);
    const meta = Array.from(new Float32Array(e.memory.buffer, sp, 104));
    e.blood_free(sp, 104 * 4);
    return meta;
  }

  function readGbaSynthRaw() {
    const pp = alloc(38 * 4);
    const wp = alloc(32);
    e.synth_gba_read_params(h, pp, 38);
    const params = Array.from(new Float32Array(e.memory.buffer, pp, 38));
    e.synth_gba_read_wave_ram(h, wp, 32);
    const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
    e.blood_free(pp, 38 * 4);
    e.blood_free(wp, 32);
    return { params, wave };
  }

  function readSamplePcm(slot, len) {
    if (!len || len <= 0) return new Float32Array(0);
    const ptr = alloc(len * 4);
    const got = e.synth_sample_read_pcm(h, slot >>> 0, ptr, len) >>> 0;
    const out = new Float32Array(e.memory.buffer, ptr, got).slice();
    e.blood_free(ptr, len * 4);
    return out;
  }

  function loadSamplePcmToWasm(slot, pcm, sampleRate = 22050) {
    const arr = pcm instanceof Float32Array ? pcm : new Float32Array(pcm || []);
    const bytes = Math.max(4, arr.length * 4);
    const ptr = alloc(bytes);
    new Float32Array(e.memory.buffer, ptr, arr.length).set(arr);
    e.synth_sample_load_pcm(h, slot >>> 0, ptr, arr.length, sampleRate);
    e.blood_free(ptr, bytes);
  }

  function exportWavBytes({ exportMode, sampleRate = 32768, stereo = true, loopChunk = false, noteOrArg = 62 }) {
    const byteLen = e.synth_prepare_wav(
      h, exportMode >>> 0, sampleRate >>> 0, stereo ? 1 : 0, loopChunk ? 1 : 0, noteOrArg >>> 0
    ) >>> 0;
    if (byteLen === 0) throw new Error('WASM WAV encoder returned 0 bytes');
    const ptr = alloc(byteLen);
    const got = e.synth_read_wav(h, ptr, byteLen) >>> 0;
    const wavBytes = new Uint8Array(e.memory.buffer, ptr, got).slice();
    e.blood_free(ptr, byteLen);
    return wavBytes;
  }

  // ── Headless Studio State (1:1 Mirror of StudioStore) ──────────────────────────────────────
  const state = {
    projectName: 'untitled_01',
    activeView: 'compose',
    noteLens: 'piano',
    theme: 'dark',
    browserOpen: true,
    inspectorOpen: true,
    deviceStripOpen: true,
    pianoDrawerOpen: false,
    typingPianoArmed: true,
    playing: false,
    songMode: false,
    loopEnabled: true,
    keyOctave: 3,
    selectedTrack: 0,
    selectedStep: null,
    selectedModuleSlot: null,
    selectedCableKey: null,
    activeSampleSlot: 0,
    activeSfxIdx: 0,
    selectedTable: 0,
    scaleName: 'D Minor',
    foldScale: false,
    showGhostNotes: true,
    pianoSubLane: 'vel',
    masterGain: 0.90,
    rack: unpackRackSnapshot(readRackRaw()),
    song: unpackSongSnapshot(readSongRaw()),
    sfxBank: [],
    sfxHistory: [],
    gbaSynth: { name: GBA_SYNTH_PRESETS[0].name, presetId: 0, params: [], wave: [], holdDrone: false, autoAudition: true },
    gbaSynthHistory: [],
    userGbaSynths: [],
    userPatches: [],
    userSongs: [],
    samples: unpackSamplesMeta(readSamplesMetaRaw(), DEFAULT_SAMPLE_NAMES),
    samplePcm: new Array(8).fill(null),
    undoStack: [],
    redoStack: [],
  };

  function refreshAllSamplePcm() {
    for (let i = 0; i < 8; i++) {
      const s = state.samples[i];
      state.samplePcm[i] = s && s.active && s.len > 0 ? readSamplePcm(i, s.len) : null;
    }
  }

  function refreshSampleSlot(slot, customName = null) {
    const names = state.samples.map((s) => s.name);
    if (customName) names[slot] = customName;
    state.samples = unpackSamplesMeta(readSamplesMetaRaw(), names);
    const s = state.samples[slot];
    state.samplePcm[slot] = s && s.active && s.len > 0 ? readSamplePcm(slot, s.len) : null;
  }

  function findFreeSampleSlot() {
    const empty = state.samples.findIndex((s) => !s.active);
    return empty !== -1 ? empty : state.activeSampleSlot;
  }

  function syncMasterToWasm() {
    e.synth_set_master(h, state.masterGain, state.song.echoMix ?? 0.16, state.song.gbaBits ?? 12, state.song.gbaRate ?? 32768);
  }

  function syncTransportToWasm(resetOnPlay = false) {
    e.synth_seq_set_transport_ex(
      h,
      state.playing ? 1 : 0,
      resetOnPlay ? 1 : 0,
      state.songMode ? 1 : 0,
      state.loopEnabled ? 1 : 0,
      state.song.activePattern ?? 0,
      state.song.stepCount ?? 16,
      state.song.bpm ?? 136,
      state.song.swing ?? 0,
      state.song.loopStartBar ?? 0,
      state.song.loopEndBar ?? state.song.songLen ?? 4
    );
  }

  function syncKeyTargetToWasm() {
    let target = 1 + state.selectedTrack;
    if (state.activeView === 'modular') target = 0;
    else if (state.activeView === 'synth') target = 9;
    else if (state.activeView === 'sfx') target = 7;
    else if (state.activeView === 'sampler') target = 8;
    e.synth_set_key_target(h, target >>> 0);
  }

  function syncFullSongToWasm(song) {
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

  function syncFullRackToWasm(rack) {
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

  function syncFullSfxToWasm(params) {
    if (!Array.isArray(params)) return;
    for (let i = 0; i < Math.min(20, params.length); i++) e.synth_sfx_set_param(h, i, params[i]);
  }

  function syncFullGbaSynthToWasm(params, wave) {
    if (Array.isArray(params)) {
      for (let i = 0; i < Math.min(38, params.length); i++) {
        if (i === 34 || i === 35) continue;
        e.synth_gba_set_param(h, i, params[i]);
      }
      if (params.length > 34) e.synth_gba_set_param(h, 34, params[34]);
      if (params.length > 35) e.synth_gba_set_param(h, 35, params[35]);
    }
    if (Array.isArray(wave) && wave.length === 32) {
      for (let i = 0; i < 32; i++) e.synth_gba_set_wave_ram(h, i, wave[i] & 15);
    }
  }

  function captureSnapshot() {
    return {
      version: 6,
      savedAt: Date.now(),
      projectName: state.projectName,
      masterGain: state.masterGain,
      scaleName: state.scaleName,
      rack: deepClone(state.rack),
      song: deepClone(state.song),
      sfxBank: deepClone(state.sfxBank),
      activeSfxIdx: state.activeSfxIdx,
      gbaSynth: deepClone({
        name: state.gbaSynth.name,
        presetId: state.gbaSynth.presetId,
        params: state.gbaSynth.params,
        wave: state.gbaSynth.wave,
      }),
      userGbaSynths: deepClone(state.userGbaSynths),
      activeSampleSlot: state.activeSampleSlot,
      userPatches: deepClone(state.userPatches),
      userSongs: deepClone(state.userSongs),
      samples: deepClone(state.samples),
      samplePcm: state.samplePcm.map((p) => (p ? p : null)),
    };
  }

  function pushUndo(label = 'Edit') {
    state.undoStack.push({ label, ts: Date.now(), snap: captureSnapshot() });
    if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
    state.redoStack = [];
  }

  function restoreSnapshot(data, pushHistory = true) {
    if (!data) return;
    state.projectName = data.projectName || 'untitled_01';
    state.masterGain = data.masterGain ?? 0.90;
    if (data.scaleName) state.scaleName = data.scaleName;
    if (data.rack) state.rack = deepClone(data.rack);
    if (data.song) {
      state.song = deepClone(data.song);
      if (state.song.loopStartBar === undefined) state.song.loopStartBar = 0;
      if (state.song.loopEndBar === undefined) state.song.loopEndBar = state.song.songLen || 4;
      if (!Array.isArray(state.song.ch3Wave) || state.song.ch3Wave.length !== 32) {
        state.song.ch3Wave = [15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
      }
    }
    if (Array.isArray(data.sfxBank) && data.sfxBank.length > 0) {
      state.sfxBank = deepClone(data.sfxBank);
      state.activeSfxIdx = Math.max(0, Math.min(state.sfxBank.length - 1, data.activeSfxIdx || 0));
    }
    if (data.gbaSynth && Array.isArray(data.gbaSynth.params) && data.gbaSynth.params.length === 38) {
      state.gbaSynth.name = data.gbaSynth.name || 'Custom Sound';
      state.gbaSynth.presetId = data.gbaSynth.presetId ?? -1;
      state.gbaSynth.params = [...data.gbaSynth.params];
      if (Array.isArray(data.gbaSynth.wave) && data.gbaSynth.wave.length === 32) state.gbaSynth.wave = [...data.gbaSynth.wave];
      state.gbaSynth.holdDrone = false;
    }
    if (Array.isArray(data.userGbaSynths)) state.userGbaSynths = deepClone(data.userGbaSynths);
    if (Array.isArray(data.userPatches)) state.userPatches = deepClone(data.userPatches);
    if (Array.isArray(data.userSongs)) state.userSongs = deepClone(data.userSongs);

    if (Array.isArray(data.samples)) {
      const names = data.samples.map((s, i) => s?.name || DEFAULT_SAMPLE_NAMES[i]);
      for (let i = 0; i < 8; i++) {
        const s = data.samples[i];
        const pcmRaw = data.samplePcm?.[i] || (s?.pcm16b64 ? decodePcm16Base64(s.pcm16b64) : null);
        if (s && s.active && pcmRaw && pcmRaw.length > 0) {
          const f32 = pcmRaw instanceof Float32Array ? pcmRaw : new Float32Array(pcmRaw);
          state.samplePcm[i] = f32;
          loadSamplePcmToWasm(i, f32, s.sampleRate || 22050);
          e.synth_sample_set_param(h, i, 0, s.trimStart ?? 0);
          e.synth_sample_set_param(h, i, 1, s.trimEnd ?? 1);
          e.synth_sample_set_param(h, i, 2, s.loopEnabled ? 1 : 0);
          e.synth_sample_set_param(h, i, 3, s.loopStart ?? 0);
          e.synth_sample_set_param(h, i, 4, s.loopEnd ?? 1);
          e.synth_sample_set_param(h, i, 5, s.rootNote ?? 60);
          e.synth_sample_set_param(h, i, 6, s.gbaBits ?? 8);
          e.synth_sample_set_param(h, i, 7, s.gbaRate ?? 16384);
          e.synth_sample_set_param(h, i, 8, s.gain ?? 1);
          e.synth_sample_set_param(h, i, 9, s.reverse ? 1 : 0);
        } else if (s && !s.active) {
          state.samplePcm[i] = null;
          e.synth_sample_process(h, i, 3);
        }
      }
      state.samples = unpackSamplesMeta(readSamplesMetaRaw(), names);
      if (data.activeSampleSlot !== undefined) state.activeSampleSlot = data.activeSampleSlot & 7;
    }

    syncFullRackToWasm(state.rack);
    syncFullSongToWasm(state.song);
    if (state.sfxBank[state.activeSfxIdx]) syncFullSfxToWasm(state.sfxBank[state.activeSfxIdx].params);
    if (state.gbaSynth.params.length === 38) syncFullGbaSynthToWasm(state.gbaSynth.params, state.gbaSynth.wave);
    syncMasterToWasm();
    syncTransportToWasm(false);
    if (pushHistory) pushUndo('Load Project');
  }

  // Initial seed (mirrors StudioStore.initFromWasm)
  refreshAllSamplePcm();
  const gsInit = readGbaSynthRaw();
  state.gbaSynth.params = [...gsInit.params];
  state.gbaSynth.wave = [...gsInit.wave];
  state.gbaSynthHistory = [{ params: [...gsInit.params], wave: [...gsInit.wave], label: state.gbaSynth.name, ts: Date.now() }];
  for (const p of SFX_PRESETS) {
    e.synth_sfx_load_preset(h, p.id);
    state.sfxBank.push({ id: `fx_${p.id}`, name: p.name, tag: p.tag, params: readSfxRaw() });
  }
  syncFullSfxToWasm(state.sfxBank[0].params);
  state.sfxHistory = [{ params: [...state.sfxBank[0].params], label: state.sfxBank[0].name, ts: Date.now() }];
  syncMasterToWasm();
  syncTransportToWasm(false);
  syncKeyTargetToWasm();
  pushUndo('Initial Session');

  function getStateSummary() {
    const activePat = state.song.activePattern;
    const patGrid = state.song.patterns[activePat];
    const activeNotesPerTrack = patGrid.map((row) => row.slice(0, state.song.stepCount).filter((c) => c.active).length);
    return {
      mode: 'headless-wasm',
      projectName: state.projectName,
      ui: {
        activeView: state.activeView,
        noteLens: state.noteLens,
        theme: state.theme,
        browserOpen: state.browserOpen,
        inspectorOpen: state.inspectorOpen,
        deviceStripOpen: state.deviceStripOpen,
        pianoDrawerOpen: state.pianoDrawerOpen,
        typingPianoArmed: state.typingPianoArmed,
        keyOctave: state.keyOctave,
        scaleName: state.scaleName,
        foldScale: state.foldScale,
        showGhostNotes: state.showGhostNotes,
        pianoSubLane: state.pianoSubLane,
      },
      selection: {
        selectedTrack: state.selectedTrack,
        selectedStep: state.selectedStep,
        selectedModuleSlot: state.selectedModuleSlot,
        selectedCableKey: state.selectedCableKey,
        activeSampleSlot: state.activeSampleSlot,
        activeSfxIdx: state.activeSfxIdx,
        selectedTable: state.selectedTable,
      },
      transport: {
        playing: state.playing,
        songMode: state.songMode,
        loopEnabled: state.loopEnabled,
        bpm: state.song.bpm,
        swing: state.song.swing,
        activePattern: activePat,
        activePatternName: PAT_NAMES[activePat],
        stepCount: state.song.stepCount,
        songLen: state.song.songLen,
        loopStartBar: state.song.loopStartBar,
        loopEndBar: state.song.loopEndBar,
        songOrder: state.song.songOrder.slice(0, state.song.songLen),
      },
      master: {
        masterGain: state.masterGain,
        echoMix: state.song.echoMix,
        gbaBits: state.song.gbaBits,
        gbaRate: state.song.gbaRate,
      },
      counts: {
        activeNotesPerTrack,
        rackModules: state.rack.modules.length,
        rackCables: state.rack.cables.length,
        sfxCount: state.sfxBank.length,
        activeSamples: state.samples.filter((s) => s.active).length,
        userSongs: state.userSongs.length,
        userPatches: state.userPatches.length,
        userSynths: state.userGbaSynths.length,
        undoDepth: state.undoStack.length,
        redoDepth: state.redoStack.length,
      },
      activeSfx: state.sfxBank[state.activeSfxIdx] ? { idx: state.activeSfxIdx, name: state.sfxBank[state.activeSfxIdx].name, tag: state.sfxBank[state.activeSfxIdx].tag } : null,
      activeSynth: { name: state.gbaSynth.name, presetId: state.gbaSynth.presetId, holdDrone: state.gbaSynth.holdDrone },
      activeSample: state.samples[state.activeSampleSlot] || null,
    };
  }

  function exportProjectJsonString() {
    const snap = captureSnapshot();
    const portableSamples = snap.samples.map((s, i) => ({
      ...s,
      pcm16b64: s.active && snap.samplePcm[i] ? encodePcm16Base64(snap.samplePcm[i]) : '',
    }));
    delete snap.samplePcm;
    snap.samples = portableSamples;
    snap.app = 'AUDIO_SEQUENCER_STUDIO';
    return JSON.stringify(snap, null, 2);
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

  // ── Full-Parity Action Dispatcher ──────────────────────────────────────────────────────────
  async function exec(action, args = {}) {
    switch (action) {
      // ── State & Project ─────────────────────────────────────────────────────
      case 'get_state':
        return getStateSummary();

      case 'new_blank_project': {
        state.playing = false;
        state.projectName = args.projectName || 'untitled_01';
        e.synth_load_init_patch(h);
        state.rack = unpackRackSnapshot(readRackRaw());
        e.synth_seq_new_blank_song(h, Number(args.bpm) || 128);
        state.song = unpackSongSnapshot(readSongRaw());
        state.sfxBank = [{ id: `fx_blank_${Date.now()}`, name: 'Blank SFX 1', tag: 'Custom', params: [...BLANK_SFX_PARAMS] }];
        state.activeSfxIdx = 0;
        syncFullSfxToWasm(state.sfxBank[0].params);
        state.userPatches = [];
        state.userSongs = [];
        syncMasterToWasm();
        syncTransportToWasm(true);
        pushUndo('New Blank Project');
        return { ok: true, state: getStateSummary() };
      }

      case 'load_demo_project': {
        state.playing = false;
        state.projectName = args.projectName || 'demo_01';
        e.synth_load_factory_patch(h, 0);
        state.rack = unpackRackSnapshot(readRackRaw());
        e.synth_load_factory_song(h, 0);
        state.song = unpackSongSnapshot(readSongRaw());
        state.scaleName = FACTORY_SONGS[0].key;
        state.sfxBank = [];
        for (const p of SFX_PRESETS) {
          e.synth_sfx_load_preset(h, p.id);
          state.sfxBank.push({ id: `fx_${p.id}_${Date.now()}`, name: p.name, tag: p.tag, params: readSfxRaw() });
        }
        state.activeSfxIdx = 0;
        syncFullSfxToWasm(state.sfxBank[0].params);
        syncMasterToWasm();
        syncTransportToWasm(true);
        pushUndo('Load Demo Project');
        return { ok: true, state: getStateSummary() };
      }

      case 'rename_project': {
        state.projectName = String(args.name || '').trim() || 'untitled_01';
        pushUndo('Rename Project');
        return { ok: true, projectName: state.projectName };
      }

      case 'export_project_json':
        return { ok: true, projectName: state.projectName, filename: `${slug(state.projectName)}.seq.json`, json: exportProjectJsonString() };

      case 'load_project_json': {
        const parsed = typeof args.json === 'string' ? JSON.parse(args.json) : (args.project || args.json);
        if (!parsed || typeof parsed !== 'object') throw new Error('Invalid project JSON');
        restoreSnapshot(parsed, true);
        return { ok: true, state: getStateSummary() };
      }

      case 'undo': {
        if (state.undoStack.length <= 1) return { ok: false, reason: 'Nothing to undo', undoDepth: state.undoStack.length };
        const popped = state.undoStack.pop();
        state.redoStack.push(popped);
        const prev = state.undoStack[state.undoStack.length - 1];
        restoreSnapshot(prev.snap, false);
        return { ok: true, undone: popped.label, current: prev.label, undoDepth: state.undoStack.length, redoDepth: state.redoStack.length };
      }

      case 'redo': {
        if (state.redoStack.length === 0) return { ok: false, reason: 'Nothing to redo', redoDepth: 0 };
        const next = state.redoStack.pop();
        state.undoStack.push(next);
        restoreSnapshot(next.snap, false);
        return { ok: true, redone: next.label, undoDepth: state.undoStack.length, redoDepth: state.redoStack.length };
      }

      case 'get_history':
        return {
          ok: true,
          undoStack: state.undoStack.map((x, idx) => ({ index: idx, label: x.label, ts: x.ts })),
          redoCount: state.redoStack.length,
        };

      case 'jump_to_history': {
        const idx = Math.round(Number(args.index));
        if (!Number.isFinite(idx) || idx < 0 || idx >= state.undoStack.length) {
          throw new Error(`Invalid history index: ${args.index}`);
        }
        while (state.undoStack.length - 1 > idx) state.redoStack.push(state.undoStack.pop());
        const target = state.undoStack[state.undoStack.length - 1];
        restoreSnapshot(target.snap, false);
        return { ok: true, index: idx, label: target.label };
      }

      case 'workspace_list':
        return workspace.list();

      case 'workspace_save': {
        const files = Array.isArray(args.files)
          ? args.files
          : [{ rel: args.rel, text: args.text, base64: args.base64 }];
        return workspace.saveFiles(files);
      }

      case 'workspace_read':
        return workspace.readFile(args.rel, args.encoding || 'utf8');

      // ── UI & Navigation ─────────────────────────────────────────────────────
      case 'ui_set_view': {
        const v = String(args.view || '');
        if (!['compose', 'synth', 'modular', 'sfx', 'sampler', 'mixer'].includes(v)) {
          throw new Error(`Invalid view "${v}"`);
        }
        state.activeView = v;
        syncKeyTargetToWasm();
        return { ok: true, activeView: state.activeView };
      }

      case 'ui_set_note_lens': {
        const l = String(args.lens || '');
        if (!['piano', 'step', 'tracker'].includes(l)) throw new Error(`Invalid lens "${l}"`);
        state.noteLens = l;
        return { ok: true, noteLens: state.noteLens };
      }

      case 'ui_set_theme': {
        state.theme = args.theme === 'light' ? 'light' : 'dark';
        return { ok: true, theme: state.theme };
      }

      case 'ui_toggle_browser':
        state.browserOpen = args.open === undefined ? !state.browserOpen : !!args.open;
        return { ok: true, browserOpen: state.browserOpen };

      case 'ui_toggle_inspector':
        state.inspectorOpen = args.open === undefined ? !state.inspectorOpen : !!args.open;
        return { ok: true, inspectorOpen: state.inspectorOpen };

      case 'ui_toggle_device_strip':
        state.deviceStripOpen = args.open === undefined ? !state.deviceStripOpen : !!args.open;
        return { ok: true, deviceStripOpen: state.deviceStripOpen };

      case 'ui_toggle_piano_drawer':
        state.pianoDrawerOpen = args.open === undefined ? !state.pianoDrawerOpen : !!args.open;
        return { ok: true, pianoDrawerOpen: state.pianoDrawerOpen };

      case 'ui_set_typing_piano':
        state.typingPianoArmed = !!args.armed;
        return { ok: true, typingPianoArmed: state.typingPianoArmed };

      case 'ui_set_piano_options':
        if (args.scaleName !== undefined) state.scaleName = String(args.scaleName);
        if (args.foldScale !== undefined) state.foldScale = !!args.foldScale;
        if (args.showGhostNotes !== undefined) state.showGhostNotes = !!args.showGhostNotes;
        if (args.pianoSubLane !== undefined && ['vel', 'fx', 'none'].includes(args.pianoSubLane)) {
          state.pianoSubLane = args.pianoSubLane;
        }
        return {
          ok: true,
          scaleName: state.scaleName,
          foldScale: state.foldScale,
          showGhostNotes: state.showGhostNotes,
          pianoSubLane: state.pianoSubLane,
        };

      case 'ui_select_track':
        state.selectedTrack = Math.max(0, Math.min(5, Math.round(Number(args.trk) || 0)));
        state.selectedStep = null;
        syncKeyTargetToWasm();
        return { ok: true, selectedTrack: state.selectedTrack };

      case 'ui_select_step':
        if (args.clear) {
          state.selectedStep = null;
          return { ok: true, selectedStep: null };
        }
        state.selectedTrack = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        state.selectedStep = {
          pat: Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern)))),
          trk: state.selectedTrack,
          stp: Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0)))),
        };
        syncKeyTargetToWasm();
        return { ok: true, selectedStep: state.selectedStep };

      case 'ui_select_module':
        state.selectedModuleSlot = args.slot === null || args.slot === undefined ? null : Math.round(Number(args.slot));
        state.selectedCableKey = null;
        return { ok: true, selectedModuleSlot: state.selectedModuleSlot };

      case 'ui_select_cable':
        state.selectedCableKey = args.key ? String(args.key) : null;
        state.selectedModuleSlot = null;
        return { ok: true, selectedCableKey: state.selectedCableKey };

      case 'ui_set_octave':
        state.keyOctave = Math.max(1, Math.min(6, Math.round(Number(args.octave) || 3)));
        return { ok: true, keyOctave: state.keyOctave };

      // ── Transport & Live Performance ────────────────────────────────────────
      case 'transport_set': {
        if (args.playing !== undefined) state.playing = !!args.playing;
        if (args.songMode !== undefined) state.songMode = !!args.songMode;
        if (args.loopEnabled !== undefined) state.loopEnabled = !!args.loopEnabled;
        if (args.bpm !== undefined) state.song.bpm = Math.max(40, Math.min(240, Number(args.bpm)));
        if (args.swing !== undefined) state.song.swing = Math.max(0, Math.min(0.45, Number(args.swing)));
        if (args.activePattern !== undefined) state.song.activePattern = Math.max(0, Math.min(7, Math.round(Number(args.activePattern))));
        if (args.stepCount !== undefined) state.song.stepCount = Math.max(4, Math.min(32, Math.round(Number(args.stepCount))));
        if (args.loopStartBar !== undefined) state.song.loopStartBar = Math.max(0, Math.min(31, Math.round(Number(args.loopStartBar))));
        if (args.loopEndBar !== undefined) state.song.loopEndBar = Math.max(1, Math.min(32, Math.round(Number(args.loopEndBar))));
        syncTransportToWasm(!!args.resetOnPlay);
        pushUndo('Transport Settings');
        return { ok: true, transport: getStateSummary().transport };
      }

      case 'transport_play':
        if (args.songMode !== undefined) state.songMode = !!args.songMode;
        state.playing = true;
        syncTransportToWasm(!!args.reset);
        return { ok: true, playing: true, songMode: state.songMode };

      case 'transport_stop':
        state.playing = false;
        if (args.returnToStart !== false) {
          e.synth_seq_seek(h, state.songMode ? (state.song.loopStartBar ?? 0) : 0, 0);
        }
        syncTransportToWasm(false);
        return { ok: true, playing: false };

      case 'transport_seek': {
        const bar = Math.max(0, Math.min(31, Math.round(Number(args.bar) || 0)));
        const step = Math.max(0, Math.min(31, Math.round(Number(args.step) || 0)));
        e.synth_seq_seek(h, bar, step);
        return { ok: true, bar, step };
      }

      case 'transport_panic':
        state.playing = false;
        state.gbaSynth.holdDrone = false;
        e.synth_panic(h);
        return { ok: true, playing: false };

      case 'live_note_on':
        e.synth_note_on(h, Number(args.note ?? 60), Number(args.velocity ?? 0.9));
        return { ok: true, note: Number(args.note ?? 60) };

      case 'live_note_off':
        e.synth_note_off(h, Number(args.note ?? -1));
        return { ok: true };

      case 'live_preview_step': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
        e.synth_seq_preview_step(h, pat, trk, stp, Number(args.durMs ?? 180));
        return { ok: true, pat, trk, stp };
      }

      case 'live_preview_note': {
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const note = Number(args.note ?? 60);
        e.synth_seq_preview_note(h, trk, note, Number(args.vel ?? 0.85), Number(args.durMs ?? 180));
        return { ok: true, trk, note };
      }

      // ── Song, Arrangement, Patterns & Notes ─────────────────────────────────
      case 'song_load_factory': {
        const songId = Math.max(0, Math.min(FACTORY_SONGS.length - 1, Math.round(Number(args.songId) || 0)));
        e.synth_load_factory_song(h, songId);
        state.song = unpackSongSnapshot(readSongRaw());
        if (FACTORY_SONGS[songId]?.key) state.scaleName = FACTORY_SONGS[songId].key;
        syncMasterToWasm();
        syncTransportToWasm(true);
        pushUndo(`Load Song: ${FACTORY_SONGS[songId].name}`);
        return { ok: true, song: FACTORY_SONGS[songId], transport: getStateSummary().transport };
      }

      case 'song_new_blank': {
        const bpm = Math.max(40, Math.min(240, Number(args.bpm) || 132));
        e.synth_seq_new_blank_song(h, bpm);
        state.song = unpackSongSnapshot(readSongRaw());
        syncMasterToWasm();
        syncTransportToWasm(true);
        pushUndo('New Blank Song');
        return { ok: true, bpm, transport: getStateSummary().transport };
      }

      case 'song_save_to_bank': {
        const name = String(args.name || `Song ${state.userSongs.length + 1}`).trim();
        const entry = { id: `usng_${Date.now()}_${state.userSongs.length}`, name, scaleName: state.scaleName, song: deepClone(state.song) };
        state.userSongs.push(entry);
        pushUndo(`Save Song: ${name}`);
        return { ok: true, id: entry.id, name, count: state.userSongs.length };
      }

      case 'song_load_from_bank': {
        const entry = state.userSongs.find((s, i) => s.id === args.id || s.name === args.name || i === args.index);
        if (!entry) throw new Error('Saved song not found');
        state.song = deepClone(entry.song);
        if (entry.scaleName) state.scaleName = entry.scaleName;
        syncFullSongToWasm(state.song);
        syncMasterToWasm();
        syncTransportToWasm(true);
        pushUndo(`Load Song: ${entry.name}`);
        return { ok: true, id: entry.id, name: entry.name };
      }

      case 'song_set_order_slot': {
        const bar = Math.max(0, Math.min(31, Math.round(Number(args.bar) || 0)));
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat) || 0)));
        const songLen = args.songLen !== undefined ? Math.max(1, Math.min(32, Math.round(Number(args.songLen)))) : state.song.songLen;
        state.song.songOrder[bar] = pat;
        state.song.songLen = songLen;
        e.synth_seq_set_song_slot(h, bar, pat, songLen);
        pushUndo(`Set Bar ${bar + 1} → ${PAT_NAMES[pat]}`);
        return { ok: true, bar, pat, patName: PAT_NAMES[pat], songLen };
      }

      case 'song_set_length': {
        const songLen = Math.max(1, Math.min(32, Math.round(Number(args.songLen) || 4)));
        state.song.songLen = songLen;
        state.song.loopEndBar = Math.min(state.song.loopEndBar, songLen);
        if (state.song.loopStartBar >= state.song.loopEndBar) state.song.loopStartBar = 0;
        e.synth_seq_set_song_slot(h, 0, state.song.songOrder[0] || 0, songLen);
        syncTransportToWasm(false);
        pushUndo(`Set Song Length ${songLen}`);
        return { ok: true, songLen };
      }

      case 'song_set_loop_bars': {
        const startBar = Math.max(0, Math.min(state.song.songLen - 1, Math.round(Number(args.startBar) || 0)));
        const endBar = Math.max(startBar + 1, Math.min(state.song.songLen, Math.round(Number(args.endBar) || state.song.songLen)));
        state.song.loopStartBar = startBar;
        state.song.loopEndBar = endBar;
        syncTransportToWasm(false);
        pushUndo(`Set Loop Bars ${startBar + 1}-${endBar}`);
        return { ok: true, loopStartBar: startBar, loopEndBar: endBar };
      }

      case 'pattern_copy': {
        const src = Math.max(0, Math.min(7, Math.round(Number(args.src ?? state.song.activePattern))));
        const dst = Math.max(0, Math.min(7, Math.round(Number(args.dst ?? ((src + 1) % 8)))));
        e.synth_seq_copy_pattern(h, src, dst);
        const prevLoop = { ls: state.song.loopStartBar, le: state.song.loopEndBar };
        state.song = unpackSongSnapshot(readSongRaw());
        state.song.activePattern = dst;
        state.song.loopStartBar = prevLoop.ls;
        state.song.loopEndBar = prevLoop.le;
        syncTransportToWasm(false);
        pushUndo(`Copy Pattern ${PAT_NAMES[src]} → ${PAT_NAMES[dst]}`);
        return { ok: true, src, dst };
      }

      case 'pattern_clear': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        e.synth_seq_clear_pattern(h, pat);
        state.song = unpackSongSnapshot(readSongRaw());
        state.song.activePattern = pat;
        pushUndo(`Clear Pattern ${PAT_NAMES[pat]}`);
        return { ok: true, pat };
      }

      case 'track_clear': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const row = state.song.patterns[pat][trk];
        let cleared = 0;
        for (let s = 0; s < 32; s++) {
          const c = row[s];
          if (c.active || c.fxCmd || c.fxVal) cleared++;
          c.active = false;
          c.fxCmd = 0;
          c.fxVal = 0;
          e.synth_seq_set_step(h, pat, trk, s, 0, c.note || 60, c.vel || 100, c.gate || 1, 0);
          e.synth_seq_set_step_fx(h, pat, trk, s, 0, 0);
        }
        pushUndo(`Clear CH${trk + 1}`);
        return { ok: true, pat, trk, cleared };
      }

      case 'track_transpose': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const semitones = Math.round(Number(args.semitones) || 0);
        const row = state.song.patterns[pat][trk];
        let changed = 0;
        for (let s = 0; s < 32; s++) {
          const c = row[s];
          if (!c.active) continue;
          c.note = Math.max(24, Math.min(96, (c.note || 60) + semitones));
          e.synth_seq_set_step(h, pat, trk, s, 1, c.note, c.vel, c.gate, c.accent ? 1 : 0);
          changed++;
        }
        pushUndo(`Transpose CH${trk + 1} ${semitones}`);
        return { ok: true, pat, trk, semitones, changed };
      }

      case 'pattern_mutate': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const dens = Math.max(0.05, Math.min(1, Number(args.density ?? 0.35)));
        const row = state.song.patterns[pat][trk];
        const scaleOffsets = [0, 2, 3, 5, 7, 8, 10, 12];
        const baseNote = trk === 2 ? 38 : trk === 4 ? 36 : 62;
        let touched = 0;
        for (let s = 0; s < state.song.stepCount; s++) {
          if (Math.random() < dens) {
            const c = row[s];
            if (c.active && Math.random() < 0.35) {
              c.active = false;
            } else {
              c.active = true;
              c.note = Math.max(24, Math.min(96, baseNote + scaleOffsets[Math.floor(Math.random() * scaleOffsets.length)]));
              c.vel = Math.max(60, Math.min(127, 84 + Math.floor(Math.random() * 40)));
              c.gate = 1;
              c.accent = Math.random() < 0.2;
            }
            e.synth_seq_set_step(h, pat, trk, s, c.active ? 1 : 0, c.note, c.vel, c.gate, c.accent ? 1 : 0);
            touched++;
          }
        }
        pushUndo(`Mutate CH${trk + 1}`);
        return { ok: true, pat, trk, touched };
      }

      case 'step_set': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
        const c = state.song.patterns[pat][trk][stp];
        c.active = args.active !== undefined ? !!args.active : true;
        if (args.note !== undefined) c.note = Math.max(0, Math.min(127, Math.round(Number(args.note))));
        if (args.vel !== undefined) c.vel = Math.max(1, Math.min(127, Math.round(Number(args.vel))));
        if (args.gate !== undefined) c.gate = Math.max(1, Math.min(16, Math.round(Number(args.gate))));
        if (args.accent !== undefined) c.accent = !!args.accent;
        e.synth_seq_set_step(h, pat, trk, stp, c.active ? 1 : 0, c.note, c.vel, c.gate, c.accent ? 1 : 0);
        if (args.fxCmd !== undefined || args.fxVal !== undefined) {
          c.fxCmd = args.fxCmd !== undefined ? Math.max(0, Math.min(7, Math.round(Number(args.fxCmd)))) : c.fxCmd;
          c.fxVal = args.fxVal !== undefined ? Math.max(0, Math.min(255, Math.round(Number(args.fxVal)))) : c.fxVal;
          e.synth_seq_set_step_fx(h, pat, trk, stp, c.fxCmd, c.fxVal);
        }
        pushUndo(`Set Step ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
        return { ok: true, pat, trk, stp, cell: deepClone(c) };
      }

      case 'step_set_batch': {
        const items = Array.isArray(args.steps) ? args.steps : [];
        const defPat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const defTrk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        let updated = 0;
        for (const it of items) {
          const pat = Math.max(0, Math.min(7, Math.round(Number(it.pat ?? defPat))));
          const trk = Math.max(0, Math.min(5, Math.round(Number(it.trk ?? defTrk))));
          const stp = Math.max(0, Math.min(31, Math.round(Number(it.stp ?? 0))));
          const c = state.song.patterns[pat][trk][stp];
          c.active = it.active !== undefined ? !!it.active : true;
          if (it.note !== undefined) c.note = Math.max(0, Math.min(127, Math.round(Number(it.note))));
          if (it.vel !== undefined) c.vel = Math.max(1, Math.min(127, Math.round(Number(it.vel))));
          if (it.gate !== undefined) c.gate = Math.max(1, Math.min(16, Math.round(Number(it.gate))));
          if (it.accent !== undefined) c.accent = !!it.accent;
          e.synth_seq_set_step(h, pat, trk, stp, c.active ? 1 : 0, c.note, c.vel, c.gate, c.accent ? 1 : 0);
          if (it.fxCmd !== undefined || it.fxVal !== undefined) {
            c.fxCmd = it.fxCmd !== undefined ? Math.max(0, Math.min(7, Math.round(Number(it.fxCmd)))) : c.fxCmd;
            c.fxVal = it.fxVal !== undefined ? Math.max(0, Math.min(255, Math.round(Number(it.fxVal)))) : c.fxVal;
            e.synth_seq_set_step_fx(h, pat, trk, stp, c.fxCmd, c.fxVal);
          }
          updated++;
        }
        pushUndo(`Batch Set ${updated} Steps`);
        return { ok: true, updated };
      }

      case 'step_clear': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
        const c = state.song.patterns[pat][trk][stp];
        c.active = false;
        c.fxCmd = 0;
        c.fxVal = 0;
        e.synth_seq_set_step(h, pat, trk, stp, 0, c.note, c.vel, c.gate, 0);
        e.synth_seq_set_step_fx(h, pat, trk, stp, 0, 0);
        pushUndo(`Clear Step ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
        return { ok: true, pat, trk, stp };
      }

      case 'step_set_fx': {
        const pat = Math.max(0, Math.min(7, Math.round(Number(args.pat ?? state.song.activePattern))));
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const stp = Math.max(0, Math.min(31, Math.round(Number(args.stp ?? 0))));
        const c = state.song.patterns[pat][trk][stp];
        c.fxCmd = Math.max(0, Math.min(7, Math.round(Number(args.fxCmd ?? 0))));
        c.fxVal = Math.max(0, Math.min(255, Math.round(Number(args.fxVal ?? 0))));
        e.synth_seq_set_step_fx(h, pat, trk, stp, c.fxCmd, c.fxVal);
        pushUndo(`Set Step FX ${PAT_NAMES[pat]} CH${trk + 1}:${stp + 1}`);
        return { ok: true, pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal };
      }

      case 'table_set_row': {
        const tid = Math.max(0, Math.min(3, Math.round(Number(args.tid ?? state.selectedTable))));
        const row = Math.max(0, Math.min(15, Math.round(Number(args.row ?? 0))));
        const r = state.song.tables[tid][row];
        if (args.vol !== undefined) r.vol = Math.max(0, Math.min(255, Math.round(Number(args.vol))));
        if (args.transpose !== undefined) r.transpose = Math.max(-24, Math.min(24, Math.round(Number(args.transpose))));
        if (args.shape !== undefined) r.shape = Math.max(0, Math.min(255, Math.round(Number(args.shape))));
        if (args.hop !== undefined) r.hop = Math.max(0, Math.min(255, Math.round(Number(args.hop))));
        e.synth_seq_set_table_row(h, tid, row, r.vol, r.transpose, r.shape, r.hop);
        pushUndo(`Set Table T${tid} Row ${row}`);
        return { ok: true, tid, row, data: deepClone(r) };
      }

      case 'track_set_params': {
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const tr = state.song.tracks[trk];
        const map = [
          ['volume', 0], ['pan', 1], ['mute', 2], ['solo', 3], ['rackLink', 4],
          ['p0', 5], ['p1', 6], ['p2', 7], ['p3', 8], ['p4', 9], ['defaultTable', 10],
        ];
        for (const [key, pid] of map) {
          if (args[key] === undefined) continue;
          if (key === 'rackLink') {
            const on = !!args.rackLink;
            for (let t = 0; t < 6; t++) state.song.tracks[t].rackLink = on && t === trk;
            e.synth_seq_set_track_param(h, trk, 4, on ? 1 : 0);
          } else if (key === 'mute' || key === 'solo') {
            tr[key] = !!args[key];
            e.synth_seq_set_track_param(h, trk, pid, tr[key] ? 1 : 0);
          } else {
            tr[key] = Number(args[key]);
            e.synth_seq_set_track_param(h, trk, pid, tr[key]);
            if (trk === 2 && pid === 5) {
              const wp = alloc(32);
              e.synth_read_ch3_wave_ram(h, wp, 32);
              state.song.ch3Wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
              e.blood_free(wp, 32);
            }
          }
        }
        pushUndo(`Track CH${trk + 1} Params`);
        return { ok: true, trk, track: deepClone(tr) };
      }

      case 'ch3_set_wave_ram': {
        if (Array.isArray(args.wave) && args.wave.length === 32) {
          for (let i = 0; i < 32; i++) {
            const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
            state.song.ch3Wave[i] = v;
            e.synth_seq_set_ch3_wave_ram(h, i, v);
          }
        } else if (args.stepIdx !== undefined) {
          const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
          const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
          state.song.ch3Wave[i] = v;
          e.synth_seq_set_ch3_wave_ram(h, i, v);
        }
        pushUndo('Set CH3 Wave RAM');
        return { ok: true, ch3Wave: [...state.song.ch3Wave] };
      }

      case 'ch3_wave_op': {
        const op = Math.max(0, Math.min(4, Math.round(Number(args.op ?? 0))));
        const seed = ((args.seed ?? Date.now()) & 0xffffffff) >>> 0;
        e.synth_seq_ch3_wave_op(h, op, seed);
        const wp = alloc(32);
        e.synth_read_ch3_wave_ram(h, wp, 32);
        state.song.ch3Wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
        e.blood_free(wp, 32);
        pushUndo('CH3 Wave RAM Op');
        return { ok: true, op, ch3Wave: [...state.song.ch3Wave] };
      }

      // ── Dedicated Noise/Sound Synth (`Synth` view) ──────────────────────────
      case 'synth_load_preset': {
        const presetId = Math.max(0, Math.min(GBA_SYNTH_PRESETS.length - 1, Math.round(Number(args.presetId) || 0)));
        e.synth_gba_load_preset(h, presetId);
        const raw = readGbaSynthRaw();
        const meta = GBA_SYNTH_PRESETS[presetId];
        state.gbaSynth.name = meta.name;
        state.gbaSynth.presetId = presetId;
        state.gbaSynth.params = [...raw.params];
        state.gbaSynth.wave = [...raw.wave];
        state.gbaSynthHistory.unshift({ params: [...raw.params], wave: [...raw.wave], label: meta.name, ts: Date.now() });
        if (state.gbaSynthHistory.length > 8) state.gbaSynthHistory.pop();
        if (args.trigger !== false) e.synth_gba_trigger(h, 0);
        pushUndo(`Synth Preset: ${meta.name}`);
        return { ok: true, preset: meta, params: state.gbaSynth.params, wave: state.gbaSynth.wave };
      }

      case 'synth_set_param': {
        const pid = Math.max(0, Math.min(37, Math.round(Number(args.paramId))));
        const val = Number(args.value);
        state.gbaSynth.params[pid] = val;
        if (pid === 33 && Math.round(val) < 6) {
          const prof = GBA_HW_PROFILES[Math.round(val)];
          if (prof) {
            state.gbaSynth.params[34] = prof.bits;
            state.gbaSynth.params[35] = prof.rate;
          }
        } else if (pid === 34 || pid === 35) {
          state.gbaSynth.params[33] = 6;
        }
        e.synth_gba_set_param(h, pid, val);
        if (pid === 2) {
          const raw = readGbaSynthRaw();
          state.gbaSynth.wave = [...raw.wave];
        }
        pushUndo(`Synth Param ${pid}`);
        return { ok: true, paramId: pid, value: val };
      }

      case 'synth_set_params_batch': {
        const p = args.params;
        if (Array.isArray(p)) {
          for (let i = 0; i < Math.min(38, p.length); i++) {
            if (p[i] === undefined || p[i] === null) continue;
            state.gbaSynth.params[i] = Number(p[i]);
          }
          syncFullGbaSynthToWasm(state.gbaSynth.params, state.gbaSynth.wave);
        } else if (p && typeof p === 'object') {
          for (const [k, v] of Object.entries(p)) {
            const idx = Math.round(Number(k));
            if (idx >= 0 && idx < 38) {
              state.gbaSynth.params[idx] = Number(v);
              e.synth_gba_set_param(h, idx, Number(v));
            }
          }
        }
        pushUndo('Synth Batch Params');
        return { ok: true, params: [...state.gbaSynth.params] };
      }

      case 'synth_set_wave_ram': {
        if (Array.isArray(args.wave) && args.wave.length === 32) {
          for (let i = 0; i < 32; i++) {
            const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
            state.gbaSynth.wave[i] = v;
            e.synth_gba_set_wave_ram(h, i, v);
          }
        } else if (args.stepIdx !== undefined) {
          const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
          const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
          state.gbaSynth.wave[i] = v;
          e.synth_gba_set_wave_ram(h, i, v);
        }
        pushUndo('Synth Wave RAM');
        return { ok: true, wave: [...state.gbaSynth.wave] };
      }

      case 'synth_wave_op': {
        const op = Math.max(0, Math.min(4, Math.round(Number(args.op ?? 0))));
        const seed = ((args.seed ?? Date.now()) & 0xffffffff) >>> 0;
        e.synth_gba_wave_op(h, op, seed);
        const raw = readGbaSynthRaw();
        state.gbaSynth.wave = [...raw.wave];
        pushUndo('Synth Wave RAM Op');
        return { ok: true, op, wave: [...state.gbaSynth.wave] };
      }

      case 'synth_mutate': {
        const seed = ((args.seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
        e.synth_gba_mutate(h, seed);
        const raw = readGbaSynthRaw();
        state.gbaSynth.params = [...raw.params];
        state.gbaSynth.wave = [...raw.wave];
        state.gbaSynth.presetId = -1;
        state.gbaSynthHistory.unshift({ params: [...raw.params], wave: [...raw.wave], label: `Mutate #${state.gbaSynthHistory.length + 1}`, ts: Date.now() });
        if (state.gbaSynthHistory.length > 8) state.gbaSynthHistory.pop();
        pushUndo('Mutate Synth');
        return { ok: true, seed, params: state.gbaSynth.params, wave: state.gbaSynth.wave };
      }

      case 'synth_randomize': {
        const seed = ((args.seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
        e.synth_gba_randomize(h, seed);
        const raw = readGbaSynthRaw();
        state.gbaSynth.params = [...raw.params];
        state.gbaSynth.wave = [...raw.wave];
        state.gbaSynth.presetId = -1;
        state.gbaSynth.name = `Synth ${state.gbaSynthHistory.length + 1}`;
        state.gbaSynthHistory.unshift({ params: [...raw.params], wave: [...raw.wave], label: state.gbaSynth.name, ts: Date.now() });
        if (state.gbaSynthHistory.length > 8) state.gbaSynthHistory.pop();
        pushUndo('Randomize Synth');
        return { ok: true, seed, name: state.gbaSynth.name, params: state.gbaSynth.params, wave: state.gbaSynth.wave };
      }

      case 'synth_trigger':
        e.synth_gba_trigger(h, Number(args.note ?? 0));
        return { ok: true, note: Number(args.note ?? 0) };

      case 'synth_set_hold':
        state.gbaSynth.holdDrone = !!args.on;
        e.synth_gba_set_hold(h, state.gbaSynth.holdDrone ? 1 : 0);
        return { ok: true, holdDrone: state.gbaSynth.holdDrone };

      case 'synth_save_to_bank': {
        const name = String(args.name || state.gbaSynth.name || `Synth ${state.userGbaSynths.length + 1}`).trim();
        state.gbaSynth.name = name;
        const entry = { id: `ugs_${Date.now()}_${state.userGbaSynths.length}`, name, params: [...state.gbaSynth.params], wave: [...state.gbaSynth.wave] };
        state.userGbaSynths.push(entry);
        pushUndo(`Save Synth: ${name}`);
        return { ok: true, id: entry.id, name, count: state.userGbaSynths.length };
      }

      case 'synth_load_from_bank': {
        const entry = state.userGbaSynths.find((x, i) => x.id === args.id || x.name === args.name || i === args.index);
        if (!entry) throw new Error('Saved synth sound not found');
        state.gbaSynth.name = entry.name;
        state.gbaSynth.presetId = -1;
        state.gbaSynth.params = [...entry.params];
        state.gbaSynth.wave = [...entry.wave];
        syncFullGbaSynthToWasm(state.gbaSynth.params, state.gbaSynth.wave);
        pushUndo(`Load Synth: ${entry.name}`);
        return { ok: true, id: entry.id, name: entry.name };
      }

      case 'synth_bounce_to_sample': {
        const slot = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : findFreeSampleSlot();
        const label = (state.gbaSynth.name || 'Synth').slice(0, 18);
        e.synth_gba_bounce_sample(h, slot);
        refreshSampleSlot(slot, label);
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        if (args.assignTrack === 4 || args.assignTrack === 5) {
          state.song.tracks[args.assignTrack].p0 = 6 + slot;
          e.synth_seq_set_track_param(h, args.assignTrack, 5, 6 + slot);
        }
        pushUndo(`Bake Synth → SMP-0${slot + 1}`);
        return { ok: true, slot, sample: state.samples[slot], assignTrack: args.assignTrack ?? null };
      }

      // ── Modular Patchbay (`Modular` view) ───────────────────────────────────
      case 'modular_load_factory': {
        const presetId = Math.max(0, Math.min(FACTORY_PATCHES.length - 1, Math.round(Number(args.presetId) || 0)));
        e.synth_load_factory_patch(h, presetId);
        state.rack = unpackRackSnapshot(readRackRaw());
        state.selectedModuleSlot = null;
        state.selectedCableKey = null;
        pushUndo(`Load Patch: ${FACTORY_PATCHES[presetId].name}`);
        return { ok: true, patch: FACTORY_PATCHES[presetId], modules: state.rack.modules.length, cables: state.rack.cables.length };
      }

      case 'modular_load_init':
        e.synth_load_init_patch(h);
        state.rack = unpackRackSnapshot(readRackRaw());
        state.selectedModuleSlot = null;
        state.selectedCableKey = null;
        pushUndo('Load Init Patch');
        return { ok: true, modules: state.rack.modules.length, cables: state.rack.cables.length };

      case 'modular_clear':
        e.synth_rack_clear(h);
        state.rack = { modules: [], cables: [], positions: {} };
        state.selectedModuleSlot = null;
        state.selectedCableKey = null;
        pushUndo('Clear Modular Rack');
        return { ok: true };

      case 'modular_add_module': {
        const kind = Math.max(0, Math.min(11, Math.round(Number(args.kind) || 0)));
        const reqSlot = args.slot !== undefined && args.slot !== null ? Math.round(Number(args.slot)) : 255;
        const spot = (args.x !== undefined && args.y !== undefined)
          ? { x: Math.round(Number(args.x)), y: Math.round(Number(args.y)) }
          : findOpenLaneSpot(kind, state.rack.modules, state.rack.positions);
        const addedSlot = e.synth_rack_add_module(h, reqSlot, kind);
        if (addedSlot >= 24) throw new Error('Rack full (max 24 modules)');
        const nextPos = { ...state.rack.positions, [addedSlot]: spot };
        state.rack = unpackRackSnapshot(readRackRaw(), nextPos);
        state.selectedModuleSlot = addedSlot;
        pushUndo(`Add Module: ${MODULE_SPECS[kind]?.name || kind}`);
        return { ok: true, slot: addedSlot, kind, position: spot, module: state.rack.modules.find((m) => m.slot === addedSlot) };
      }

      case 'modular_remove_module': {
        const slot = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
        e.synth_rack_remove_module(h, slot);
        state.rack.modules = state.rack.modules.filter((m) => m.slot !== slot);
        state.rack.cables = state.rack.cables.filter((c) => c.srcMod !== slot && c.dstMod !== slot);
        delete state.rack.positions[slot];
        if (state.selectedModuleSlot === slot) state.selectedModuleSlot = null;
        pushUndo(`Remove Module M${slot}`);
        return { ok: true, slot };
      }

      case 'modular_move_module': {
        const slot = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
        const x = Math.max(8, Math.round(Number(args.x) || 28));
        const y = Math.max(30, Math.round(Number(args.y) || 40));
        state.rack.positions[slot] = { x, y };
        pushUndo(`Move Module M${slot}`);
        return { ok: true, slot, x, y };
      }

      case 'modular_set_param': {
        const slot = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
        const paramIdx = Math.max(0, Math.min(7, Math.round(Number(args.paramIdx))));
        const value = Number(args.value);
        const m = state.rack.modules.find((x) => x.slot === slot);
        if (!m) throw new Error(`Module slot ${slot} not active`);
        m.params[paramIdx] = value;
        e.synth_rack_set_param(h, slot, paramIdx, value);
        if (m.kind === 3 && paramIdx === 0) {
          const wp = alloc(32);
          e.synth_read_wave_ram(h, slot, wp, 32);
          m.wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
          e.blood_free(wp, 32);
        }
        pushUndo(`Module M${slot} Param ${paramIdx}`);
        return { ok: true, slot, paramIdx, value };
      }

      case 'modular_set_wave_ram': {
        const slot = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
        const m = state.rack.modules.find((x) => x.slot === slot);
        if (!m) throw new Error(`Module slot ${slot} not active`);
        if (!Array.isArray(m.wave)) m.wave = new Array(32).fill(8);
        if (Array.isArray(args.wave) && args.wave.length === 32) {
          for (let i = 0; i < 32; i++) {
            const v = Math.max(0, Math.min(15, Math.round(Number(args.wave[i]))));
            m.wave[i] = v;
            e.synth_rack_set_wave_ram(h, slot, i, v);
          }
        } else if (args.stepIdx !== undefined) {
          const i = Math.max(0, Math.min(31, Math.round(Number(args.stepIdx))));
          const v = Math.max(0, Math.min(15, Math.round(Number(args.val4 ?? 8))));
          m.wave[i] = v;
          e.synth_rack_set_wave_ram(h, slot, i, v);
        }
        pushUndo(`Module M${slot} Wave RAM`);
        return { ok: true, slot, wave: [...m.wave] };
      }

      case 'modular_wave_op': {
        const slot = Math.max(0, Math.min(23, Math.round(Number(args.slot))));
        const op = Math.max(0, Math.min(4, Math.round(Number(args.op ?? 0))));
        const seed = ((args.seed ?? Date.now()) & 0xffffffff) >>> 0;
        e.synth_rack_wave_op(h, slot, op, seed);
        const wp = alloc(32);
        e.synth_read_wave_ram(h, slot, wp, 32);
        const wave = Array.from(new Uint8Array(e.memory.buffer, wp, 32));
        e.blood_free(wp, 32);
        const m = state.rack.modules.find((x) => x.slot === slot);
        if (m) m.wave = wave;
        pushUndo(`Module M${slot} Wave Op`);
        return { ok: true, slot, op, wave };
      }

      case 'modular_connect': {
        const srcMod = Math.round(Number(args.srcMod));
        const srcPort = Math.round(Number(args.srcPort ?? 0));
        const dstMod = Math.round(Number(args.dstMod));
        const dstPort = Math.round(Number(args.dstPort ?? 0));
        const amount = Number(args.amount ?? 1.0);
        e.synth_rack_connect(h, srcMod, srcPort, dstMod, dstPort, amount);
        state.rack = unpackRackSnapshot(readRackRaw(), state.rack.positions);
        const key = `${srcMod}:${srcPort}->${dstMod}:${dstPort}`;
        state.selectedCableKey = key;
        pushUndo(`Connect ${key}`);
        return { ok: true, key, amount, cables: state.rack.cables.length };
      }

      case 'modular_disconnect': {
        const srcMod = Math.round(Number(args.srcMod));
        const srcPort = Math.round(Number(args.srcPort ?? 0));
        const dstMod = Math.round(Number(args.dstMod));
        const dstPort = Math.round(Number(args.dstPort ?? 0));
        e.synth_rack_disconnect_pair(h, srcMod, srcPort, dstMod, dstPort);
        state.rack = unpackRackSnapshot(readRackRaw(), state.rack.positions);
        const key = `${srcMod}:${srcPort}->${dstMod}:${dstPort}`;
        if (state.selectedCableKey === key) state.selectedCableKey = null;
        pushUndo(`Disconnect ${key}`);
        return { ok: true, key, cables: state.rack.cables.length };
      }

      case 'modular_auto_layout':
        state.rack.positions = autoLayoutPositions(state.rack.modules);
        pushUndo('Auto Layout Modular');
        return { ok: true, positions: deepClone(state.rack.positions) };

      case 'modular_save_to_bank': {
        const name = String(args.name || `Patch ${state.userPatches.length + 1}`).trim();
        const entry = { id: `upat_${Date.now()}_${state.userPatches.length}`, name, rack: deepClone(state.rack) };
        state.userPatches.push(entry);
        pushUndo(`Save Patch: ${name}`);
        return { ok: true, id: entry.id, name, count: state.userPatches.length };
      }

      case 'modular_load_from_bank': {
        const entry = state.userPatches.find((p, i) => p.id === args.id || p.name === args.name || i === args.index);
        if (!entry) throw new Error('Saved modular patch not found');
        state.rack = deepClone(entry.rack);
        syncFullRackToWasm(state.rack);
        state.selectedModuleSlot = null;
        state.selectedCableKey = null;
        pushUndo(`Load Patch: ${entry.name}`);
        return { ok: true, id: entry.id, name: entry.name };
      }

      case 'modular_bounce_to_sample': {
        const slot = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : findFreeSampleSlot();
        const midiNote = Math.max(24, Math.min(96, Math.round(Number(args.midiNote ?? 60))));
        e.synth_sample_bounce_rack(h, slot, midiNote);
        refreshSampleSlot(slot, `Rack Bounce ${slot + 1}`);
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        pushUndo(`Bounce Modular → SMP-0${slot + 1}`);
        return { ok: true, slot, midiNote, sample: state.samples[slot] };
      }

      // ── SFX Studio (`SFX` view) ─────────────────────────────────────────────
      case 'sfx_select': {
        const idx = Math.max(0, Math.min(state.sfxBank.length - 1, Math.round(Number(args.index) || 0)));
        state.activeSfxIdx = idx;
        syncFullSfxToWasm(state.sfxBank[idx].params);
        if (args.trigger) e.synth_sfx_trigger(h);
        return { ok: true, index: idx, sfx: deepClone(state.sfxBank[idx]) };
      }

      case 'sfx_create': {
        let params;
        let finalName = args.name ? String(args.name) : null;
        let finalTag = args.tag ? String(args.tag) : 'Custom';
        const seed = ((args.seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
        if (args.random) {
          e.synth_sfx_randomize(h, seed);
          params = readSfxRaw();
          finalName = finalName || `FX ${state.sfxBank.length + 1}`;
        } else if (args.presetId !== undefined && args.presetId !== null) {
          const pid = Math.max(0, Math.min(SFX_PRESETS.length - 1, Math.round(Number(args.presetId))));
          const meta = SFX_PRESETS[pid];
          e.synth_sfx_load_preset(h, pid);
          if (args.mutate !== false) e.synth_sfx_mutate(h, seed);
          params = readSfxRaw();
          finalName = finalName || `${meta.name} ${state.sfxBank.length + 1}`;
          finalTag = args.tag || meta.tag;
        } else {
          params = [...BLANK_SFX_PARAMS];
          finalName = finalName || `Blank SFX ${state.sfxBank.length + 1}`;
        }
        const entry = { id: `fx_${Date.now()}_${state.sfxBank.length}`, name: finalName, tag: finalTag, params };
        state.sfxBank.push(entry);
        state.activeSfxIdx = state.sfxBank.length - 1;
        syncFullSfxToWasm(params);
        state.sfxHistory.unshift({ params: [...params], label: finalName, ts: Date.now() });
        if (state.sfxHistory.length > 8) state.sfxHistory.pop();
        pushUndo(`Create SFX: ${finalName}`);
        return { ok: true, index: state.activeSfxIdx, sfx: deepClone(entry) };
      }

      case 'sfx_delete': {
        if (state.sfxBank.length <= 1) throw new Error('Cannot delete the last SFX in the bank');
        const idx = Math.max(0, Math.min(state.sfxBank.length - 1, Math.round(Number(args.index ?? state.activeSfxIdx))));
        const [removed] = state.sfxBank.splice(idx, 1);
        state.activeSfxIdx = Math.max(0, Math.min(state.sfxBank.length - 1, state.activeSfxIdx));
        syncFullSfxToWasm(state.sfxBank[state.activeSfxIdx].params);
        pushUndo(`Delete SFX: ${removed.name}`);
        return { ok: true, deleted: removed.name, activeSfxIdx: state.activeSfxIdx, count: state.sfxBank.length };
      }

      case 'sfx_rename': {
        const idx = Math.max(0, Math.min(state.sfxBank.length - 1, Math.round(Number(args.index ?? state.activeSfxIdx))));
        const fx = state.sfxBank[idx];
        if (args.name !== undefined) fx.name = String(args.name).trim() || fx.name;
        if (args.tag !== undefined) fx.tag = String(args.tag).trim() || fx.tag;
        pushUndo(`Rename SFX: ${fx.name}`);
        return { ok: true, index: idx, name: fx.name, tag: fx.tag };
      }

      case 'sfx_set_param': {
        const pid = Math.max(0, Math.min(19, Math.round(Number(args.paramId))));
        const val = Number(args.value);
        const fx = state.sfxBank[state.activeSfxIdx];
        fx.params[pid] = val;
        e.synth_sfx_set_param(h, pid, val);
        pushUndo(`SFX Param ${pid}`);
        return { ok: true, paramId: pid, value: val };
      }

      case 'sfx_set_params_batch': {
        const fx = state.sfxBank[state.activeSfxIdx];
        const p = args.params;
        if (Array.isArray(p)) {
          for (let i = 0; i < Math.min(20, p.length); i++) {
            if (p[i] === undefined || p[i] === null) continue;
            fx.params[i] = Number(p[i]);
            e.synth_sfx_set_param(h, i, Number(p[i]));
          }
        } else if (p && typeof p === 'object') {
          for (const [k, v] of Object.entries(p)) {
            const idx = Math.round(Number(k));
            if (idx >= 0 && idx < 20) {
              fx.params[idx] = Number(v);
              e.synth_sfx_set_param(h, idx, Number(v));
            }
          }
        }
        pushUndo('SFX Batch Params');
        return { ok: true, params: [...fx.params] };
      }

      case 'sfx_load_preset': {
        const pid = Math.max(0, Math.min(SFX_PRESETS.length - 1, Math.round(Number(args.presetId) || 0)));
        e.synth_sfx_load_preset(h, pid);
        const params = readSfxRaw();
        const fx = state.sfxBank[state.activeSfxIdx];
        fx.params = params;
        fx.name = SFX_PRESETS[pid].name;
        fx.tag = SFX_PRESETS[pid].tag;
        state.sfxHistory.unshift({ params: [...params], label: fx.name, ts: Date.now() });
        if (state.sfxHistory.length > 8) state.sfxHistory.pop();
        pushUndo(`Load SFX Preset: ${fx.name}`);
        return { ok: true, preset: SFX_PRESETS[pid], params };
      }

      case 'sfx_mutate': {
        const seed = ((args.seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
        e.synth_sfx_mutate(h, seed);
        const params = readSfxRaw();
        state.sfxBank[state.activeSfxIdx].params = params;
        state.sfxHistory.unshift({ params: [...params], label: `Mutate #${state.sfxHistory.length + 1}`, ts: Date.now() });
        if (state.sfxHistory.length > 8) state.sfxHistory.pop();
        pushUndo('Mutate SFX');
        return { ok: true, seed, params };
      }

      case 'sfx_randomize': {
        const seed = ((args.seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffff))) & 0xffffffff) >>> 0;
        e.synth_sfx_randomize(h, seed);
        const params = readSfxRaw();
        state.sfxBank[state.activeSfxIdx].params = params;
        state.sfxHistory.unshift({ params: [...params], label: `Rand #${state.sfxHistory.length + 1}`, ts: Date.now() });
        if (state.sfxHistory.length > 8) state.sfxHistory.pop();
        pushUndo('Randomize SFX');
        return { ok: true, seed, params };
      }

      case 'sfx_trigger':
        e.synth_sfx_trigger(h);
        return { ok: true, activeSfxIdx: state.activeSfxIdx };

      case 'sfx_bounce_to_sample': {
        const slot = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : findFreeSampleSlot();
        const sfxName = state.sfxBank[state.activeSfxIdx]?.name || 'SFX';
        e.synth_sample_bounce_sfx(h, slot);
        refreshSampleSlot(slot, `${sfxName} Smp`);
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        pushUndo(`Bounce SFX → SMP-0${slot + 1}`);
        return { ok: true, slot, sample: state.samples[slot] };
      }

      case 'sfx_send_to_rack': {
        e.synth_sfx_send_to_rack(h);
        state.rack = unpackRackSnapshot(readRackRaw());
        pushUndo('Send SFX → Modular');
        return { ok: true, modules: state.rack.modules.length, cables: state.rack.cables.length };
      }

      // ── 8-Bit Sampler (`Sampler` view) ──────────────────────────────────────
      case 'sampler_select_slot': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot) || 0)));
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        return { ok: true, slot, sample: state.samples[slot] };
      }

      case 'sampler_rename': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? state.activeSampleSlot))));
        state.samples[slot].name = String(args.name || '').trim() || state.samples[slot].name;
        pushUndo(`Rename SMP-0${slot + 1}`);
        return { ok: true, slot, name: state.samples[slot].name };
      }

      case 'sampler_generate': {
        const slot = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : state.activeSampleSlot;
        const kind = Math.max(0, Math.min(SAMPLE_GEN_PRESETS.length - 1, Math.round(Number(args.kind) || 0)));
        e.synth_sample_generate(h, slot, kind);
        refreshSampleSlot(slot, args.name || SAMPLE_GEN_PRESETS[kind].name);
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        pushUndo(`Generate Sample ${SAMPLE_GEN_PRESETS[kind].name}`);
        return { ok: true, slot, kind, sample: state.samples[slot] };
      }

      case 'sampler_load_pcm': {
        const slot = args.slot !== undefined && args.slot !== null ? Math.max(0, Math.min(7, Math.round(Number(args.slot)))) : state.activeSampleSlot;
        let f32;
        let sr = Number(args.sampleRate) || 22050;
        if (typeof args.wavBase64 === 'string' && args.wavBase64.length > 0) {
          const decoded = decodeWavBufferToMonoFloat32(Buffer.from(args.wavBase64, 'base64'));
          f32 = decoded.pcm;
          sr = decoded.sampleRate;
        } else if (Array.isArray(args.pcm) || args.pcm instanceof Float32Array) {
          f32 = args.pcm instanceof Float32Array ? args.pcm : new Float32Array(args.pcm);
        } else {
          throw new Error('Provide either wavBase64 or pcm float array');
        }
        loadSamplePcmToWasm(slot, f32, sr);
        refreshSampleSlot(slot, args.name || `Sample ${slot + 1}`);
        state.activeSampleSlot = slot;
        e.synth_sample_set_active(h, slot);
        pushUndo(`Load PCM → SMP-0${slot + 1}`);
        return { ok: true, slot, frames: f32.length, sampleRate: sr, sample: state.samples[slot] };
      }

      case 'sampler_set_param': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? state.activeSampleSlot))));
        const smp = state.samples[slot];
        const keyToPid = [
          ['trimStart', 0], ['trimEnd', 1], ['loopEnabled', 2], ['loopStart', 3], ['loopEnd', 4],
          ['rootNote', 5], ['gbaBits', 6], ['gbaRate', 7], ['gain', 8], ['reverse', 9],
        ];
        if (args.paramId !== undefined && args.value !== undefined) {
          const pid = Math.max(0, Math.min(9, Math.round(Number(args.paramId))));
          const val = Number(args.value);
          e.synth_sample_set_param(h, slot, pid, val);
          const entry = keyToPid.find(([, p]) => p === pid);
          if (entry) smp[entry[0]] = (pid === 2 || pid === 9) ? val > 0.5 : val;
        } else {
          for (const [key, pid] of keyToPid) {
            if (args[key] === undefined) continue;
            const raw = args[key];
            const num = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw);
            e.synth_sample_set_param(h, slot, pid, num);
            smp[key] = (pid === 2 || pid === 9) ? num > 0.5 : num;
          }
        }
        pushUndo(`Sample SMP-0${slot + 1} Params`);
        return { ok: true, slot, sample: state.samples[slot] };
      }

      case 'sampler_process': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? state.activeSampleSlot))));
        const op = resolveSampleOp(args.op);
        if (op === 4) {
          // Fade Out (last 35% linear envelope applied to PCM)
          const smp = state.samples[slot];
          const pcm = state.samplePcm[slot];
          if (smp?.active && pcm && pcm.length > 8) {
            const out = new Float32Array(pcm);
            const fadeStart = Math.floor(out.length * 0.65);
            const fadeLen = Math.max(1, out.length - fadeStart);
            for (let i = fadeStart; i < out.length; i++) {
              out[i] *= 1 - (i - fadeStart) / fadeLen;
            }
            loadSamplePcmToWasm(slot, out, smp.sampleRate || 22050);
          }
        } else {
          e.synth_sample_process(h, slot, op);
        }
        refreshSampleSlot(slot);
        pushUndo(`Process SMP-0${slot + 1} (op ${op})`);
        return { ok: true, slot, op, sample: state.samples[slot] };
      }

      case 'sampler_trigger': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? state.activeSampleSlot))));
        const note = Number(args.note ?? state.samples[slot]?.rootNote ?? 60);
        e.synth_sample_trigger(h, slot, note);
        return { ok: true, slot, note };
      }

      case 'sampler_assign_to_track': {
        const slot = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? state.activeSampleSlot))));
        const trk = args.trk === 5 ? 5 : 4;
        state.song.tracks[trk].p0 = 6 + slot;
        e.synth_seq_set_track_param(h, trk, 5, 6 + slot);
        pushUndo(`Assign SMP-0${slot + 1} → CH${trk + 1}`);
        return { ok: true, slot, trk };
      }

      // ── Mixer & Master Bus (`Mixer` view) ───────────────────────────────────
      case 'mixer_set_master': {
        if (args.masterGain !== undefined) state.masterGain = Math.max(0, Math.min(1.5, Number(args.masterGain)));
        if (args.echoMix !== undefined) state.song.echoMix = Math.max(0, Math.min(0.65, Number(args.echoMix)));
        if (args.gbaBits !== undefined) state.song.gbaBits = Math.max(4, Math.min(16, Number(args.gbaBits)));
        if (args.gbaRate !== undefined) state.song.gbaRate = Math.max(6000, Math.min(44100, Number(args.gbaRate)));
        if (args.swing !== undefined) {
          state.song.swing = Math.max(0, Math.min(0.45, Number(args.swing)));
          syncTransportToWasm(false);
        }
        syncMasterToWasm();
        pushUndo('Mixer Master Bus');
        return { ok: true, master: getStateSummary().master, swing: state.song.swing };
      }

      case 'mixer_set_channel': {
        const trk = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? state.selectedTrack))));
        const tr = state.song.tracks[trk];
        if (args.volume !== undefined) { tr.volume = Number(args.volume); e.synth_seq_set_track_param(h, trk, 0, tr.volume); }
        if (args.pan !== undefined) { tr.pan = Number(args.pan); e.synth_seq_set_track_param(h, trk, 1, tr.pan); }
        if (args.mute !== undefined) { tr.mute = !!args.mute; e.synth_seq_set_track_param(h, trk, 2, tr.mute ? 1 : 0); }
        if (args.solo !== undefined) { tr.solo = !!args.solo; e.synth_seq_set_track_param(h, trk, 3, tr.solo ? 1 : 0); }
        pushUndo(`Mixer CH${trk + 1}`);
        return { ok: true, trk, volume: tr.volume, pan: tr.pan, mute: tr.mute, solo: tr.solo };
      }

      // ── Exports & Audio Render ──────────────────────────────────────────────
      case 'export_wav': {
        const modeRaw = args.mode ?? 'pattern';
        const exportMode = typeof modeRaw === 'number' ? Math.round(modeRaw) : (EXPORT_MODE_MAP[String(modeRaw).toLowerCase()] ?? 1);
        const sampleRate = Math.round(Number(args.sampleRate) || 32768);
        const stereo = args.stereo !== undefined ? !!args.stereo : (exportMode === 1 || exportMode === 2 || exportMode === 5);
        const loopChunk = args.loopChunk !== undefined ? !!args.loopChunk : (exportMode === 1 || exportMode === 2);

        let noteOrArg = Number(args.noteOrArg ?? 62);
        if (exportMode === 4) noteOrArg = Math.max(0, Math.min(7, Math.round(Number(args.slot ?? args.noteOrArg ?? state.activeSampleSlot))));
        else if (exportMode === 5) {
          const t = Math.max(0, Math.min(5, Math.round(Number(args.trk ?? (noteOrArg & 7)))));
          const isSong = args.isSong !== undefined ? !!args.isSong : (noteOrArg >= 256);
          noteOrArg = (isSong ? 256 : 0) | t;
        } else if (exportMode === 6) {
          noteOrArg = Math.max(0, Math.min(127, Math.round(Number(args.noteOrArg ?? state.gbaSynth?.params?.[14] ?? 60))));
        }

        const wav = exportWavBytes({ exportMode, sampleRate, stereo, loopChunk, noteOrArg });
        const modeNames = ['sfx', 'pattern', 'song', 'modular', 'sample', 'stem', 'synth'];
        const fname = `${slug(state.projectName)}_${modeNames[exportMode] || 'audio'}.wav`;
        return {
          ok: true,
          mode: modeNames[exportMode] || String(exportMode),
          filename: fname,
          sampleRate,
          stereo,
          loopChunk,
          bytes: wav.byteLength,
          base64: Buffer.from(wav).toString('base64'),
        };
      }

      case 'export_stems_zip': {
        const sr = Math.round(Number(args.sampleRate) || 32768);
        const stereo = args.stereo !== undefined ? !!args.stereo : true;
        const loop = args.loopChunk !== undefined ? !!args.loopChunk : true;
        const isSong = args.isSong !== undefined ? !!args.isSong : state.songMode;
        const pSlug = slug(state.projectName);
        const entries = [];
        for (let t = 0; t < 6; t++) {
          const arg = (isSong ? 256 : 0) | t;
          const wav = exportWavBytes({ exportMode: 5, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: arg });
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
          base64: Buffer.from(zipBytes).toString('base64'),
        };
      }

      case 'export_sfx_pack_zip': {
        const sr = Math.round(Number(args.sampleRate) || 32768);
        const stereo = args.stereo !== undefined ? !!args.stereo : false;
        const pSlug = slug(state.projectName);
        const entries = [];
        const savedIdx = state.activeSfxIdx;
        for (let i = 0; i < state.sfxBank.length; i++) {
          const fx = state.sfxBank[i];
          syncFullSfxToWasm(fx.params);
          const wav = exportWavBytes({ exportMode: 0, sampleRate: sr, stereo, loopChunk: false, noteOrArg: 62 });
          entries.push({ name: `${String(i + 1).padStart(2, '0')}_${slug(fx.name)}.wav`, data: wav });
        }
        if (state.sfxBank[savedIdx]) syncFullSfxToWasm(state.sfxBank[savedIdx].params);
        const zipBytes = buildZip(entries);
        return {
          ok: true,
          filename: `${pSlug}_sfx_pack.zip`,
          sfxCount: entries.length,
          sampleRate: sr,
          stereo,
          bytes: zipBytes.byteLength,
          base64: Buffer.from(zipBytes).toString('base64'),
        };
      }

      default:
        throw new Error(`Unknown sequencer action: "${action}"`);
    }
  }

  function getResourceData(uri) {
    if (uri === 'sequencer://state') return getStateSummary();
    if (uri === 'sequencer://song') return state.song;
    if (uri === 'sequencer://rack') return state.rack;
    if (uri === 'sequencer://sfx') return { activeSfxIdx: state.activeSfxIdx, bank: state.sfxBank, history: state.sfxHistory };
    if (uri === 'sequencer://samples') return { activeSampleSlot: state.activeSampleSlot, slots: state.samples };
    if (uri === 'sequencer://synth') return state.gbaSynth;
    return null;
  }

  return {
    state,
    workspace,
    exec,
    getStateSummary,
    getResourceData,
    destroy: () => {
      try { e.synth_destroy(h); } catch {}
    },
  };
}
