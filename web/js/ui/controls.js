// Reusable Studio DAW controls and crisp vector visualizers (Arterial Bloodborne CRT + Machined Hardware).
export { createKnob, createToggleSwitch } from './hardware-controls.js';

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const ch of children.flat()) {
    if (ch === null || ch === undefined || ch === false) continue;
    node.appendChild(typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

export function attachInfoHover(node, store, text) {
  if (!text || !store) return;
  node.addEventListener('mouseenter', () => store.setInfo(text));
}

// ── Crisp 16x16 Square-Cap Industrial Icon Set (Twin with Pixel Editor) ───────
const ICON_PATHS = {
  keyboard: 'M1.5 4.5H14.5V12.5H1.5V4.5ZM4.5 4.5V9.5M7.5 4.5V9.5M10.5 4.5V9.5M6 9.5V12.5M9 9.5V12.5M12 9.5V12.5',
  shield:   'M8 2L13.5 4V8C13.5 11.2 11 13.3 8 14.3C5 13.3 2.5 11.2 2.5 8V4L8 2ZM6 8.2L7.5 9.7L10.5 6.5',
  undo:     'M4 6.5H10.5C12.2 6.5 13.5 7.8 13.5 9.5C13.5 11.2 12.2 12.5 10.5 12.5H6M6.5 4L4 6.5L6.5 9',
  redo:     'M12 6.5H5.5C3.8 6.5 2.5 7.8 2.5 9.5C2.5 11.2 3.8 12.5 5.5 12.5H10M9.5 4L12 6.5L9.5 9',
  timeline: 'M2 3.5H14V12.5H2V3.5ZM2 6.5H14M5.5 6.5V12.5M9.5 6.5V12.5',
  play:     'M4.5 3L12.5 8L4.5 13V3Z',
  pause:    'M4.5 3H6.5V13H4.5V3ZM9.5 3H11.5V13H9.5V3Z',
  stop:     'M4 4H12V12H4V4Z',
  loop:     'M3 6.5V5H12.5L10.5 3M13 9.5V11H3.5L5.5 13',
  theme:    'M8 2.5A5.5 5.5 0 1 0 8 13.5A5.5 5.5 0 1 0 8 2.5ZM8 2.5V13.5',
  plus:     'M8 3V13M3 8H13',
  trash:    'M3.5 4.5H12.5M5.5 4.5V3H10.5V4.5M4.5 4.5L5 13H11L11.5 4.5M7 7V11M9 7V11',
  folder:   'M2 4H6.5L8 5.5H14V12.5H2V4Z',
  refresh:  'M12.5 8A4.5 4.5 0 1 1 11 4.5M12.5 2.5V5.5H9.5',
};

export function iconSvg(name, cls = 'icon-svg') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'square');
  p.setAttribute('stroke-linejoin', 'miter');
  p.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.shield);
  svg.appendChild(p);
  return svg;
}

export function trackGlyphSvg(glyph) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'trk-glyph');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'square');
  p.setAttribute('stroke-linejoin', 'miter');
  if (glyph === 'pulse1') p.setAttribute('d', 'M1.5 11.5V4.5H5.5V11.5H10.5V4.5H14.5');
  else if (glyph === 'pulse2') p.setAttribute('d', 'M1.5 11.5V4.5H8V11.5H14.5V4.5');
  else if (glyph === 'wave') p.setAttribute('d', 'M1.5 8H3.5V4.5H6V6.5H8V11.5H10.5V9.5H12.5V8H14.5');
  else if (glyph === 'noise') p.setAttribute('d', 'M1.5 8L3 4L5 12L7 5.5L9 11L11 3.5L13 10.5L14.5 8');
  else p.setAttribute('d', 'M2 10V6M5 12V4M8 13.5V2.5M11 11.5V4.5M14 9.5V6.5');
  svg.appendChild(p);
  return svg;
}

/**
 * Precision Flat Digital Fader:
 * - Monochrome fill + hairline thumb (zero red clutter)
 * - Shift+Drag for 10x fine precision
 * - Double-Click resets to true spec default `def`
 * - Zero passive scroll-wheel hijacking!
 * - Calls `onChange(val)` live and `onCommit(val)` once on pointerup (coalesced Undo!)
 */
