// Full-Parity Audio Sequencer MCP Toolset + Resources.
// Routes every tool live to an open browser UI tab via SSE LiveUiBridge when connected,
// or falls back seamlessly to the native Node.js WebAssembly headless engine (`engine-controller.mjs`).
// Includes all 2026-2027 Post-Quantum Cryptography (`pqc_*`) tools.

import fs from 'node:fs';
import path from 'node:path';

export function createSequencerMcpToolset({ headlessEngine, liveUiBridge = null, pqcService = null }) {
  const workspace = headlessEngine.workspace;

  async function dispatchAction(action, args = {}) {
    // Workspace filesystem operations always execute directly on the Node host.
    if (action === 'workspace_list' || action === 'workspace_save' || action === 'workspace_read') {
      return headlessEngine.exec(action, args);
    }

    const useLive = liveUiBridge?.hasConnectedClient() && args?._target !== 'headless';
    if (useLive) {
      const res = await liveUiBridge.dispatch(action, args);
      return res && typeof res === 'object' ? { ...res, _executedOn: 'live-ui' } : res;
    }
    const res = await headlessEngine.exec(action, args);
    return res && typeof res === 'object' ? { ...res, _executedOn: 'headless-wasm' } : res;
  }

  function persistBinaryResultIfRequested(result, args = {}) {
    if (!result || !result.base64) return result;
    const out = { ...result };
    const buf = Buffer.from(result.base64, 'base64');

    if (args.outputPath && typeof args.outputPath === 'string') {
      const full = path.resolve(args.outputPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, buf);
      out.writtenPath = full;
    }

    if (args.workspaceRel && typeof args.workspaceRel === 'string') {
      const saved = workspace.saveFiles([{ rel: args.workspaceRel, base64: result.base64 }]);
      out.workspaceSaved = saved.saved?.[0] || null;
    }

    // Keep responses compact when written to disk unless caller explicitly requests base64
    if ((out.writtenPath || out.workspaceSaved) && args.includeBase64 !== true) {
      delete out.base64;
    } else if (args.includeBase64 === false) {
      delete out.base64;
    }
    return out;
  }

  const targetProp = {
    _target: {
      type: 'string',
      enum: ['auto', 'live', 'headless'],
      description: 'Execution target: auto (default, uses live browser tab if connected else headless WASM) or headless.',
    },
  };

  const t = (name, description, properties = {}, required = [], customHandler = null) => ({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: { ...properties, ...targetProp },
      ...(required.length ? { required } : {}),
    },
    handler: customHandler || ((args) => dispatchAction(name, args)),
  });

  const sequencerTools = [
    // ── 1. State & Project ──────────────────────────────────────────────────
    t('get_state', 'Read complete studio state summary: active view, lens, theme, selections, transport, BPM, song order, master bus, and asset counts.'),
    t('new_blank_project', 'Reset studio to a clean blank project (init modular patch, blank 4-bar song, single blank SFX).', {
      projectName: { type: 'string', description: 'Optional project name (default: untitled_01)' },
      bpm: { type: 'number', description: 'Initial tempo BPM (40-240, default 128)' },
    }),
    t('load_demo_project', 'Load the built-in multi-channel demo project (factory song, factory modular patch, 12 SFX presets).', {
      projectName: { type: 'string' },
    }),
    t('rename_project', 'Rename the current project (used for .seq.json and exported WAV/ZIP filenames).', {
      name: { type: 'string' },
    }, ['name']),
    t('export_project_json', 'Serialize the entire project (song, patterns, modular rack, synth, SFX bank, and lossless 16-bit PCM samples) to portable .seq.json.', {
      outputPath: { type: 'string', description: 'Optional absolute path to write the .seq.json file to disk' },
      workspaceRel: { type: 'string', description: 'Optional relative path inside the workspace directory (must end in .json)' },
    }, [], async (args) => {
      const res = await dispatchAction('export_project_json', args);
      if (res?.json) {
        if (args.outputPath) {
          const full = path.resolve(args.outputPath);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, res.json, 'utf8');
          res.writtenPath = full;
        }
        if (args.workspaceRel) {
          res.workspaceSaved = workspace.saveFiles([{ rel: args.workspaceRel, text: res.json }]).saved?.[0];
        }
      }
      return res;
    }),
    t('load_project_json', 'Restore a complete project from .seq.json string or parsed object (or from a workspaceRel path).', {
      json: { type: 'string', description: 'Raw JSON string of a .seq.json project' },
      project: { type: 'object', description: 'Parsed project JSON object' },
      workspaceRel: { type: 'string', description: 'Optional relative path of a .json project in the workspace' },
    }, [], async (args) => {
      let nextArgs = args;
      if (args.workspaceRel && !args.json && !args.project) {
        const read = workspace.readFile(args.workspaceRel, 'utf8');
        nextArgs = { ...args, json: read.content };
      }
      return dispatchAction('load_project_json', nextArgs);
    }),
    t('undo', 'Undo the last studio edit (restores song, modular rack, synth, SFX, and samples atomically).'),
    t('redo', 'Redo the last undone edit.'),
    t('get_history', 'List all undo history snapshots with indices, labels, and timestamps.'),
    t('jump_to_history', 'Jump directly to a specific undo history milestone by index.', {
      index: { type: 'integer', minimum: 0 },
    }, ['index']),
    t('workspace_list', 'List audio and project files (.wav, .json, .zip, .ogg) in the local workspace directory.'),
    t('workspace_save', 'Write one or more files (.wav, .json, .zip, .ogg) safely into the local workspace directory.', {
      rel: { type: 'string', description: 'Relative file path within workspace' },
      text: { type: 'string', description: 'UTF-8 text content' },
      base64: { type: 'string', description: 'Base64-encoded binary content' },
      files: {
        type: 'array',
        items: {
          type: 'object',
          required: ['rel'],
          properties: {
            rel: { type: 'string' },
            text: { type: 'string' },
            base64: { type: 'string' },
          },
        },
      },
    }),
    t('workspace_read', 'Read a file from the local workspace directory as UTF-8 text or base64.', {
      rel: { type: 'string' },
      encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'Default utf8' },
    }, ['rel']),

    // ── 2. UI & Navigation ──────────────────────────────────────────────────
    t('ui_set_view', 'Switch active studio workspace tab.', {
      view: { type: 'string', enum: ['compose', 'synth', 'modular', 'sfx', 'sampler', 'mixer'] },
    }, ['view']),
    t('ui_set_note_lens', 'Switch the Compose note editor lens.', {
      lens: { type: 'string', enum: ['piano', 'step', 'tracker'] },
    }, ['lens']),
    t('ui_set_theme', 'Switch studio color polarity between Obsidian Dark and Chalk Light.', {
      theme: { type: 'string', enum: ['dark', 'light'] },
    }, ['theme']),
    t('ui_toggle_browser', 'Show, hide, or toggle the left Library browser rail.', {
      open: { type: 'boolean', description: 'Omit to toggle' },
    }),
    t('ui_toggle_inspector', 'Show, hide, or toggle the right Context Inspector rail.', {
      open: { type: 'boolean', description: 'Omit to toggle' },
    }),
    t('ui_toggle_device_strip', 'Expand, collapse, or toggle the bottom Track Device Strip in Compose view.', {
      open: { type: 'boolean', description: 'Omit to toggle' },
    }),
    t('ui_toggle_piano_drawer', 'Show, hide, or toggle the bottom 2-octave playable Piano Keyboard Drawer.', {
      open: { type: 'boolean', description: 'Omit to toggle' },
    }),
    t('ui_set_typing_piano', 'Arm or mute QWERTY computer-keyboard-to-piano note playing.', {
      armed: { type: 'boolean' },
    }, ['armed']),
    t('ui_set_piano_options', 'Configure Piano Roll scale highlighting, fold mode, ghost notes, and expression sub-lane.', {
      scaleName: { type: 'string', description: 'e.g. D Minor, F Minor, E Minor, C Minor, A Minor, C Major, D Dorian, D Pentatonic, Chromatic' },
      foldScale: { type: 'boolean' },
      showGhostNotes: { type: 'boolean' },
      pianoSubLane: { type: 'string', enum: ['vel', 'fx', 'none'] },
    }),
    t('ui_select_track', 'Select active sequencer channel CH1..CH6 (0=Pulse 1, 1=Pulse 2, 2=Wave RAM, 3=Noise, 4=Direct A, 5=Direct B).', {
      trk: { type: 'integer', minimum: 0, maximum: 5 },
    }, ['trk']),
    t('ui_select_step', 'Select a specific pattern step to inspect/edit its Pitch, Velocity, Gate, and FX Lock (or pass clear=true).', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      stp: { type: 'integer', minimum: 0, maximum: 31 },
      clear: { type: 'boolean' },
    }),
    t('ui_select_module', 'Select a module node in Modular view by slot index (0..23) or null to deselect.', {
      slot: { type: ['integer', 'null'] },
    }),
    t('ui_select_cable', 'Select a modular patch cable by key ("srcMod:srcPort->dstMod:dstPort") or null to deselect.', {
      key: { type: ['string', 'null'] },
    }),
    t('ui_set_octave', 'Set the QWERTY and Piano Drawer base octave (1..6).', {
      octave: { type: 'integer', minimum: 1, maximum: 6 },
    }, ['octave']),

    // ── 3. Transport & Live Performance ─────────────────────────────────────
    t('transport_set', 'Configure global transport: playing, songMode, loopEnabled, BPM (40-240), swing (0-0.45), activePattern (0-7), stepCount (4-32), loop bars.', {
      playing: { type: 'boolean' },
      resetOnPlay: { type: 'boolean' },
      songMode: { type: 'boolean' },
      loopEnabled: { type: 'boolean' },
      bpm: { type: 'number', minimum: 40, maximum: 240 },
      swing: { type: 'number', minimum: 0, maximum: 0.45 },
      activePattern: { type: 'integer', minimum: 0, maximum: 7 },
      stepCount: { type: 'integer', minimum: 4, maximum: 32 },
      loopStartBar: { type: 'integer', minimum: 0, maximum: 31 },
      loopEndBar: { type: 'integer', minimum: 1, maximum: 32 },
    }),
    t('transport_play', 'Start playback immediately (arms Web Audio automatically in live UI).', {
      songMode: { type: 'boolean' },
      reset: { type: 'boolean' },
    }),
    t('transport_stop', 'Stop playback and optionally return playhead to loop start.', {
      returnToStart: { type: 'boolean', description: 'Default true' },
    }),
    t('transport_seek', 'Seek the sequencer playhead to a specific bar (0..31) and step (0..31).', {
      bar: { type: 'integer', minimum: 0, maximum: 31 },
      step: { type: 'integer', minimum: 0, maximum: 31 },
    }),
    t('transport_panic', 'Emergency silence: stops transport, releases all held notes, disables synth drone hold, clears clip indicators.'),
    t('live_note_on', 'Trigger a live MIDI note-on on the active keyboard target.', {
      note: { type: 'number', minimum: 0, maximum: 127 },
      velocity: { type: 'number', minimum: 0, maximum: 1, description: 'Normalized velocity 0..1 (default 0.9)' },
    }, ['note']),
    t('live_note_off', 'Release a held live MIDI note (or omit note / pass -1 to release all).', {
      note: { type: 'number' },
    }),
    t('live_preview_step', 'Audition a single pattern step with its track synthesis, FX, and tick table.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      stp: { type: 'integer', minimum: 0, maximum: 31 },
      durMs: { type: 'number', description: 'Preview duration in ms (default 180)' },
    }, ['stp']),
    t('live_preview_note', 'Audition a MIDI pitch on any sequencer track CH1..CH6.', {
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      note: { type: 'number', minimum: 0, maximum: 127 },
      vel: { type: 'number', minimum: 0, maximum: 1 },
      durMs: { type: 'number' },
    }, ['note']),

    // ── 4. Song, Arrangement, Patterns & Notes ──────────────────────────────
    t('song_load_factory', 'Load a built-in factory song (0=Pulse Drive 136 BPM, 1=Ambient Grid 108 BPM, 2=Fast Lead 158 BPM).', {
      songId: { type: 'integer', minimum: 0, maximum: 2 },
    }, ['songId']),
    t('song_new_blank', 'Create a new blank 4-bar song at the given BPM.', {
      bpm: { type: 'number', minimum: 40, maximum: 240 },
    }),
    t('song_save_to_bank', 'Save a snapshot of the current song into the project song library.', {
      name: { type: 'string' },
    }),
    t('song_load_from_bank', 'Load a previously saved user song from the project library by id, name, or index.', {
      id: { type: 'string' },
      name: { type: 'string' },
      index: { type: 'integer', minimum: 0 },
    }),
    t('song_set_order_slot', 'Assign Pattern A..H (0..7) to an arrangement bar slot (0..31), optionally updating song length.', {
      bar: { type: 'integer', minimum: 0, maximum: 31 },
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      songLen: { type: 'integer', minimum: 1, maximum: 32 },
    }, ['bar', 'pat']),
    t('song_set_length', 'Set total arrangement length in bars (1..32).', {
      songLen: { type: 'integer', minimum: 1, maximum: 32 },
    }, ['songLen']),
    t('song_set_loop_bars', 'Set arrangement loop brace start and end bars.', {
      startBar: { type: 'integer', minimum: 0, maximum: 31 },
      endBar: { type: 'integer', minimum: 1, maximum: 32 },
    }, ['startBar', 'endBar']),
    t('pattern_copy', 'Copy all 6 tracks and FX from pattern src (0..7) to pattern dst (0..7).', {
      src: { type: 'integer', minimum: 0, maximum: 7 },
      dst: { type: 'integer', minimum: 0, maximum: 7 },
    }, ['src', 'dst']),
    t('pattern_clear', 'Clear all notes and FX in pattern pat (0..7, default active pattern).', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
    }),
    t('track_clear', 'Clear all steps and FX on a single track in a pattern.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
    }),
    t('track_transpose', 'Transpose all active notes on a track within a pattern by +/- semitones.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      semitones: { type: 'integer', minimum: -48, maximum: 48 },
    }, ['semitones']),
    t('pattern_mutate', 'Procedurally mutate or generate musical notes on a track in a pattern.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      density: { type: 'number', minimum: 0.05, maximum: 1, description: 'Mutation density 0.05..1 (default 0.35)' },
    }),
    t('step_set', 'Set or update a single sequencer step (active, MIDI note 0..127, velocity 1..127, gate 1..16, accent, optional fxCmd/fxVal).', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      stp: { type: 'integer', minimum: 0, maximum: 31 },
      active: { type: 'boolean' },
      note: { type: 'integer', minimum: 0, maximum: 127 },
      vel: { type: 'integer', minimum: 1, maximum: 127 },
      gate: { type: 'integer', minimum: 1, maximum: 16 },
      accent: { type: 'boolean' },
      fxCmd: { type: 'integer', minimum: 0, maximum: 7 },
      fxVal: { type: 'integer', minimum: 0, maximum: 255 },
    }, ['stp']),
    t('step_set_batch', 'Write many sequencer steps in one fast atomic operation (ideal for composing melodies, chords, basslines, or drum beats).', {
      pat: { type: 'integer', minimum: 0, maximum: 7, description: 'Default pattern for entries without pat' },
      trk: { type: 'integer', minimum: 0, maximum: 5, description: 'Default track for entries without trk' },
      steps: {
        type: 'array',
        items: {
          type: 'object',
          required: ['stp'],
          properties: {
            pat: { type: 'integer', minimum: 0, maximum: 7 },
            trk: { type: 'integer', minimum: 0, maximum: 5 },
            stp: { type: 'integer', minimum: 0, maximum: 31 },
            active: { type: 'boolean' },
            note: { type: 'integer', minimum: 0, maximum: 127 },
            vel: { type: 'integer', minimum: 1, maximum: 127 },
            gate: { type: 'integer', minimum: 1, maximum: 16 },
            accent: { type: 'boolean' },
            fxCmd: { type: 'integer', minimum: 0, maximum: 7 },
            fxVal: { type: 'integer', minimum: 0, maximum: 255 },
          },
        },
      },
    }, ['steps']),
    t('step_clear', 'Clear a single step note and FX.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      stp: { type: 'integer', minimum: 0, maximum: 31 },
    }, ['stp']),
    t('step_set_fx', 'Set per-step tracker FX command (0=None, 1=Slide P, 2=Vibrato V, 3=Chord C, 4=Retrig R, 5=Kill K, 6=Pan O, 7=Table T) and 0..255 hex value.', {
      pat: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      stp: { type: 'integer', minimum: 0, maximum: 31 },
      fxCmd: { type: 'integer', minimum: 0, maximum: 7 },
      fxVal: { type: 'integer', minimum: 0, maximum: 255 },
    }, ['stp', 'fxCmd']),
    t('table_set_row', 'Edit a row (0..15) of a 60 Hz Tick Table (tid 0..3): vol (0..15 or 255=hold), transpose (-24..24), shape (0..7 or 255=hold), hop (0..15, 254=kill, 255=next).', {
      tid: { type: 'integer', minimum: 0, maximum: 3 },
      row: { type: 'integer', minimum: 0, maximum: 15 },
      vol: { type: 'integer', minimum: 0, maximum: 255 },
      transpose: { type: 'integer', minimum: -24, maximum: 24 },
      shape: { type: 'integer', minimum: 0, maximum: 255 },
      hop: { type: 'integer', minimum: 0, maximum: 255 },
    }, ['tid', 'row']),
    t('track_set_params', 'Configure channel parameters on CH1..CH6 (volume, pan, mute, solo, rackLink, p0..p4 synth params, defaultTable -1..3).', {
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      volume: { type: 'number', minimum: 0, maximum: 1.4 },
      pan: { type: 'number', minimum: -1, maximum: 1 },
      mute: { type: 'boolean' },
      solo: { type: 'boolean' },
      rackLink: { type: 'boolean' },
      p0: { type: 'number' },
      p1: { type: 'number' },
      p2: { type: 'number' },
      p3: { type: 'number' },
      p4: { type: 'number' },
      defaultTable: { type: 'integer', minimum: -1, maximum: 3 },
    }, ['trk']),
    t('ch3_set_wave_ram', 'Set CH3 32-step x 4-bit Wave RAM either as a full 32-element array (0..15) or a single stepIdx + val4.', {
      wave: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 15 }, minItems: 32, maxItems: 32 },
      stepIdx: { type: 'integer', minimum: 0, maximum: 31 },
      val4: { type: 'integer', minimum: 0, maximum: 15 },
    }),
    t('ch3_wave_op', 'Apply wavetable transform op to CH3 Wave RAM (0=Invert, 1=Shift, 2=Smooth, 3=Drive, 4=Mutate).', {
      op: { type: 'integer', minimum: 0, maximum: 4 },
      seed: { type: 'integer' },
    }, ['op']),

    // ── 5. Dedicated Noise/Sound Synth (`Synth` view) ───────────────────────
    t('synth_load_preset', 'Load one of 16 curated Synth presets (0=Init Pulse .. 15=Deep Roar).', {
      presetId: { type: 'integer', minimum: 0, maximum: 15 },
      trigger: { type: 'boolean', description: 'Trigger audition immediately (default true)' },
    }, ['presetId']),
    t('synth_set_param', 'Set a single Synth parameter by index (0..37).', {
      paramId: { type: 'integer', minimum: 0, maximum: 37 },
      value: { type: 'number' },
    }, ['paramId', 'value']),
    t('synth_set_params_batch', 'Set multiple Synth parameters (0..37) at once via array or index-value map.', {
      params: { description: 'Array of up to 38 floats or object mapping param index -> float value' },
    }, ['params']),
    t('synth_set_wave_ram', 'Set Synth 32-step x 4-bit Wave RAM (full 32-element array 0..15, or stepIdx + val4).', {
      wave: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 15 }, minItems: 32, maxItems: 32 },
      stepIdx: { type: 'integer', minimum: 0, maximum: 31 },
      val4: { type: 'integer', minimum: 0, maximum: 15 },
    }),
    t('synth_wave_op', 'Apply transform op to Synth Wave RAM (0=Invert, 1=Shift, 2=Smooth, 3=Drive, 4=Mutate).', {
      op: { type: 'integer', minimum: 0, maximum: 4 },
      seed: { type: 'integer' },
    }, ['op']),
    t('synth_mutate', 'Mutate current Synth parameters to explore nearby variations.', {
      seed: { type: 'integer' },
    }),
    t('synth_randomize', 'Synthesize a fresh random Synth patch.', {
      seed: { type: 'integer' },
    }),
    t('synth_trigger', 'Trigger a one-shot note on the dedicated Synth engine (note=0 uses patch base pitch).', {
      note: { type: 'number', minimum: 0, maximum: 127 },
    }),
    t('synth_set_hold', 'Latch or release continuous Hold Drone gate on the dedicated Synth.', {
      on: { type: 'boolean' },
    }, ['on']),
    t('synth_save_to_bank', 'Save current Synth sound into the project library.', {
      name: { type: 'string' },
    }),
    t('synth_load_from_bank', 'Load a saved Synth sound from the project library by id, name, or index.', {
      id: { type: 'string' },
      name: { type: 'string' },
      index: { type: 'integer', minimum: 0 },
    }),
    t('synth_bounce_to_sample', 'Render/bake the current Synth sound into an 8-bit sample slot (0..7), optionally assigning to CH5 (4) or CH6 (5).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      assignTrack: { type: 'integer', enum: [4, 5] },
    }),

    // ── 6. Modular Patchbay (`Modular` view) ────────────────────────────────
    t('modular_load_factory', 'Load a factory modular patch (0=Lead Pulse, 1=Direct FM, 2=Sub Drone, 3=Bass Lead, 4=Noise Rig).', {
      presetId: { type: 'integer', minimum: 0, maximum: 4 },
    }, ['presetId']),
    t('modular_load_init', 'Load minimal starter Init modular patch.'),
    t('modular_clear', 'Clear all modules and cables from the modular patchbay.'),
    t('modular_add_module', 'Add a module to the modular patchbay (0=Clock, 1=Pulse1, 2=Pulse2, 3=WaveRAM, 4=Noise, 5=DMA, 6=ADSR, 7=LFO, 8=SVF, 9=DAC, 10=Echo, 11=MasterMixer).', {
      kind: { type: 'integer', minimum: 0, maximum: 11 },
      slot: { type: 'integer', minimum: 0, maximum: 23, description: 'Optional explicit slot index' },
      x: { type: 'number' },
      y: { type: 'number' },
    }, ['kind']),
    t('modular_remove_module', 'Remove a module (and its attached cables) by slot index (0..23).', {
      slot: { type: 'integer', minimum: 0, maximum: 23 },
    }, ['slot']),
    t('modular_move_module', 'Move a modular node card to canvas world coordinates (x, y).', {
      slot: { type: 'integer', minimum: 0, maximum: 23 },
      x: { type: 'number' },
      y: { type: 'number' },
    }, ['slot', 'x', 'y']),
    t('modular_set_param', 'Set a parameter (0..7) on a modular node slot (0..23).', {
      slot: { type: 'integer', minimum: 0, maximum: 23 },
      paramIdx: { type: 'integer', minimum: 0, maximum: 7 },
      value: { type: 'number' },
    }, ['slot', 'paramIdx', 'value']),
    t('modular_set_wave_ram', 'Set 32x4-bit Wave RAM on a Wave RAM module slot (kind=3).', {
      slot: { type: 'integer', minimum: 0, maximum: 23 },
      wave: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 15 }, minItems: 32, maxItems: 32 },
      stepIdx: { type: 'integer', minimum: 0, maximum: 31 },
      val4: { type: 'integer', minimum: 0, maximum: 15 },
    }, ['slot']),
    t('modular_wave_op', 'Apply Wave RAM transform op (0..4) on a Wave RAM module slot.', {
      slot: { type: 'integer', minimum: 0, maximum: 23 },
      op: { type: 'integer', minimum: 0, maximum: 4 },
      seed: { type: 'integer' },
    }, ['slot', 'op']),
    t('modular_connect', 'Connect or update attenuverter gain (-2..+2) on a patch cable between two module ports.', {
      srcMod: { type: 'integer', minimum: 0, maximum: 23 },
      srcPort: { type: 'integer', minimum: 0, maximum: 7 },
      dstMod: { type: 'integer', minimum: 0, maximum: 23 },
      dstPort: { type: 'integer', minimum: 0, maximum: 7 },
      amount: { type: 'number', minimum: -2, maximum: 2, description: 'Attenuverter gain (default 1.0)' },
    }, ['srcMod', 'srcPort', 'dstMod', 'dstPort']),
    t('modular_disconnect', 'Disconnect a patch cable between srcMod:srcPort and dstMod:dstPort.', {
      srcMod: { type: 'integer', minimum: 0, maximum: 23 },
      srcPort: { type: 'integer', minimum: 0, maximum: 7 },
      dstMod: { type: 'integer', minimum: 0, maximum: 23 },
      dstPort: { type: 'integer', minimum: 0, maximum: 7 },
    }, ['srcMod', 'srcPort', 'dstMod', 'dstPort']),
    t('modular_auto_layout', 'Cleanly auto-arrange all modular nodes into GEN/MOD/FX/OUT lanes.'),
    t('modular_save_to_bank', 'Save current modular patch into the project library.', {
      name: { type: 'string' },
    }),
    t('modular_load_from_bank', 'Load a saved modular patch from the project library by id, name, or index.', {
      id: { type: 'string' },
      name: { type: 'string' },
      index: { type: 'integer', minimum: 0 },
    }),
    t('modular_bounce_to_sample', 'Bounce a 1-bar note from the Modular Rack into an 8-bit sample slot (0..7).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      midiNote: { type: 'integer', minimum: 24, maximum: 96, description: 'MIDI pitch to bounce (default 60)' },
    }),

    // ── 7. SFX Studio (`SFX` view) ──────────────────────────────────────────
    t('sfx_select', 'Select an SFX slot in the project SFX bank by index.', {
      index: { type: 'integer', minimum: 0 },
      trigger: { type: 'boolean' },
    }, ['index']),
    t('sfx_create', 'Create a new SFX in the bank (blank, from archetype presetId 0..11, or random=true).', {
      presetId: { type: 'integer', minimum: 0, maximum: 11 },
      random: { type: 'boolean' },
      mutate: { type: 'boolean', description: 'Apply slight mutation when creating from presetId (default true)' },
      name: { type: 'string' },
      tag: { type: 'string' },
      seed: { type: 'integer' },
    }),
    t('sfx_delete', 'Delete an SFX from the bank by index (defaults to active SFX; keeps at least 1).', {
      index: { type: 'integer', minimum: 0 },
    }),
    t('sfx_rename', 'Rename and/or re-tag an SFX in the bank.', {
      index: { type: 'integer', minimum: 0 },
      name: { type: 'string' },
      tag: { type: 'string' },
    }),
    t('sfx_set_param', 'Set one parameter (0..19) on the active SFX.', {
      paramId: { type: 'integer', minimum: 0, maximum: 19 },
      value: { type: 'number' },
    }, ['paramId', 'value']),
    t('sfx_set_params_batch', 'Set multiple parameters (0..19) on the active SFX in one call.', {
      params: { description: 'Array of up to 20 floats or object mapping paramId -> float value' },
    }, ['params']),
    t('sfx_load_preset', 'Load archetype preset (0..11) into the active SFX slot.', {
      presetId: { type: 'integer', minimum: 0, maximum: 11 },
    }, ['presetId']),
    t('sfx_mutate', 'Mutate the active SFX parameters.', {
      seed: { type: 'integer' },
    }),
    t('sfx_randomize', 'Randomize the active SFX parameters.', {
      seed: { type: 'integer' },
    }),
    t('sfx_trigger', 'Audition/fire the active SFX immediately.'),
    t('sfx_bounce_to_sample', 'Bounce the active SFX into an 8-bit sample slot (0..7).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
    }),
    t('sfx_send_to_rack', 'Convert the active SFX into a full patch in the Modular Patchbay.'),

    // ── 8. 8-Bit Sampler (`Sampler` view) ───────────────────────────────────
    t('sampler_select_slot', 'Select active 8-bit sample bank slot (0..7).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
    }, ['slot']),
    t('sampler_rename', 'Rename a sample slot (0..7).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      name: { type: 'string' },
    }, ['name']),
    t('sampler_generate', 'Generate a procedural 8-bit sample in a slot (0=Kick, 1=Snare, 2=Hi-Hat, 3=Sub Bass, 4=FM Bell, 5=Brass, 6=Laser, 7=Explosion).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      kind: { type: 'integer', minimum: 0, maximum: 7 },
      name: { type: 'string' },
    }, ['kind']),
    t('sampler_load_pcm', 'Load audio PCM into a sample slot from either base64-encoded WAV (wavBase64) or raw float array (pcm + sampleRate).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      wavBase64: { type: 'string', description: 'Base64-encoded RIFF/WAVE file' },
      pcm: { type: 'array', items: { type: 'number' }, description: 'Normalized mono float samples (-1..1)' },
      sampleRate: { type: 'number', description: 'Sample rate in Hz when passing raw pcm array (default 22050)' },
      name: { type: 'string' },
    }),
    t('sampler_set_param', 'Configure sample slot playback/hardware parameters (trimStart, trimEnd, loopEnabled, loopStart, loopEnd, rootNote, gbaBits, gbaRate, gain, reverse, or paramId+value).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      paramId: { type: 'integer', minimum: 0, maximum: 9 },
      value: { type: 'number' },
      trimStart: { type: 'number', minimum: 0, maximum: 0.98 },
      trimEnd: { type: 'number', minimum: 0.02, maximum: 1 },
      loopEnabled: { type: 'boolean' },
      loopStart: { type: 'number', minimum: 0, maximum: 0.98 },
      loopEnd: { type: 'number', minimum: 0.02, maximum: 1 },
      rootNote: { type: 'integer', minimum: 24, maximum: 96 },
      gbaBits: { type: 'number', minimum: 3, maximum: 16 },
      gbaRate: { type: 'number', minimum: 4000, maximum: 44100 },
      gain: { type: 'number', minimum: 0.1, maximum: 2 },
      reverse: { type: 'boolean' },
    }),
    t('sampler_process', 'Run destructive sample processing on a slot: 0/"normalize", 1/"reverse", 2/"crop"/"trim", 3/"clear", 4/"fadeOut".', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      op: { description: '0/normalize, 1/reverse, 2/crop/trim, 3/clear, or 4/fadeOut' },
    }, ['op']),
    t('sampler_trigger', 'Audition a sample slot at an optional MIDI pitch.', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      note: { type: 'number', minimum: 0, maximum: 127 },
    }),
    t('sampler_assign_to_track', 'Assign a sample slot (0..7) to Direct Sound channel CH5 (trk=4) or CH6 (trk=5).', {
      slot: { type: 'integer', minimum: 0, maximum: 7 },
      trk: { type: 'integer', enum: [4, 5] },
    }, ['trk']),

    // ── 9. Mixer & Master Bus (`Mixer` view) ────────────────────────────────
    t('mixer_set_master', 'Configure global Master Bus controls: masterGain (0..1.5), echoMix (0..0.65), gbaBits (4..16), gbaRate (6000..44100), swing (0..0.45).', {
      masterGain: { type: 'number', minimum: 0, maximum: 1.5 },
      echoMix: { type: 'number', minimum: 0, maximum: 0.65 },
      gbaBits: { type: 'number', minimum: 4, maximum: 16 },
      gbaRate: { type: 'number', minimum: 6000, maximum: 44100 },
      swing: { type: 'number', minimum: 0, maximum: 0.45 },
    }),
    t('mixer_set_channel', 'Set volume (0..1.4), stereo pan (-1..1), mute, or solo on mixer channel CH1..CH6 (trk 0..5).', {
      trk: { type: 'integer', minimum: 0, maximum: 5 },
      volume: { type: 'number', minimum: 0, maximum: 1.4 },
      pan: { type: 'number', minimum: -1, maximum: 1 },
      mute: { type: 'boolean' },
      solo: { type: 'boolean' },
    }, ['trk']),

    // ── 10. Exports & Audio Render ──────────────────────────────────────────
    t('export_wav', 'Render 16-bit PCM RIFF/WAVE audio natively via WASM for any mode: sfx, pattern, song, modular, sample, stem, or synth. Supports optional RIFF smpl loop chunk, disk outputPath, or workspaceRel save.', {
      mode: { type: 'string', enum: ['sfx', 'pattern', 'song', 'modular', 'sample', 'stem', 'synth'], description: 'Export source mode (default pattern)' },
      sampleRate: { type: 'integer', enum: [16384, 22050, 32768, 44100, 48000], description: 'Output sample rate (default 32768)' },
      stereo: { type: 'boolean', description: 'Stereo 2ch (true) or Mono 1ch (false)' },
      loopChunk: { type: 'boolean', description: 'Embed RIFF smpl loop markers & seamless tail wrap' },
      noteOrArg: { type: 'integer', description: 'MIDI note for modular/synth bounce, slot for sample, or raw arg' },
      trk: { type: 'integer', minimum: 0, maximum: 5, description: 'Channel index 0..5 when mode="stem"' },
      isSong: { type: 'boolean', description: 'Render full song arrangement when mode="stem"' },
      slot: { type: 'integer', minimum: 0, maximum: 7, description: 'Sample slot 0..7 when mode="sample"' },
      outputPath: { type: 'string', description: 'Optional absolute path on disk to save the .wav file' },
      workspaceRel: { type: 'string', description: 'Optional relative filename inside workspace (must end in .wav)' },
      includeBase64: { type: 'boolean', description: 'Include base64 WAV payload in tool output (defaults true unless written to disk)' },
    }, [], async (args) => {
      const res = await dispatchAction('export_wav', args);
      return persistBinaryResultIfRequested(res, args);
    }),
    t('export_stems_zip', 'Render all 6 isolated channel stems (CH1..CH6) as WAVs packed into a single PKZIP archive.', {
      isSong: { type: 'boolean', description: 'Render full song arrangement (true) or active pattern (false)' },
      sampleRate: { type: 'integer', enum: [16384, 22050, 32768, 44100, 48000] },
      stereo: { type: 'boolean' },
      loopChunk: { type: 'boolean' },
      outputPath: { type: 'string' },
      workspaceRel: { type: 'string' },
      includeBase64: { type: 'boolean' },
    }, [], async (args) => {
      const res = await dispatchAction('export_stems_zip', args);
      return persistBinaryResultIfRequested(res, args);
    }),
    t('export_sfx_pack_zip', 'Render every SFX in the project bank as WAVs packed into a single PKZIP archive.', {
      sampleRate: { type: 'integer', enum: [16384, 22050, 32768, 44100, 48000] },
      stereo: { type: 'boolean' },
      outputPath: { type: 'string' },
      workspaceRel: { type: 'string' },
      includeBase64: { type: 'boolean' },
    }, [], async (args) => {
      const res = await dispatchAction('export_sfx_pack_zip', args);
      return persistBinaryResultIfRequested(res, args);
    }),
  ];

  const pqcTools = pqcService ? pqcService.getMcpTools() : [];
  const tools = [...sequencerTools, ...pqcTools];

  const resources = [
    { uri: 'sequencer://state', name: 'Studio State Summary', description: 'Active view, transport, selections, master bus, and counts', mimeType: 'application/json' },
    { uri: 'sequencer://song', name: 'Song & Patterns', description: 'Full 6-channel song arrangement, 8 patterns A-H, tick tables, and CH3 Wave RAM', mimeType: 'application/json' },
    { uri: 'sequencer://rack', name: 'Modular Patchbay', description: 'Active modular nodes, parameters, positions, and patch cables', mimeType: 'application/json' },
    { uri: 'sequencer://sfx', name: 'SFX Bank', description: 'All project SFX entries, parameters, and take history', mimeType: 'application/json' },
    { uri: 'sequencer://samples', name: '8-Bit Sample Bank', description: 'Metadata for all 8 sample slots (trim, loop, quantization, root note)', mimeType: 'application/json' },
    { uri: 'sequencer://synth', name: 'Noise & Sound Synth', description: 'Active 38-parameter Synth patch and 32x4-bit Wave RAM', mimeType: 'application/json' },
    { uri: 'sequencer://pqc/public-bundle', name: 'Post-Quantum Public Key Bundle', description: 'Active FIPS 203/204/205 & Hybrid public keys with SHA3-256 fingerprints', mimeType: 'application/json' },
  ];

  async function readResource(uri) {
    if (uri === 'sequencer://pqc/public-bundle') {
      const bundle = pqcService ? pqcService.keystore.exportPublicBundle() : { keys: [] };
      return [{ uri, mimeType: 'application/json', text: JSON.stringify(bundle, null, 2) }];
    }
    if (liveUiBridge?.hasConnectedClient()) {
      try {
        const data = await liveUiBridge.dispatch('__read_resource', { uri });
        return [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }];
      } catch {
        // fallback to headless
      }
    }
    const data = headlessEngine.getResourceData(uri);
    if (!data) throw new Error(`Unknown resource URI: ${uri}`);
    return [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }];
  }

  return { tools, resources, readResource, dispatchAction };
}
