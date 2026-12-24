// Shared Twin Realistic Studio Hardware Controls:
// - createKnob(): Forged-metal machined rotary potentiometer with 270° radial tick scale,
//   glowing Bloodborne crimson SVG value arc (unipolar & bipolar), knurled rotating cap,
//   vertical pointer-drag, Shift 10x fine control, double-click reset, and VFD readout.
// - createToggleSwitch(): Machined recessed toggle switch with animated liquid-blood ON well.

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, String(v));
  }
  return n;
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx, cy, r, startDeg, endDeg) {
  const delta = endDeg - startDeg;
  if (Math.abs(delta) < 0.15) return '';
  const s = Math.min(startDeg, endDeg);
  const e = Math.max(startDeg, endDeg);
  const start = polarToCartesian(cx, cy, r, s);
  const end = polarToCartesian(cx, cy, r, e);
  const largeArc = e - s > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * Realistic Machined Rotary Potentiometer Knob.
 * Drop-in compatible API with createFader: returns { el, setValue(v), setDisabled(flag) }.
 */
export function createKnob({
  label = '',
  value = 0,
  min = 0,
  max = 1,
  step = 0.01,
  def = null,
  log = false,
  bipolar = false,
  disabled = false,
  size = 'sm', // 'sm' (38px) | 'md' (46px) | 'lg' (56px)
  accentColor = null,
  accentGlow = null,
  fmt = (v) => String(v),
  info = '',
  store = null,
  onChange = () => {},
  onCommit = () => {},
}) {
  let cur = Number.isFinite(value) ? value : (def ?? min);
  const defaultVal = def !== null && def !== undefined ? def : cur;

  const toNorm = (v) => {
    const c = Math.max(min, Math.min(max, v));
    if (log && min > 0 && max > min) return Math.log(c / min) / Math.log(max / min);
    return max === min ? 0 : (c - min) / (max - min);
  };

  const fromNorm = (t) => {
    const u = Math.max(0, Math.min(1, t));
    let raw = log && min > 0 && max > min ? min * Math.pow(max / min, u) : min + u * (max - min);
    if (step > 0) raw = Math.round(raw / step) * step;
    return Math.max(min, Math.min(max, Number(raw.toFixed(6))));
  };

  // Build calibrated 100x100 SVG ring with 11 etched ticks + 270° recessed track + live value arc
  const svg = svgEl('svg', { viewBox: '0 0 100 100', class: 'knob-svg', 'aria-hidden': 'true' });
  const rArc = 42;
  const startDeg = -135;
  const endDeg = 135;

  for (let i = 0; i <= 10; i++) {
    const deg = startDeg + (i / 10) * 270;
    const isMajor = i === 0 || i === 5 || i === 10;
    const p1 = polarToCartesian(50, 50, isMajor ? 46.5 : 47.2, deg);
    const p2 = polarToCartesian(50, 50, 50.5, deg);
    svg.appendChild(svgEl('line', {
      x1: p1.x.toFixed(2),
      y1: p1.y.toFixed(2),
      x2: p2.x.toFixed(2),
      y2: p2.y.toFixed(2),
      class: isMajor ? 'knob-tick major' : 'knob-tick',
    }));
  }

  const trackPath = svgEl('path', {
    class: 'knob-arc-track',
    d: describeArc(50, 50, rArc, startDeg, endDeg),
  });
  const valPath = svgEl('path', {
    class: 'knob-arc-fill',
    d: '',
  });
  svg.append(trackPath, valPath);

  const pointerEl = document.createElement('div');
  pointerEl.className = 'knob-pointer';

  const capEl = document.createElement('div');
  capEl.className = 'knob-cap';
  capEl.appendChild(pointerEl);

  const rotorEl = document.createElement('div');
  rotorEl.className = 'knob-rotor';
  rotorEl.appendChild(capEl);

  const wellEl = document.createElement('div');
  wellEl.className = 'knob-well';
  wellEl.appendChild(rotorEl);

  const stageEl = document.createElement('div');
  stageEl.className = 'knob-stage';
  stageEl.tabIndex = disabled ? -1 : 0;
  stageEl.setAttribute('role', 'slider');
  stageEl.setAttribute('aria-label', label || 'Knob');
  stageEl.setAttribute('aria-valuemin', String(min));
  stageEl.setAttribute('aria-valuemax', String(max));
  stageEl.append(svg, wellEl);

  const labelEl = document.createElement('span');
  labelEl.className = 'knob-label';
  labelEl.textContent = label;

  const valEl = document.createElement('span');
  valEl.className = 'knob-val';
  valEl.textContent = fmt(cur);

  const root = document.createElement('div');
  root.className = `knob knob-${size}${disabled ? ' is-disabled' : ''}`;
  if (accentColor) {
    root.style.setProperty('--knob-accent', accentColor);
    root.style.setProperty('--knob-accent-hi', accentColor);
  }
  if (accentGlow) {
    root.style.setProperty('--knob-glow', accentGlow);
  }
  if (label) root.appendChild(labelEl);
  root.append(stageEl, valEl);

  const hoverText = info || `${label} — Drag vertically to turn (Shift for fine, Double-click to reset)`;
  if (store && typeof store.setInfo === 'function') {
    root.addEventListener('mouseenter', () => store.setInfo(hoverText));
  }

  const paint = () => {
    const n = toNorm(cur);
    const angle = startDeg + n * 270;
    rotorEl.style.transform = `rotate(${angle.toFixed(1)}deg)`;
    if (bipolar) {
      const zeroN = toNorm(0);
      const zeroDeg = startDeg + zeroN * 270;
      valPath.setAttribute('d', describeArc(50, 50, rArc, zeroDeg, angle));
    } else {
      valPath.setAttribute('d', describeArc(50, 50, rArc, startDeg, angle));
    }
    valEl.textContent = fmt(cur);
    stageEl.setAttribute('aria-valuenow', String(cur));
  };

  let dragging = false;
  let startY = 0;
  let startX = 0;
  let startNorm = 0;
  let movedPx = 0;
  let lastTapAt = 0;

  stageEl.addEventListener('pointerdown', (e) => {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    movedPx = 0;
    root.classList.add('dragging');
    try { stageEl.setPointerCapture(e.pointerId); } catch {}
    startY = e.clientY;
    startX = e.clientX;
    startNorm = toNorm(cur);
  });

  stageEl.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dy = startY - e.clientY;
    const dx = (e.clientX - startX) * 0.35;
    movedPx = Math.max(movedPx, Math.hypot(e.clientX - startX, e.clientY - startY));
    const baseSens = e.pointerType === 'touch' ? 165 : 135;
    const sensitivity = e.shiftKey ? 520 : baseSens;
    const next = fromNorm(startNorm + (dy + dx) / sensitivity);
    if (next !== cur) {
      cur = next;
      paint();
      onChange(cur);
    }
  });

  const finishDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    root.classList.remove('dragging');
    if (e?.pointerType === 'touch' && movedPx < 6) {
      const now = performance.now();
      if (now - lastTapAt < 320) {
        lastTapAt = 0;
        cur = Math.max(min, Math.min(max, defaultVal));
        paint();
        onChange(cur);
        onCommit(cur);
        return;
      }
      lastTapAt = now;
    }
    onCommit(cur);
  };
  stageEl.addEventListener('pointerup', finishDrag);
  stageEl.addEventListener('pointercancel', finishDrag);
  stageEl.addEventListener('click', (e) => e.stopPropagation());

  stageEl.addEventListener('dblclick', (e) => {
    if (disabled) return;
    e.stopPropagation();
    cur = Math.max(min, Math.min(max, defaultVal));
    paint();
    onChange(cur);
    onCommit(cur);
  });

  stageEl.addEventListener('keydown', (e) => {
    if (disabled) return;
    const mult = e.shiftKey ? 10 : 1;
    const inc = step > 0 ? step * mult : (max - min) * 0.02 * mult;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      cur = Math.max(min, Math.min(max, Number((cur + inc).toFixed(6))));
      paint(); onChange(cur); onCommit(cur);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      cur = Math.max(min, Math.min(max, Number((cur - inc).toFixed(6))));
      paint(); onChange(cur); onCommit(cur);
    }
  });

  paint();
  return {
    el: root,
    setValue(v) {
      cur = Number.isFinite(v) ? v : cur;
      paint();
    },
    setDisabled(flag) {
      disabled = !!flag;
      root.classList.toggle('is-disabled', disabled);
      stageEl.tabIndex = disabled ? -1 : 0;
    },
  };
}

