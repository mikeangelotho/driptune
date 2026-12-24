// Canonical synthesizer specifications, sorted musical scales, module/track metadata, and snapshot unpackers
// for Audio Sequencer.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const TRACKER_NOTE_NAMES = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];
export const PAT_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export function midiToName(midi) {
  const n = Math.max(0, Math.min(127, Math.round(midi)));
  const oct = Math.floor(n / 12) - 1;
  return `${NOTE_NAMES[n % 12]}${oct}`;
}

export function midiToTrackerName(midi) {
  const n = Math.max(0, Math.min(127, Math.round(midi)));
  const oct = Math.floor(n / 12) - 1;
  return `${TRACKER_NOTE_NAMES[n % 12]}${oct}`;
}

export function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function isBlackKey(midi) {
  return [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12);
}

export function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, '0');
}

export function formatDb(lin) {
  if (lin <= 0.0005) return '-∞ dB';
  const db = 20 * Math.log10(lin);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

// Strictly sorted scale pitch-class sets (with explicit root pitch class) so Piano Roll pitch math is 100% monotonic!
export const SCALES = {
  'D Minor':     { root: 2,  pcs: new Set([0, 2, 4, 5, 7, 9, 10]) },
  'F Minor':     { root: 5,  pcs: new Set([0, 1, 3, 5, 7, 8, 10]) },
  'E Minor':     { root: 4,  pcs: new Set([0, 2, 4, 6, 7, 9, 11]) },
  'C Minor':     { root: 0,  pcs: new Set([0, 2, 3, 5, 7, 8, 10]) },
  'A Minor':     { root: 9,  pcs: new Set([0, 2, 4, 5, 7, 9, 11]) },
  'C Major':     { root: 0,  pcs: new Set([0, 2, 4, 5, 7, 9, 11]) },
  'D Dorian':    { root: 2,  pcs: new Set([0, 2, 4, 5, 7, 9, 11]) },
  'D Pentatonic':{ root: 2,  pcs: new Set([0, 2, 5, 7, 9]) },
  'Chromatic':   { root: 0,  pcs: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) },
};

export function isNoteInScale(midi, scaleName) {
  const sc = SCALES[scaleName] || SCALES['Chromatic'];
  return sc.pcs.has(((midi % 12) + 12) % 12);
}

export function isRootNote(midi, scaleName) {
  const sc = SCALES[scaleName] || SCALES['Chromatic'];
  return ((midi % 12) + 12) % 12 === sc.root;
}

/**
 * Returns strictly descending MIDI pitches [highMidi .. lowMidi], optionally folded to scale or used notes.
 */
export function buildPitchRows({ low = 24, high = 96, scaleName = 'D Minor', fold = false, usedNotes = null } = {}) {
  const rows = [];
  for (let m = high; m >= low; m--) {
    if (fold) {
      const inSc = isNoteInScale(m, scaleName);
      const isUsed = usedNotes ? usedNotes.has(m) : false;
      if (!inSc && !isUsed) continue;
    }
    rows.push(m);
  }
  return rows;
}

export const FX_SPEC = [
  { id: 0, code: '-', name: 'None',    desc: 'No per-step FX', defaultVal: 0x00, hint: '00' },
  { id: 1, code: 'P', name: 'Slide',   desc: 'Pitch slide (01–7F up, 80–FF down)', defaultVal: 0x06, hint: '01..7F up / 80..FF dn' },
  { id: 2, code: 'V', name: 'Vibrato', desc: 'Pitch vibrato (hi=speed, lo=depth)', defaultVal: 0x53, hint: 'x=spd y=depth' },
  { id: 3, code: 'C', name: 'Chord',   desc: '60 Hz 3-note arp (+hi, +lo semitones)', defaultVal: 0x37, hint: 'x=+st1 y=+st2' },
  { id: 4, code: 'R', name: 'Retrig',  desc: 'Retrigger stutter every lo ticks', defaultVal: 0x03, hint: 'y=ticks' },
  { id: 5, code: 'K', name: 'Kill',    desc: 'Cut note cleanly after lo ticks', defaultVal: 0x04, hint: 'y=ticks' },
  { id: 6, code: 'O', name: 'Pan',     desc: 'Stereo pan (00=Left, 80=Center, FF=Right)', defaultVal: 0x80, hint: '00=L 80=C FF=R' },
  { id: 7, code: 'T', name: 'Table',   desc: 'Run 16-step LSDJ Tick Table (00–03)', defaultVal: 0x00, hint: '00..03' },
];