export function createFader({
  label,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  def = null,
  log = false,
  bipolar = false,
  disabled = false,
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

  const valEl = el('span', { class: 'pfader-val' }, fmt(cur));
  const fillEl = el('div', { class: 'pfader-fill' });
  const thumbEl = el('div', { class: 'pfader-thumb' });
  const track = el(
    'div',
    { class: 'pfader-track', tabindex: disabled ? -1 : 0, role: 'slider', 'aria-label': label },
    bipolar ? el('div', { class: 'pfader-center-tick' }) : null,
    fillEl,
    thumbEl
  );

  const root = el(
    'div',
    { class: `pfader${disabled ? ' is-disabled' : ''}` },
    el('div', { class: 'pfader-head' }, el('span', { class: 'pfader-label' }, label), valEl),
    track
  );

  attachInfoHover(root, store, info || `${label} — Drag horizontally (Shift for fine, Double-click to reset)`);

  const paint = () => {
    const n = toNorm(cur);
    const pct = n * 100;
    if (bipolar) {
      const mid = toNorm(0) * 100;
      const left = Math.min(mid, pct);
      const width = Math.abs(pct - mid);
      fillEl.style.left = `${left}%`;
      fillEl.style.width = `${width}%`;
    } else {
      fillEl.style.left = '1px';
      fillEl.style.width = `calc(${pct}% - 2px)`;
    }
    thumbEl.style.left = `${pct}%`;
    valEl.textContent = fmt(cur);
    track.setAttribute('aria-valuenow', String(cur));
  };

  let dragging = false;
  let startX = 0;
  let startNorm = 0;

  track.addEventListener('pointerdown', (e) => {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    track.classList.add('dragging');
    try { track.setPointerCapture(e.pointerId); } catch {}
    const rect = track.getBoundingClientRect();
    startX = e.clientX;
    if (!e.shiftKey) {
      const next = fromNorm((e.clientX - rect.left) / Math.max(1, rect.width));
      startNorm = toNorm(next);
      if (next !== cur) {
        cur = next;
        paint();
        onChange(cur);
      }
    } else {
      startNorm = toNorm(cur);
    }
  });

  track.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const rect = track.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const n = e.shiftKey
      ? startNorm + ((e.clientX - startX) / width) * 0.12
      : (e.clientX - rect.left) / width;
    const next = fromNorm(n);
    if (next !== cur) {
      cur = next;
      paint();
      onChange(cur);
    }
  });

  const finishDrag = () => {
    if (!dragging) return;
    dragging = false;
    track.classList.remove('dragging');
    onCommit(cur);
  };
  track.addEventListener('pointerup', finishDrag);
  track.addEventListener('pointercancel', finishDrag);
  track.addEventListener('click', (e) => e.stopPropagation());

  track.addEventListener('dblclick', (e) => {
    if (disabled) return;
    e.stopPropagation();
    cur = Math.max(min, Math.min(max, defaultVal));
    paint();
    onChange(cur);
    onCommit(cur);
  });

  track.addEventListener('keydown', (e) => {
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
    },
  };
}

export function createSegmented({ label = '', labels = [], value = 0, disabled = false, info = '', store = null, onChange = () => {} }) {
  let cur = Math.round(value || 0);
  const btns = [];
  const group = el('div', { class: `seg-group${disabled ? ' disabled' : ''}` });
  labels.forEach((lbl, idx) => {
    const b = el('button', {
      type: 'button',
      class: `seg-btn${idx === cur ? ' active' : ''}`,
      onClick: (e) => {
        e.stopPropagation();
        if (disabled || cur === idx) return;
        cur = idx;
        btns.forEach((x, i) => x.classList.toggle('active', i === cur));
        onChange(cur);
      },
    }, lbl);
    btns.push(b);
    group.appendChild(b);
  });

  const root = label
    ? el('div', { class: 'pfader' }, el('div', { class: 'pfader-head' }, el('span', { class: 'pfader-label' }, label)), group)
    : group;
  attachInfoHover(root, store, info || label);

  return {
    el: root,
    setValue(v) {
      cur = Math.round(v || 0);
      btns.forEach((x, i) => x.classList.toggle('active', i === cur));
    },
  };
}

