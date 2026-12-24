// On-Demand 54px Playable 2-Octave Piano Keyboard Drawer (closed by default; toggle with K).

import { KEY_TO_LABEL } from '../core/input.js';
import { isBlackKey, midiToName } from '../core/specs.js';
import { el } from './controls.js';

export class PianoDrawer {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.keyEls = new Map();
    this.pointerDown = false;
    this.activePointerMidi = null;
    this.render();
    this.bindStore();
  }

  bindStore() {
    const sync = () => this.render();
    this.store.on('layout', sync);
    this.store.on('view', sync);
    this.store.on('selection', sync);
    this.store.on('keyTarget', sync);
  }

  setKeyHighlight(midi, active) {
    if (midi === null) {
      for (const node of this.keyEls.values()) node.classList.remove('pressed');
      return;
    }
    const node = this.keyEls.get(midi);
    if (node) node.classList.toggle('pressed', active);
  }

  render() {
    const s = this.store;
    this.mount.hidden = !s.pianoDrawerOpen;
    if (!s.pianoDrawerOpen) return;

    this.mount.innerHTML = '';
    this.keyEls.clear();

    const baseMidi = (s.keyOctave + 1) * 12;
    const rangeLabel = `${midiToName(baseMidi)}–${midiToName(baseMidi + 23)}`;

    const side = el(
      'div',
      { class: 'piano-side' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' } },
        el('span', { class: 'mono', style: { fontSize: '10.5px', fontWeight: 600, color: 'var(--signal-cyan)' } }, s.getKeyTargetLabel()),
        el('button', {
          type: 'button',
          class: 'btn btn-icon btn-sm btn-ghost',
          title: 'Hide Piano Drawer (K)',
          onClick: () => s.togglePianoDrawer(false),
        }, '×')
      ),
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' } },
        el('button', {
          type: 'button', class: 'btn btn-sm',
          onClick: () => { s.keyOctave = Math.max(1, s.keyOctave - 1); s.emit('layout'); },
        }, '−'),
        el('span', { class: 'mono', style: { fontSize: '10.5px' } }, rangeLabel),
        el('button', {
          type: 'button', class: 'btn btn-sm',
          onClick: () => { s.keyOctave = Math.min(6, s.keyOctave + 1); s.emit('layout'); },
        }, '+')
      )
    );

    const keysRow = el('div', { class: 'piano-keys-row', style: { touchAction: 'none' } });
    const whiteIndices = [];
    for (let i = 0; i < 24; i++) {
      if (!isBlackKey(baseMidi + i)) whiteIndices.push(i);
    }

    const totalWhites = whiteIndices.length;
    const activePointers = new Map(); // pointerId -> midi

    const pressPointer = (pointerId, midi) => {
      const prev = activePointers.get(pointerId);
      if (prev === midi) return;
      if (prev !== undefined) {
        let stillHeld = false;
        for (const [pid, m] of activePointers.entries()) {
          if (pid !== pointerId && m === prev) stillHeld = true;
        }
        if (!stillHeld) this.setKeyHighlight(prev, false);
        this.bridge.noteUp(`piano_${pointerId}`);
      }
      activePointers.set(pointerId, midi);
      this.bridge.noteDown(`piano_${pointerId}`, midi, 0.92);
      this.setKeyHighlight(midi, true);
    };

    const releasePointer = (pointerId) => {
      const prev = activePointers.get(pointerId);
      if (prev === undefined) return;
      activePointers.delete(pointerId);
      let stillHeld = false;
      for (const m of activePointers.values()) if (m === prev) stillHeld = true;
      if (!stillHeld) this.setKeyHighlight(prev, false);
      this.bridge.noteUp(`piano_${pointerId}`);
    };

    const midiFromPoint = (clientX, clientY) => {
      const target = document.elementFromPoint(clientX, clientY);
      const keyBtn = target?.closest?.('[data-midi]');
      if (!keyBtn || !keysRow.contains(keyBtn)) return null;
      return Number(keyBtn.dataset.midi);
    };

    // White keys
    let wCount = 0;
    const whitePosMap = new Map();
    for (let i = 0; i < 24; i++) {
      const midi = baseMidi + i;
      if (isBlackKey(midi)) continue;
      whitePosMap.set(i, wCount);
      const lbl = KEY_TO_LABEL[i] || '';
      const btn = el(
        'button',
        {
          type: 'button',
          class: 'pk-white',
          'data-midi': String(midi),
          onPointerdown: (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            try { keysRow.setPointerCapture(e.pointerId); } catch {}
            pressPointer(e.pointerId, midi);
          },
        },
        el('span', {}, lbl),
        i % 12 === 0 ? el('span', { style: { fontSize: '8px', opacity: 0.65 } }, midiToName(midi)) : null
      );
      this.keyEls.set(midi, btn);
      keysRow.appendChild(btn);
      wCount++;
    }

    // Black keys
    for (let i = 0; i < 24; i++) {
      const midi = baseMidi + i;
      if (!isBlackKey(midi)) continue;
      const prevW = whitePosMap.get(i - 1) ?? 0;
      const leftPct = ((prevW + 0.66) / totalWhites) * 100;
      const widthPct = (0.68 / totalWhites) * 100;
      const lbl = KEY_TO_LABEL[i] || '';
      const btn = el(
        'button',
        {
          type: 'button',
          class: 'pk-black',
          'data-midi': String(midi),
          style: { left: `${leftPct}%`, width: `${widthPct}%` },
          onPointerdown: (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            try { keysRow.setPointerCapture(e.pointerId); } catch {}
            pressPointer(e.pointerId, midi);
          },
        },
        lbl
      );
      this.keyEls.set(midi, btn);
      keysRow.appendChild(btn);
    }

    keysRow.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId)) return;
      const midi = midiFromPoint(e.clientX, e.clientY);
      if (midi !== null) pressPointer(e.pointerId, midi);
    });
    keysRow.addEventListener('pointerup', (e) => releasePointer(e.pointerId));
    keysRow.addEventListener('pointercancel', (e) => releasePointer(e.pointerId));

    this.mount.append(side, keysRow);
  }
}
