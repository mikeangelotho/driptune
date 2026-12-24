// High-FPS HTML5 Canvas Piano Roll (FL Studio + FamiStudio ergonomics):
// - Strictly sorted monotonic pitch axis (fixes C5 > A#5 bug forever)
// - Scale highlighting + Fold mode + Ghost Notes of other 5 GBA channels
// - Zero scroll-reset on edit
// - Modaless: Left-click draw/drag-move + right-edge gate resize (1..16) + Right-click/drag erase + instant audition
// - Collapsible bottom Velocity / FX & Accent expression lane

import { buildPitchRows, formatFx, isBlackKey, isNoteInScale, isRootNote, midiToName, TRACK_SPECS } from '../core/specs.js';
import { attachInfoHover, el } from '../ui/controls.js';

const KEY_W = 58;
const RULER_H = 22;

export class PianoRollView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;

    const isCoarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches;
    this.rowH = isCoarse ? 22 : 18;
    this.scrollY = 0;
    this.hasInitScroll = false;
    this.rows = [];
    this.dragState = null; // { mode: 'draw'|'erase'|'move'|'resize'|'keys'|'lane', ... }
    this.activeTouches = new Map(); // pointerId -> { x, y }
    this.pinchState = null;
    this.suppressSingleTouchUntil = 0;
    this.hoverInfo = null;
    this.dirty = true;
    this._wasPlaying = false;

    this.renderShell();
    this.bindEvents();
  }

  renderShell() {
    this.mount.innerHTML = '';
    this.canvas = el('canvas', { class: 'pr-canvas', style: { touchAction: 'none' } });
    this.canvasArea = el('div', { class: 'pr-canvas-area' }, this.canvas);

    this.laneCanvas = el('canvas', { class: 'pr-lane-canvas', style: { touchAction: 'none' } });
    const laneBtns = ['vel', 'fx'].map((id) =>
      el('button', {
        type: 'button',
        class: `btn btn-sm${this.store.pianoSubLane === id ? ' is-on' : ' btn-ghost'}`,
        onClick: () => {
          this.store.pianoSubLane = id;
          this.updateLaneButtons();
          this.draw();
        },
      }, id === 'vel' ? 'Vel' : 'FX')
    );
    this.laneBtns = laneBtns;
    this.laneBar = el(
      'div',
      { class: 'pr-lane-bar', hidden: this.store.pianoSubLane === 'none' },
      el('div', { class: 'pr-lane-side' }, laneBtns),
      this.laneCanvas
    );

    const wrap = el('div', { class: 'pr-wrap' }, this.canvasArea, this.laneBar);
    attachInfoHover(this.canvas, this.store, 'Piano Roll — Left-click/drag to draw or move · Drag right edge to resize gate · Right-click/drag to erase · Double-click ghost note to switch track');
    this.mount.appendChild(wrap);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvasArea);
    this.ro.observe(this.laneBar);
  }

  updateLaneButtons() {
    this.laneBar.hidden = this.store.pianoSubLane === 'none';
    this.laneBtns.forEach((b, i) => {
      const id = i === 0 ? 'vel' : 'fx';
      b.classList.toggle('is-on', this.store.pianoSubLane === id);
      b.classList.toggle('btn-ghost', this.store.pianoSubLane !== id);
    });
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvasArea.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      this.canvas.width = Math.floor(r.width * dpr);
      this.canvas.height = Math.floor(r.height * dpr);
      this.viewW = r.width;
      this.viewH = r.height;
    }
    const lr = this.laneCanvas.getBoundingClientRect();
    if (lr.width > 0 && lr.height > 0) {
      this.laneCanvas.width = Math.floor(lr.width * dpr);
      this.laneCanvas.height = Math.floor(lr.height * dpr);
      this.laneW = lr.width;
      this.laneH = lr.height;
    }
    this.draw();
  }

  getRows() {
    const s = this.store;
    const used = new Set();
    const grid = s.song?.patterns[s.song.activePattern]?.[s.selectedTrack];
    if (grid) {
      for (let i = 0; i < s.song.stepCount; i++) {
        if (grid[i].active) used.add(grid[i].note);
      }
    }
    this.rows = buildPitchRows({ low: 24, high: 96, scaleName: s.scaleName, fold: s.foldScale, usedNotes: used });
    return this.rows;
  }

  centerOnTrackNotes() {
    const rows = this.getRows();
    const s = this.store;
    if (!s.song || !this.viewH) return;
    const grid = s.song.patterns[s.song.activePattern]?.[s.selectedTrack];
    let targetMidi = TRACK_SPECS[s.selectedTrack]?.defaultNote ?? 60;
    if (grid) {
      const activeNotes = [];
      for (let i = 0; i < s.song.stepCount; i++) if (grid[i].active) activeNotes.push(grid[i].note);
      if (activeNotes.length > 0) {
        activeNotes.sort((a, b) => a - b);
        targetMidi = activeNotes[Math.floor(activeNotes.length / 2)];
      }
    }
    const idx = rows.findIndex((m) => m <= targetMidi);
    const rowIdx = idx === -1 ? Math.floor(rows.length / 2) : idx;
    const bodyH = Math.max(80, this.viewH - RULER_H);
    const maxScroll = Math.max(0, rows.length * this.rowH - bodyH);
    this.scrollY = Math.max(0, Math.min(maxScroll, rowIdx * this.rowH - bodyH * 0.48));
  }

  getGeometry() {
    const stepCount = this.store.song?.stepCount || 16;
    const w = this.viewW || 600;
    const h = this.viewH || 300;
    const gridW = Math.max(120, w - KEY_W);
    const stepW = gridW / stepCount;
    return { w, h, gridW, stepW, stepCount };
  }

  hitTest(clientX, clientY, { isTouch = false } = {}) {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { stepW, stepCount } = this.getGeometry();
    const rows = this.rows.length ? this.rows : this.getRows();

    if (y < RULER_H) {
      const stp = Math.max(0, Math.min(stepCount - 1, Math.floor((x - KEY_W) / stepW)));
      return { zone: 'ruler', stp };
    }
    const rowIdx = Math.floor((y - RULER_H + this.scrollY) / this.rowH);
    if (rowIdx < 0 || rowIdx >= rows.length) return { zone: 'none' };
    const midi = rows[rowIdx];
    if (x < KEY_W) return { zone: 'keys', midi, rowIdx };

    const stp = Math.max(0, Math.min(stepCount - 1, Math.floor((x - KEY_W) / stepW)));
    const s = this.store;
    const pat = s.song.activePattern;
    const trk = s.selectedTrack;
    const row = s.song.patterns[pat][trk];

    // Check if clicking an existing note (including multi-step gate span!)
    for (let i = 0; i < stepCount; i++) {
      const c = row[i];
      if (!c.active || c.note !== midi) continue;
      const g = Math.max(1, c.gate || 1);
      const x0 = KEY_W + i * stepW;
      const x1 = KEY_W + Math.min(stepCount, i + g) * stepW;
      if (x >= x0 && x <= x1) {
        const noteW = x1 - x0;
        const nearRight = isTouch
          ? (noteW >= 28 && x >= x1 - Math.min(12, noteW * 0.32))
          : (x >= x1 - Math.min(9, stepW * 0.35));
        return { zone: 'note', stp: i, midi, cell: c, nearRight };
      }
    }

    return { zone: 'grid', stp, midi, rowIdx };
  }

  beginPinch() {
    const s = this.store;
    if (this.dragState?.revertSnapshot && !this.dragState.movedMultiStep && (performance.now() - this.dragState.startedAt) < 220) {
      const { pat, trk, stp, prev } = this.dragState.revertSnapshot;
      const cell = s.song?.patterns[pat]?.[trk]?.[stp];
      if (cell) {
        Object.assign(cell, prev);
        this.pushCell(pat, trk, stp);
        this.draw();
      }
    }
    this.dragState = null;

    const pts = Array.from(this.activeTouches.values());
    if (pts.length < 2) return;
    const [p1, p2] = pts;
    const rect = this.canvas.getBoundingClientRect();
    const startMidY = (p1.y + p2.y) / 2;
    const startDist = Math.max(20, Math.hypot(p1.x - p2.x, p1.y - p2.y));
    const localStartMidY = startMidY - rect.top - RULER_H;
    this.pinchState = {
      startDist,
      startMidY,
      startRowH: this.rowH,
      startScrollY: this.scrollY,
      anchorRowFloat: (this.scrollY + localStartMidY) / this.rowH,
      zoomEngaged: false,
    };
  }

  bindEvents() {
    const s = this.store;

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rows = this.rows.length ? this.rows : this.getRows();
      const bodyH = Math.max(80, (this.viewH || 300) - RULER_H);
      if (e.ctrlKey || e.altKey) {
        this.rowH = Math.max(12, Math.min(34, this.rowH + (e.deltaY < 0 ? 2 : -2)));
      } else {
        const maxScroll = Math.max(0, rows.length * this.rowH - bodyH);
        this.scrollY = Math.max(0, Math.min(maxScroll, this.scrollY + e.deltaY * 0.7));
      }
      this.draw();
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!s.song) return;
      const isTouch = e.pointerType === 'touch';

      if (isTouch) {
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        if (this.activeTouches.size >= 2) {
          e.preventDefault();
          this.beginPinch();
          return;
        }
        if (performance.now() < this.suppressSingleTouchUntil) return;
      }

      const hit = this.hitTest(e.clientX, e.clientY, { isTouch });
      const pat = s.song.activePattern;
      const trk = s.selectedTrack;

      if (hit.zone === 'ruler') {
        s.seekTo(s.songMode ? Math.round(s.telemetry.telem[3] || 0) : 0, hit.stp);
        return;
      }
      if (hit.zone === 'keys') {
        e.preventDefault();
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        if (!isTouch) {
          this.bridge.fireLive({ type: 'seq_preview_note', trk, note: hit.midi, vel: 0.9, durMs: 220 });
        }
        this.dragState = {
          mode: 'keys',
          pointerId: e.pointerId,
          startY: e.clientY,
          startScrollY: this.scrollY,
          startMidi: hit.midi,
          trk,
          scrolled: false,
          isTouch,
        };
        return;
      }

      // Right-click or right-drag erases immediately (FL Studio ergonomics!)
      if (e.button === 2) {
        e.preventDefault();
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        this.dragState = { mode: 'erase', pointerId: e.pointerId, dirty: false };
        if (hit.stp !== undefined) this.eraseAtStep(pat, trk, hit.stp);
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      e.preventDefault();
      try { this.canvas.setPointerCapture(e.pointerId); } catch {}

      // Touch-friendly Erase mode toggle
      if (s.pianoEraseMode && (hit.zone === 'note' || hit.zone === 'grid')) {
        const prevCell = { ...s.song.patterns[pat][trk][hit.stp] };
        this.dragState = {
          mode: 'erase',
          pointerId: e.pointerId,
          pat,
          trk,
          lastStp: hit.stp,
          dirty: false,
          isTouch,
          startedAt: performance.now(),
          movedMultiStep: false,
          revertSnapshot: isTouch ? { pat, trk, stp: hit.stp, prev: prevCell } : null,
        };
        this.eraseAtStep(pat, trk, hit.stp);
        return;
      }

      if (hit.zone === 'note') {
        s.selectStep(pat, trk, hit.stp);
        if (hit.nearRight) {
          this.dragState = {
            mode: 'resize',
            pointerId: e.pointerId,
            pat,
            trk,
            stp: hit.stp,
            origGate: hit.cell.gate || 1,
            startX: e.clientX,
            startY: e.clientY,
            isTouch,
            resizeUnlocked: !isTouch,
            dirty: false,
            startedAt: performance.now(),
          };
        } else {
          this.bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp: hit.stp, durMs: 180 });
          this.dragState = {
            mode: 'move',
            pointerId: e.pointerId,
            pat,
            trk,
            stp: hit.stp,
            lastMidi: hit.midi,
            startX: e.clientX,
            startY: e.clientY,
            isTouch,
            moveUnlocked: !isTouch,
            dirty: false,
            startedAt: performance.now(),
          };
        }
      } else if (hit.zone === 'grid') {
        const prevCell = { ...s.song.patterns[pat][trk][hit.stp] };
        this.dragState = {
          mode: 'draw',
          pointerId: e.pointerId,
          pat,
          trk,
          lastStp: hit.stp,
          lastMidi: hit.midi,
          dirty: false,
          isTouch,
          startedAt: performance.now(),
          movedMultiStep: false,
          revertSnapshot: isTouch ? { pat, trk, stp: hit.stp, prev: prevCell } : null,
        };
        this.placeNote(pat, trk, hit.stp, hit.midi, true);
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!s.song) return;
      const isTouch = e.pointerType === 'touch';

      if (isTouch && this.activeTouches.has(e.pointerId)) {
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pinchState && this.activeTouches.size >= 2) {
          e.preventDefault();
          const [p1, p2] = Array.from(this.activeTouches.values());
          const curDist = Math.max(20, Math.hypot(p1.x - p2.x, p1.y - p2.y));
          const curMidY = (p1.y + p2.y) / 2;
          const rect = this.canvas.getBoundingClientRect();
          const localCurMidY = curMidY - rect.top - RULER_H;

          if (!this.pinchState.zoomEngaged && Math.abs(curDist - this.pinchState.startDist) > 16) {
            this.pinchState.zoomEngaged = true;
          }
          if (this.pinchState.zoomEngaged) {
            const scale = curDist / this.pinchState.startDist;
            this.rowH = Math.max(12, Math.min(34, Math.round(this.pinchState.startRowH * scale)));
          }
          const rows = this.rows.length ? this.rows : this.getRows();
          const bodyH = Math.max(80, (this.viewH || 300) - RULER_H);
          const maxScroll = Math.max(0, rows.length * this.rowH - bodyH);
          const targetScroll = this.pinchState.anchorRowFloat * this.rowH - localCurMidY;
          this.scrollY = Math.max(0, Math.min(maxScroll, targetScroll));
          this.draw();
          return;
        }
      }

      const hit = this.hitTest(e.clientX, e.clientY, { isTouch });
      if (!this.dragState) {
        if (s.pianoEraseMode && (hit.zone === 'note' || hit.zone === 'grid')) this.canvas.style.cursor = 'not-allowed';
        else if (hit.zone === 'note') this.canvas.style.cursor = hit.nearRight ? 'ew-resize' : 'grab';
        else if (hit.zone === 'keys') this.canvas.style.cursor = 'ns-resize';
        else if (hit.zone === 'ruler') this.canvas.style.cursor = 'pointer';
        else this.canvas.style.cursor = 'crosshair';
        return;
      }

      const d = this.dragState;
      if (d.pointerId !== undefined && e.pointerId !== d.pointerId) return;

      if (d.mode === 'keys') {
        const dy = e.clientY - d.startY;
        if (!d.scrolled && Math.abs(dy) >= 8) d.scrolled = true;
        if (d.scrolled) {
          const rows = this.rows.length ? this.rows : this.getRows();
          const bodyH = Math.max(80, (this.viewH || 300) - RULER_H);
          const maxScroll = Math.max(0, rows.length * this.rowH - bodyH);
          this.scrollY = Math.max(0, Math.min(maxScroll, d.startScrollY - dy));
          this.draw();
        }
      } else if (d.mode === 'erase' && (hit.zone === 'note' || hit.zone === 'grid')) {
        if (hit.stp !== d.lastStp) {
          d.movedMultiStep = true;
          d.lastStp = hit.stp;
        }
        this.eraseAtStep(s.song.activePattern, s.selectedTrack, hit.stp);
      } else if (d.mode === 'draw' && (hit.zone === 'grid' || hit.zone === 'note')) {
        if (hit.stp !== d.lastStp || hit.midi !== d.lastMidi) {
          d.movedMultiStep = true;
          d.lastStp = hit.stp;
          d.lastMidi = hit.midi;
          this.placeNote(d.pat, d.trk, hit.stp, hit.midi, true);
        }
      } else if (d.mode === 'resize' && hit.stp !== undefined) {
        if (!d.resizeUnlocked) {
          if (Math.abs(e.clientX - d.startX) < 8) return;
          d.resizeUnlocked = true;
        }
        const cell = s.song.patterns[d.pat][d.trk][d.stp];
        const nextGate = Math.max(1, Math.min(16, hit.stp - d.stp + 1));
        if (cell.gate !== nextGate) {
          cell.gate = nextGate;
          s.lastGateSteps = nextGate;
          d.dirty = true;
          this.pushCell(d.pat, d.trk, d.stp);
          this.draw();
        }
      } else if (d.mode === 'move' && (hit.zone === 'grid' || hit.zone === 'note')) {
        if (!d.moveUnlocked) {
          if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 10) return;
          d.moveUnlocked = true;
        }
        const cell = s.song.patterns[d.pat][d.trk][d.stp];
        if (hit.midi !== d.lastMidi) {
          cell.note = hit.midi;
          d.lastMidi = hit.midi;
          d.dirty = true;
          this.pushCell(d.pat, d.trk, d.stp);
          this.bridge.fireLive({ type: 'seq_preview_note', trk: d.trk, note: hit.midi, vel: (cell.vel || 100) / 127, durMs: 140 });
          this.draw();
        }
      }
    });

    const finishPointer = (e) => {
      if (e?.pointerType === 'touch') {
        this.activeTouches.delete(e.pointerId);
        if (this.pinchState) {
          if (this.activeTouches.size < 2) {
            this.pinchState = null;
            this.suppressSingleTouchUntil = performance.now() + 200;
          }
          return;
        }
      }
      if (!this.dragState) return;
      if (this.dragState.pointerId !== undefined && e?.pointerId !== undefined && e.pointerId !== this.dragState.pointerId) return;
      const d = this.dragState;
      this.dragState = null;
      if (d.mode === 'keys') {
        if (d.isTouch && !d.scrolled && e?.type === 'pointerup') {
          this.bridge.fireLive({ type: 'seq_preview_note', trk: d.trk, note: d.startMidi, vel: 0.9, durMs: 220 });
        }
        return;
      }
      if (d.dirty) {
        s.markDirty(d.mode === 'erase' ? 'Erase Notes' : d.mode === 'resize' ? 'Resize Note Gate' : 'Edit Piano Roll');
        s.emit('pattern');
      }
    };
    this.canvas.addEventListener('pointerup', finishPointer);
    this.canvas.addEventListener('pointercancel', finishPointer);

    // Double-click a Ghost Note to jump immediately to that channel!
    this.canvas.addEventListener('dblclick', (e) => {
      if (!s.song || !s.showGhostNotes) return;
      const hit = this.hitTest(e.clientX, e.clientY);
      if (hit.zone !== 'grid') return;
      const pat = s.song.activePattern;
      for (let t = 0; t < 6; t++) {
        if (t === s.selectedTrack) continue;
        const c = s.song.patterns[pat][t][hit.stp];
        if (c.active && c.note === hit.midi) {
          s.selectTrack(t);
          s.toast(`Switched to ${TRACK_SPECS[t].code} ${TRACK_SPECS[t].name}`);
          return;
        }
      }
    });

    // Bottom Expression Lane (Velocity / FX stems)
    let laneDragging = false;
    const editLane = (e) => {
      if (!s.song) return;
      const rect = this.laneCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const stepCount = s.song.stepCount || 16;
      const stp = Math.max(0, Math.min(stepCount - 1, Math.floor((x / Math.max(1, rect.width)) * stepCount)));
      const pat = s.song.activePattern;
      const trk = s.selectedTrack;
      const cell = s.song.patterns[pat][trk][stp];
      if (!cell.active) return;
      if (s.pianoSubLane === 'vel') {
        const vel = Math.max(1, Math.min(127, Math.round((1 - y / Math.max(1, rect.height)) * 127)));
        if (cell.vel !== vel) {
          cell.vel = vel;
          this.pushCell(pat, trk, stp);
          this.drawLane();
        }
      } else {
        s.selectStep(pat, trk, stp);
      }
    };
    this.laneCanvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      laneDragging = true;
      try { this.laneCanvas.setPointerCapture(e.pointerId); } catch {}
      editLane(e);
    });
    this.laneCanvas.addEventListener('pointermove', (e) => { if (laneDragging) editLane(e); });
    const endLane = () => {
      if (!laneDragging) return;
      laneDragging = false;
      if (s.pianoSubLane === 'vel') {
        s.markDirty('Edit Note Velocity');
        s.emit('pattern');
      }
    };
    this.laneCanvas.addEventListener('pointerup', endLane);
    this.laneCanvas.addEventListener('pointercancel', endLane);

    // Store updates
    this.store.on('selection', () => {
      this.centerOnTrackNotes();
      this.draw();
    });
    this.store.on('pattern', () => this.draw());
    this.store.on('song', () => {
      if (!this.hasInitScroll) { this.centerOnTrackNotes(); this.hasInitScroll = true; }
      this.draw();
    });
    this.store.on('theme', () => this.draw());
    this.store.on('view', () => {
      this.updateLaneButtons();
      this.draw();
    });
  }

  pushCell(pat, trk, stp) {
    const c = this.store.song.patterns[pat][trk][stp];
    this.bridge.send({
      type: 'seq_set_step', pat, trk, stp,
      active: c.active, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent,
    });
  }

  placeNote(pat, trk, stp, midi, audition) {
    const s = this.store;
    const cell = s.song.patterns[pat][trk][stp];
    cell.active = true;
    cell.note = midi;
    cell.vel = cell.vel || 104;
    cell.gate = Math.max(1, s.lastGateSteps || 1);
    if (this.dragState) this.dragState.dirty = true;
    this.pushCell(pat, trk, stp);
    s.selectStep(pat, trk, stp);
    if (audition) {
      this.bridge.fireLive({ type: 'seq_preview_note', trk, note: midi, vel: cell.vel / 127, durMs: 170 });
    }
    this.draw();
  }

  eraseAtStep(pat, trk, stp) {
    const s = this.store;
    const cell = s.song.patterns[pat][trk][stp];
    if (!cell.active) return;
    cell.active = false;
    cell.fxCmd = 0;
    cell.fxVal = 0;
    if (this.dragState) this.dragState.dirty = true;
    this.pushCell(pat, trk, stp);
    this.draw();
  }

  draw() {
    const s = this.store;
    if (!s.song || !this.viewW || !this.viewH) return;
    if (!this.hasInitScroll) { this.centerOnTrackNotes(); this.hasInitScroll = true; }

    const dpr = window.devicePixelRatio || 1;
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cs = getComputedStyle(document.documentElement);
    const colInScale = cs.getPropertyValue('--grid-in-scale').trim();
    const colOutScale = cs.getPropertyValue('--grid-out-scale').trim();
    const colRoot = cs.getPropertyValue('--grid-root-row').trim();
    const colBeat = cs.getPropertyValue('--grid-beat-line').trim();
    const colBar = cs.getPropertyValue('--grid-bar-line').trim();
    const colSub = cs.getPropertyValue('--grid-sub-line').trim();
    const colSurface2 = cs.getPropertyValue('--surface-2').trim();
    const colBorder = cs.getPropertyValue('--border-default').trim();
    const colInk = cs.getPropertyValue('--ink-primary').trim();
    const colInk2 = cs.getPropertyValue('--ink-secondary').trim();
    const colInkMuted = cs.getPropertyValue('--ink-muted').trim();
    const colInverse = cs.getPropertyValue('--ink-inverse').trim();
    const colNote = cs.getPropertyValue('--note-fill').trim();
    const colGhost = cs.getPropertyValue('--note-fill-muted').trim();
    const colAmber = cs.getPropertyValue('--signal-amber').trim();
    const colCyan = cs.getPropertyValue('--signal-cyan').trim();

    const { w, h, stepW, stepCount } = this.getGeometry();
    const rows = this.getRows();
    const pat = s.song.activePattern;
    const trk = s.selectedTrack;

    ctx.fillStyle = colOutScale;
    ctx.fillRect(0, 0, w, h);

    // 1. Horizontal Pitch Rows & Left Piano Key Gutter
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, w, h - RULER_H);
    ctx.clip();

    const startRow = Math.max(0, Math.floor(this.scrollY / this.rowH));
    const endRow = Math.min(rows.length - 1, Math.ceil((this.scrollY + (h - RULER_H)) / this.rowH));

    for (let r = startRow; r <= endRow; r++) {
      const midi = rows[r];
      const y = RULER_H + r * this.rowH - this.scrollY;
      const inSc = isNoteInScale(midi, s.scaleName);
      const isRt = isRootNote(midi, s.scaleName);
      const blk = isBlackKey(midi);

      // Grid row fill
      ctx.fillStyle = isRt ? colRoot : inSc ? colInScale : colOutScale;
      ctx.fillRect(KEY_W, y, w - KEY_W, this.rowH);

      // Row divider
      ctx.strokeStyle = colSub;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(KEY_W, y + this.rowH - 0.5);
      ctx.lineTo(w, y + this.rowH - 0.5);
      ctx.stroke();

      // Tactile 3D Beveled Hardware Piano Key Gutter (Theme-Aware)
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const kGrad = ctx.createLinearGradient(0, y, KEY_W - 1, y);
      if (blk) {
        kGrad.addColorStop(0, isLight ? '#232022' : '#07070a');
        kGrad.addColorStop(0.75, isLight ? '#343033' : '#131318');
        kGrad.addColorStop(1, isLight ? '#464145' : '#1e1e26');
      } else {
        kGrad.addColorStop(0, isLight ? '#dedbd5' : '#1e1e25');
        kGrad.addColorStop(0.84, isLight ? '#f4f1ec' : '#2a2a33');
        kGrad.addColorStop(1, isLight ? '#ffffff' : '#3b3b47');
      }
      ctx.fillStyle = kGrad;
      ctx.fillRect(0, y, KEY_W - 1, this.rowH);
      // Key top specular bevel & bottom key-seam shadow
      ctx.fillStyle = blk ? 'rgba(255,255,255,0.06)' : (isLight ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.11)');
      ctx.fillRect(0, y, KEY_W - 2, 1);
      ctx.fillStyle = isLight ? 'rgba(0,0,0,0.22)' : 'rgba(0,0,0,0.75)';
      ctx.fillRect(0, y + this.rowH - 1, KEY_W - 1, 1);

      if (isRt) {
        ctx.fillStyle = colCyan;
        ctx.fillRect(1, y + 2, 3, this.rowH - 4);
      }

      if (midi % 12 === 0 || isRt || this.rowH >= 16) {
        ctx.fillStyle = isRt ? colCyan : (blk ? '#b8b3af' : (midi % 12 === 0 ? colInk : colInk2));
        ctx.font = `600 10px ${cs.getPropertyValue('--font-mono')}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(midiToName(midi), KEY_W - 7, y + this.rowH / 2 + 0.5);
      }
    }

    // 2. Vertical Step & Beat Lines
    for (let i = 0; i <= stepCount; i++) {
      const x = Math.round(KEY_W + i * stepW) + 0.5;
      ctx.strokeStyle = i % 16 === 0 ? colBar : i % 4 === 0 ? colBeat : colSub;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // 3. Ghost Notes (Other 5 GBA Channels)
    if (s.showGhostNotes) {
      ctx.fillStyle = colGhost;
      for (let t = 0; t < 6; t++) {
        if (t === trk || s.song.tracks[t].mute) continue;
        const trow = s.song.patterns[pat][t];
        for (let i = 0; i < stepCount; i++) {
          const c = trow[i];
          if (!c.active) continue;
          const rIdx = rows.indexOf(c.note);
          if (rIdx === -1) continue;
          const y = RULER_H + rIdx * this.rowH - this.scrollY;
          const x = KEY_W + i * stepW + 1;
          const nw = Math.max(4, Math.min(stepCount - i, c.gate || 1) * stepW - 2);
          ctx.fillRect(x, y + 3, nw, Math.max(4, this.rowH - 6));
        }
      }
    }

    // 4. Active Track Notes (Bloodborne Arterial Crimson + Crisp Signal Highlights)
    const activeRow = s.song.patterns[pat][trk];
    const selStep = s.selectedStep && s.selectedStep.pat === pat && s.selectedStep.trk === trk ? s.selectedStep.stp : -1;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bloodDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';
    const bloodMid = cs.getPropertyValue('--blood-mid').trim() || '#a80d1e';
    const bloodBright = cs.getPropertyValue('--blood-bright').trim() || '#d4152b';
    const bloodCrest = cs.getPropertyValue('--blood-crest').trim() || '#ff4256';
    const solidInk = cs.getPropertyValue('--ink-on-accent').trim() || '#fff4f5';
    const noteBarCol = cs.getPropertyValue('--note-accent-bar').trim() || bloodCrest;

    for (let i = 0; i < stepCount; i++) {
      const c = activeRow[i];
      if (!c.active) continue;
      const rIdx = rows.indexOf(c.note);
      if (rIdx === -1) continue;
      const y = RULER_H + rIdx * this.rowH - this.scrollY;
      const x = KEY_W + i * stepW + 1;
      const span = Math.min(stepCount - i, Math.max(1, c.gate || 1));
      const nw = Math.max(6, span * stepW - 2);
      const nh = Math.max(6, this.rowH - 2);

      // Rich arterial crimson note body with subtle vertical depth gradient
      const nGrad = ctx.createLinearGradient(0, y + 1, 0, y + 1 + nh);
      if (c.accent) {
        nGrad.addColorStop(0, bloodBright);
        nGrad.addColorStop(1, bloodMid);
      } else {
        nGrad.addColorStop(0, bloodMid);
        nGrad.addColorStop(1, bloodDark);
      }
      ctx.fillStyle = nGrad;
      ctx.fillRect(x, y + 1, nw, nh);

      // Precision top signal accent bar
      ctx.fillStyle = c.accent ? colAmber : noteBarCol;
      ctx.fillRect(x, y + 1, nw, 2);

      if (c.fxCmd > 0) {
        ctx.fillStyle = solidInk;
        ctx.fillRect(x + nw - 5, y + 4, 3.5, 3.5);
      }

      if (i === selStep) {
        ctx.strokeStyle = isLight ? colInk : bloodCrest;
        ctx.lineWidth = 1.6;
        ctx.strokeRect(x + 0.5, y + 1.5, nw - 1, nh - 1);
      }

      if (nw >= 26) {
        ctx.fillStyle = solidInk;
        ctx.font = `700 9.5px ${cs.getPropertyValue('--font-mono')}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(midiToName(c.note), x + 5, y + 1 + nh / 2);
      }
    }

    // 5. Live 60fps Playhead Laser (Signal Amber)
    const telem = s.telemetry.telem;
    const isPlaying = telem[4] > 0.5;
    const playPat = Math.round(telem[16] ?? s.song.activePattern);
    if (isPlaying && (!s.songMode || playPat === pat)) {
      const curStp = telem[2] || 0;
      const prog = telem[17] || 0;
      const px = KEY_W + (curStp + prog) * stepW;
      ctx.fillStyle = colAmber;
      ctx.fillRect(px - 0.75, RULER_H, 1.5, h - RULER_H);
    }

    ctx.restore();

    // 6. Top Step Ruler + Arterial Crimson Loop Brace
    ctx.fillStyle = colSurface2;
    ctx.fillRect(0, 0, w, RULER_H);
    if (s.loopEnabled) {
      const loopGrad = ctx.createLinearGradient(KEY_W, 0, w, 0);
      loopGrad.addColorStop(0, bloodDark);
      loopGrad.addColorStop(0.35, bloodBright);
      loopGrad.addColorStop(0.7, bloodCrest);
      loopGrad.addColorStop(1, bloodMid);
      ctx.fillStyle = loopGrad;
      ctx.fillRect(KEY_W, 0, w - KEY_W, 2.5);
    }
    ctx.strokeStyle = colBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(w, RULER_H - 0.5);
    ctx.moveTo(KEY_W - 0.5, 0);
    ctx.lineTo(KEY_W - 0.5, h);
    ctx.stroke();

    ctx.font = `600 10px ${cs.getPropertyValue('--font-mono')}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const curStepInt = Math.round(telem[2] || 0);
    for (let i = 0; i < stepCount; i++) {
      const cx = KEY_W + (i + 0.5) * stepW;
      ctx.fillStyle = (isPlaying && curStepInt === i && (!s.songMode || playPat === pat))
        ? colAmber
        : (i % 4 === 0 ? colInk : colInkMuted);
      ctx.fillText(String(i + 1).padStart(2, '0'), cx, RULER_H / 2);
    }

    // Left ruler label
    ctx.fillStyle = colInk2;
    ctx.textAlign = 'left';
    ctx.fillText(TRACK_SPECS[trk].code, 8, RULER_H / 2);

    this.drawLane();
  }

  drawLane() {
    const s = this.store;
    if (s.pianoSubLane === 'none' || !s.song || !this.laneW || !this.laneH) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = this.laneCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--surface-0').trim();
    const muted = cs.getPropertyValue('--ink-muted').trim();
    const bloodBright = cs.getPropertyValue('--blood-bright').trim() || '#d4152b';
    const bloodCrest = cs.getPropertyValue('--blood-crest').trim() || '#ff4256';
    const bloodDeep = cs.getPropertyValue('--blood-deep').trim() || '#43040b';
    const amber = cs.getPropertyValue('--signal-amber').trim() || '#f59e0b';
    const sub = cs.getPropertyValue('--grid-sub-line').trim();

    const w = this.laneW;
    const h = this.laneH;
    const stepCount = s.song.stepCount || 16;
    const stepW = w / stepCount;
    const row = s.song.patterns[s.song.activePattern][s.selectedTrack];

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < stepCount; i++) {
      const x = i * stepW;
      ctx.strokeStyle = sub;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
      ctx.stroke();

      const c = row[i];
      if (!c.active) continue;
      if (s.pianoSubLane === 'vel') {
        const bh = Math.max(4, ((c.vel || 100) / 127) * (h - 10));
        const g = ctx.createLinearGradient(0, h - bh, 0, h);
        g.addColorStop(0, c.accent ? amber : bloodCrest);
        g.addColorStop(0.55, c.accent ? amber : bloodBright);
        g.addColorStop(1, bloodDeep);
        ctx.fillStyle = g;
        ctx.fillRect(x + stepW * 0.25, h - bh, Math.max(4, stepW * 0.5), bh);
      } else {
        ctx.fillStyle = c.fxCmd > 0 ? bloodBright : muted;
        ctx.font = `600 10px ${cs.getPropertyValue('--font-mono')}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.fxCmd > 0 ? formatFx(c.fxCmd, c.fxVal) : '·', x + stepW / 2, h / 2);
      }
    }
  }

  tickPlayhead() {
    if (this.store.activeView !== 'compose' || this.store.noteLens !== 'piano') return;
    const isPlaying = (this.store.telemetry.telem[4] || 0) > 0.5;
    if (isPlaying || this._wasPlaying || this.dirty) {
      this._wasPlaying = isPlaying;
      this.dirty = false;
      this.draw();
    }
  }
}
