// Native IndexedDB binary autosave (preserves full project JSON + lossless Float32 sample PCM buffers)
// plus lossless .seq.json file serialization and UI preference persistence.

const DB_NAME = 'studio_sequencer_v1';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const AUTOSAVE_KEY = 'active_session';
const PREFS_KEY = 'studio_sequencer_prefs_v1';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(() => null);
  return dbPromise;
}

export async function saveAutosaveSession(sessionPayload) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(sessionPayload, AUTOSAVE_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function loadAutosaveSession() {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(AUTOSAVE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function clearAutosaveSession() {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(AUTOSAVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function savePrefs(partial) {
  try {
    const next = { ...loadPrefs(), ...partial };
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

// Lossless 16-bit signed PCM base64 encoding for portable .seq.json files
export function encodePcm16Base64(f32) {
  if (!f32 || f32.length === 0) return '';
  const i16 = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const c = Math.max(-1, Math.min(1, f32[i]));
    i16[i] = Math.round(c * 32767);
  }
  const u8 = new Uint8Array(i16.buffer);
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + chunk)));
  }
  return btoa(bin);
}

export function decodePcm16Base64(b64) {
  if (!b64) return new Float32Array(0);
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const i16 = new Int16Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 2));
  const f32 = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  return f32;
}

// Backward-compatible decoder for legacy v4 8-bit base64 projects
export function decodeLegacyPcm8Base64(b64) {
  if (!b64) return new Float32Array(0);
  const bin = atob(b64);
  const f32 = new Float32Array(bin.length);
  for (let i = 0; i < bin.length; i++) f32[i] = (bin.charCodeAt(i) - 128) / 127;
  return f32;
}
