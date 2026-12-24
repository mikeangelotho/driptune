// Unified Collapsible Left Library Browser.
// Unifies Workspace files, Songs, Synth presets, Modular Patches, SFX Bank, and 8-Bit Samples
// with instant audition & drag-to-track!

import { FACTORY_PATCHES, FACTORY_SONGS, GBA_SYNTH_PRESETS } from '../core/specs.js';
import { attachInfoHover, el } from './controls.js';

const CATS = [
  { id: 'all',     label: 'All' },
  { id: 'songs',   label: 'Songs' },
  { id: 'synth',   label: 'Synth' },
  { id: 'patches', label: 'Mod' },
  { id: 'sfx',     label: 'SFX' },
  { id: 'samples', label: 'Smp' },
];

export class ProjectBrowser {
  constructor(mount, store, bridge, actions) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.actions = actions;
    this.workspace = { available: false, root: '', files: [] };
    this.renderShell();
    this.bindStore();
    this.refreshWorkspace();
  }

  closeDrawerOnCompact() {
    if (typeof window !== 'undefined' && window.innerWidth <= 1100 && this.store.browserOpen) {
      this.store.toggleBrowser(false);
    }
  }

  async refreshWorkspace() {
    try {
      const resp = await fetch('/api/workspace/list', { cache: 'no-cache' });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && typeof data === 'object') {
        this.workspace = {
          available: !!data.available,
          root: data.root || '',
          files: Array.isArray(data.files) ? data.files : [],
        };
        this.renderList();
      }
    } catch {
      // offline / static-only mode
    }
  }

  async openWorkspaceFile(file) {
    const s = this.store;
    try {
      const resp = await fetch(`/api/workspace/file?rel=${encodeURIComponent(file.rel)}`, { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const lower = file.rel.toLowerCase();
      if (lower.endsWith('.json')) {
        const parsed = await resp.json();
        s.restoreSnapshot(parsed, { pushHistory: true });
        s.toast(`Loaded workspace project "${file.name}"`, 'success');
        this.closeDrawerOnCompact();
      } else if (lower.endsWith('.wav') || lower.endsWith('.ogg')) {
        const blob = await resp.blob();
        const f = new File([blob], file.name, { type: blob.type || 'audio/wav' });
        await this.actions.importSampleBlob?.(f);
        s.setView('sampler');
        this.closeDrawerOnCompact();
      } else {
        s.toast(`Workspace file: ${file.rel} (${(file.bytes / 1024).toFixed(1)} KB)`, 'info');
      }
    } catch (err) {
      s.toast(`Failed to load ${file.rel}: ${err.message}`, 'danger');
    }
  }

  renderShell() {
    const s = this.store;
    this.mount.innerHTML = '';

    const createBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm',
        onClick: () => this.handleQuickCreate(),
      },
      '+ New'
    );
    attachInfoHover(createBtn, s, 'Create a new asset in the active browser category (or use Ctrl+K)');

    const head = el(
      'div',
      { class: 'rail-header' },
      el('span', { class: 'rail-title' }, 'Library'),
      createBtn
    );

    const searchInput = el('input', {
      type: 'text',
      class: 'daw-input sm',
      placeholder: 'Filter songs, SFX, samples…',
      value: s.browserQuery,
      onInput: () => {
        s.browserQuery = searchInput.value;
        this.renderList();
      },
    });
    this.searchInput = searchInput;

    this.catBtns = {};
    const catBar = el(
      'div',
      { class: 'browser-cats' },
      CATS.map((c) => {
        const b = el(
          'button',
          {
            type: 'button',
            class: `bcat-btn${s.browserTab === c.id ? ' active' : ''}`,
            onClick: () => {
              s.browserTab = c.id;
              Object.entries(this.catBtns).forEach(([k, x]) => x.classList.toggle('active', k === c.id));
              this.renderList();
            },
          },
          c.label
        );
        this.catBtns[c.id] = b;
        return b;
      })
    );

    this.listEl = el('div', { class: 'browser-list' });
    this.mount.append(head, el('div', { class: 'browser-search-wrap' }, searchInput, catBar), this.listEl);
  }

  handleQuickCreate() {
    const s = this.store;
    if (s.browserTab === 'songs') {
      s.newBlankSong(s.song?.bpm || 132);
      s.setView('compose');
      this.closeDrawerOnCompact();
    } else if (s.browserTab === 'synth') {
      s.loadGbaSynthPreset(1, { fire: true, switchView: true });
      this.closeDrawerOnCompact();
    } else if (s.browserTab === 'patches') {
      s.loadInitPatch();
      s.setView('modular');
      this.closeDrawerOnCompact();
    } else if (s.browserTab === 'sfx') {
      s.createNewSfx({ random: false });
      s.setView('sfx');
      this.closeDrawerOnCompact();
    } else if (s.browserTab === 'samples') {
      this.closeDrawerOnCompact();
      this.actions.importSampleFile();
    } else {
      this.closeDrawerOnCompact();
      this.actions.openPalette();
    }
  }

  bindStore() {
    const refresh = () => this.renderList();
    this.store.on('song', refresh);
    this.store.on('gbaSynth', refresh);
    this.store.on('rack', refresh);
    this.store.on('sfx', refresh);
    this.store.on('samples', refresh);
    this.store.on('selection', refresh);
    this.store.on('view', refresh);
    this.store.on('all', refresh);
    this.renderList();
  }

  matches(text) {
    const q = (this.store.browserQuery || '').trim().toLowerCase();
    return !q || text.toLowerCase().includes(q);
  }

  renderList() {
    const s = this.store;
    const cat = s.browserTab;
    this.listEl.innerHTML = '';

    // 0. LOCAL WORKSPACE FILES (compact, when available)
    if (this.workspace.available && cat === 'all') {
      const wsItems = [];
      for (const f of this.workspace.files.slice(0, 12)) {
        if (!this.matches(`${f.name} ${f.rel}`)) continue;
        const ext = (f.ext || '').replace('.', '').toUpperCase() || 'FILE';
        wsItems.push(
          el(
            'div',
            {
              class: 'b-row',
              title: `${f.rel} (${(f.bytes / 1024).toFixed(1)} KB) — Click to open project or load audio sample`,
              onClick: () => this.openWorkspaceFile(f),
            },
            el('span', { class: 'b-row-code' }, ext.slice(0, 4)),
            el('span', { class: 'b-row-name' }, f.name),
            el('span', { class: 'b-row-meta' }, `${Math.max(1, Math.round(f.bytes / 1024))}K`)
          )
        );
      }
      this.listEl.appendChild(
        el(
          'div',
          {},
          el(
            'div',
            { class: 'b-sec-head' },
            el('span', {}, `Workspace (${this.workspace.files.length})`),
            el(
              'div',
              { style: { display: 'flex', gap: '3px' } },
              el('button', {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                title: 'Save current project directly into local workspace folder',
                onClick: async () => {
                  await this.actions.saveWorkspaceProject?.();
                  this.refreshWorkspace();
                },
              }, 'Save'),
              el('button', {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                title: 'Refresh workspace files',
                onClick: () => this.refreshWorkspace(),
              }, '↻')
            )
          ),
          wsItems.length > 0
            ? el('div', { class: 'b-items' }, wsItems)
            : el('div', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)', padding: '3px 6px' } }, 'Empty workspace — click Save or Export')
        )
      );
    }

    // 1. SONGS
    if (cat === 'all' || cat === 'songs') {
      const items = [];
      for (const f of FACTORY_SONGS) {
        if (!this.matches(`${f.code} ${f.name}`)) continue;
        items.push(
          el(
            'div',
            {
              class: 'b-row',
              onClick: () => {
                s.loadFactorySong(f.id);
                if (s.activeView !== 'compose' && s.activeView !== 'mixer') s.setView('compose');
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, f.code),
            el('span', { class: 'b-row-name' }, f.name),
            el('span', { class: 'b-row-meta' }, `${f.bpm}`)
          )
        );
      }
      for (const u of s.userSongs) {
        if (!this.matches(u.name)) continue;
        items.push(
          el(
            'div',
            {
              class: 'b-row',
              onClick: () => {
                s.loadUserSong(u.id);
                s.setView('compose');
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, 'USR'),
            el('span', { class: 'b-row-name' }, u.name),
            el(
              'div',
              { class: 'b-row-actions' },
              el('button', {
                type: 'button',
                class: 'btn btn-icon btn-sm btn-ghost',
                title: 'Delete saved song',
                onClick: (e) => {
                  e.stopPropagation();
                  s.userSongs = s.userSongs.filter((x) => x.id !== u.id);
                  s.markDirty(`Delete Song: ${u.name}`);
                  s.emit('song');
                },
              }, '×')
            )
          )
        );
      }
      if (items.length > 0 || cat === 'songs') {
        this.listEl.appendChild(
          el(
            'div',
            {},
            el(
              'div',
              { class: 'b-sec-head' },
              el('span', {}, `Songs (${FACTORY_SONGS.length + s.userSongs.length})`),
              el(
                'div',
                { style: { display: 'flex', gap: '3px' } },
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'Save current song snapshot to library',
                  onClick: () => s.saveCurrentSongToBank(`${s.projectName || 'Song'} #${s.userSongs.length + 1}`),
                }, 'Save'),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'New blank 4-bar song',
                  onClick: () => { s.newBlankSong(s.song?.bpm || 132); s.setView('compose'); this.closeDrawerOnCompact(); },
                }, '+')
              )
            ),
            el('div', { class: 'b-items' }, items)
          )
        );
      }
    }

    // 2. SYNTH SOUNDS & NOISES
    if (cat === 'all' || cat === 'synth') {
      const items = [];
      for (const u of s.userGbaSynths || []) {
        if (!this.matches(`USR ${u.name}`)) continue;
        items.push(
          el(
            'div',
            {
              class: `b-row${s.activeView === 'synth' && s.gbaSynth.name === u.name && s.gbaSynth.presetId === -1 ? ' active' : ''}`,
              onClick: () => {
                s.loadUserGbaSynth(u.id, { fire: true, switchView: true });
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, 'USR'),
            el('span', { class: 'b-row-name' }, u.name),
            el(
              'div',
              { class: 'b-row-actions' },
              el('button', {
                type: 'button',
                class: 'btn btn-icon btn-sm btn-ghost',
                title: 'Delete saved synth sound',
                onClick: (e) => {
                  e.stopPropagation();
                  s.userGbaSynths = s.userGbaSynths.filter((x) => x.id !== u.id);
                  s.markDirty(`Delete Synth Sound: ${u.name}`);
                  s.emit('gbaSynth');
                },
              }, '×')
            )
          )
        );
      }
      const visiblePresets = cat === 'synth' ? GBA_SYNTH_PRESETS : GBA_SYNTH_PRESETS.slice(0, 6);
      for (const p of visiblePresets) {
        if (!this.matches(`${p.code} ${p.name} ${p.tag}`)) continue;
        items.push(
          el(
            'div',
            {
              class: `b-row${s.activeView === 'synth' && s.gbaSynth.presetId === p.id ? ' active' : ''}`,
              onClick: () => {
                s.loadGbaSynthPreset(p.id, { fire: true, switchView: true });
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, p.code),
            el('span', { class: 'b-row-name' }, p.name),
            el('span', { class: 'b-row-meta' }, p.tag)
          )
        );
      }
      if (items.length > 0 || cat === 'synth') {
        this.listEl.appendChild(
          el(
            'div',
            {},
            el(
              'div',
              { class: 'b-sec-head' },
              el('span', {}, `Synth (${GBA_SYNTH_PRESETS.length + (s.userGbaSynths?.length || 0)})`),
              el(
                'div',
                { style: { display: 'flex', gap: '3px' } },
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'Save current Synth sound to library',
                  onClick: () => s.saveGbaSynthToBank(s.gbaSynth.name || `Synth ${(s.userGbaSynths?.length || 0) + 1}`),
                }, 'Save'),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'Open Noise & Sound Synthesizer',
                  onClick: () => { s.setView('synth'); this.closeDrawerOnCompact(); },
                }, '↗')
              )
            ),
            el('div', { class: 'b-items' }, items)
          )
        );
      }
    }

    // 3. MODULAR PATCHES
    if (cat === 'all' || cat === 'patches') {
      const items = [];
      for (const p of FACTORY_PATCHES) {
        if (!this.matches(`${p.code} ${p.name}`)) continue;
        items.push(
          el(
            'div',
            {
              class: 'b-row',
              onClick: () => {
                s.loadFactoryPatch(p.id);
                s.setView('modular');
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, p.code),
            el('span', { class: 'b-row-name' }, p.name)
          )
        );
      }
      for (const u of s.userPatches) {
        if (!this.matches(u.name)) continue;
        items.push(
          el(
            'div',
            {
              class: 'b-row',
              onClick: () => {
                s.loadUserPatch(u.id);
                s.setView('modular');
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, 'USR'),
            el('span', { class: 'b-row-name' }, u.name),
            el(
              'div',
              { class: 'b-row-actions' },
              el('button', {
                type: 'button',
                class: 'btn btn-icon btn-sm btn-ghost',
                title: 'Delete saved patch',
                onClick: (e) => {
                  e.stopPropagation();
                  s.userPatches = s.userPatches.filter((x) => x.id !== u.id);
                  s.markDirty(`Delete Patch: ${u.name}`);
                  s.emit('rack');
                },
              }, '×')
            )
          )
        );
      }
      if (items.length > 0 || cat === 'patches') {
        this.listEl.appendChild(
          el(
            'div',
            {},
            el(
              'div',
              { class: 'b-sec-head' },
              el('span', {}, `Modular (${FACTORY_PATCHES.length + s.userPatches.length})`),
              el(
                'div',
                { style: { display: 'flex', gap: '3px' } },
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'Save current modular patch to library',
                  onClick: () => s.saveCurrentPatchToBank(`Patch ${s.userPatches.length + 1}`),
                }, 'Save'),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm btn-ghost',
                  title: 'New Init Starter Patch',
                  onClick: () => { s.loadInitPatch(); s.setView('modular'); this.closeDrawerOnCompact(); },
                }, '+')
              )
            ),
            el('div', { class: 'b-items' }, items)
          )
        );
      }
    }

    // 4. SFX BANK
    if (cat === 'all' || cat === 'sfx') {
      const items = [];
      s.sfxBank.forEach((fx, idx) => {
        if (!this.matches(`${fx.name} ${fx.tag}`)) return;
        const active = s.activeView === 'sfx' && s.activeSfxIdx === idx;
        items.push(
          el(
            'div',
            {
              class: `b-row${active ? ' active' : ''}`,
              onClick: () => {
                s.selectSfx(idx, { switchView: true, fire: true });
                this.closeDrawerOnCompact();
              },
            },
            el('span', { class: 'b-row-code' }, `FX${String(idx + 1).padStart(2, '0')}`),
            el('span', { class: 'b-row-name' }, fx.name),
            el('span', { class: 'b-row-meta' }, fx.tag.slice(0, 4)),
            el(
              'div',
              { class: 'b-row-actions' },
              el('button', {
                type: 'button',
                class: 'btn btn-icon btn-sm btn-ghost',
                title: 'Audition SFX',
                onClick: (e) => {
                  e.stopPropagation();
                  s.selectSfx(idx, { switchView: false, fire: true });
                },
              }, '▶'),
              s.sfxBank.length > 1
                ? el('button', {
                    type: 'button',
                    class: 'btn btn-icon btn-sm btn-ghost',
                    title: 'Delete SFX (Undoable)',
                    onClick: (e) => {
                      e.stopPropagation();
                      const removed = s.sfxBank[idx];
                      s.sfxBank.splice(idx, 1);
                      s.activeSfxIdx = Math.max(0, Math.min(s.sfxBank.length - 1, s.activeSfxIdx));
                      s.bridge.send({ type: 'sync_full_sfx', params: s.sfxBank[s.activeSfxIdx].params });
                      s.markDirty(`Delete SFX: ${removed.name}`);
                      s.emit('sfx');
                    },
                  }, '×')
                : null
            )
          )
        );
      });
      if (items.length > 0 || cat === 'sfx') {
        this.listEl.appendChild(
          el(
            'div',
            {},
            el(
              'div',
              { class: 'b-sec-head' },
              el('span', {}, `SFX (${s.sfxBank.length})`),
              el('button', {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                title: 'Create new blank SFX',
                onClick: () => { s.createNewSfx({ random: false }); s.setView('sfx'); this.closeDrawerOnCompact(); },
              }, '+')
            ),
            el('div', { class: 'b-items' }, items)
          )
        );
      }
    }

    // 5. 8-BIT SAMPLES (Draggable onto CH5/CH6 Track Headers or Modular Canvas!)
    if (cat === 'all' || cat === 'samples') {
      const items = [];
      s.samples.forEach((smp, idx) => {
        if (!this.matches(`SMP-0${idx + 1} ${smp.name}`)) return;
        const active = s.activeView === 'sampler' && s.activeSampleSlot === idx;
        const row = el(
          'div',
          {
            class: `b-row${active ? ' active' : ''}`,
            draggable: smp.active ? 'true' : 'false',
            onClick: () => {
              s.selectSample(idx, { switchView: true });
              this.closeDrawerOnCompact();
            },
            onDragstart: (e) => {
              e.dataTransfer.setData('application/x-studio-sample', String(idx));
              e.dataTransfer.effectAllowed = 'copy';
            },
          },
          el('span', { class: 'b-row-code' }, `S0${idx + 1}`),
          el('span', { class: 'b-row-name', style: { opacity: smp.active ? 1 : 0.45 } }, smp.name),
          el('span', { class: 'b-row-meta' }, smp.active ? `${smp.durationMs}ms` : '—'),
          smp.active
            ? el(
                'div',
                { class: 'b-row-actions' },
                el('button', {
                  type: 'button',
                  class: 'btn btn-icon btn-sm btn-ghost',
                  title: 'Audition sample',
                  onClick: (e) => {
                    e.stopPropagation();
                    this.bridge.fireLive({ type: 'sample_trigger', slot: idx, note: smp.rootNote || 60 });
                  },
                }, '▶')
              )
            : null
        );
        attachInfoHover(
          row,
          s,
          smp.active
            ? `SMP-0${idx + 1} "${smp.name}" (${smp.durationMs}ms) — Click to edit, or drag onto CH5 / CH6 track header`
            : `Empty sample slot SMP-0${idx + 1} — Click to import WAV, record mic, bounce, or generate`
        );
        items.push(row);
      });
      if (items.length > 0 || cat === 'samples') {
        this.listEl.appendChild(
          el(
            'div',
            {},
            el(
              'div',
              { class: 'b-sec-head' },
              el('span', {}, `Samples (${s.samples.filter((x) => x.active).length}/8)`),
              el('button', {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                title: 'Import .WAV / Audio File into Sample Bank',
                onClick: () => { this.closeDrawerOnCompact(); this.actions.importSampleFile(); },
              }, '+ Import')
            ),
            el('div', { class: 'b-items' }, items)
          )
        );
      }
    }
  }
}