/**
 * Realistic Machined Recessed Hardware Toggle Switch with Flowing Blood ON State.
 */
export function createToggleSwitch({
  label = '',
  checked = false,
  onLabel = 'ON',
  offLabel = 'OFF',
  disabled = false,
  info = '',
  store = null,
  onChange = () => {},
}) {
  let state = !!checked;

  const track = document.createElement('span');
  track.className = `hw-switch-track${state ? ' is-on' : ''}`;
  const thumb = document.createElement('span');
  thumb.className = 'hw-switch-thumb';
  track.appendChild(thumb);

  const stateEl = document.createElement('span');
  stateEl.className = 'hw-switch-state';
  stateEl.textContent = state ? onLabel : offLabel;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'hw-switch-btn';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-checked', String(state));
  btn.append(track, stateEl);

  const lbl = document.createElement('span');
  lbl.className = 'hw-switch-label';
  lbl.textContent = label;

  const root = document.createElement('div');
  root.className = `hw-switch${state ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}`;
  if (label) root.appendChild(lbl);
  root.appendChild(btn);

  if (store && typeof store.setInfo === 'function' && (info || label)) {
    root.addEventListener('mouseenter', () => store.setInfo(info || label));
  }

  const sync = () => {
    root.classList.toggle('is-on', state);
    track.classList.toggle('is-on', state);
    stateEl.textContent = state ? onLabel : offLabel;
    btn.setAttribute('aria-checked', String(state));
  };

  const toggle = (e) => {
    if (disabled) return;
    e.stopPropagation();
    state = !state;
    sync();
    onChange(state);
  };
  root.addEventListener('click', toggle);

  return {
    el: root,
    setChecked(v) {
      state = !!v;
      sync();
    },
    setDisabled(flag) {
      disabled = !!flag;
      root.classList.toggle('is-disabled', disabled);
    },
  };
}
