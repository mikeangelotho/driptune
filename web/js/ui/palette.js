// Fuzzy Command Palette (Ctrl+K or /), Keyboard Shortcuts Reference (F1), and Undo History Modal.
// Replaces the permanent fake Linux CLI strip — zero permanent chrome wasted!

import { FACTORY_PATCHES, FACTORY_SONGS, GBA_SYNTH_PRESETS, MODULE_SPECS, SFX_PRESETS } from '../core/specs.js';
import { el } from './controls.js';

export class CommandPalette {
  constructor(paletteMount, shortcutsMount, historyMount, store, bridge, inputRouter, actions) {
    this.paletteMount = paletteMount;
    this.shortcutsMount = shortcutsMount;
    this.historyMount = historyMount;
    this.store = store;
    this.bridge = bridge;
    this.inputRouter = inputRouter;
    this.actions = actions;
    this.selectedIdx = 0;
    this.filtered = [];
  }

  buildCommands() {
    const s = this.store;
    const cmds = [
      { cat: 'Transport', label: s.playing ? 'Pause Playback' : 'Play Playback', kbd: 'Space', run: () => s.togglePlay() },
      { cat: 'Transport', label: 'Stop & Return to Start', kbd: 'Shift+Space', run: () => s.stopAndReturn() },
      { cat: 'Transport', label: 'Toggle Loop', kbd: 'L', run: () => { s.loopEnabled = !s.loopEnabled; s.syncTransportToEngine(false); } },
      { cat: 'Transport', label: 'Toggle Pattern / Song Mode', kbd: '', run: () => { s.songMode = !s.songMode; s.syncTransportToEngine(false); } },
      { cat: 'Transport', label: 'Emergency Panic (Silence All)', kbd: 'Shift+Esc', run: () => s.panic() },

      { cat: 'View', label: 'Switch to Compose Sequencer', kbd: 'Alt+1', run: () => s.setView('compose') },
      { cat: 'View', label: 'Switch to Noise & Sound Synth', kbd: 'Alt+2', run: () => s.setView('synth') },
      { cat: 'View', label: 'Switch to Modular Patchbay', kbd: 'Alt+3', run: () => s.setView('modular') },
      { cat: 'View', label: 'Switch to SFX Studio', kbd: 'Alt+4', run: () => s.setView('sfx') },
      { cat: 'View', label: 'Switch to 8-Bit Sampler', kbd: 'Alt+5', run: () => s.setView('sampler') },
      { cat: 'View', label: 'Switch to Console Mixer', kbd: 'Alt+6', run: () => s.setView('mixer') },
      { cat: 'View', label: 'Toggle Obsidian Dark / Chalk Light Theme', kbd: '', run: () => s.toggleTheme() },
      { cat: 'View', label: 'Toggle Left Library Browser', kbd: 'Shift+B', run: () => s.toggleBrowser() },
      { cat: 'View', label: 'Toggle Right Context Inspector', kbd: 'Shift+I', run: () => s.toggleInspector() },
      { cat: 'View', label: 'Toggle Piano Keyboard Drawer', kbd: 'K', run: () => s.togglePianoDrawer() },
      { cat: 'View', label: 'Toggle Bottom Track Device Strip', kbd: 'Shift+Tab', run: () => s.toggleDeviceStrip() },
      { cat: 'View', label: 'Compose Lens: Piano Roll', kbd: 'Tab', run: () => { s.setView('compose'); s.setNoteLens('piano'); } },
      { cat: 'View', label: 'Compose Lens: Step Grid', kbd: 'Tab', run: () => { s.setView('compose'); s.setNoteLens('step'); } },
      { cat: 'View', label: 'Compose Lens: Hex Tracker & Tick Tables', kbd: 'Tab', run: () => { s.setView('compose'); s.setNoteLens('tracker'); } },

      { cat: 'Create', label: 'New Blank Song (4 Bars)', kbd: '', run: () => { s.newBlankSong(132); s.setView('compose'); } },
      { cat: 'Create', label: 'New Starter Modular Patch (Init)', kbd: '', run: () => { s.loadInitPatch(); s.setView('modular'); } },
      { cat: 'Create', label: 'New Blank SFX', kbd: '', run: () => { s.createNewSfx({ random: false }); s.setView('sfx'); } },
      { cat: 'Create', label: 'New Random SFX', kbd: '', run: () => { s.createNewSfx({ random: true }); s.setView('sfx'); } },
      { cat: 'Create', label: 'Import .WAV / Audio into 8-Bit Sample Bank', kbd: '', run: () => this.actions.importSampleFile() },
      { cat: 'Create', label: 'Bounce Active SFX → 8-Bit Sample Slot', kbd: '', run: () => s.bounceSfxToSample().then((slot) => s.selectSample(slot, { switchView: true })) },
      { cat: 'Create', label: 'Bounce Modular Patch → 8-Bit Sample Slot', kbd: '', run: () => s.bounceRackToSample().then((slot) => s.selectSample(slot, { switchView: true })) },

      { cat: 'Project', label: 'Save Project (.seq.json)', kbd: 'Ctrl+S', run: () => this.actions.saveProject() },
      { cat: 'Project', label: 'Save Direct to Workspace', kbd: '', run: () => this.actions.saveWorkspaceProject?.() },
      { cat: 'Project', label: 'Open Project (.json)…', kbd: 'Ctrl+O', run: () => this.actions.openProject() },
      { cat: 'Project', label: 'Export Matrix (WAV / Stems / SFX Pack ZIP)…', kbd: 'Ctrl+E', run: () => this.actions.openExport() },
      { cat: 'Project', label: 'Undo', kbd: 'Ctrl+Z', run: () => s.undo() },
      { cat: 'Project', label: 'Redo', kbd: 'Ctrl+Shift+Z', run: () => s.redo() },
      { cat: 'Project', label: 'Open Undo History', kbd: '', run: () => this.openHistory() },
      { cat: 'Project', label: 'New Blank Project', kbd: '', run: () => this.actions.newBlankProject() },
      { cat: 'Project', label: 'Load Demo Project', kbd: '', run: () => this.actions.newDemoProject() },

      { cat: 'Security', label: 'MCP & Post-Quantum Security (Keygen / PQCT1 / Bridge)', kbd: '', run: () => this.actions.openPqcSecurity?.() },
    ];

    for (const song of FACTORY_SONGS) {
      cmds.push({ cat: 'Song', label: `Load Factory Song: ${song.name} (${song.bpm} BPM)`, kbd: '', run: () => { s.loadFactorySong(song.id); s.setView('compose'); } });
    }
    for (const pat of FACTORY_PATCHES) {
      cmds.push({ cat: 'Patch', label: `Load Factory Patch: ${pat.name}`, kbd: '', run: () => { s.loadFactoryPatch(pat.id); s.setView('modular'); } });
    }
    for (const spec of Object.values(MODULE_SPECS)) {
      cmds.push({ cat: 'Modular', label: `Add Module: ${spec.name} (${spec.category})`, kbd: '', run: () => this.actions.addModularNode(spec.kind) });
    }
    for (const fx of SFX_PRESETS) {
      cmds.push({ cat: 'SFX', label: `Generate SFX Seed: ${fx.name} (${fx.tag})`, kbd: '', run: () => { s.createNewSfx({ presetId: fx.id }); s.setView('sfx'); } });
    }
    for (const gp of GBA_SYNTH_PRESETS) {
      cmds.push({ cat: 'Synth', label: `Load Synth Sound: ${gp.name} (${gp.tag})`, kbd: '', run: () => s.loadGbaSynthPreset(gp.id, { fire: true, switchView: true }) });
    }
    return cmds;
  }