export function formatFx(cmd, val) {
  if (!cmd || cmd === 0) return '---';
  const spec = FX_SPEC[cmd];
  return spec ? `${spec.code}${hex2(val)}` : '---';
}

export const TABLE_NAMES = ['T0 Shimmer Arp', 'T1 Laser Drop', 'T2 Wave Morph', 'T3 Oct Bounce'];

export const DUTY_LABELS = ['12.5%', '25%', '50%', '75%'];
export const ARP_LABELS = ['Off', 'Major', 'Minor', 'Octave', 'Fifth', 'Sus4', 'Dim'];
export const WAVE_PRESET_LABELS = ['Tri 4-bit', 'Saw 4-bit', 'Organ', 'Sub', 'Sine', 'Metal', 'Sync', 'Choir'];
export const DMA_RATE_LABELS = ['10.5 kHz', '16.4 kHz', '32.8 kHz', '44.1 kHz'];
export const LFO_SHAPE_LABELS = ['Sine', 'Tri', 'Square', 'S&H'];
export const FILTER_MODE_LABELS = ['LP', 'HP', 'BP'];
export const SFX_OSC_LABELS = ['Pulse', 'Wave RAM', 'Noise', 'DMA FM', 'DMA Kick'];
export const SFX_TAGS = ['Weapon', 'Engine', 'Impact', 'Defense', 'Pickup', 'UI', 'System', 'Alert', 'Custom'];

export const FACTORY_PATCHES = [
  { id: 0, code: 'P-01', name: 'Lead Pulse' },
  { id: 1, code: 'P-02', name: 'Direct FM' },
  { id: 2, code: 'P-03', name: 'Sub Drone' },
  { id: 3, code: 'P-04', name: 'Bass Lead' },
  { id: 4, code: 'P-05', name: 'Noise Rig' },
];

export const FACTORY_SONGS = [
  { id: 0, code: 'S-01', name: 'Pulse Drive',  bpm: 136, key: 'D Minor' },
  { id: 1, code: 'S-02', name: 'Ambient Grid', bpm: 108, key: 'F Minor' },
  { id: 2, code: 'S-03', name: 'Fast Lead',    bpm: 158, key: 'E Minor' },
];

export const SFX_PRESETS = [
  { id: 0,  code: 'FX-01', name: 'Laser',       tag: 'Weapon'  },
  { id: 1,  code: 'FX-02', name: 'Thruster',    tag: 'Engine'  },
  { id: 2,  code: 'FX-03', name: 'Explosion',   tag: 'Impact'  },
  { id: 3,  code: 'FX-04', name: 'Shield Hit',  tag: 'Defense' },
  { id: 4,  code: 'FX-05', name: 'Powerup',     tag: 'Pickup'  },
  { id: 5,  code: 'FX-06', name: 'Menu Blip',   tag: 'UI'      },
  { id: 6,  code: 'FX-07', name: 'Lock Click',  tag: 'System'  },
  { id: 7,  code: 'FX-08', name: 'Warp Sweep',  tag: 'Engine'  },
  { id: 8,  code: 'FX-09', name: 'Alert Siren', tag: 'Alert'   },
  { id: 9,  code: 'FX-10', name: 'Item Pickup', tag: 'Pickup'  },
  { id: 10, code: 'FX-11', name: 'Damage Hit',  tag: 'Impact'  },
  { id: 11, code: 'FX-12', name: 'Countdown',   tag: 'UI'      },
];

export const BLANK_SFX_PARAMS = [
  0, 1, 0, 69, 0, 150, 0, 24, 0, 0, 0.5, 2, 220, 0, 0, 12000, 10, 32768, 280, 1,
];

export const DEFAULT_SAMPLE_NAMES = [
  'Punch Kick',
  'Crisp Snare',
  'FM Bell',
  'Brass Stab',
  'Empty Slot 05',
  'Empty Slot 06',
  'Empty Slot 07',
  'Empty Slot 08',
];

export const SAMPLE_GEN_PRESETS = [
  { kind: 0, label: 'Kick',      name: 'Punch Kick'      },
  { kind: 1, label: 'Snare',     name: 'Crisp Snare'     },
  { kind: 2, label: 'Hi-Hat',    name: 'Metallic Hi-Hat' },
  { kind: 3, label: 'Sub Bass',  name: 'DMA Sub Hit'     },
  { kind: 4, label: 'FM Bell',   name: 'FM Bell'         },
  { kind: 5, label: 'Brass',     name: 'Brass Stab'      },
  { kind: 6, label: 'Laser',     name: 'Laser Zap'       },
  { kind: 7, label: 'Explosion', name: 'Boom Impact'     },
];

