// Unified 3-Tier Resizable Compose DAW Workspace:
// - Tier A: 6-Track GBA Arrangement Timeline (Mute/Solo/VU, Drag-Drop Samples onto CH5/CH6, Draggable Loop Brace, 1-Click Pattern Assign)
// - Tier B: Spacious Note Editor (Piano Roll | Step Grid | Hex Tracker + Tick Tables)
// - Tier C: Docked Track Device Strip (Detail View)

import { getTrackSourceLabel, PAT_NAMES, SCALES, TRACK_SPECS } from '../core/specs.js';
import { attachInfoHover, createSegmented, createSelect, el, trackGlyphSvg } from '../ui/controls.js';
import { DeviceStrip } from './device-strip.js';
import { PianoRollView } from './piano-roll.js';
import { StepGridView } from './step-grid.js';
import { TrackerView } from './tracker.js';

export class ComposeView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.arrangerHeight = window.innerWidth <= 700 ? 134 : (window.innerHeight <= 760 ? 150 : 202);
    this.miniVuEls = [];
    this.patPillEls = [];
    this.barRulerEls = [];
    this.lastFollowPat = -1;

    window.addEventListener('resize', () => {
      if (window.innerWidth <= 700 && this.arrangerHeight > 142) {
        this.arrangerHeight = 134;
        if (this.arrangerPane) this.arrangerPane.style.height = `${this.arrangerHeight}px`;
      } else if (window.innerHeight <= 760 && this.arrangerHeight > 158) {
        this.arrangerHeight = 150;
        if (this.arrangerPane) this.arrangerPane.style.height = `${this.arrangerHeight}px`;
      }
    });

    this.renderShell();
    this.bindStore();
  }

  renderShell() {
    this.mount.innerHTML = '';

    // Tier A: Arrangement Timeline Pane
    this.arrangerPane = el('div', { class: 'arranger-pane', style: { height: `${this.arrangerHeight}px` } });

    // Resizable Splitter
    const splitter = el('div', { class: 'h-splitter', title: 'Drag to resize Arrangement vs Note Editor' });
    let splitDrag = false;
    let startY = 0;
    let startH = this.arrangerHeight;
    splitter.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      splitDrag = true;
      startY = e.clientY;
      startH = this.arrangerPane.getBoundingClientRect().height;
      try { splitter.setPointerCapture(e.pointerId); } catch {}
    });
    splitter.addEventListener('pointermove', (e) => {
      if (!splitDrag) return;
      const minH = window.innerWidth <= 700 ? 112 : 146;
      const maxH = window.innerWidth <= 700 ? 240 : 320;
      this.arrangerHeight = Math.max(minH, Math.min(maxH, startH + (e.clientY - startY)));
      this.arrangerPane.style.height = `${this.arrangerHeight}px`;
    });
    const endSplit = () => { splitDrag = false; };
    splitter.addEventListener('pointerup', endSplit);
    splitter.addEventListener('pointercancel', endSplit);

    // Tier B: Note Editor Pane
    this.editorToolbar = el('div', { class: 'pane-bar' });
    this.editorStage = el('div', { class: 'editor-stage' });
    this.pianoMount = el('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } });
    this.stepMount = el('div', { style: { flex: 1, minHeight: 0, display: 'none', flexDirection: 'column' } });
    this.trackerMount = el('div', { style: { flex: 1, minHeight: 0, display: 'none', flexDirection: 'column' } });
    this.editorStage.append(this.pianoMount, this.stepMount, this.trackerMount);
    this.editorPane = el('div', { class: 'editor-pane' }, this.editorToolbar, this.editorStage);

    // Tier C: Docked Bottom Track Device Strip
    this.deviceMount = el('div', { class: 'device-strip' });

    this.mount.appendChild(
      el('div', { class: 'compose-layout' }, this.arrangerPane, splitter, this.editorPane, this.deviceMount)
    );

    this.pianoRoll = new PianoRollView(this.pianoMount, this.store, this.bridge);
    this.stepGrid = new StepGridView(this.stepMount, this.store, this.bridge);
    this.tracker = new TrackerView(this.trackerMount, this.store, this.bridge);
    this.deviceStrip = new DeviceStrip(this.deviceMount, this.store, this.bridge);
  }

  bindStore() {
    const refreshAll = () => {
      if (!this.store.song) return;
      this.renderArranger();
      this.renderEditorBar();
      this.syncLensVisibility();
      this.deviceStrip.render();
    };
    this.store.on('song', refreshAll);
    this.store.on('pattern', () => {
      this.renderArranger();
      this.renderEditorBar();
    });
    this.store.on('selection', () => {
      this.renderArranger();
      this.renderEditorBar();
    });
    this.store.on('view', () => {
      this.syncLensVisibility();
      this.renderEditorBar();
      if (this.store.activeView === 'compose') {
        this.pianoRoll.resize();
        this.deviceStrip.render();
      }
    });
    this.store.on('samples', () => this.renderArranger());
    this.store.on('all', refreshAll);
  }

  syncLensVisibility() {
    const lens = this.store.noteLens;
    this.pianoMount.style.display = lens === 'piano' ? 'flex' : 'none';
    this.stepMount.style.display = lens === 'step' ? 'flex' : 'none';
    this.trackerMount.style.display = lens === 'tracker' ? 'flex' : 'none';
    if (lens === 'piano') requestAnimationFrame(() => this.pianoRoll.resize());
    else if (lens === 'step') this.stepGrid.render();
    else if (lens === 'tracker') this.tracker.render();
  }

  isPatternPopulated(patIdx) {
    const grid = this.store.song?.patterns[patIdx];
    if (!grid) return false;
    for (let t = 0; t < 6; t++) {
      for (let s = 0; s < 32; s++) if (grid[t][s].active) return true;
    }
    return false;
  }

  renderArranger() {
    const s = this.store;
    if (!s.song) return;
    this.arrangerPane.innerHTML = '';
    this.miniVuEls = [];
    this.barRulerEls = [];

    const songLen = s.song.songLen || 4;
    const loopStart = s.song.loopStartBar ?? 0;
    const loopEnd = Math.min(songLen, s.song.loopEndBar ?? songLen);

    // Arranger top control bar
    const topBar = el(
      'div',
      { class: 'pane-bar' },
      el(
        'div',
        { class: 'pane-bar-group' },
        el('span', { style: { fontWeight: 600, fontSize: '11.5px' } }, 'Arrangement'),
        el('span', { class: 'mono', style: { fontSize: '10.5px', color: 'var(--ink-secondary)' } }, `${songLen} bars · Loop ${loopStart + 1}–${loopEnd}`),
        el('button', {
          type: 'button',
          class: `btn btn-sm${s.followPlayhead ? ' sig-cyan-on' : ' btn-ghost'}`,
          title: 'Auto-follow playing pattern during Song playback',
          onClick: () => { s.followPlayhead = !s.followPlayhead; this.renderArranger(); },
        }, 'Follow')
      ),
      el(
        'div',
        { class: 'pane-bar-group' },
        el('button', {
          type: 'button', class: 'btn btn-sm',
          title: 'Remove last bar from song arrangement',
          disabled: songLen <= 1,
          onClick: () => {
            s.song.songLen = Math.max(1, songLen - 1);
            s.song.loopEndBar = Math.min(s.song.loopEndBar, s.song.songLen);
            if (s.song.loopStartBar >= s.song.loopEndBar) s.song.loopStartBar = 0;
            this.bridge.send({ type: 'seq_set_song_slot', bar: 0, pat: s.song.songOrder[0], songLen: s.song.songLen });
            s.syncTransportToEngine(false);
            s.markDirty('Remove Bar');
            this.renderArranger();
          },
        }, '− Bar'),
        el('button', {
          type: 'button', class: 'btn btn-sm',
          title: 'Append new bar to song arrangement',
          disabled: songLen >= 32,
          onClick: () => {
            const nextLen = Math.min(32, songLen + 1);
            s.song.songLen = nextLen;
            s.song.songOrder[nextLen - 1] = s.song.activePattern;
            if (loopEnd === songLen) s.song.loopEndBar = nextLen;
            this.bridge.send({ type: 'seq_set_song_slot', bar: nextLen - 1, pat: s.song.activePattern, songLen: nextLen });
            s.syncTransportToEngine(false);
            s.markDirty('Add Bar');
            this.renderArranger();
          },
        }, '+ Bar')
      )
    );

    // Left 6-Channel Track Headers Column
    const headersCol = el('div', { class: 'arr-headers-col' },
      el('div', { class: 'arr-ruler-corner' }, el('span', {}, 'TRACKS'), el('span', {}, 'M · S · VU'))
    );

    for (let t = 0; t < 6; t++) {
      const spec = TRACK_SPECS[t];
      const tr = s.song.tracks[t];
      const vuFill = el('div', { class: 'trk-mini-vu-fill' });
      this.miniVuEls.push(vuFill);

      const hdr = el(
        'div',
        {
          class: `arr-track-hdr${s.selectedTrack === t ? ' selected' : ''}${tr.mute ? ' muted' : ''}`,
          onClick: () => s.selectTrack(t),
          onDragover: (e) => {
            if (t === 4 || t === 5) {
              e.preventDefault();
              hdr.style.outline = '1px dashed var(--signal-cyan)';
            }
          },
          onDragleave: () => { hdr.style.outline = ''; },
          onDrop: (e) => {
            hdr.style.outline = '';
            if (t !== 4 && t !== 5) return;
            const raw = e.dataTransfer.getData('application/x-studio-sample');
            if (raw === '') return;
            e.preventDefault();
            const smpIdx = Number(raw);
            tr.p0 = 6 + smpIdx;
            this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 5, value: 6 + smpIdx });
            s.markDirty(`Drop SMP-0${smpIdx + 1} → ${spec.code}`);
            s.selectTrack(t);
            s.toast(`Loaded SMP-0${smpIdx + 1} onto ${spec.code}`, 'success');
          },
        },
        trackGlyphSvg(spec.glyph),
        el(
          'div',
          { class: 'trk-name-col' },
          el('span', { class: 'trk-code' }, spec.code),
          el('span', { class: `trk-src${tr.rackLink ? ' rack-linked' : ''}` }, getTrackSourceLabel(tr, t, s.samples))
        ),
        el(
          'div',
          { class: 'trk-ms-btns' },
          el('button', {
            type: 'button',
            class: `ms-btn${tr.mute ? ' m-on' : ''}`,
            title: `Mute ${spec.code}`,
            onClick: (e) => {
              e.stopPropagation();
              tr.mute = !tr.mute;
              this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 2, value: tr.mute ? 1 : 0 });
              s.markDirty(`${tr.mute ? 'Mute' : 'Unmute'} ${spec.code}`);
              s.emit('song');
            },
          }, 'M'),
          el('button', {
            type: 'button',
            class: `ms-btn${tr.solo ? ' s-on' : ''}`,
            title: `Solo ${spec.code}`,
            onClick: (e) => {
              e.stopPropagation();
              tr.solo = !tr.solo;
              this.bridge.send({ type: 'seq_set_track_param', trk: t, param: 3, value: tr.solo ? 1 : 0 });
              s.markDirty(`${tr.solo ? 'Solo' : 'Unsolo'} ${spec.code}`);
              s.emit('song');
            },
          }, 'S')
        ),
        el('div', { class: 'trk-mini-vu' }, vuFill)
      );
      attachInfoHover(hdr, s, `${spec.code} ${spec.name} — ${spec.desc}${t >= 4 ? ' (Drop sample from browser to assign!)' : ''}`);
      headersCol.appendChild(hdr);
    }

    // Right Bar Timeline (Ruler + 6 Channel Clip Lanes + Playhead)
    const ruler = el('div', { class: 'arr-ruler' });
    for (let b = 0; b < songLen; b++) {
      const patIdx = s.song.songOrder[b] || 0;
      const inLoop = b >= loopStart && b < loopEnd;
      const barEl = el(
        'div',
        {
          class: `arr-ruler-bar${inLoop ? ' in-loop' : ''}`,
          title: 'Click to seek bar · Shift+Click to set Loop Start · Alt+Click to set Loop End · Right-click to assign Pattern A–H',
          onClick: (e) => {
            if (e.shiftKey) {
              s.song.loopStartBar = Math.min(b, Math.max(0, loopEnd - 1));
              s.syncTransportToEngine(false);
              this.renderArranger();
              return;
            }
            if (e.altKey) {
              s.song.loopEndBar = Math.max(loopStart + 1, b + 1);
              s.syncTransportToEngine(false);
              this.renderArranger();
              return;
            }
            s.song.activePattern = patIdx;
            s.seekTo(b, 0);
            s.syncTransportToEngine(false);
            s.emit('pattern');
          },
          onContextmenu: (e) => {
            e.preventDefault();
            this.openPatternPicker(e.clientX, e.clientY, b);
          },
        },
        el('span', {}, `${b + 1}`),
        el('span', { style: { fontWeight: 700, color: 'var(--ink-primary)' } }, PAT_NAMES[patIdx])
      );
      this.barRulerEls.push(barEl);
      ruler.appendChild(barEl);
    }

    const lanes = el('div', { class: 'arr-lanes' });
    this.arrPlayhead = el('div', { class: 'arr-playhead' });
    lanes.appendChild(this.arrPlayhead);

    for (let t = 0; t < 6; t++) {
      const tr = s.song.tracks[t];
      const laneRow = el('div', { class: `arr-lane-row${s.selectedTrack === t ? ' selected' : ''}${tr.mute ? ' muted' : ''}` });

      for (let b = 0; b < songLen; b++) {
        const patIdx = s.song.songOrder[b] || 0;
        const rowSteps = s.song.patterns[patIdx][t];
        let count = 0;
        const dots = [];
        for (let i = 0; i < Math.min(16, s.song.stepCount); i++) {
          if (rowSteps[i].active) {
            count++;
            if (dots.length < 10) dots.push(el('span', { class: 'arr-clip-dot' }));
          }
        }
        const clip = el(
          'div',
          {
            class: `arr-clip${count > 0 ? ' has-notes' : ''}${patIdx === s.song.activePattern ? ' active-pat' : ''}`,
            title: `Bar ${b + 1} · Pattern ${PAT_NAMES[patIdx]} (${count} notes) — Click to edit · Right-click to pick Pattern A–H`,
            onClick: () => {
              s.song.activePattern = patIdx;
              s.selectTrack(t);
              s.syncTransportToEngine(false);
              s.emit('pattern');
            },
            onContextmenu: (e) => {
              e.preventDefault();
              this.openPatternPicker(e.clientX, e.clientY, b);
            },
          },
          el('div', { class: 'arr-clip-inner' }, el('span', {}, PAT_NAMES[patIdx]), el('div', { class: 'arr-clip-dots' }, dots))
        );
        laneRow.appendChild(clip);
      }
      lanes.appendChild(laneRow);
    }

    const timelineScroll = el('div', { class: 'arr-timeline-scroll' }, ruler, lanes);
    this.arrangerPane.append(topBar, el('div', { class: 'arranger-grid' }, headersCol, timelineScroll));
  }

  openPatternPicker(x, y, barIdx) {
    document.querySelectorAll('.pat-pick-pop').forEach((n) => n.remove());
    const s = this.store;
    const pop = el(
      'div',
      {
        class: 'menu-popover pat-pick-pop',
        style: { position: 'fixed', left: `${Math.min(window.innerWidth - 180, x)}px`, top: `${Math.min(window.innerHeight - 260, y)}px`, minWidth: '150px' },
      },
      el('div', { class: 'menu-section-label' }, `Assign Bar ${barIdx + 1}`),
      PAT_NAMES.map((nm, pIdx) =>
        el('button', {
          type: 'button',
          class: 'menu-item',
          onClick: () => {
            s.song.songOrder[barIdx] = pIdx;
            this.bridge.send({ type: 'seq_set_song_slot', bar: barIdx, pat: pIdx, songLen: s.song.songLen });
            s.markDirty(`Bar ${barIdx + 1} → Pattern ${nm}`);
            pop.remove();
            this.renderArranger();
          },
        }, el('span', {}, `Pattern ${nm}`), el('kbd', {}, this.isPatternPopulated(pIdx) ? '●' : 'empty'))
      )
    );
    document.body.appendChild(pop);
    const close = () => { pop.remove(); window.removeEventListener('click', close); };
    setTimeout(() => window.addEventListener('click', close), 0);
  }

  renderEditorBar() {
    const s = this.store;
    if (!s.song) return;
    this.editorToolbar.innerHTML = '';
    this.patPillEls = [];

    // Left: Lens Switcher + Pattern Pills A-H + Step Count
    const lensSeg = createSegmented({
      labels: ['Piano Roll', 'Step Grid', 'Tracker'],
      value: ['piano', 'step', 'tracker'].indexOf(s.noteLens),
      store: s,
      info: 'Switch Note Editor Lens (Tab): Piano Roll, Step Grid, or Hex Tracker + Tick Tables',
      onChange: (i) => s.setNoteLens(['piano', 'step', 'tracker'][i]),
    });

    const patPills = el(
      'div',
      { class: 'pat-pills', title: 'Select Pattern A–H' },
      PAT_NAMES.map((nm, idx) => {
        const b = el('button', {
          type: 'button',
          class: `pat-pill${s.song.activePattern === idx ? ' active' : ''}${this.isPatternPopulated(idx) ? ' populated' : ''}`,
          onClick: () => {
            s.song.activePattern = idx;
            s.selectedStep = null;
            s.syncTransportToEngine(false);
            s.emit('pattern');
          },
        }, nm);
        this.patPillEls.push(b);
        return b;
      })
    );

    const stepsSeg = createSegmented({
      labels: ['16', '32'],
      value: s.song.stepCount === 32 ? 1 : 0,
      store: s,
      info: 'Steps per bar (16th notes)',
      onChange: (i) => {
        s.song.stepCount = i === 1 ? 32 : 16;
        s.syncTransportToEngine(false);
        s.markDirty(`Set Pattern Steps: ${s.song.stepCount}`);
        s.emit('pattern');
      },
    });

    const left = el('div', { class: 'pane-bar-group' }, lensSeg.el, patPills, stepsSeg.el);

    // Right: Scale, Fold, Ghost, Lane toggle, Copy/Clear
    const right = el('div', { class: 'pane-bar-group' });

    if (s.noteLens === 'piano') {
      right.append(
        el('button', {
          type: 'button',
          class: `btn btn-sm${s.pianoEraseMode ? ' sig-red-on' : ' btn-ghost'}`,
          title: 'Toggle Erase Mode — tap or drag on Piano Roll to erase notes',
          onClick: () => {
            s.pianoEraseMode = !s.pianoEraseMode;
            this.pianoRoll.draw();
            this.renderEditorBar();
          },
        }, 'Erase'),
        createSelect({
          options: Object.keys(SCALES).map((k) => ({ value: k, label: k })),
          value: s.scaleName,
          store: s,
          info: 'Scale Highlighting & Fold Key (sorted monotonic pitches)',
          onChange: (val) => { s.scaleName = val; this.pianoRoll.draw(); },
        }).el,
        el('button', {
          type: 'button',
          class: `btn btn-sm${s.foldScale ? ' is-on' : ' btn-ghost'}`,
          title: 'Fold Piano Roll rows strictly to scale & used notes',
          onClick: () => { s.foldScale = !s.foldScale; this.pianoRoll.centerOnTrackNotes(); this.pianoRoll.draw(); this.renderEditorBar(); },
        }, 'Fold'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${s.showGhostNotes ? ' is-on' : ' btn-ghost'}`,
          title: 'Show Ghost Notes of other 5 GBA channels (double-click a ghost note to jump)',
          onClick: () => { s.showGhostNotes = !s.showGhostNotes; this.pianoRoll.draw(); this.renderEditorBar(); },
        }, 'Ghost'),
        el('button', {
          type: 'button',
          class: `btn btn-sm${s.pianoSubLane !== 'none' ? ' is-on' : ' btn-ghost'}`,
          title: 'Toggle Bottom Velocity / FX Expression Lane',
          onClick: () => {
            s.pianoSubLane = s.pianoSubLane === 'none' ? 'vel' : 'none';
            this.pianoRoll.updateLaneButtons();
            this.renderEditorBar();
          },
        }, 'Lanes')
      );
    }

    right.append(
      el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost',
        title: 'Copy active pattern to next pattern slot',
        onClick: async () => {
          const src = s.song.activePattern;
          const dst = (src + 1) % 8;
          const snap = await this.bridge.request({ type: 'seq_copy_pattern', src, dst });
          if (snap) {
            const { unpackSongSnapshot } = await import('../core/specs.js');
            const prevLoop = { ls: s.song.loopStartBar, le: s.song.loopEndBar };
            s.song = unpackSongSnapshot(snap);
            s.song.activePattern = dst;
            s.song.loopStartBar = prevLoop.ls;
            s.song.loopEndBar = prevLoop.le;
            s.syncTransportToEngine(false);
            s.markDirty(`Copy Pattern ${PAT_NAMES[src]} → ${PAT_NAMES[dst]}`);
            s.emit('song');
            s.toast(`Copied Pattern ${PAT_NAMES[src]} → ${PAT_NAMES[dst]}`, 'success');
          }
        },
      }, 'Copy →'),
      el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost',
        title: 'Clear all notes in active pattern (Undoable)',
        onClick: async () => {
          const p = s.song.activePattern;
          const snap = await this.bridge.request({ type: 'seq_clear_pattern', pat: p });
          if (snap) {
            const { unpackSongSnapshot } = await import('../core/specs.js');
            s.song = unpackSongSnapshot(snap);
            s.song.activePattern = p;
            s.markDirty(`Clear Pattern ${PAT_NAMES[p]}`);
            s.emit('song');
          }
        },
      }, 'Clear')
    );

    this.editorToolbar.append(left, right);
  }

  tickTelemetry() {
    const s = this.store;
    if (s.activeView !== 'compose' || !s.song) return;
    const { telem, levels } = s.telemetry;
    const playing = telem[4] > 0.5;
    const step = telem[2] || 0;
    const bar = Math.round(telem[3] || 0);
    const playPat = Math.round(telem[16] ?? s.song.activePattern);
    const stepProg = telem[17] || 0;

    // 1. Update 6 post-fader Track Mini VU bars
    for (let t = 0; t < 6; t++) {
      const v = Math.max(levels[24 + t] || 0, levels[30 + t] || 0);
      const elVu = this.miniVuEls[t];
      if (elVu) {
        const pct = Math.min(100, Math.round(Math.pow(Math.min(1.2, v), 0.72) * 100));
        elVu.style.height = `${pct}%`;
        elVu.classList.toggle('hot', v > 0.68);
      }
    }

    // 2. Highlight live playing bar & playhead sweep in Arrangement
    this.barRulerEls.forEach((bEl, idx) => bEl.classList.toggle('playing-bar', playing && s.songMode && idx === bar));
    this.patPillEls.forEach((pEl, idx) => pEl.classList.toggle('playing-now', playing && idx === playPat));

    if (this.arrPlayhead) {
      if (playing && s.songMode) {
        const barFrac = (step + stepProg) / Math.max(1, s.song.stepCount || 16);
        this.arrPlayhead.style.display = 'block';
        this.arrPlayhead.style.left = `${(bar + barFrac) * 68}px`;
      } else {
        this.arrPlayhead.style.display = 'none';
      }
    }

    // Follow-playhead pattern auto-switch in Song mode
    if (playing && s.songMode && s.followPlayhead && playPat !== this.lastFollowPat) {
      this.lastFollowPat = playPat;
      if (s.song.activePattern !== playPat) {
        s.song.activePattern = playPat;
        this.renderEditorBar();
        if (s.noteLens === 'step') this.stepGrid.render();
        else if (s.noteLens === 'tracker') this.tracker.render();
      }
    }

    // 3. Tick active Note Editor Lens
    this.pianoRoll.tickPlayhead();
    this.stepGrid.tickPlayhead();
    this.tracker.tickPlayhead();
  }
}