  openPalette() {
    this.allCmds = this.buildCommands();
    this.selectedIdx = 0;
    this.paletteMount.hidden = false;
    this.paletteMount.innerHTML = '';

    const input = el('input', {
      type: 'text',
      class: 'palette-input',
      placeholder: 'Type a command, view, module, song, or SFX seed…',
    });
    const list = el('div', { class: 'palette-list' });

    const renderList = () => {
      const q = input.value.trim().toLowerCase();
      this.filtered = q
        ? this.allCmds.filter((c) => `${c.cat} ${c.label}`.toLowerCase().includes(q))
        : this.allCmds;
      if (this.selectedIdx >= this.filtered.length) this.selectedIdx = 0;
      list.innerHTML = '';
      this.filtered.slice(0, 40).forEach((cmd, idx) => {
        const row = el(
          'button',
          {
            type: 'button',
            class: `palette-row${idx === this.selectedIdx ? ' selected' : ''}`,
            onClick: () => {
              this.closePalette();
              cmd.run();
            },
          },
          el('span', { class: 'palette-cat' }, cmd.cat),
          el('span', { class: 'palette-label' }, cmd.label),
          cmd.kbd ? el('span', { class: 'palette-kbd' }, cmd.kbd) : null
        );
        list.appendChild(row);
      });
    };

    input.addEventListener('input', () => { this.selectedIdx = 0; renderList(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.selectedIdx = Math.min(Math.min(39, this.filtered.length - 1), this.selectedIdx + 1);
        renderList();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.selectedIdx = Math.max(0, this.selectedIdx - 1);
        renderList();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = this.filtered[this.selectedIdx];
        this.closePalette();
        if (picked) picked.run();
      }
    });

    const card = el(
      'div',
      { class: 'modal-card palette-card', onClick: (e) => e.stopPropagation() },
      el('div', { class: 'palette-input-wrap' }, el('span', { class: 'badge-hw' }, 'CMD'), input),
      list
    );
    this.paletteMount.onclick = () => this.closePalette();
    this.paletteMount.appendChild(card);
    this.inputRouter.pushOverlay('palette', () => this.closePalette());
    renderList();
    requestAnimationFrame(() => input.focus());
  }

