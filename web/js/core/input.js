// Centralized conflict-free DAW priority keyboard router.
// Solves every collision from the legacy UI:
// - `2` / `3` play C#4 / D#4 cleanly (Views use Alt+1..5 or F1..F5)
// - `Escape` closes topmost modal/popover/palette or blurs input — NEVER stops playback!
// - `Shift+Escape` triggers emergency Panic
// - `Ctrl+Z` / `Ctrl+Shift+Z` never hijack native text input undo
// - `Space` always controls global Transport Play/Pause (never lies!)
// - `window.blur` releases all held keys cleanly

// 2-Octave QWERTY Piano Map (semitone offset from store.keyOctave * 12 + 12)
export const QWERTY_KEY_MAP = {
  KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5,
  KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11,
  KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17,
  Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23,
  KeyI: 24,
};

export const KEY_TO_LABEL = {
  0: 'Z', 1: 'S', 2: 'X', 3: 'D', 4: 'C', 5: 'V',
  6: 'G', 7: 'B', 8: 'H', 9: 'N', 10: 'J', 11: 'M',
  12: 'Q', 13: '2', 14: 'W', 15: '3', 16: 'E', 17: 'R',
  18: '5', 19: 'T', 20: '6', 21: 'Y', 22: '7', 23: 'U',
};

export class InputRouter {
  constructor(store, bridge, callbacks = {}) {
    this.store = store;
    this.bridge = bridge;
    this.cb = callbacks;
    this.overlayStack = []; // [{ id, close }]
    this.activeCodes = new Set();
    this.onKeyVisual = null;
  }

  pushOverlay(id, closeFn) {
    this.overlayStack = this.overlayStack.filter((x) => x.id !== id);
    this.overlayStack.push({ id, close: closeFn });
  }

  popOverlay(id) {
    this.overlayStack = this.overlayStack.filter((x) => x.id !== id);
  }

