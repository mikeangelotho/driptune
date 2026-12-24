// Dedicated Full-Height 6-Channel FL Channel Rack / Elektron Digitakt Step Grid Lens.
// Supports click-drag painting, right-drag erasing, instant audition, and click/Shift+Click Step Lock inspection!

import { getTrackSourceLabel, midiToName, TRACK_SPECS } from '../core/specs.js';
import { attachInfoHover, el, trackGlyphSvg } from '../ui/controls.js';

export class StepGridView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.dragMode = null; // 'paint' | 'erase' | null
    this.dragDirty = false;
    this.cellRefs = []; // [trk][stp]
    this.stepNumRefs = [];
    this.lastPlayingStep = -1;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView === 'compose' && this.store.noteLens === 'step') this.render();
    };
    this.store.on('song', refresh);
    this.store.on('pattern', refresh);
    this.store.on('selection', refresh);
    this.store.on('view', refresh);
    this.store.on('all', refresh);

    const endDrag = () => {
      if (this.dragMode) {
        this.dragMode = null;
        if (this.dragDirty) {
          this.dragDirty = false;
          this.store.markDirty('Edit Step Grid');
          this.store.emit('pattern');
        }
      }
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  cellLabel(trk, cell) {
    if (!cell.active) return '·';
    if (trk === 4 && Math.round(this.store.song.tracks[4].p0) <= 2) {
      return cell.note < 48 ? 'KCK' : cell.note < 60 ? 'SNR' : 'HAT';
    }
    if (trk === 3) return cell.note >= 72 || this.store.song.tracks[3].p0 > 0.5 ? 'MTL' : 'WHT';
    return midiToName(cell.note);
  }

  applyCell(pat, trk, stp, active) {
    const s = this.store;
    const cell = s.song.patterns[pat][trk][stp];
    if (cell.active === active) return;
    cell.active = active;
    if (active) {
      cell.note = cell.note || TRACK_SPECS[trk].defaultNote;
      cell.vel = cell.vel || 104;
      cell.gate = cell.gate || 1;
      this.bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp, durMs: 160 });
    } else {
      cell.fxCmd = 0;
      cell.fxVal = 0;
    }
    this.bridge.send({
      type: 'seq_set_step', pat, trk, stp,
      active: cell.active, note: cell.note, vel: cell.vel, gateSteps: cell.gate, accent: cell.accent,
    });
    this.dragDirty = true;
    const btn = this.cellRefs[trk]?.[stp];
    if (btn) this.syncCellEl(btn, trk, cell, pat, stp);
  }

  syncCellEl(btn, trk, cell, pat, stp) {
    const s = this.store;
    const isSel = s.selectedStep && s.selectedStep.pat === pat && s.selectedStep.trk === trk && s.selectedStep.stp === stp;
    btn.className = `sg-cell${stp % 4 === 0 ? ' beat-start' : ''}${cell.active ? ' active' : ''}${cell.accent ? ' accent' : ''}${isSel ? ' selected-step' : ''}`;
    btn.innerHTML = '';
    btn.appendChild(document.createTextNode(this.cellLabel(trk, cell)));
    if (cell.active) {
      const vb = el('span', { class: 'sg-vel-bar', style: { width: `${Math.round(((cell.vel || 100) / 127) * 100)}%` } });
      btn.appendChild(vb);
      if (cell.fxCmd > 0) btn.appendChild(el('span', { class: 'sg-fx-dot', title: 'Step FX / Lock active' }));
    }
  }

  render() {
    const s = this.store;
    if (!s.song) return;
    this.mount.innerHTML = '';
    this.cellRefs = [];
    this.stepNumRefs = [];

    const pat = s.song.activePattern;
    const stepCount = s.song.stepCount || 16;
    const gridCols = `repeat(${stepCount}, minmax(var(--sg-cell-min, 0px), 1fr))`;

    const wrap = el('div', { class: 'stepgrid-wrap' });
    attachInfoHover(wrap, s, 'Step Grid — Left-click/drag to paint steps · Right-click/drag to clear · Shift+Click any step to inspect Pitch, Velocity & LSDJ FX Lock in Right Inspector');

    // Step numbers header
    const nums = el('div', { class: 'sg-step-nums', style: { gridTemplateColumns: gridCols } });
    for (let i = 0; i < stepCount; i++) {
      const n = el('div', { class: `sg-step-num${i % 4 === 0 ? ' beat' : ''}` }, String(i + 1).padStart(2, '0'));
      this.stepNumRefs.push(n);
      nums.appendChild(n);
    }
    wrap.appendChild(el('div', { class: 'sg-header-row' }, el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)' } }, 'GBA CHANNELS'), nums));

    // 6 Channel rows
    for (let t = 0; t < 6; t++) {
      const spec = TRACK_SPECS[t];
      const tr = s.song.tracks[t];
      const rowCells = [];
      const cellsBox = el('div', { class: 'sg-cells', style: { gridTemplateColumns: gridCols } });

      for (let i = 0; i < stepCount; i++) {
        const cell = s.song.patterns[pat][t][i];
        let touchStart = null;
        const btn = el('button', {
          type: 'button',
          class: 'sg-cell',
          onContextmenu: (e) => e.preventDefault(),
          onPointerdown: (e) => {
            if (e.pointerType === 'touch') {
              touchStart = { id: e.pointerId, x: e.clientX, y: e.clientY };
              return;
            }
            e.preventDefault();
            if (e.button === 2) {
              this.dragMode = 'erase';
              this.applyCell(pat, t, i, false);
              return;
            }
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if (e.shiftKey) {
              s.selectStep(pat, t, i);
              if (cell.active) this.bridge.fireLive({ type: 'seq_preview_step', pat, trk: t, stp: i, durMs: 180 });
              return;
            }
            const next = !cell.active;
            this.dragMode = next ? 'paint' : 'erase';
            this.applyCell(pat, t, i, next);
            if (next) s.selectStep(pat, t, i);
          },
          onPointerup: (e) => {
            if (e.pointerType !== 'touch' || !touchStart || touchStart.id !== e.pointerId) return;
            const moved = Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y);
            touchStart = null;
            if (moved >= 10) return;
            const next = !cell.active;
            this.applyCell(pat, t, i, next);
            if (next) s.selectStep(pat, t, i);
            if (this.dragDirty) {
              this.dragDirty = false;
              this.store.markDirty('Edit Step Grid');
              this.store.emit('pattern');
            }
          },
          onPointercancel: () => { touchStart = null; },
          onPointerenter: () => {
            if (this.dragMode === 'paint') this.applyCell(pat, t, i, true);
            else if (this.dragMode === 'erase') this.applyCell(pat, t, i, false);
          },
        });
        this.syncCellEl(btn, t, cell, pat, i);
        rowCells.push(btn);
        cellsBox.appendChild(btn);
      }
      this.cellRefs.push(rowCells);

      const meta = el(
        'div',
        {
          style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', minWidth: 0 },
          onClick: () => s.selectTrack(t),
        },
        trackGlyphSvg(spec.glyph),
        el(
          'div',
          { style: { minWidth: 0, flex: 1 } },
          el('div', { style: { display: 'flex', gap: '5px', alignItems: 'baseline' } },
            el('span', { class: 'trk-code' }, spec.code),
            el('span', { style: { fontSize: '11.5px', fontWeight: 600 } }, spec.name)
          ),
          el('div', { class: `trk-src${tr.rackLink ? ' rack-linked' : ''}`, style: { fontSize: '10px', color: 'var(--ink-secondary)' } }, getTrackSourceLabel(tr, t, s.samples))
        )
      );

      wrap.appendChild(el('div', { class: `sg-track-row${s.selectedTrack === t ? ' selected' : ''}` }, meta, cellsBox));
    }

    this.mount.appendChild(wrap);
  }

  tickPlayhead() {
    const s = this.store;
    if (s.activeView !== 'compose' || s.noteLens !== 'step') return;
    const telem = s.telemetry.telem;
    const playing = telem[4] > 0.5;
    const playPat = Math.round(telem[16] ?? s.song?.activePattern ?? 0);
    const cur = playing && (!s.songMode || playPat === s.song?.activePattern) ? Math.round(telem[2] || 0) : -1;
    if (cur === this.lastPlayingStep) return;

    if (this.lastPlayingStep >= 0) {
      this.stepNumRefs[this.lastPlayingStep]?.classList.remove('playing');
      for (let t = 0; t < 6; t++) this.cellRefs[t]?.[this.lastPlayingStep]?.classList.remove('playing');
    }
    if (cur >= 0) {
      this.stepNumRefs[cur]?.classList.add('playing');
      for (let t = 0; t < 6; t++) this.cellRefs[t]?.[cur]?.classList.add('playing');
    }
    this.lastPlayingStep = cur;
  }
}