export function createSelect({ label = '', options = [], value = 0, disabled = false, small = true, info = '', store = null, onChange = () => {} }) {
  const sel = el('select', { class: `daw-select${small ? ' sm' : ''}`, disabled });
  options.forEach((opt, idx) => {
    const o = typeof opt === 'object' ? opt : { value: idx, label: opt };
    sel.appendChild(el('option', { value: o.value, selected: String(o.value) === String(value) }, o.label));
  });
  sel.addEventListener('change', (e) => {
    e.stopPropagation();
    sel.blur(); // Prevent <select> from swallowing Spacebar!
    onChange(sel.value);
  });
  const root = label
    ? el('div', { class: 'pfader' }, el('div', { class: 'pfader-head' }, el('span', { class: 'pfader-label' }, label)), sel)
    : sel;
  attachInfoHover(root, store, info || label);
  return {
    el: root,
    select: sel,
    setValue(v) { sel.value = String(v); },
  };
}

/**
 * Interactive 32-Step × 4-Bit GBA Wave RAM Draw Canvas + LSDJ Wave Ops.
 */
export function createWaveRamEditor({ wave = [], store = null, onDraw = () => {}, onOp = () => {}, onCommit = () => {} }) {
  let ram = Array.isArray(wave) && wave.length === 32 ? [...wave] : new Array(32).fill(8);
  const canvas = el('canvas', { class: 'wave-ram-canvas', width: 256, height: 54, style: { touchAction: 'none' } });
  const ctx = canvas.getContext('2d');

  const draw = () => {
    const cs = getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
    const offLed = '#191114';
    const accDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';
    const accMid = cs.getPropertyValue('--blood-mid').trim() || '#a80d1e';
    const accBright = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
    const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
    const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 32 × 16 Discrete Hardware LED Matrix Bar-Graph
    const colW = canvas.width / 32;
    const cellH = (canvas.height - 4) / 16;
    const bw = Math.max(2, colW - 1.5);
    const bh = Math.max(1.5, cellH - 1);

    for (let i = 0; i < 32; i++) {
      const v = Math.max(0, Math.min(15, ram[i] ?? 8));
      const x = i * colW + 0.75;
      for (let row = 0; row < 16; row++) {
        const y = canvas.height - 2 - (row + 1) * cellH + 0.5;
        if (row > v) {
          ctx.fillStyle = row === 8 ? '#2b151a' : offLed;
          ctx.fillRect(x, y, bw, bh);
        } else if (row === v) {
          ctx.fillStyle = cInk;
          ctx.fillRect(x, y, bw, bh);
        } else if (row >= 12) {
          ctx.fillStyle = accHi;
          ctx.fillRect(x, y, bw, bh);
        } else if (row >= 6) {
          ctx.fillStyle = i % 4 === 0 ? accBright : accMid;
          ctx.fillRect(x, y, bw, bh);
        } else {
          ctx.fillStyle = accDark;
          ctx.fillRect(x, y, bw, bh);
        }
      }
    }
  };

  let drawing = false;
  const paintFromEvent = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const idx = Math.floor(x * 32);
    const val4 = Math.max(0, Math.min(15, Math.round((1 - y) * 15)));
    if (ram[idx] !== val4) {
      ram[idx] = val4;
      draw();
      onDraw(idx, val4, [...ram]);
    }
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    drawing = true;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    paintFromEvent(e);
  });
  canvas.addEventListener('pointermove', (e) => { if (drawing) paintFromEvent(e); });
  const endDraw = () => { if (drawing) { drawing = false; onCommit([...ram]); } };
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);

  const ops = [
    { op: 0, label: 'Inv' },
    { op: 1, label: 'Shift' },
    { op: 2, label: 'Smooth' },
    { op: 3, label: 'Drive' },
    { op: 4, label: 'Mutate' },
  ];
  const opsBar = el(
    'div',
    { class: 'wave-ram-ops' },
    ops.map((o) =>
      el('button', {
        type: 'button',
        class: 'btn btn-sm',
        onClick: (e) => {
          e.stopPropagation();
          onOp(o.op);
        },
      }, o.label)
    )
  );

  const root = el('div', { class: 'wave-ram-wrap' }, canvas, opsBar);
  attachInfoHover(root, store, '32-Step × 4-Bit GBA Wave RAM — Click and drag across bars to sculpt custom wavetable');
  draw();
  return {
    el: root,
    setWave(next) {
      if (Array.isArray(next) && next.length === 32) {
        ram = [...next];
        draw();
      }
    },
    redraw: draw,
  };
}