  isTextInput(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      return !['button', 'checkbox', 'radio', 'range', 'submit', 'file'].includes(t);
    }
    return el.isContentEditable === true;
  }

  isTrackerEditing(el) {
    return !!(this.store.activeView === 'compose' && this.store.noteLens === 'tracker' && el?.closest?.('.tracker-table'));
  }

  attach() {
    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
    window.addEventListener('keyup', (e) => this.handleKeyUp(e));
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAll();
    });
  }

  releaseAll() {
    if (this.activeCodes.size > 0) {
      this.activeCodes.clear();
      this.bridge.releaseAllNotes();
      if (this.onKeyVisual) this.onKeyVisual(null, false);
    }
  }

  handleKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    const inText = this.isTextInput(e.target);

    // 1. Escape priority: close topmost overlay OR blur active text input — NEVER kill music!
    if (e.key === 'Escape') {
      if (e.shiftKey) {
        e.preventDefault();
        this.store.panic();
        return;
      }
      if (this.overlayStack.length > 0) {
        e.preventDefault();
        const top = this.overlayStack.pop();
        top.close();
        return;
      }
      if (inText || e.target?.tagName === 'SELECT') {
        e.target.blur();
        return;
      }
      // Clear selection calmly
      if (this.store.selectedCableKey || this.store.selectedStep) {
        this.store.selectedCableKey = null;
        this.store.selectedStep = null;
        this.store.emit('selection');
      }
      return;
    }

    // 2. Command Palette (Ctrl+K or / outside inputs)
    if ((mod && e.key.toLowerCase() === 'k') || (!inText && !mod && !e.altKey && e.key === '/')) {
      e.preventDefault();
      this.cb.openPalette?.();
      return;
    }

    // 3. Respect native text inputs completely (including Ctrl+Z/C/V/A!)
    if (inText) return;

    // 4. Global Modifier Shortcuts
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); this.store.undo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); this.store.redo(); return; }
      if (k === 's') { e.preventDefault(); this.cb.saveProject?.(); return; }
      if (k === 'o') { e.preventDefault(); this.cb.openProject?.(); return; }
      if (k === 'e') { e.preventDefault(); this.cb.openExport?.(); return; }
      if (k === 'l') {
        e.preventDefault();
        this.store.loopEnabled = !this.store.loopEnabled;
        this.store.syncTransportToEngine(false);
        return;
      }
      return; // Never fall through to piano keys when Ctrl/Meta is held!
    }

    // 5. Studio View Switching: Alt+1..6 (zero collision with 2/3 piano black keys!)
    if (e.altKey) {
      const views = ['compose', 'synth', 'modular', 'sfx', 'sampler', 'mixer'];
      if (e.code >= 'Digit1' && e.code <= 'Digit6') {
        e.preventDefault();
        this.store.setView(views[Number(e.code.slice(5)) - 1]);
        return;
      }
      return;
    }

    // 6. Blur <select> before Spacebar so dropdown focus never swallows Transport Play!
    if (e.code === 'Space') {
      if (e.target?.tagName === 'SELECT' || e.target?.tagName === 'BUTTON') {
        e.target.blur();
      }
      e.preventDefault();
      if (e.shiftKey) {
        this.store.stopAndReturn();
      } else {
        this.store.togglePlay();
      }
      return;
    }

    // 7. Overlay open? Don't pass stray keys to DAW below.
    if (this.overlayStack.length > 0) return;

    // 8. Tracker focused? Let Tracker handle navigation & hex entry first!
    if (this.isTrackerEditing(e.target)) return;

    // 9. Function & DAW Layout Shortcuts
    if (e.key === 'F1' || (e.key === '?' && e.shiftKey)) {
      e.preventDefault();
      this.cb.openShortcuts?.();
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        this.store.toggleDeviceStrip();
      } else if (this.store.activeView === 'compose') {
        const order = ['piano', 'step', 'tracker'];
        const next = order[(order.indexOf(this.store.noteLens) + 1) % order.length];
        this.store.setNoteLens(next);
      }
      return;
    }

    // Enter fires GBA Synth, SFX in SFX Studio, or auditions sample in Sampler
    if (e.key === 'Enter') {
      if (this.store.activeView === 'synth') {
        e.preventDefault();
        this.bridge.fireLive({ type: 'gba_trigger', note: 0 });
        return;
      }
      if (this.store.activeView === 'sfx') {
        e.preventDefault();
        this.bridge.fireLive({ type: 'sfx_trigger' });
        return;
      }
      if (this.store.activeView === 'sampler') {
        e.preventDefault();
        const smp = this.store.samples[this.store.activeSampleSlot];
        this.bridge.fireLive({ type: 'sample_trigger', slot: this.store.activeSampleSlot, note: smp?.rootNote ?? 60 });
        return;
      }
    }

    // Octave shift `[` / `]`
    if (e.key === '[') {
      e.preventDefault();
      this.store.keyOctave = Math.max(1, this.store.keyOctave - 1);
      this.store.emit('layout');
      return;
    }
    if (e.key === ']') {
      e.preventDefault();
      this.store.keyOctave = Math.min(6, this.store.keyOctave + 1);
      this.store.emit('layout');
      return;
    }

    // Panel / DAW toggles (when Typing-to-Piano is OFF, or non-piano keys!)
    if (!e.shiftKey) {
      if (e.code === 'Backslash') { e.preventDefault(); this.store.toggleBrowser(); return; }
      if (e.code === 'KeyK') { e.preventDefault(); this.store.togglePianoDrawer(); return; }
      if (e.code === 'KeyL') {
        e.preventDefault();
        this.store.loopEnabled = !this.store.loopEnabled;
        this.store.syncTransportToEngine(false);
        return;
      }
      if (e.code === 'KeyP' && !this.store.typingPianoArmed) {
        e.preventDefault();
        this.store.paintBrushMode = !this.store.paintBrushMode;
        this.store.emit('view', this.store.activeView);
        return;
      }
      if (e.code === 'KeyF' && this.store.activeView === 'sfx') {
        e.preventDefault();
        this.bridge.fireLive({ type: 'sfx_trigger' });
        return;
      }
    }
    if (e.shiftKey && e.code === 'KeyB') { e.preventDefault(); this.store.toggleBrowser(); return; }
    if (e.shiftKey && e.code === 'KeyI') { e.preventDefault(); this.store.toggleInspector(); return; }
    if (e.shiftKey && e.code === 'KeyM') { e.preventDefault(); this.store.toggleTypingPiano(); return; }

    // 10. Typing-to-Piano QWERTY Keys (only when armed & no modifiers!)
    if (this.store.typingPianoArmed && !e.shiftKey && e.code in QWERTY_KEY_MAP) {
      if (e.repeat || this.activeCodes.has(e.code)) return;
      e.preventDefault();
      const semi = QWERTY_KEY_MAP[e.code];
      const midi = (this.store.keyOctave + 1) * 12 + semi;
      this.activeCodes.add(e.code);
      this.bridge.noteDown(`kbd_${e.code}`, midi, 0.9);
      if (this.onKeyVisual) this.onKeyVisual(midi, true);
    }
  }

  handleKeyUp(e) {
    if (this.activeCodes.has(e.code)) {
      this.activeCodes.delete(e.code);
      const semi = QWERTY_KEY_MAP[e.code];
      const midi = (this.store.keyOctave + 1) * 12 + semi;
      this.bridge.noteUp(`kbd_${e.code}`);
      if (this.onKeyVisual) this.onKeyVisual(midi, false);
    }
  }
}