  closePalette() {
    this.paletteMount.hidden = true;
    this.inputRouter.popOverlay('palette');
  }

  openShortcuts() {
    this.shortcutsMount.hidden = false;
    this.shortcutsMount.innerHTML = '';
    const rows = [
      ['Space / Shift+Space', 'Play / Pause in place · Stop & return to start'],
      ['Alt+1 … Alt+6', 'Switch Studio View (Compose, Synth, Modular, SFX, Sampler, Mixer)'],
      ['Tab / Shift+Tab', 'Cycle Compose Lens (Piano Roll / Step Grid / Tracker) · Toggle Device Strip'],
      ['Ctrl+K or /', 'Open Fuzzy Command Palette'],
      ['Z–M / Q–U + 2,3,5,6,7', 'Play 2-octave Typing-to-Piano (Shift+M to arm, [ / ] octave)'],
      ['K', 'Toggle clickable 2-octave Piano Keyboard Drawer'],
      ['Shift+B / Shift+I', 'Toggle Left Library Browser / Right Context Inspector'],
      ['L / Ctrl+L', 'Toggle Loop Playback'],
      ['Enter (Synth / SFX / Sampler)', 'Trigger Synth sound, fire active SFX, or audition active 8-bit sample'],
      ['Ctrl+Z / Ctrl+Shift+Z', 'Atomic Coalesced Undo / Redo (includes samples & faders)'],
      ['Ctrl+S / Ctrl+O / Ctrl+E', 'Save Project / Open Project / Export Matrix'],
      ['Escape / Shift+Escape', 'Close overlay or clear selection · Emergency Panic'],
    ];

    const card = el(
      'div',
      { class: 'modal-card', onClick: (e) => e.stopPropagation() },
      el(
        'div',
        { class: 'modal-head' },
        el('div', {}, el('div', { class: 'modal-title' }, 'Keyboard Shortcuts & Signal Legend'), el('div', { class: 'modal-sub' }, 'Conflict-free sequencer input bindings')),
        el('button', { type: 'button', class: 'btn btn-icon btn-ghost', onClick: () => this.closeShortcuts() }, '×')
      ),
      el(
        'div',
        { class: 'modal-body' },
        el(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          rows.map(([k, d]) =>
            el(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', paddingBottom: '5px', borderBottom: '1px solid var(--border-subtle)' } },
              el('span', { style: { color: 'var(--ink-secondary)' } }, d),
              el('span', { class: 'palette-kbd' }, k)
            )
          )
        ),
        el(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginTop: '4px', fontSize: '11px' } },
          el('div', {}, el('span', { class: 'led-dot green', style: { display: 'inline-block', marginRight: '6px' } }), 'Green: Play / Loop / Armed / Nominal'),
          el('div', {}, el('span', { class: 'led-dot amber', style: { display: 'inline-block', marginRight: '6px' } }), 'Amber: Playhead / Live Signal / Solo'),
          el('div', {}, el('span', { class: 'led-dot cyan', style: { display: 'inline-block', marginRight: '6px' } }), 'Crimson: Active / Focus / Loop Brace / CV Mod / MCP'),
          el('div', {}, el('span', { class: 'led-dot red', style: { display: 'inline-block', marginRight: '6px' } }), 'Red Alert: Record / Clip (>0dB) / Panic')
        )
      ),
      el('div', { class: 'modal-foot' }, el('span', { class: 'modal-sub' }, 'Hover any control to read contextual help in the bottom footer.'), el('button', { type: 'button', class: 'btn btn-solid', onClick: () => this.closeShortcuts() }, 'Done'))
    );
    this.shortcutsMount.onclick = () => this.closeShortcuts();
    this.shortcutsMount.appendChild(card);
    this.inputRouter.pushOverlay('shortcuts', () => this.closeShortcuts());
  }

  closeShortcuts() {
    this.shortcutsMount.hidden = true;
    this.inputRouter.popOverlay('shortcuts');
  }

  openHistory() {
    const s = this.store;
    this.historyMount.hidden = false;
    this.historyMount.innerHTML = '';

    const list = el(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '3px', maxHeight: '320px', overflowY: 'auto' } },
      s.undoStack.map((entry, idx) =>
        el(
          'button',
          {
            type: 'button',
            class: `palette-row${idx === s.undoStack.length - 1 ? ' selected' : ''}`,
            onClick: () => {
              s.jumpToHistory(idx);
              this.closeHistory();
            },
          },
          el('span', { class: 'palette-cat' }, `#${idx + 1}`),
          el('span', { class: 'palette-label' }, entry.label),
          el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)' } }, new Date(entry.ts).toLocaleTimeString())
        )
      )
    );

    const card = el(
      'div',
      { class: 'modal-card', onClick: (e) => e.stopPropagation() },
      el(
        'div',
        { class: 'modal-head' },
        el('div', {}, el('div', { class: 'modal-title' }, 'Undo History'), el('div', { class: 'modal-sub' }, `${s.undoStack.length} snapshots (includes samples, patterns, modular & SFX)`)),
        el('button', { type: 'button', class: 'btn btn-icon btn-ghost', onClick: () => this.closeHistory() }, '×')
      ),
      el('div', { class: 'modal-body' }, list),
      el('div', { class: 'modal-foot' }, el('span', { class: 'modal-sub' }, 'Click any milestone to restore cleanly'), el('button', { type: 'button', class: 'btn', onClick: () => this.closeHistory() }, 'Close'))
    );
    this.historyMount.onclick = () => this.closeHistory();
    this.historyMount.appendChild(card);
    this.inputRouter.pushOverlay('history', () => this.closeHistory());
  }

  closeHistory() {
    this.historyMount.hidden = true;
    this.inputRouter.popOverlay('history');
  }
}