export const SAMPLE_HW_PRESETS = [
  { label: 'GBA Lo-Fi (8b / 10.5k)', bits: 8,  rate: 10512 },
  { label: 'GBA Std (8b / 16.4k)',   bits: 8,  rate: 16384 },
  { label: 'GBA Hi-Fi (8b / 32.8k)', bits: 8,  rate: 32768 },
  { label: '4-Bit Crunch (10.5k)',   bits: 4,  rate: 10512 },
  { label: 'Clean 16-Bit (44.1k)',   bits: 16, rate: 44100 },
];

export const TRACK_SPECS = [
  { idx: 0, code: 'CH1', short: 'P1', name: 'Pulse 1',    hw: 'PSG', glyph: 'pulse1', defaultNote: 62, desc: 'DMG Pulse 1 with hardware pitch sweep (or Modular Rack link)' },
  { idx: 1, code: 'CH2', short: 'P2', name: 'Pulse 2',    hw: 'PSG', glyph: 'pulse2', defaultNote: 62, desc: 'DMG Pulse 2 with built-in chord arpeggiator' },
  { idx: 2, code: 'CH3', short: 'WV', name: 'Wave RAM',   hw: 'PSG', glyph: 'wave',   defaultNote: 38, desc: '32-step × 4-bit custom GBA wavetable + sub-octave' },
  { idx: 3, code: 'CH4', short: 'NS', name: 'LFSR Noise', hw: 'PSG', glyph: 'noise',  defaultNote: 68, desc: '15-bit white / 7-bit metallic GBA percussion noise' },
  { idx: 4, code: 'CH5', short: 'DA', name: 'Direct A',   hw: 'DMA', glyph: 'dma',    defaultNote: 36, desc: '8-bit Direct Sound DMA A (Drum kit or User Sample SMP-01..08)' },
  { idx: 5, code: 'CH6', short: 'DB', name: 'Direct B',   hw: 'DMA', glyph: 'dma',    defaultNote: 74, desc: '8-bit Direct Sound DMA B (FM/Brass or chromatic User Sample)' },
];

export function getDmaVoiceLabels(sampleSlots = []) {
  const base = ['Kick (Kit)', 'Snare (Kit)', 'Hat (Kit)', 'Sub Bass', 'FM Bell', 'Retro Brass'];
  for (let i = 0; i < 8; i++) {
    const s = sampleSlots[i];
    const tag = `SMP-${String(i + 1).padStart(2, '0')}`;
    base.push(s && s.active ? `${tag} · ${s.name.slice(0, 14)}` : `${tag} (Empty)`);
  }
  return base;
}

export function getTrackSourceLabel(track, idx, sampleSlots = []) {
  if (track.rackLink) return 'Modular Rack';
  if (idx === 0) return `Pulse ${DUTY_LABELS[Math.round(track.p0) & 3]}`;
  if (idx === 1) {
    const arp = ARP_LABELS[Math.round(track.p1) % ARP_LABELS.length];
    return `${DUTY_LABELS[Math.round(track.p0) & 3]}${arp !== 'Off' ? ` · ${arp}` : ''}`;
  }
  if (idx === 2) return WAVE_PRESET_LABELS[Math.round(track.p0) & 7] || 'Custom Wave';
  if (idx === 3) return track.p0 > 0.5 ? '7-Bit Metal' : '15-Bit White';
  const labels = getDmaVoiceLabels(sampleSlots);
  return labels[Math.max(0, Math.min(13, Math.round(track.p0)))] || 'DMA';
}

