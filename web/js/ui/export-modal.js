// Unified Export Matrix Modal (Ctrl+E):
// - Music & Seamless Loops (.WAV w/ RIFF smpl chunk + 1-bar echo wrap)
// - Split Per-Channel Stems (.ZIP containing CH1..CH6 isolated WAVs)
// - Single SFX (.WAV) & Batch SFX Pack (.ZIP)
// - Synth / 8-Bit Sample Slot (.WAV w/ true loop_start/loop_end/root_note) & Modular Bounce (.WAV)
// - Direct Save to Workspace when local server workspace API is available

import { midiToName, PAT_NAMES, TRACK_SPECS } from '../core/specs.js';
import { buildZip, triggerDownload } from '../core/zip.js';
import { el } from './controls.js';

function slug(str) {
  return String(str || 'audio').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'audio';
}

function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + chunk)));
  }
  return btoa(bin);
}

export class ExportModal {
  constructor(mount, store, bridge, inputRouter, { onWorkspaceSaved = null } = {}) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;
    this.inputRouter = inputRouter;
    this.onWorkspaceSaved = onWorkspaceSaved;
    this.tab = 'music'; // music | sfx | sample
    this.workspaceAvailable = false;
    this.workspaceRoot = '';
  }

  async checkWorkspace() {
    try {
      const resp = await fetch('/api/workspace/list', { cache: 'no-cache' });
      if (!resp.ok) return;
      const data = await resp.json();
      this.workspaceAvailable = !!data?.available;
      this.workspaceRoot = data?.root || '';
    } catch {
      this.workspaceAvailable = false;
    }
  }

  async saveToWorkspace(rel, bytes) {
    const resp = await fetch('/api/workspace/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [{ rel, base64: bytesToBase64(bytes) }],
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    this.onWorkspaceSaved?.();
    return data.saved?.[0] || { rel };
  }

  open(defaultTab = null) {
    if (defaultTab) {
      this.tab = defaultTab === 'synth' ? 'sample' : defaultTab;
      this.defaultSampleSrc = defaultTab === 'synth' ? 'synth' : null;
    } else if (this.store.activeView === 'sfx') {
      this.tab = 'sfx';
      this.defaultSampleSrc = null;
    } else if (this.store.activeView === 'synth') {
      this.tab = 'sample';
      this.defaultSampleSrc = 'synth';
    } else if (this.store.activeView === 'sampler' || this.store.activeView === 'modular') {
      this.tab = 'sample';
      this.defaultSampleSrc = this.store.activeView;
    } else {
      this.tab = 'music';
      this.defaultSampleSrc = null;
    }
    this.mount.hidden = false;
    this.render();
    this.inputRouter.pushOverlay('export', () => this.close());
    this.checkWorkspace().then(() => {
      if (!this.mount.hidden) this.render();
    });
  }

  close() {
    this.mount.hidden = true;
    this.inputRouter.popOverlay('export');
  }

  render() {
    const s = this.store;
    this.mount.innerHTML = '';

    const tabs = el(
      'div',
      { class: 'seg-group' },
      [
        { id: 'music',  label: 'Music & Stems' },
        { id: 'sfx',    label: 'SFX & Pack (.zip)' },
        { id: 'sample', label: 'Synth / Sample / Mod' },
      ].map((t) =>
        el('button', {
          type: 'button',
          class: `seg-btn${this.tab === t.id ? ' active' : ''}`,
          onClick: () => { this.tab = t.id; this.render(); },
        }, t.label)
      )
    );

    const srSelect = el(
      'select',
      { class: 'daw-select' },
      el('option', { value: '44100' }, '44,100 Hz · Studio'),
      el('option', { value: '32768', selected: true }, '32,768 Hz · Hi-Fi 8-Bit'),
      el('option', { value: '22050' }, '22,050 Hz · Retro'),
      el('option', { value: '16384' }, '16,384 Hz · Lo-Fi DMA')
    );

    const chSelect = el(
      'select',
      { class: 'daw-select' },
      el('option', { value: '1', selected: this.tab === 'music' }, 'Stereo (2ch · Music)'),
      el('option', { value: '0', selected: this.tab !== 'music' }, 'Mono (1ch · Engine SFX)')
    );

    const loopCheck = el('input', { type: 'checkbox', checked: this.tab !== 'sfx' });
    const body = el('div', { class: 'modal-body' }, tabs);
    const footBtns = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });

    const projSlug = slug(s.projectName);

    if (this.tab === 'music') {
      const scopeSel = el(
        'select',
        { class: 'daw-select' },
        el('option', { value: 'song', selected: s.songMode }, `Full Song Arrangement (${s.song.songLen} bars)`),
        el('option', { value: 'pat', selected: !s.songMode }, `Active Pattern ${PAT_NAMES[s.song.activePattern]} (${s.song.stepCount} steps)`)
      );

      body.append(
        el('label', { class: 'form-row' }, el('span', {}, 'Music Range'), scopeSel),
        el('div', { class: 'form-grid-2' },
          el('label', { class: 'form-row' }, el('span', {}, 'Sample Rate'), srSelect),
          el('label', { class: 'form-row' }, el('span', {}, 'Channels'), chSelect)
        ),
        el('label', { class: 'check-row' }, loopCheck, el('span', {}, 'Embed RIFF smpl loop chunk & 1-bar seamless echo tail wrap'))
      );

      const renderMaster = () => {
        const sr = Number(srSelect.value);
        const stereo = chSelect.value === '1';
        const loop = loopCheck.checked;
        const isSong = scopeSel.value === 'song';
        const wav = this.bridge.exportWav({ exportMode: isSong ? 2 : 1, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: 0 });
        const fname = `${projSlug}_${isSong ? 'song' : `pat_${PAT_NAMES[s.song.activePattern].toLowerCase()}`}.wav`;
        return { wav, fname };
      };

      footBtns.append(
        el('button', {
          type: 'button',
          class: 'btn',
          onClick: () => {
            const sr = Number(srSelect.value);
            const stereo = chSelect.value === '1';
            const loop = loopCheck.checked;
            const isSong = scopeSel.value === 'song';
            const entries = [];
            for (let t = 0; t < 6; t++) {
              const arg = (isSong ? 256 : 0) | t;
              const wav = this.bridge.exportWav({ exportMode: 5, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: arg });
              entries.push({ name: `${projSlug}_${TRACK_SPECS[t].code.toLowerCase()}_${slug(TRACK_SPECS[t].name)}.wav`, data: wav });
            }
            const zipBytes = buildZip(entries);
            triggerDownload(zipBytes, `${projSlug}_stems.zip`, 'application/zip');
            s.toast(`Exported 6 isolated track stems (${(zipBytes.length / 1024).toFixed(0)} KB .zip)`, 'success');
            this.close();
          },
        }, 'Export 6 Stems (.zip)'),
        this.workspaceAvailable
          ? el('button', {
              type: 'button',
              class: 'btn sig-cyan-on',
              title: `Save directly to workspace (${this.workspaceRoot})`,
              onClick: async () => {
                try {
                  const { wav, fname } = renderMaster();
                  await this.saveToWorkspace(fname, wav);
                  s.toast(`Saved ${fname} directly to workspace`, 'success');
                  this.close();
                } catch (err) {
                  s.toast(`Workspace save failed: ${err.message}`, 'danger');
                }
              },
            }, 'Direct Save to Workspace')
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-solid',
          onClick: () => {
            const { wav, fname } = renderMaster();
            triggerDownload(wav, fname, 'audio/wav');
            s.toast(`Exported ${fname} (${(wav.length / 1024).toFixed(1)} KB)`, 'success');
            this.close();
          },
        }, 'Export Master .WAV')
      );
    } else if (this.tab === 'sfx') {
      const curFx = s.sfxBank[s.activeSfxIdx];
      body.append(
        el('div', { class: 'panel-block' },
          el('div', { class: 'panel-block-title' }, el('span', {}, `Active SFX: ${curFx?.name || 'None'}`), el('span', { class: 'badge-hw' }, curFx?.tag || 'SFX')),
          el('p', { style: { fontSize: '11px', color: 'var(--ink-secondary)' } }, `Project bank holds ${s.sfxBank.length} custom SFX. Batch export packages every SFX cleanly into one .zip archive.`)
        ),
        el('div', { class: 'form-grid-2' },
          el('label', { class: 'form-row' }, el('span', {}, 'Sample Rate'), srSelect),
          el('label', { class: 'form-row' }, el('span', {}, 'Channels'), chSelect)
        )
      );

      const renderActiveSfx = () => {
        const sr = Number(srSelect.value);
        const stereo = chSelect.value === '1';
        const wav = this.bridge.exportWav({ exportMode: 0, sampleRate: sr, stereo, loopChunk: false, noteOrArg: 62 });
        const fname = `${projSlug}_${slug(curFx?.name)}.wav`;
        return { wav, fname };
      };

      footBtns.append(
        el('button', {
          type: 'button',
          class: 'btn',
          onClick: () => {
            const sr = Number(srSelect.value);
            const stereo = chSelect.value === '1';
            const entries = [];
            const savedIdx = s.activeSfxIdx;
            for (let i = 0; i < s.sfxBank.length; i++) {
              const fx = s.sfxBank[i];
              this.bridge.applyLocal({ type: 'sync_full_sfx', params: fx.params });
              const wav = this.bridge.exportWav({ exportMode: 0, sampleRate: sr, stereo, loopChunk: false, noteOrArg: 62 });
              entries.push({ name: `${String(i + 1).padStart(2, '0')}_${slug(fx.name)}.wav`, data: wav });
            }
            if (s.sfxBank[savedIdx]) this.bridge.applyLocal({ type: 'sync_full_sfx', params: s.sfxBank[savedIdx].params });
            const zipBytes = buildZip(entries);
            triggerDownload(zipBytes, `${projSlug}_sfx_pack.zip`, 'application/zip');
            s.toast(`Exported ${entries.length} SFX in ${projSlug}_sfx_pack.zip`, 'success');
            this.close();
          },
        }, `Export All ${s.sfxBank.length} SFX (.zip)`),
        this.workspaceAvailable
          ? el('button', {
              type: 'button',
              class: 'btn sig-cyan-on',
              title: `Save directly to workspace (${this.workspaceRoot})`,
              onClick: async () => {
                try {
                  const { wav, fname } = renderActiveSfx();
                  await this.saveToWorkspace(fname, wav);
                  s.toast(`Saved ${fname} directly to workspace`, 'success');
                  this.close();
                } catch (err) {
                  s.toast(`Workspace save failed: ${err.message}`, 'danger');
                }
              },
            }, 'Direct Save to Workspace')
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-solid',
          onClick: () => {
            const { wav, fname } = renderActiveSfx();
            triggerDownload(wav, fname, 'audio/wav');
            s.toast(`Exported ${fname} (${(wav.length / 1024).toFixed(1)} KB)`, 'success');
            this.close();
          },
        }, 'Export Active SFX .WAV')
      );
    } else {
      const smp = s.samples[s.activeSampleSlot];
      const pick = this.defaultSampleSrc || (s.activeView === 'synth' ? 'synth' : (s.activeView === 'modular' ? 'modular' : 'sample'));
      const srcSel = el(
        'select',
        { class: 'daw-select' },
        el('option', { value: 'synth', selected: pick === 'synth' }, `Synth Sound (${s.gbaSynth?.name || 'Custom'})`),
        el('option', { value: 'sample', selected: pick === 'sample' }, `Active Sample Slot SMP-0${s.activeSampleSlot + 1} (${smp?.name || 'Empty'})`),
        el('option', { value: 'modular', selected: pick === 'modular' }, 'Modular Patchbay 1-Bar Bounce')
      );
      const noteInput = el('input', { type: 'number', class: 'daw-input', min: 24, max: 96, value: Math.round(s.gbaSynth?.params?.[14] || 60) });

      body.append(
        el('label', { class: 'form-row' }, el('span', {}, 'Source'), srcSel),
        el('div', { class: 'form-grid-2' },
          el('label', { class: 'form-row' }, el('span', {}, 'Sample Rate'), srSelect),
          el('label', { class: 'form-row' }, el('span', {}, 'Channels'), chSelect)
        ),
        el('label', { class: 'form-row' }, el('span', {}, `Bounce Note (MIDI 24–96, 62=${midiToName(62)})`), noteInput),
        el('label', { class: 'check-row' }, loopCheck, el('span', {}, 'Embed RIFF smpl loop markers & root unity note'))
      );

      const renderSource = () => {
        const sr = Number(srSelect.value);
        const stereo = chSelect.value === '1';
        const loop = loopCheck.checked;
        if (srcSel.value === 'synth') {
          const note = Math.max(24, Math.min(96, Number(noteInput.value) || 60));
          const wav = this.bridge.exportWav({ exportMode: 6, sampleRate: sr, stereo, loopChunk: false, noteOrArg: note });
          return { wav, fname: `${projSlug}_${slug(s.gbaSynth?.name || 'synth')}.wav`, detail: `${(wav.length / 1024).toFixed(1)} KB` };
        }
        if (srcSel.value === 'sample') {
          const wav = this.bridge.exportWav({ exportMode: 4, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: s.activeSampleSlot });
          return { wav, fname: `${projSlug}_${slug(smp?.name)}.wav`, detail: `smpl loop & root ${midiToName(smp?.rootNote ?? 60)}` };
        }
        const note = Math.max(24, Math.min(96, Number(noteInput.value) || 62));
        const wav = this.bridge.exportWav({ exportMode: 3, sampleRate: sr, stereo, loopChunk: loop, noteOrArg: note });
        return { wav, fname: `${projSlug}_modular_${slug(midiToName(note))}.wav`, detail: `${(wav.length / 1024).toFixed(1)} KB` };
      };

      footBtns.append(
        this.workspaceAvailable
          ? el('button', {
              type: 'button',
              class: 'btn sig-cyan-on',
              title: `Save directly to workspace (${this.workspaceRoot})`,
              onClick: async () => {
                try {
                  const { wav, fname } = renderSource();
                  await this.saveToWorkspace(fname, wav);
                  s.toast(`Saved ${fname} directly to workspace`, 'success');
                  this.close();
                } catch (err) {
                  s.toast(`Workspace save failed: ${err.message}`, 'danger');
                }
              },
            }, 'Direct Save to Workspace')
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-solid',
          onClick: () => {
            const { wav, fname, detail } = renderSource();
            triggerDownload(wav, fname, 'audio/wav');
            s.toast(`Exported ${fname} (${detail})`, 'success');
            this.close();
          },
        }, 'Export .WAV')
      );
    }

    const card = el(
      'div',
      { class: 'modal-card', onClick: (e) => e.stopPropagation() },
      el(
        'div',
        { class: 'modal-head' },
        el('div', {}, el('div', { class: 'modal-title' }, 'Export Matrix'), el('div', { class: 'modal-sub' }, '16-bit PCM RIFF/WAVE & PKZIP Encoder')),
        el('button', { type: 'button', class: 'btn btn-icon btn-ghost', onClick: () => this.close() }, '×')
      ),
      body,
      el('div', { class: 'modal-foot' }, el('button', { type: 'button', class: 'btn btn-ghost', onClick: () => this.close() }, 'Cancel'), footBtns)
    );
    this.mount.onclick = () => this.close();
    this.mount.appendChild(card);
  }
}