/**
 * Shared Hardware CRT Phosphor Backdrop + Etched Oscilloscope Graticule Grid.
 */
function drawCrtBackdrop(ctx, w, h, divsX = 8, divsY = 4) {
  const cs = getComputedStyle(document.documentElement);
  const bg = cs.getPropertyValue('--canvas-bg').trim() || '#050406';
  const grid = cs.getPropertyValue('--canvas-grid').trim() || 'rgba(255, 255, 255, 0.055)';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < divsX; i++) {
    const x = Math.round((i / divsX) * w) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let j = 1; j < divsY; j++) {
    const y = Math.round((j / divsY) * h) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();

  // Center arterial crosshair reference line
  const cy = Math.round(h / 2) + 0.5;
  ctx.strokeStyle = 'rgba(212, 21, 43, 0.28)';
  ctx.beginPath();
  ctx.moveTo(0, cy);
  ctx.lineTo(w, cy);
  ctx.stroke();
}

/**
 * Phosphor CRT Vector Visualizers for ADSR, Filter, LFO, Scope, Oscillator, LFSR, Pitch Arp, and DAC.
 */
export function drawAdsrGraphic(canvas, { attack = 4, decay = 200, sustain = 0.55, release = 220, stepped = true }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';

  drawCrtBackdrop(ctx, w, h, 8, 4);

  const pad = 6;
  const uw = w - pad * 2;
  const uh = h - pad * 2;
  const aW = Math.max(0.05, Math.min(0.32, Math.sqrt(attack / 800) * 0.32)) * uw;
  const dW = Math.max(0.08, Math.min(0.32, Math.sqrt(decay / 1800) * 0.32)) * uw;
  const rW = Math.max(0.08, Math.min(0.32, Math.sqrt(release / 2200) * 0.32)) * uw;
  const sW = Math.max(12, uw - aW - dW - rW);

  const x0 = pad;
  const x1 = x0 + aW;
  const x2 = x1 + dW;
  const x3 = x2 + sW;
  const x4 = Math.min(w - pad, x3 + rW);
  const yBot = h - pad;
  const yTop = pad;
  const ySus = yBot - Math.max(0, Math.min(1, sustain)) * uh;

  const tracePath = () => {
    ctx.beginPath();
    if (stepped) {
      const sampleY = (x) => {
        let y = yBot;
        if (x <= x1) y = yBot - ((x - x0) / Math.max(1, aW)) * uh;
        else if (x <= x2) y = yTop + ((x - x1) / Math.max(1, dW)) * (ySus - yTop);
        else if (x <= x3) y = ySus;
        else y = ySus + ((x - x3) / Math.max(1, x4 - x3)) * (yBot - ySus);
        const q = Math.round(((yBot - y) / Math.max(1, uh)) * 15) / 15;
        return yBot - q * uh;
      };
      ctx.moveTo(x0, yBot);
      const steps = 48;
      for (let i = 0; i <= steps; i++) {
        const px = x0 + (i / steps) * (x4 - x0);
        ctx.lineTo(px, sampleY(px));
      }
    } else {
      ctx.moveTo(x0, yBot);
      ctx.lineTo(x1, yTop);
      ctx.lineTo(x2, ySus);
      ctx.lineTo(x3, ySus);
      ctx.lineTo(x4, yBot);
    }
  };

  // Translucent arterial crimson phosphor fill beneath envelope
  tracePath();
  ctx.lineTo(x4, yBot);
  ctx.lineTo(x0, yBot);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, yTop, 0, yBot);
  grad.addColorStop(0, 'rgba(212, 21, 43, 0.36)');
  grad.addColorStop(1, 'rgba(116, 8, 20, 0.05)');
  ctx.fillStyle = grad;
  ctx.fill();

  // Glowing arterial crimson CRT halo + crisp warm-ivory phosphor core
  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 8;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.2;
  tracePath();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 1.1;
  tracePath();
  ctx.stroke();
  ctx.restore();

  // Square glowing LED breakpoint nodes
  for (const [px, py] of [[x1, yTop], [x2, ySus], [x3, ySus]]) {
    ctx.fillStyle = acc;
    ctx.fillRect(px - 2.5, py - 2.5, 5, 5);
    ctx.fillStyle = cInk;
    ctx.fillRect(px - 1, py - 1, 2, 2);
  }
}