export const MODULE_SPECS = {
  0: {
    kind: 0, code: 'CLK', name: 'Clock / Arp', category: 'GEN', width: 228,
    inputs: [],
    outputs: [
      { port: 0, name: 'Gate', sig: 'gate' },
      { port: 1, name: 'Pitch', sig: 'cv' },
      { port: 2, name: 'Trig', sig: 'gate' },
    ],
    params: [
      { idx: 4, label: 'Mode', type: 'seg', def: 0, labels: ['Key', 'Int Arp'] },
      { idx: 0, label: 'Division', type: 'bar', def: 2, min: 0.5, max: 8, step: 0.5, fmt: (v) => `${v.toFixed(1)}×` },
      { idx: 1, label: 'Gate', type: 'bar', def: 0.55, min: 0.1, max: 0.95, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 2, label: 'Octave', type: 'bar', def: 0, min: -2, max: 2, step: 1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)}` },
    ],
  },
  1: {
    kind: 1, code: 'P1', name: 'GBA Pulse 1', category: 'GEN', width: 248,
    inputs: [
      { port: 0, name: 'Pitch', sig: 'cv' },
      { port: 1, name: 'Gate', sig: 'gate' },
      { port: 2, name: 'PWM', sig: 'cv' },
      { port: 3, name: 'Amp', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Duty',  type: 'seg', def: 1, labels: DUTY_LABELS },
      { idx: 1, label: 'Sweep', type: 'bar', def: 0, min: -36, max: 36, step: 1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} st` },
      { idx: 2, label: 'Sweep Time', type: 'bar', def: 160, min: 15, max: 1200, step: 5, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 3, label: 'Detune', type: 'bar', def: 0, min: -24, max: 24, step: 0.1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}` },
      { idx: 4, label: 'Level', type: 'bar', def: 0.85, min: 0, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 5, label: 'GBA Grit', type: 'bar', def: 0.35, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  2: {
    kind: 2, code: 'P2', name: 'GBA Pulse 2', category: 'GEN', width: 248,
    inputs: [
      { port: 0, name: 'Pitch', sig: 'cv' },
      { port: 1, name: 'Gate', sig: 'gate' },
      { port: 2, name: 'PWM', sig: 'cv' },
      { port: 3, name: 'Amp', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Duty', type: 'seg', def: 0, labels: DUTY_LABELS },
      { idx: 1, label: 'Chord Arp', type: 'select', def: 0, labels: ARP_LABELS },
      { idx: 2, label: 'Arp Rate', type: 'bar', def: 24, min: 8, max: 60, step: 1, fmt: (v) => `${Math.round(v)} Hz` },
      { idx: 3, label: 'Detune', type: 'bar', def: 0, min: -24, max: 24, step: 0.1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}` },
      { idx: 4, label: 'Level', type: 'bar', def: 0.8, min: 0, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 5, label: 'GBA Grit', type: 'bar', def: 0.35, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  3: {
    kind: 3, code: 'WV', name: 'GBA Wave RAM', category: 'GEN', width: 276,
    hasWaveEditor: true,
    inputs: [
      { port: 0, name: 'Pitch', sig: 'cv' },
      { port: 1, name: 'Gate', sig: 'gate' },
      { port: 2, name: 'Amp', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Preset', type: 'select', def: 0, labels: WAVE_PRESET_LABELS, readWave: true },
      { idx: 1, label: 'Tune', type: 'bar', def: 0, min: -24, max: 24, step: 1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} st` },
      { idx: 2, label: '4-Bit Step', type: 'bar', def: 0.75, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 3, label: 'Level', type: 'bar', def: 0.85, min: 0, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 4, label: 'Sub Oct', type: 'bar', def: 0.2, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  4: {
    kind: 4, code: 'NS', name: 'LFSR Noise', category: 'GEN', width: 238,
    inputs: [
      { port: 0, name: 'Tone', sig: 'cv' },
      { port: 1, name: 'Gate', sig: 'gate' },
      { port: 2, name: 'Amp', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    params: [
      { idx: 0, label: 'LFSR', type: 'seg', def: 0, labels: ['15-Bit', '7-Bit'] },
      { idx: 1, label: 'Clock', type: 'bar', def: 0.65, min: 0.02, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 2, label: 'Sweep', type: 'bar', def: 0, min: -1, max: 1, step: 0.02, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
      { idx: 3, label: 'Decay', type: 'bar', def: 220, min: 20, max: 1600, step: 5, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 4, label: 'Level', type: 'bar', def: 0.75, min: 0, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  5: {
    kind: 5, code: 'DMA', name: 'Direct DMA Sampler', category: 'GEN', width: 256,
    inputs: [
      { port: 0, name: 'Pitch', sig: 'cv' },
      { port: 1, name: 'Gate', sig: 'gate' },
      { port: 2, name: 'Tone', sig: 'cv' },
      { port: 3, name: 'Amp', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Voice / Sample', type: 'select', def: 0, labels: [], dynamicSamples: true },
      { idx: 3, label: 'Mix Rate', type: 'seg', def: 2, labels: ['10.5k', '16.4k', '32.8k', '44.1k'] },
      { idx: 1, label: 'Tone', type: 'bar', def: 0.5, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 2, label: 'Decay', type: 'bar', def: 260, min: 30, max: 2000, step: 10, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 4, label: 'Level', type: 'bar', def: 0.9, min: 0, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 5, label: 'Tune', type: 'bar', def: 0, min: -24, max: 24, step: 1, bipolar: true, fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v)} st` },
    ],
  },
  6: {
    kind: 6, code: 'ENV', name: 'ADSR Envelope', category: 'MOD', width: 244,
    hasVisual: 'adsr',
    inputs: [{ port: 0, name: 'Gate', sig: 'gate' }],
    outputs: [{ port: 0, name: 'Env CV', sig: 'cv' }],
    params: [
      { idx: 4, label: 'Curve', type: 'seg', def: 1, labels: ['Smooth', '4-Bit'] },
      { idx: 0, label: 'Attack', type: 'bar', def: 4, min: 1, max: 800, step: 1, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 1, label: 'Decay', type: 'bar', def: 210, min: 10, max: 1800, step: 5, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 2, label: 'Sustain', type: 'bar', def: 0.58, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 3, label: 'Release', type: 'bar', def: 240, min: 10, max: 2200, step: 5, fmt: (v) => `${Math.round(v)} ms` },
    ],
  },
  7: {
    kind: 7, code: 'LFO', name: 'LFO Modulator', category: 'MOD', width: 232,
    hasVisual: 'lfo',
    inputs: [{ port: 0, name: 'Sync', sig: 'gate' }],
    outputs: [{ port: 0, name: 'CV Out', sig: 'cv' }],
    params: [
      { idx: 0, label: 'Wave', type: 'seg', def: 0, labels: LFO_SHAPE_LABELS },
      { idx: 3, label: 'Polarity', type: 'seg', def: 1, labels: ['Uni', 'Bi'] },
      { idx: 1, label: 'Rate', type: 'bar', def: 4.8, min: 0.1, max: 30, step: 0.1, fmt: (v) => `${v.toFixed(1)} Hz` },
      { idx: 2, label: 'Depth', type: 'bar', def: 0.45, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  8: {
    kind: 8, code: 'FLT', name: 'SVF Filter', category: 'FX', width: 246,
    hasVisual: 'filter',
    inputs: [
      { port: 0, name: 'Audio', sig: 'audio' },
      { port: 1, name: 'Cut CV', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Out', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Mode', type: 'seg', def: 0, labels: FILTER_MODE_LABELS },
      { idx: 1, label: 'Cutoff', type: 'bar', def: 3200, min: 80, max: 12000, step: 10, log: true, fmt: (v) => v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz` },
      { idx: 2, label: 'Resonance', type: 'bar', def: 2.0, min: 0.5, max: 9.5, step: 0.1, fmt: (v) => v.toFixed(1) },
      { idx: 3, label: 'Drive', type: 'bar', def: 0.15, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 4, label: 'CV Depth', type: 'bar', def: 0.5, min: -1, max: 1, step: 0.02, bipolar: true, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  9: {
    kind: 9, code: 'DAC', name: 'GBA DAC Crush', category: 'FX', width: 228,
    inputs: [
      { port: 0, name: 'Audio', sig: 'audio' },
      { port: 1, name: 'CV', sig: 'cv' },
    ],
    outputs: [{ port: 0, name: 'Out', sig: 'audio' }],
    params: [
      { idx: 0, label: 'Bit Depth', type: 'bar', def: 8, min: 3, max: 16, step: 0.5, fmt: (v) => `${v.toFixed(1)} bit` },
      { idx: 1, label: 'Mix Rate', type: 'bar', def: 16384, min: 1500, max: 44100, step: 250, log: true, fmt: (v) => `${(v / 1000).toFixed(1)} kHz` },
      { idx: 2, label: 'Wet Mix', type: 'bar', def: 0.7, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  10: {
    kind: 10, code: 'DLY', name: 'Stereo Echo', category: 'FX', width: 238,
    inputs: [{ port: 0, name: 'Audio', sig: 'audio' }],
    outputs: [
      { port: 0, name: 'Out L', sig: 'audio' },
      { port: 1, name: 'Out R', sig: 'audio' },
    ],
    params: [
      { idx: 0, label: 'Time', type: 'bar', def: 220, min: 30, max: 640, step: 5, fmt: (v) => `${Math.round(v)} ms` },
      { idx: 1, label: 'Feedback', type: 'bar', def: 0.42, min: 0, max: 0.84, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 2, label: 'Tone', type: 'bar', def: 0.65, min: 0.05, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 3, label: 'Mix', type: 'bar', def: 0.36, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  11: {
    kind: 11, code: 'OUT', name: 'Master Mixer', category: 'OUT', width: 242,
    inputs: [
      { port: 0, name: 'In 1', sig: 'audio' },
      { port: 1, name: 'In 2', sig: 'audio' },
      { port: 2, name: 'In 3', sig: 'audio' },
      { port: 3, name: 'In 4', sig: 'audio' },
    ],
    outputs: [],
    params: [
      { idx: 0, label: 'In 1', type: 'bar', def: 0.85, min: 0, max: 1.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 1, label: 'In 2', type: 'bar', def: 0.8, min: 0, max: 1.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 2, label: 'In 3', type: 'bar', def: 0.75, min: 0, max: 1.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 3, label: 'In 4', type: 'bar', def: 0.75, min: 0, max: 1.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 4, label: 'Main', type: 'bar', def: 0.85, min: 0, max: 1.4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
      { idx: 5, label: 'GBA Speaker', type: 'bar', def: 0.15, min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
};

export const LANE_X = { GEN: 28, MOD: 332, FX: 626, OUT: 920 };
export const LANE_ORDER = ['GEN', 'MOD', 'FX', 'OUT'];

export function estimateModuleHeight(kind) {
  const spec = MODULE_SPECS[kind];
  if (!spec) return 260;
  const bars = spec.params.filter((p) => p.type === 'bar').length;
  const switches = spec.params.filter((p) => p.type !== 'bar').length;
  const cols = bars === 3 || bars >= 5 ? 3 : 2;
  const knobRows = bars > 0 ? Math.ceil(bars / cols) : 0;
  const visH = spec.hasWaveEditor ? 94 : spec.hasVisual ? 52 : 0;
  return 104 + visH + switches * 46 + knobRows * 78;
}

export function autoLayoutPositions(modules) {
  const cols = { GEN: [], MOD: [], FX: [], OUT: [] };
  for (const m of modules) {
    const spec = MODULE_SPECS[m.kind];
    if (spec) cols[spec.category].push(m);
  }
  const positions = {};
  for (const cat of LANE_ORDER) {
    let y = 40;
    for (const m of cols[cat]) {
      positions[m.slot] = { x: LANE_X[cat], y };
      y += estimateModuleHeight(m.kind) + 26;
    }
  }
  return positions;
}

/**
 * Finds an open non-overlapping position strictly inside the module's semantic lane (GEN/MOD/FX/OUT),
 * without ever moving user-arranged modules!
 */
export function findOpenLaneSpot(kind, modules, positions) {
  const spec = MODULE_SPECS[kind];
  const cat = spec ? spec.category : 'GEN';
  const baseX = LANE_X[cat] ?? 28;
  const w = spec?.width ?? 240;
  const h = estimateModuleHeight(kind);
  let y = 44;
  const rects = modules
    .map((m) => {
      const p = positions[m.slot];
      if (!p) return null;
      return { x: p.x, y: p.y, w: MODULE_SPECS[m.kind]?.width || 240, h: estimateModuleHeight(m.kind) };
    })
    .filter(Boolean);

  for (let tries = 0; tries < 24; tries++) {
    const overlap = rects.some(
      (r) => baseX < r.x + r.w + 14 && baseX + w + 14 > r.x && y < r.y + r.h + 18 && y + h + 18 > r.y
    );
    if (!overlap) return { x: baseX, y };
    y += 96;
  }
  return { x: baseX, y };
}

export function arePortsCompatible(srcSig, dstSig) {
  if (srcSig === dstSig) return true;
  if (srcSig === 'gate' && dstSig === 'cv') return true; // Gate/trig can drive CV envelopes/amp
  return false;
}

export function unpackRackSnapshot(snap, existingPos = {}) {
  const modules = [];
  for (let i = 0; i < 24; i++) {
    const b = i * 10;
    if (snap.mods[b] > 0.5) {
      const kind = Math.round(snap.mods[b + 1]);
      modules.push({
        slot: i,
        kind,
        params: snap.mods.slice(b + 2, b + 10),
        wave: snap.waves?.[i] ? [...snap.waves[i]] : null,
      });
    }
  }
  const cables = [];
  for (let i = 0; i < 64; i++) {
    const b = i * 6;
    if (snap.cables[b] > 0.5) {
      cables.push({
        id: i,
        srcMod: Math.round(snap.cables[b + 1]),
        srcPort: Math.round(snap.cables[b + 2]),
        dstMod: Math.round(snap.cables[b + 3]),
        dstPort: Math.round(snap.cables[b + 4]),
        amount: snap.cables[b + 5],
      });
    }
  }
  const autoPos = autoLayoutPositions(modules);
  const positions = {};
  for (const m of modules) {
    positions[m.slot] = existingPos[m.slot] ? { ...existingPos[m.slot] } : autoPos[m.slot];
  }
  return { modules, cables, positions };
}

export function unpackSongSnapshot(snap) {
  const meta = snap.meta;
  const bpm = Math.round(meta[0] || 136);
  const swing = meta[1] || 0;
  const songLen = Math.max(1, Math.min(32, Math.round(meta[2] || 4)));
  const stepCount = Math.round(meta[3] || 16);
  const echoMix = meta[4] ?? 0.16;
  const gbaBits = meta[5] ?? 12;
  const gbaRate = meta[6] ?? 32768;
  const activePattern = Math.round(meta[7] || 0);
  const songOrder = [];
  for (let i = 0; i < 32; i++) songOrder.push(Math.round(meta[8 + i] || 0));

  const tracks = [];
  for (let t = 0; t < 6; t++) {
    const b = 40 + t * 11;
    tracks.push({
      volume: meta[b],
      pan: meta[b + 1],
      mute: meta[b + 2] > 0.5,
      solo: meta[b + 3] > 0.5,
      rackLink: meta[b + 4] > 0.5,
      p0: meta[b + 5],
      p1: meta[b + 6],
      p2: meta[b + 7],
      p3: meta[b + 8],
      p4: meta[b + 9],
      defaultTable: Math.round(meta[b + 10] ?? -1),
    });
  }

  const patterns = snap.patterns.map((raw) => {
    const grid = [];
    let idx = 0;
    for (let t = 0; t < 6; t++) {
      const row = [];
      for (let s = 0; s < 32; s++) {
        row.push({
          active: raw[idx] > 0,
          note: raw[idx + 1] || 60,
          vel: raw[idx + 2] || 100,
          gate: raw[idx + 3] || 1,
          accent: raw[idx + 4] > 0,
          fxCmd: raw[idx + 5] || 0,
          fxVal: raw[idx + 6] || 0,
        });
        idx += 7;
      }
      grid.push(row);
    }
    return grid;
  });

  const tables = [];
  const rawT = snap.tables || [];
  let tiIdx = 0;
  for (let ti = 0; ti < 4; ti++) {
    const rows = [];
    for (let ri = 0; ri < 16; ri++) {
      rows.push({
        vol: rawT[tiIdx] ?? 255,
        transpose: (rawT[tiIdx + 1] ?? 24) - 24,
        shape: rawT[tiIdx + 2] ?? 255,
        hop: rawT[tiIdx + 3] ?? 255,
      });
      tiIdx += 4;
    }
    tables.push(rows);
  }

  const ch3Wave = Array.isArray(snap.ch3Wave) && snap.ch3Wave.length === 32
    ? [...snap.ch3Wave]
    : [15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

  return {
    bpm,
    swing,
    songLen,
    loopStartBar: 0,
    loopEndBar: songLen,
    stepCount,
    echoMix,
    gbaBits,
    gbaRate,
    activePattern,
    songOrder,
    tracks,
    patterns,
    tables,
    ch3Wave,
  };
}

export function unpackSamplesMeta(meta, existingNames = []) {
  const slots = [];
  for (let i = 0; i < 8; i++) {
    const b = i * 13;
    const active = (meta[b] || 0) > 0.5;
    const len = Math.round(meta[b + 1] || 0);
    const sampleRate = Math.round(meta[b + 2] || 22050);
    slots.push({
      slot: i,
      active,
      name: existingNames[i] || DEFAULT_SAMPLE_NAMES[i],
      len,
      sampleRate,
      durationMs: sampleRate > 0 ? Math.round((len / sampleRate) * 1000) : 0,
      trimStart: meta[b + 3] ?? 0,
      trimEnd: meta[b + 4] ?? 1,
      loopEnabled: (meta[b + 5] || 0) > 0.5,
      loopStart: meta[b + 6] ?? 0,
      loopEnd: meta[b + 7] ?? 1,
      rootNote: Math.round(meta[b + 8] ?? 60),
      gbaBits: meta[b + 9] ?? 8,
      gbaRate: meta[b + 10] ?? 16384,
      gain: meta[b + 11] ?? 1,
      reverse: (meta[b + 12] || 0) > 0.5,
    });
  }
  return slots;
}

// ── Dedicated GBA Hardware Noise & Sound Synthesizer Specs ────────────────────────────────────

export const GBA_SYNTH_TONE_MODES = ['Off', 'Pulse', 'Wave', '2-Op FM', 'Ring'];
export const GBA_SYNTH_NOISE_MODES = ['Off', '15-Bit White', '7-Bit Metal', '7-Bit Tuned', '15-Bit Rumble', 'DAC Crackle'];
export const GBA_SYNTH_FLT_MODES = ['Bypass', 'Low-Pass', 'High-Pass', 'Band-Pass'];
export const GBA_SYNTH_LFO_TARGETS = ['Pitch', 'Filter Cut', 'Noise Clk', 'Duty / FM', 'Amp Trem'];
export const GBA_HW_PROFILES = [
  { id: 0, label: 'DMG PSG 4-Bit',      bits: 4, rate: 32768 },
  { id: 1, label: 'DMA 8-Bit · 10.5k',  bits: 8, rate: 10512 },
  { id: 2, label: 'DMA 8-Bit · 13.4k',  bits: 8, rate: 13379 },
  { id: 3, label: 'DMA 8-Bit · 16.4k',  bits: 8, rate: 16384 },
  { id: 4, label: 'DMA 8-Bit · 21.0k',  bits: 8, rate: 21024 },
  { id: 5, label: 'DMA 8-Bit · 32.8k',  bits: 8, rate: 32768 },
  { id: 6, label: 'Custom DAC',         bits: 8, rate: 16384 },
];

export const GBA_SYNTH_PRESETS = [
  { id: 0,  code: 'G-01', name: 'Init Pulse',       tag: 'PSG'   },
  { id: 1,  code: 'G-02', name: 'Pure LFSR Noise',  tag: 'NOISE' },
  { id: 2,  code: 'G-03', name: '7-Bit Buzz',       tag: 'NOISE' },
  { id: 3,  code: 'G-04', name: 'Laser Sweep',      tag: 'PSG'   },
  { id: 4,  code: 'G-05', name: '15-Bit Explosion', tag: 'NOISE' },
  { id: 5,  code: 'G-06', name: 'Low Rumble',       tag: 'NOISE' },
  { id: 6,  code: 'G-07', name: '4-Bit Snare',      tag: 'DRUM'  },
  { id: 7,  code: 'G-08', name: 'Metallic Hi-Hat',  tag: 'DRUM'  },
  { id: 8,  code: 'G-09', name: 'Ring-Mod Clang',   tag: 'RING'  },
  { id: 9,  code: 'G-10', name: 'Radio Static',     tag: 'NOISE' },
  { id: 10, code: 'G-11', name: 'FM Bell',          tag: 'FM'    },
  { id: 11, code: 'G-12', name: 'Acid Bass',        tag: 'BASS'  },
  { id: 12, code: 'G-13', name: 'Rapid Burst',      tag: 'NOISE' },
  { id: 13, code: 'G-14', name: 'Pitch Riser',      tag: 'FX'    },
  { id: 14, code: 'G-15', name: 'Data Chatter',     tag: 'FX'    },
  { id: 15, code: 'G-16', name: 'Deep Roar',        tag: 'NOISE' },
];

/**
 * Classifies how the active 38-float Synth patch replicates on PSG / DMA hardware.
 */
export function classifyGbaHardware(p = []) {
  const toneMode = Math.round(p[0] || 0);
  const noiseMode = Math.round(p[8] || 0);
  const fltMode = Math.round(p[24] || 0);
  const lfoDepth = p[32] || 0;
  const burstHz = p[12] || 0;
  const stepped = (p[23] || 0) > 0.5;
  const bits = p[34] || 8;
  const rate = p[35] || 16384;
  const bakeMs = p[37] || 480;

  const isPsgTone = toneMode === 0 || toneMode === 1 || toneMode === 2;
  const isPsgNoise = noiseMode === 0 || noiseMode === 1 || noiseMode === 2 || noiseMode === 4;
  const isPurePsg = isPsgTone && isPsgNoise && fltMode === 0 && lfoDepth < 0.01 && burstHz < 0.25 && stepped && bits <= 4.5;

  if (isPurePsg) {
    const chs = [];
    if (toneMode === 1) chs.push('CH1 Pulse');
    else if (toneMode === 2) chs.push('CH3 Wave RAM');
    if (noiseMode > 0) chs.push('CH4 LFSR');
    return {
      mode: 'PSG',
      badge: 'DMG PSG NATIVE',
      channels: chs.join(' + ') || 'CH1–CH4',
      romBytes: 0,
      summary: `Native GBA PSG registers (${chs.join(' + ') || 'DMG'}) · 4-bit amp · 0 B sample ROM`,
    };
  }

  const effRate = Math.max(4000, Math.min(32768, rate));
  const romBytes = Math.round((bakeMs / 1000) * effRate);
  const kbps = (effRate / 1024).toFixed(1);
  return {
    mode: 'DMA',
    badge: 'GBA DIRECT SOUND DMA',
    channels: `${bits.toFixed(0)}-bit @ ${(effRate / 1000).toFixed(1)} kHz`,
    romBytes,
    summary: `Replicable via GBA Direct Sound 8-Bit FIFO A/B · ${(romBytes / 1024).toFixed(1)} KB ROM (${kbps} KB/s)`,
  };
}
