// True Keyboard-Navigable Hex Tracker + Visual LSDJ 16-Step Tick Tables (T0–T3).
// Supports: Arrow keys, Tab/Shift+Tab, QWERTY note entry + editStep advance,
// Delete/Backspace, and FULL 2-digit Hex FX Command + Value entry (P/V/C/R/K/O/T + 00..FF)!

import { QWERTY_KEY_MAP } from '../core/input.js';
import { formatFx, FX_SPEC, hex2, midiToTrackerName, TABLE_NAMES, TRACK_SPECS, WAVE_PRESET_LABELS } from '../core/specs.js';
import { attachInfoHover, createSegmented, el } from '../ui/controls.js';

const FX_KEY_TO_ID = { p: 1, v: 2, c: 3, r: 4, k: 5, o: 6, t: 7 };

export class TrackerView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.cursor = { stp: 0, trk: 0, col: 0 }; // col: 0=Note, 1=FX Cmd, 2=FX Hi, 3=FX Lo
    this.rowEls = [];
    this.lastPlayingRow = -1;
    this.bindStore();
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView === 'compose' && this.store.noteLens === 'tracker') this.render();
    };
    this.store.on('song', refresh);
    this.store.on('pattern', refresh);
    this.store.on('view', refresh);
    this.store.on('all', refresh);
  }

  pushCell(pat, trk, stp, label) {
    const c = this.store.song.patterns[pat][trk][stp];
    this.bridge.send({
      type: 'seq_set_step', pat, trk, stp,
      active: c.active, note: c.note, vel: c.vel, gateSteps: c.gate, accent: c.accent,
    });
    this.bridge.send({ type: 'seq_set_step_fx', pat, trk, stp, fxCmd: c.fxCmd, fxVal: c.fxVal });
    this.store.markDirty(label, { coalesceKey: `trk_${pat}_${trk}_${stp}` });
    this.render();
  }

  handleKeyDown(e) {
    const s = this.store;
    if (!s.song || e.ctrlKey || e.metaKey || e.altKey) return;
    const stepCount = s.song.stepCount || 16;
    const pat = s.song.activePattern;
    const { stp, trk, col } = this.cursor;
    const cell = s.song.patterns[pat][trk][stp];

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.cursor.stp = (stp + 1) % stepCount;
      s.selectStep(pat, trk, this.cursor.stp);
      this.render();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.cursor.stp = (stp - 1 + stepCount) % stepCount;
      s.selectStep(pat, trk, this.cursor.stp);
      this.render();
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (col < 3) this.cursor.col++;
      else { this.cursor.col = 0; this.cursor.trk = (trk + 1) % 6; }
      s.selectStep(pat, this.cursor.trk, stp);
      this.render();
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (col > 0) this.cursor.col--;
      else { this.cursor.col = 3; this.cursor.trk = (trk + 5) % 6; }
      s.selectStep(pat, this.cursor.trk, stp);
      this.render();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (col === 0) {
        cell.active = false;
        cell.fxCmd = 0;
        cell.fxVal = 0;
        this.pushCell(pat, trk, stp, 'Clear Tracker Step');
      } else {
        cell.fxCmd = 0;
        cell.fxVal = 0;
        this.pushCell(pat, trk, stp, 'Clear Step FX');
      }
      return;
    }

    // Col 0: Enter Note via QWERTY piano keys!
    if (col === 0 && e.code in QWERTY_KEY_MAP) {
      e.preventDefault();
      const midi = (s.keyOctave + 1) * 12 + QWERTY_KEY_MAP[e.code];
      cell.active = true;
      cell.note = Math.max(24, Math.min(96, midi));
      cell.vel = cell.vel || 108;
      cell.gate = cell.gate || 1;
      this.bridge.fireLive({ type: 'seq_preview_step', pat, trk, stp, durMs: 170 });
      this.cursor.stp = (stp + s.editStep) % stepCount;
      s.selectStep(pat, trk, this.cursor.stp);
      this.pushCell(pat, trk, stp, `Tracker Note ${midiToTrackerName(cell.note)}`);
      return;
    }

    // Col 1: FX Command letter (P/V/C/R/K/O/T or -/0 to clear)
    const lower = e.key.toLowerCase();
    if (col === 1) {
      if (lower in FX_KEY_TO_ID) {
        e.preventDefault();
        const id = FX_KEY_TO_ID[lower];
        cell.fxCmd = id;
        if (cell.fxVal === 0 && id !== 7) cell.fxVal = FX_SPEC[id].defaultVal;
        this.cursor.col = 2;
        this.pushCell(pat, trk, stp, `Tracker FX ${FX_SPEC[id].code}`);
        return;
      }
      if (lower === '-' || lower === '0') {
        e.preventDefault();
        cell.fxCmd = 0;
        cell.fxVal = 0;
        this.pushCell(pat, trk, stp, 'Clear FX');
        return;
      }
    }

    // Col 2 / Col 3: 2-Digit Hex FX Value (0-9, A-F) — unlocks T00..T03, P00..FF, etc.!
    if ((col === 2 || col === 3) && /^[0-9a-f]$/.test(lower)) {
      e.preventDefault();
      const nib = parseInt(lower, 16);
      if (cell.fxCmd === 0) cell.fxCmd = 7; // Default to Table if typing hex directly
      if (col === 2) {
        cell.fxVal = (nib << 4) | (cell.fxVal & 0x0f);
        this.cursor.col = 3;
      } else {
        cell.fxVal = (cell.fxVal & 0xf0) | nib;
        this.cursor.col = 2;
        this.cursor.stp = (stp + s.editStep) % stepCount;
      }
      this.pushCell(pat, trk, stp, `Tracker FX ${formatFx(cell.fxCmd, cell.fxVal)}`);
    }
  }

  render() {
    const s = this.store;
    if (!s.song) return;
    const wasFocused = document.activeElement?.classList?.contains('tracker-table');
    this.mount.innerHTML = '';
    this.rowEls = [];

    const pat = s.song.activePattern;
    const stepCount = s.song.stepCount || 16;

    // Left: Focusable Hex Tracker Table
    const table = el('table', {
      class: 'tracker-table',
      tabindex: 0,
      onKeydown: (e) => this.handleKeyDown(e),
    });
    attachInfoHover(table, s, 'Hex Tracker — Click any cell then use Arrows · Type Z–M/Q–U for notes · Click FX col and type P/V/C/R/K/O/T + 2 hex digits (e.g. T01)');

    const thead = el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { style: { width: '34px' } }, 'ROW'),
        TRACK_SPECS.map((t) => el('th', {}, `${t.code} ${t.short}`))
      )
    );
    const tbody = el('tbody');

    for (let r = 0; r < stepCount; r++) {
      const trEl = el('tr', { class: r % 4 === 0 ? 'beat-row' : '' });
      trEl.appendChild(el('td', { style: { color: r % 4 === 0 ? 'var(--ink-secondary)' : 'var(--ink-muted)' } }, hex2(r)));

      for (let t = 0; t < 6; t++) {
        const c = s.song.patterns[pat][t][r];
        const isRowCol = this.cursor.stp === r && this.cursor.trk === t;
        const noteTxt = c.active ? midiToTrackerName(c.note) : '---';
        const fxTxt = c.fxCmd > 0 ? formatFx(c.fxCmd, c.fxVal) : '---';

        const noteSpan = el('span', {
          class: `${c.active ? 'trk-cell-active' : 'trk-cell-empty'}${isRowCol && this.cursor.col === 0 ? ' trk-cell-selected' : ''}`,
          onClick: (e) => {
            e.stopPropagation();
            this.cursor = { stp: r, trk: t, col: 0 };
            s.selectStep(pat, t, r);
            table.focus();
            this.render();
          },
        }, noteTxt);

        const fxSpan = el('span', {
          class: `trk-cell-fx${isRowCol && this.cursor.col > 0 ? ' trk-cell-selected' : ''}`,
          onClick: (e) => {
            e.stopPropagation();
            this.cursor = { stp: r, trk: t, col: 1 };
            s.selectStep(pat, t, r);
            table.focus();
            this.render();
          },
        }, fxTxt);

        trEl.appendChild(el('td', {}, noteSpan, fxSpan));
      }

      this.rowEls.push(trEl);
      tbody.appendChild(trEl);
    }

    table.append(thead, tbody);

    // Right: Visual LSDJ Tick Tables Drawer (T0–T3)
    const tblIdx = s.selectedTable;
    const tblRows = s.song.tables[tblIdx] || [];
    const tablesDrawer = el(
      'div',
      { class: 'tables-drawer' },
      el(
        'div',
        { class: 'pane-bar' },
        el('span', { style: { fontWeight: 600, fontSize: '11px' } }, '60 Hz Tick Tables'),
        createSegmented({
          labels: ['T0', 'T1', 'T2', 'T3'],
          value: tblIdx,
          store: s,
          onChange: (i) => { s.selectedTable = i; this.render(); },
        }).el
      ),
      el(
        'div',
        { style: { padding: '5px 8px', fontSize: '10.5px', color: 'var(--ink-secondary)', borderBottom: '1px solid var(--border-subtle)' } },
        `${TABLE_NAMES[tblIdx]} · Trigger via FX T0${tblIdx} or Track Default Table`
      )
    );

    const list = el('div', { class: 'tables-list' });
    list.appendChild(
      el(
        'div',
        { class: 'tbl-row-grid', style: { color: 'var(--ink-muted)', paddingBottom: '2px' } },
        el('span', {}, '#'), el('span', {}, 'Vol'), el('span', {}, 'Semi'), el('span', {}, 'Shape'), el('span', {}, 'Flow')
      )
    );

    const saveTableRow = (ri, rowObj) => {
      this.bridge.send({
        type: 'seq_set_table_row',
        tid: tblIdx, row: ri,
        vol: rowObj.vol, transpose: rowObj.transpose, shape: rowObj.shape, hop: rowObj.hop,
      });
      s.markDirty(`Edit Table T0${tblIdx} Row ${hex2(ri)}`, { coalesceKey: `tbl_${tblIdx}_${ri}` });
    };

    tblRows.forEach((rowObj, ri) => {
      const volIn = el('select', {
        class: 'daw-select sm',
        style: { height: '20px', fontSize: '10px', padding: '0 2px' },
        onChange: () => { rowObj.vol = Number(volIn.value); saveTableRow(ri, rowObj); },
      },
        el('option', { value: 255, selected: rowObj.vol > 15 }, 'Hold'),
        ...Array.from({ length: 16 }, (_, v) => el('option', { value: v, selected: rowObj.vol === v }, `${v}/15`))
      );

      const semiIn = el('input', {
        type: 'number', class: 'daw-input sm mono', min: -24, max: 24, value: rowObj.transpose,
        style: { height: '20px', fontSize: '10px', padding: '0 3px', textAlign: 'right' },
        onChange: () => {
          rowObj.transpose = Math.max(-24, Math.min(24, Math.round(Number(semiIn.value) || 0)));
          semiIn.value = String(rowObj.transpose);
          saveTableRow(ri, rowObj);
        },
      });

      const shapeIn = el('select', {
        class: 'daw-select sm',
        style: { height: '20px', fontSize: '10px', padding: '0 2px' },
        onChange: () => { rowObj.shape = Number(shapeIn.value); saveTableRow(ri, rowObj); },
      },
        el('option', { value: 255, selected: rowObj.shape > 7 }, 'Hold'),
        ...WAVE_PRESET_LABELS.map((nm, idx) => el('option', { value: idx, selected: rowObj.shape === idx }, `${idx}:${nm.slice(0, 4)}`))
      );

      const hopIn = el('select', {
        class: 'daw-select sm',
        style: { height: '20px', fontSize: '10px', padding: '0 2px' },
        onChange: () => { rowObj.hop = Number(hopIn.value); saveTableRow(ri, rowObj); },
      },
        el('option', { value: 255, selected: rowObj.hop === 255 }, 'Next'),
        el('option', { value: 254, selected: rowObj.hop === 254 }, 'Kill'),
        ...Array.from({ length: 16 }, (_, h) => el('option', { value: h, selected: rowObj.hop === h }, `→${hex2(h)}`))
      );

      list.appendChild(
        el('div', { class: 'tbl-row-grid' }, el('span', { style: { color: 'var(--ink-muted)' } }, hex2(ri)), volIn, semiIn, shapeIn, hopIn)
      );
    });

    tablesDrawer.appendChild(list);

    this.mount.appendChild(
      el('div', { class: 'tracker-layout' }, el('div', { class: 'tracker-scroll' }, table), tablesDrawer)
    );
    if (wasFocused) table.focus();
  }

  tickPlayhead() {
    const s = this.store;
    if (s.activeView !== 'compose' || s.noteLens !== 'tracker') return;
    const telem = s.telemetry.telem;
    const playing = telem[4] > 0.5;
    const playPat = Math.round(telem[16] ?? s.song?.activePattern ?? 0);
    const cur = playing && (!s.songMode || playPat === s.song?.activePattern) ? Math.round(telem[2] || 0) : -1;
    if (cur === this.lastPlayingRow) return;
    if (this.lastPlayingRow >= 0) this.rowEls[this.lastPlayingRow]?.classList.remove('playing-row');
    if (cur >= 0) this.rowEls[cur]?.classList.add('playing-row');
    this.lastPlayingRow = cur;
  }
}