export function drawFilterGraphic(canvas, { mode = 0, cutoff = 3200, reso = 2.0, envAmt = 0 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';

  drawCrtBackdrop(ctx, w, h, 8, 4);

  const normCut = Math.log(Math.max(60, Math.min(14000, cutoff)) / 60) / Math.log(14000 / 60);
  const cx = 8 + normCut * (w - 16);
  const peakH = Math.min(h * 0.44, (reso - 0.5) * 3.8);
  const midY = h * 0.56;
  const botY = h - 4;

  const buildCurve = () => {
    ctx.beginPath();
    for (let i = 0; i <= w; i += 2) {
      const dx = (i - cx) / 26;
      let mag = 0;
      if (mode === 0) mag = dx < 0 ? 1 : 1 / (1 + dx * dx * 2.5);
      else if (mode === 1) mag = dx > 0 ? 1 : 1 / (1 + dx * dx * 2.5);
      else mag = 1 / (1 + dx * dx * 3.2);
      const bell = Math.exp(-dx * dx * 4.5) * (peakH / h);
      const y = Math.max(4, botY - (mag * (botY - midY)) - bell * h);
      if (i === 0) ctx.moveTo(i, y);
      else ctx.lineTo(i, y);
    }
  };

  // Passband arterial crimson glow fill
  buildCurve();
  ctx.lineTo(w, botY);
  ctx.lineTo(0, botY);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 4, 0, botY);
  grad.addColorStop(0, 'rgba(212, 21, 43, 0.34)');
  grad.addColorStop(1, 'rgba(116, 8, 20, 0.05)');
  ctx.fillStyle = grad;
  ctx.fill();

  // Filter envelope sweep range bar
  if (Math.abs(envAmt) > 0.03) {
    const endX = Math.max(8, Math.min(w - 8, cx + envAmt * w * 0.36));
    ctx.fillStyle = 'rgba(255, 66, 86, 0.3)';
    ctx.fillRect(Math.min(cx, endX), 4, Math.abs(endX - cx), 5);
  }

  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 8;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.1;
  buildCurve();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 1.1;
  buildCurve();
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = accHi;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(cx, 3);
  ctx.lineTo(cx, h - 3);
  ctx.stroke();
  ctx.setLineDash([]);
}

export function drawLfoGraphic(canvas, { shape = 0, rate = 4.8, depth = 0.5, bipolar = true }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';

  drawCrtBackdrop(ctx, w, h, 8, 4);

  const cycles = Math.max(1, Math.min(6, 1 + rate * 0.16));
  const amp = Math.max(0.08, depth) * (h * 0.38);
  const base = bipolar ? h / 2 : h - 7 - amp;

  const traceLfo = () => {
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const ph = ((x / w) * cycles) % 1;
      let v = 0;
      if (shape === 0) v = Math.sin(ph * Math.PI * 2);
      else if (shape === 1) v = ph < 0.5 ? ph * 4 - 1 : 3 - ph * 4;
      else if (shape === 2) v = ph < 0.5 ? 1 : -1;
      else v = Math.sin(Math.floor(ph * 4) * 12.9898) * 0.85;
      const y = base - v * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };

  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 8;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.0;
  traceLfo();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 0.85;
  traceLfo();
  ctx.stroke();
  ctx.restore();
}

