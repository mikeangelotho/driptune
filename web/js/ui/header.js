// 44px Responsive Single-Row Global Transport & Studio Header.
// Exact unbranded twin layout with zero horizontal clipping at 1280×720 and 1440×900.

import { attachInfoHover, drawScope, el, iconSvg } from './controls.js';

const VIEWS = [
  { id: 'compose', label: 'Compose', kbd: 'Alt+1' },
  { id: 'synth',   label: 'Synth',   kbd: 'Alt+2' },
  { id: 'modular', label: 'Modular', kbd: 'Alt+3' },
  { id: 'sfx',     label: 'SFX',     kbd: 'Alt+4' },
  { id: 'sampler', label: 'Sampler', kbd: 'Alt+5' },
  { id: 'mixer',   label: 'Mixer',   kbd: 'Alt+6' },
];

export class HeaderBar {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.menuOpen = false;
    this.refs = {};
    this.render();
    this.bindStore();
  }

  render() {
    const s = this.store;
    this.mount.innerHTML = '';

    // 1. Left: File Menu + Project Name + Separator + Browser Toggle (ZERO brand chip!)
    const menuPop = el(
      'div',
      { class: 'menu-popover', hidden: true },
      el('div', { class: 'menu-section-label' }, 'Project'),
      this.menuItem('New Blank Project', '', () => this.actions.newBlankProject()),
      this.menuItem('Load Demo Project', '', () => this.actions.newDemoProject()),
      el('div', { class: 'menu-divider' }),
      this.menuItem('Open Project (.json)…', 'Ctrl+O', () => this.actions.openProject()),
      this.menuItem('Save Project (.seq.json)', 'Ctrl+S', () => this.actions.saveProject()),
      this.menuItem('Export Matrix…', 'Ctrl+E', () => this.actions.openExport()),
      this.menuItem('Save Direct to Workspace…', '', () => this.actions.saveWorkspaceProject()),
      el('div', { class: 'menu-divider' }),
      el('div', { class: 'menu-section-label' }, 'Edit & History'),
      this.menuItem('Undo', 'Ctrl+Z', () => s.undo()),
      this.menuItem('Redo', 'Ctrl+Shift+Z', () => s.redo()),
      this.menuItem('Undo History…', '', () => this.actions.openHistory()),
      el('div', { class: 'menu-divider' }),
      el('div', { class: 'menu-section-label' }, 'Tools & Security'),
      this.menuItem('MCP & Post-Quantum Security…', '', () => this.actions.openPqcSecurity?.()),
      this.menuItem('Keyboard Shortcuts', 'F1', () => this.actions.openShortcuts()),
      this.menuItem('Clear Browser Autosave', '', () => s.resetAutosave(), true)
    );
    this.refs.menuPop = menuPop;

    const menuBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-icon',
        title: 'File & Project Menu',
        onClick: (e) => {
          e.stopPropagation();
          this.toggleMenu();
        },
      },
      '≡'
    );
    attachInfoHover(menuBtn, s, 'Project menu — New, Open, Save, Export Matrix, Workspace Save, Undo History, and MCP Security');

    const projInput = el('input', {
      type: 'text',
      class: 'project-name-input',
      value: s.projectName,
      'aria-label': 'Project Name',
      onChange: () => {
        s.projectName = projInput.value.trim() || 'untitled_01';
        projInput.value = s.projectName;
        s.markDirty('Rename Project');
      },
    });
    attachInfoHover(projInput, s, 'Project name — used automatically when saving .seq.json or exporting WAV / ZIP files');
    this.refs.projInput = projInput;

    const browserBtn = el(
      'button',
      {
        type: 'button',
        class: `btn btn-icon btn-ghost${s.browserOpen ? ' is-on' : ''}`,
        title: 'Toggle Library Browser (Shift+B)',
        onClick: () => s.toggleBrowser(),
      },
      '◧'
    );
    attachInfoHover(browserBtn, s, 'Toggle Left Library Browser (Workspace, Songs, Synth, Modular, SFX, Samples)');
    this.refs.browserBtn = browserBtn;

    const leftGroup = el(
      'div',
      { class: 'hdr-group hdr-left' },
      el('div', { class: 'menu-wrap' }, menuBtn, menuPop),
      projInput,
      el('div', { class: 'hdr-sep' }),
      browserBtn
    );

    // 2. Center-Left: 6-Tab Workspace Switcher
    this.refs.viewBtns = {};
    const switcher = el(
      'nav',
      { class: 'view-switcher', role: 'tablist', 'aria-label': 'Studio Views' },
      VIEWS.map((v) => {
        const b = el(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `view-tab${s.activeView === v.id ? ' active' : ''}`,
            title: `${v.label} (${v.kbd})`,
            onClick: () => s.setView(v.id),
          },
          v.label
        );
        attachInfoHover(b, s, `Switch to ${v.label} workspace (${v.kbd})`);
        this.refs.viewBtns[v.id] = b;
        return b;
      })
    );

    // 3. Center-Right: Transport Cluster
    const playBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm',
        id: 'hdr-play-btn',
        title: 'Play / Pause (Space)',
        onClick: () => s.togglePlay(),
      },
      '▶'
    );
    attachInfoHover(playBtn, s, 'Play / Pause transport in place (Space)');
    this.refs.playBtn = playBtn;

    const stopBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-ghost',
        title: 'Stop & Return to Start (Shift+Space)',
        onClick: () => s.stopAndReturn(),
      },
      '■'
    );
    attachInfoHover(stopBtn, s, 'Stop playback and return playhead to start (Shift+Space)');

    const loopBtn = el(
      'button',
      {
        type: 'button',
        class: `btn btn-sm${s.loopEnabled ? ' sig-green-on' : ' btn-ghost'}`,
        title: 'Toggle Loop (L)',
        onClick: () => {
          s.loopEnabled = !s.loopEnabled;
          s.syncTransportToEngine(false);
        },
      },
      '↻'
    );
    attachInfoHover(loopBtn, s, 'Toggle loop playback across active pattern or arrangement loop brace (L)');
    this.refs.loopBtn = loopBtn;

    const modeBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm',
        title: 'Toggle Pattern Loop vs Full Song Arrangement',
        onClick: () => {
          s.songMode = !s.songMode;
          s.syncTransportToEngine(false);
        },
      },
      s.songMode ? 'Song' : 'Pat'
    );
    attachInfoHover(modeBtn, s, 'Switch playback between active Pattern loop (Pat) and full Arrangement timeline (Song)');
    this.refs.modeBtn = modeBtn;

    const bpmInput = el('input', {
      type: 'number',
      class: 'bpm-input',
      min: 40,
      max: 240,
      value: s.song?.bpm || 136,
      'aria-label': 'Tempo BPM',
      onChange: () => {
        if (!s.song) return;
        const v = Math.max(40, Math.min(240, Math.round(Number(bpmInput.value) || 136)));
        s.song.bpm = v;
        bpmInput.value = String(v);
        s.syncTransportToEngine(false);
        s.markDirty(`Set BPM ${v}`, { coalesceKey: 'bpm' });
      },
    });
    const bpmLbl = el('span', {}, 'BPM');
    let bpmDrag = false;
    let bpmStartY = 0;
    let bpmStartVal = 136;
    bpmLbl.addEventListener('pointerdown', (e) => {
      if ((e.pointerType === 'mouse' && e.button !== 0) || !s.song) return;
      e.preventDefault();
      bpmDrag = true;
      bpmStartY = e.clientY;
      bpmStartVal = s.song.bpm || 136;
      try { bpmLbl.setPointerCapture(e.pointerId); } catch {}
    });
    bpmLbl.addEventListener('pointermove', (e) => {
      if (!bpmDrag || !s.song) return;
      const mult = e.shiftKey ? 0.2 : 0.6;
      const v = Math.max(40, Math.min(240, Math.round(bpmStartVal + (bpmStartY - e.clientY) * mult)));
      if (v !== s.song.bpm) {
        s.song.bpm = v;
        bpmInput.value = String(v);
        s.syncTransportToEngine(false);
      }
    });
    const endBpmDrag = () => {
      if (!bpmDrag || !s.song) return;
      bpmDrag = false;
      s.markDirty(`Set BPM ${s.song.bpm}`, { coalesceKey: 'bpm' });
    };
    bpmLbl.addEventListener('pointerup', endBpmDrag);
    bpmLbl.addEventListener('pointercancel', endBpmDrag);
    const bpmWrap = el('label', { class: 'bpm-field', title: 'Tempo (40–240 BPM · Drag vertically on BPM or type)' }, bpmLbl, bpmInput);
    attachInfoHover(bpmWrap, s, 'Project Tempo (40–240 BPM) — Type exact BPM or drag vertically on BPM label');
    this.refs.bpmInput = bpmInput;

    const clockEl = el('span', { class: 'clock-readout', id: 'hdr-clock' }, '01:1:01');
    attachInfoHover(clockEl, s, 'Live Song Position (Bar : Beat : 16th Step)');
    this.refs.clockEl = clockEl;

    const transport = el(
      'div',
      { class: 'transport-cluster' },
      playBtn,
      stopBtn,
      loopBtn,
      modeBtn,
      bpmWrap,
      clockEl
    );

    // 4. Right: Master CRT Meter Box · Undo · Redo · Piano Drawer · Theme · CmdK · MCP/PQC Shield · Inspector · Export
    const scopeCanvas = el('canvas', { class: 'hdr-scope-canvas', width: 64, height: 20 });
    const vuL = el('div', { class: 'vu-fill-h' });
    const vuR = el('div', { class: 'vu-fill-h' });
    const clipDot = el('div', {
      class: 'clip-dot',
      title: 'Master Clip Indicator (>0 dBFS) — Click to reset',
      onClick: () => {
        s.clipHoldL = false;
        s.clipHoldR = false;
        clipDot.classList.remove('clipped');
      },
    });
    const meterBox = el(
      'div',
      { class: 'hdr-meter-box', title: 'Live Master Oscilloscope & L/R Peak Meter' },
      scopeCanvas,
      el('div', { class: 'hdr-vu-pair' }, el('div', { class: 'vu-track-h' }, vuL), el('div', { class: 'vu-track-h' }, vuR)),
      clipDot
    );
    attachInfoHover(meterBox, s, 'Master DSP oscilloscope and L/R peak meters — Red indicator warns >0 dBFS clipping');
    this.refs.scopeCanvas = scopeCanvas;
    this.refs.vuL = vuL;
    this.refs.vuR = vuR;
    this.refs.clipDot = clipDot;

    const undoBtn = el('button', {
      type: 'button',
      class: 'btn btn-icon btn-ghost',
      title: 'Undo (Ctrl+Z)',
      onClick: () => s.undo(),
    }, '↶');
    attachInfoHover(undoBtn, s, 'Undo last edit (Ctrl+Z)');
    this.refs.undoBtn = undoBtn;

    const redoBtn = el('button', {
      type: 'button',
      class: 'btn btn-icon btn-ghost',
      title: 'Redo (Ctrl+Shift+Z)',
      onClick: () => s.redo(),
    }, '↷');
    attachInfoHover(redoBtn, s, 'Redo last undone edit (Ctrl+Shift+Z)');
    this.refs.redoBtn = redoBtn;

    const keysBtn = el('button', {
      type: 'button',
      class: `btn btn-icon btn-ghost${s.pianoDrawerOpen ? ' is-on' : ''}`,
      title: 'Toggle On-Demand Piano Keyboard Drawer (K)',
      onClick: () => s.togglePianoDrawer(),
    }, iconSvg('keyboard'));
    attachInfoHover(keysBtn, s, 'Show or hide clickable 2-octave Piano Drawer (K)');
    this.refs.keysBtn = keysBtn;

    const themeBtn = el('button', {
      type: 'button',
      class: 'btn btn-icon btn-ghost',
      title: 'Toggle Obsidian Dark / Chalk Light Theme',
      onClick: () => s.toggleTheme(),
    }, '◐');
    attachInfoHover(themeBtn, s, 'Switch between Obsidian Dark and Chalk Light theme');
    this.refs.themeBtn = themeBtn;

    const cmdBtn = el('button', {
      type: 'button',
      class: 'btn btn-sm btn-ghost mono hdr-hide-mobile',
      title: 'Command Palette (Ctrl+K or /)',
      onClick: () => this.actions.openPalette(),
    }, '⌘K');
    attachInfoHover(cmdBtn, s, 'Open fuzzy Command Palette for instant actions (Ctrl+K or /)');

    const pqcBtn = el('button', {
      type: 'button',
      class: 'btn btn-icon btn-ghost hdr-hide-mobile',
      title: 'MCP Bridge & Post-Quantum Security',
      onClick: () => this.actions.openPqcSecurity?.(),
    }, iconSvg('shield'));
    attachInfoHover(pqcBtn, s, 'Open MCP Live Bridge & 2026–2027 Post-Quantum Cryptography Keygen');
    this.refs.pqcBtn = pqcBtn;

    const inspBtn = el('button', {
      type: 'button',
      class: `btn btn-icon btn-ghost${s.inspectorOpen ? ' is-on' : ''}`,
      title: 'Toggle Context Inspector (Shift+I)',
      onClick: () => s.toggleInspector(),
    }, '◨');
    attachInfoHover(inspBtn, s, 'Toggle Right Context Inspector & Master Bus (Shift+I)');
    this.refs.inspBtn = inspBtn;

    const exportBtn = el('button', {
      type: 'button',
      class: 'btn btn-solid',
      title: 'Export Matrix — WAV, Stems, or SFX Pack (Ctrl+E)',
      onClick: () => this.actions.openExport(),
    }, 'Export');
    attachInfoHover(exportBtn, s, 'Open Export Matrix (Seamless Loop WAV, Split Stems ZIP, SFX Pack ZIP, Direct Workspace Save)');

    const rightGroup = el(
      'div',
      { class: 'hdr-group hdr-right' },
      meterBox,
      undoBtn,
      redoBtn,
      keysBtn,
      themeBtn,
      cmdBtn,
      pqcBtn,
      inspBtn,
      exportBtn
    );

    this.mount.append(leftGroup, switcher, transport, rightGroup);

    window.addEventListener('click', () => this.closeMenu());
  }

  menuItem(label, kbd, onClick, danger = false) {
    return el(
      'button',
      {
        type: 'button',
        class: `menu-item${danger ? ' danger' : ''}`,
        onClick: (e) => {
          e.stopPropagation();
          this.closeMenu();
          onClick();
        },
      },
      el('span', {}, label),
      kbd ? el('kbd', {}, kbd) : null
    );
  }

  toggleMenu() {
    this.menuOpen = !this.menuOpen;
    this.refs.menuPop.hidden = !this.menuOpen;
  }

  closeMenu() {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.refs.menuPop.hidden = true;
  }

  bindStore() {
    const sync = () => this.updateState();
    this.store.on('view', sync);
    this.store.on('transport', sync);
    this.store.on('layout', sync);
    this.store.on('song', sync);
    this.store.on('history', sync);
    this.store.on('all', sync);
    this.updateState();
  }

  updateState() {
    const s = this.store;
    for (const [id, b] of Object.entries(this.refs.viewBtns)) {
      b.classList.toggle('active', s.activeView === id);
    }
    if (document.activeElement !== this.refs.projInput) {
      this.refs.projInput.value = s.projectName;
    }
    this.refs.playBtn.textContent = s.playing ? '❚❚' : '▶';
    this.refs.playBtn.classList.toggle('sig-green-on', s.playing);
    this.refs.loopBtn.classList.toggle('sig-green-on', s.loopEnabled);
    this.refs.loopBtn.classList.toggle('btn-ghost', !s.loopEnabled);
    this.refs.modeBtn.textContent = s.songMode ? 'Song' : 'Pat';
    this.refs.modeBtn.classList.toggle('sig-cyan-on', s.songMode);
    if (s.song && document.activeElement !== this.refs.bpmInput) {
      this.refs.bpmInput.value = String(Math.round(s.song.bpm));
    }
    this.refs.browserBtn.classList.toggle('is-on', s.browserOpen);
    this.refs.inspBtn.classList.toggle('is-on', s.inspectorOpen);
    this.refs.keysBtn.classList.toggle('is-on', s.pianoDrawerOpen);
    this.refs.undoBtn.disabled = s.undoStack.length <= 1;
    this.refs.redoBtn.disabled = s.redoStack.length === 0;
  }

  tickTelemetry() {
    const { scope, telem } = this.store.telemetry;
    const peakL = telem[0] || 0;
    const peakR = telem[1] || 0;
    const step = Math.round(telem[2] || 0);
    const bar = Math.round(telem[3] || 0);
    const playing = telem[4] > 0.5;
    const hot = peakL > 0.015 || peakR > 0.015;

    drawScope(this.refs.scopeCanvas, scope, hot);

    const setVu = (node, val, raw) => {
      const pct = Math.min(100, Math.round(Math.pow(Math.min(1.2, val), 0.72) * 100));
      node.style.width = `${pct}%`;
      node.classList.toggle('is-clip', raw > 0.995);
      node.classList.toggle('is-hot', raw <= 0.995 && val > 0.68);
    };
    setVu(this.refs.vuL, peakL, telem[18] || 0);
    setVu(this.refs.vuR, peakR, telem[19] || 0);
    this.refs.clipDot.classList.toggle('clipped', this.store.clipHoldL || this.store.clipHoldR);

    const beat = Math.floor(step / 4) + 1;
    const sub = (step % 4) + 1;
    const bNum = String(bar + 1).padStart(2, '0');
    this.refs.clockEl.textContent = `${bNum}:${beat}:${String(sub).padStart(2, '0')}`;
    this.refs.clockEl.classList.toggle('is-playing', playing);
  }
}