export function drawScope(canvas, samples, activeSignal = false) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
  const muted = cs.getPropertyValue('--canvas-muted').trim() || 'rgba(238, 233, 229, 0.42)';

  drawCrtBackdrop(ctx, w, h, w > 120 ? 8 : 4, w > 120 ? 4 : 2);

  if (!samples || samples.length === 0) return;
  const n = samples.length;
  const trace = () => {
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h / 2 - Math.max(-1, Math.min(1, samples[i])) * (h * 0.44);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };

  ctx.save();
  if (activeSignal) {
    ctx.shadowColor = acc;
    ctx.shadowBlur = w > 120 ? 9 : 6;
    ctx.strokeStyle = accHi;
    ctx.lineWidth = w > 120 ? 2.1 : 1.7;
    trace();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = cInk;
    ctx.lineWidth = w > 120 ? 0.9 : 0.7;
    trace();
    ctx.stroke();
  } else {
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1.2;
    trace();
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Hardware CRT Tone Oscillator Preview (DMG Pulse Duty / 2-Op FM / Ring-Mod Pulse x Pulse).
 */
export function drawOscPreviewGraphic(canvas, { toneMode = 1, dutyIdx = 1, fmRatio = 2.0, fmIndex = 1.8, subLevel = 0 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
  const muted = cs.getPropertyValue('--canvas-muted').trim() || 'rgba(238, 233, 229, 0.42)';
  drawCrtBackdrop(ctx, w, h, 8, 4);

  if (toneMode === 0) {
    ctx.fillStyle = muted;
    ctx.font = '700 10px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('TONE BYPASSED · PURE NOISE MODE', w / 2, h / 2);
    return;
  }

  const duties = [0.125, 0.25, 0.5, 0.75];
  const duty = duties[dutyIdx & 3] ?? 0.25;
  const cycles = 2;

  // Sub-octave ghost square wave if active
  if (subLevel > 0.02) {
    ctx.strokeStyle = 'rgba(212, 21, 43, 0.44)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const ph = ((x / w) * cycles * 0.5) % 1;
      const y = h / 2 - (ph < 0.5 ? 1 : -1) * (h * 0.32 * subLevel);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const traceOsc = () => {
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      const t = (x / w) * cycles;
      const ph = t % 1;
      let v = 0;
      if (toneMode === 1) {
        v = ph < duty ? 0.85 : -0.85;
      } else if (toneMode === 3) {
        v = Math.sin(t * Math.PI * 2 + Math.sin(t * fmRatio * Math.PI * 2) * fmIndex) * 0.88;
      } else {
        const p1 = ph < duty ? 1 : -1;
        const p2 = ((t * fmRatio) % 1) < 0.5 ? 1 : -1;
        const depth = Math.min(1, fmIndex / 6);
        v = (p1 * (1 - depth) + p1 * p2 * depth) * 0.85;
      }
      const y = h / 2 - v * (h * 0.4);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };

  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 8;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.0;
  traceOsc();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 0.9;
  traceOsc();
  ctx.stroke();
  ctx.restore();
}

/**
 * Hardware CRT 15-Bit / 7-Bit LFSR Shift-Register LED Cell Display + Clock/Burst Visualizer.
 */
export function drawNoiseRegGraphic(canvas, { noiseMode = 1, clock = 0.65, sweep = 0, color = 0.65, burstHz = 0 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const accDark = cs.getPropertyValue('--blood-dark').trim() || '#740814';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
  const muted = cs.getPropertyValue('--canvas-muted').trim() || 'rgba(238, 233, 229, 0.42)';
  drawCrtBackdrop(ctx, w, h, 8, 4);

  if (noiseMode === 0) {
    ctx.fillStyle = muted;
    ctx.font = '700 10px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('LFSR NOISE GENERATOR OFF', w / 2, h / 2);
    return;
  }

  // Top strip: 15-bit hardware LFSR flip-flop bit LEDs (7-bit modes highlight bits 0..6)
  const bits = 15;
  const activeBits = (noiseMode === 2 || noiseMode === 3) ? 7 : 15;
  const padX = 8;
  const cellW = (w - padX * 2) / bits;
  let lfsr = (0x5A3D ^ Math.round(clock * 1000) ^ (noiseMode * 137)) & 0x7fff;
  for (let i = 0; i < bits; i++) {
    const bitOn = ((lfsr >> i) & 1) === 1;
    const inReg = i < activeBits;
    const x = padX + i * cellW + 1;
    ctx.fillStyle = !inReg
      ? '#161114'
      : (bitOn ? acc : '#2b0e13');
    ctx.fillRect(x, 6, Math.max(4, cellW - 3), 8);
    if (inReg && bitOn) {
      ctx.fillStyle = accHi;
      ctx.fillRect(x + 1, 7, Math.max(2, cellW - 5), 2);
      ctx.fillStyle = cInk;
      ctx.fillRect(x + 1, 7, Math.max(1.5, cellW - 7), 1);
    }
  }

  // Bottom strip: Noise density + sweep + burst gate trace
  const bars = 42;
  const bw = (w - padX * 2) / bars;
  const baseY = h - 5;
  const maxH = h - 22;
  let rng = (0x91E3 ^ Math.round(clock * 997) ^ Math.round(color * 313)) >>> 0;
  for (let i = 0; i < bars; i++) {
    const frac = i / bars;
    const clkAt = Math.max(0.05, Math.min(1, clock + sweep * frac * 0.72));
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const rnd = (rng & 0xffff) / 65535;
    let gate = 1;
    if (burstHz > 0.3) {
      const cyc = (frac * Math.max(2, burstHz * 0.35)) % 1;
      gate = cyc < 0.45 ? 1 : 0.08;
    }
    const bh = Math.max(2, (0.22 + rnd * 0.78) * (0.35 + clkAt * 0.65) * maxH * gate);
    ctx.fillStyle = gate < 0.2 ? '#220e12' : (rnd > (1 - color * 0.75) ? accHi : accDark);
    ctx.fillRect(padX + i * bw, baseY - bh, Math.max(1.5, bw - 1.2), bh);
  }
}

/**
 * Hardware CRT Pitch-Sweep Trajectory & 60 Hz Chord Arpeggio Staircase Display.
 */
export function drawPitchArpGraphic(canvas, { sweepSt = 0, sweepMs = 180, arpMode = 0, arpHz = 24 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
  drawCrtBackdrop(ctx, w, h, 8, 4);

  const arpSteps = [
    [0, 0, 0], [0, 4, 7], [0, 3, 7], [0, 12, 24], [0, 7, 12], [0, 5, 7], [0, 3, 6],
  ][arpMode % 7] || [0, 0, 0];

  const tracePitch = () => {
    ctx.beginPath();
    const durNorm = Math.max(0.18, Math.min(1, sweepMs / 1000));
    for (let x = 0; x <= w; x += 2) {
      const f = x / w;
      const pt = Math.min(1, f / durNorm);
      const curve = 1 - Math.exp(-pt * 3.5) * (1 - pt);
      const arpIdx = arpMode > 0 ? Math.floor(f * Math.max(4, arpHz * 0.45)) % 3 : 0;
      const st = sweepSt * curve + arpSteps[arpIdx] * 0.85;
      const y = Math.max(5, Math.min(h - 5, h * 0.52 - (st / 52) * (h * 0.44)));
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  };

  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 7;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.0;
  tracePitch();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 0.9;
  tracePitch();
  ctx.stroke();
  ctx.restore();
}

/**
 * Hardware CRT DAC Bit-Depth & Sample-Rate Staircase Quantizer Visualizer.
 */
export function drawDacQuantGraphic(canvas, { bits = 8, rate = 16384 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cs = getComputedStyle(document.documentElement);
  const acc = cs.getPropertyValue('--canvas-accent').trim() || '#d4152b';
  const accHi = cs.getPropertyValue('--canvas-accent-hi').trim() || '#ff4256';
  const cInk = cs.getPropertyValue('--canvas-ink').trim() || '#eee9e5';
  drawCrtBackdrop(ctx, w, h, 8, 4);

  // Faint smooth analog reference wave
  ctx.strokeStyle = 'rgba(238, 233, 229, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const y = h / 2 - Math.sin((x / w) * Math.PI * 4) * (h * 0.38);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Authentic stair-stepped DAC quantized wave
  const levels = Math.pow(2, Math.max(2, Math.min(12, bits - 1)));
  const holdSteps = Math.max(10, Math.min(w, Math.round((rate / 44100) * 90)));
  const stepPx = w / holdSteps;

  const traceDac = () => {
    ctx.beginPath();
    for (let s = 0; s < holdSteps; s++) {
      const x0 = s * stepPx;
      const x1 = (s + 1) * stepPx;
      const raw = Math.sin(((s + 0.5) / holdSteps) * Math.PI * 4);
      const q = bits >= 15.5 ? raw : Math.round(raw * levels) / levels;
      const y = h / 2 - q * (h * 0.38);
      if (s === 0) ctx.moveTo(x0, y);
      else ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
  };

  ctx.save();
  ctx.shadowColor = acc;
  ctx.shadowBlur = 7;
  ctx.strokeStyle = accHi;
  ctx.lineWidth = 2.0;
  traceDac();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = cInk;
  ctx.lineWidth = 0.9;
  traceDac();
  ctx.stroke();
  ctx.restore();
}
