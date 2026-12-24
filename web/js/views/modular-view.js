// Modular Signal Patchbay Canvas:
// - Cables render strictly BELOW module cards (z-index 1 vs 2) — wires NEVER block controls!
// - Typed signal validation (Audio / CV / Gate) + Right-click disconnect (zero accidental left-click cuts!)
// - Click any wire to edit its Attenuverter (-200%..+200%) in Right Context Inspector
// - Smooth pan/zoom, non-destructive lane auto-placement, zero idle cable jitter, live vector visuals

import {
  arePortsCompatible,
  autoLayoutPositions,
  findOpenLaneSpot,
  getDmaVoiceLabels,
  LANE_X,
  MODULE_SPECS,
  TRACK_SPECS,
  unpackRackSnapshot,
} from '../core/specs.js';
import {
  attachInfoHover,
  createKnob,
  createSegmented,
  createSelect,
  createWaveRamEditor,
  drawAdsrGraphic,
  drawFilterGraphic,
  drawLfoGraphic,
  el,
} from '../ui/controls.js';

const PALETTE_GROUPS = [
  { title: 'Generators', kinds: [0, 1, 2, 3, 4, 5] },
  { title: 'Modulators', kinds: [6, 7] },
  { title: 'Processors', kinds: [8, 9, 10] },
  { title: 'Output',     kinds: [11] },
];

export class ModularView {
  constructor(mount, store, bridge) {
    this.mount = mount;
    this.store = store;
    this.bridge = bridge;

    this.panX = 16;
    this.panY = 8;
    this.zoom = 0.92;
    this.pendingPort = null; // { slot, port, dir: 'in'|'out', sig }
    this.dragWire = null;    // { x, y } in world coords
    this.portDrag = null;    // { pointerId, origin, startX, startY, dragged, isTouch }
    this.panState = null;    // { pointerId, startX, startY, origPanX, origPanY }
    this.activeTouches = new Map(); // pointerId -> { x, y }
    this.pinchState = null;
    this.activeNodeDragCancel = null;
    this.hoveredSlot = null;
    this.portEls = new Map(); // "slot:dir:port" -> HTMLElement
    this.vuFills = new Map(); // slot -> HTMLElement
    this.cablePulses = new Map(); // key -> { path, srcMod, sig }
    this.pulsePhase = 0;

    this.renderShell();
    this.bindStore();
  }

  renderShell() {
    this.mount.innerHTML = '';

    // Left Slim Module Palette
    const palette = el('div', { class: 'mod-palette' });
    for (const grp of PALETTE_GROUPS) {
      palette.appendChild(
        el(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          el('div', { class: 'menu-section-label', style: { padding: '2px 2px' } }, grp.title),
          grp.kinds.map((kind) => {
            const sp = MODULE_SPECS[kind];
            const btn = el(
              'button',
              {
                type: 'button',
                class: 'mod-add-btn',
                onClick: () => this.addModule(kind),
              },
              el('span', {}, sp.name),
              el('span', { class: 'badge-hw' }, `+${sp.code}`)
            );
            attachInfoHover(btn, this.store, `Add ${sp.name} into the ${sp.category} lane without disturbing existing modules`);
            return btn;
          })
        )
      );
    }

    // Top Canvas Toolbar
    this.toolbar = el('div', { class: 'pane-bar' });

    // Infinite Pan/Zoom Viewport
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'mod-cables-svg');
    this.nodesLayer = el('div', { class: 'mod-nodes-layer' });

    this.world = el(
      'div',
      { class: 'mod-world' },
      el('div', { class: 'mod-lane-label', style: { left: `${LANE_X.GEN}px` } }, '01 · Generators'),
      el('div', { class: 'mod-lane-label', style: { left: `${LANE_X.MOD}px` } }, '02 · Modulators'),
      el('div', { class: 'mod-lane-label', style: { left: `${LANE_X.FX}px` } }, '03 · Processors'),
      el('div', { class: 'mod-lane-label', style: { left: `${LANE_X.OUT}px` } }, '04 · Output Bus'),
      this.svg,
      this.nodesLayer
    );

    this.viewport = el('div', { class: 'mod-viewport', style: { touchAction: 'none' } }, this.world);
    this.bindViewportInteractions();

    const right = el('div', { class: 'mod-canvas-shell' }, this.toolbar, this.viewport);
    this.mount.appendChild(el('div', { class: 'modular-layout' }, palette, right));
  }

  applyTransform() {
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  screenToWorld(clientX, clientY) {
    const r = this.viewport.getBoundingClientRect();
    return {
      x: (clientX - r.left - this.panX) / this.zoom,
      y: (clientY - r.top - this.panY) / this.zoom,
    };
  }

  fitToView() {
    const s = this.store;
    if (!s.rack.modules.length) {
      this.panX = 16; this.panY = 8; this.zoom = 0.92;
      this.applyTransform();
      return;
    }
    const vr = this.viewport.getBoundingClientRect();
    if (vr.width < 100 || vr.height < 100) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of s.rack.modules) {
      const p = s.rack.positions[m.slot] || { x: 28, y: 44 };
      const w = MODULE_SPECS[m.kind]?.width || 240;
      const card = this.nodesLayer.querySelector(`[data-slot="${m.slot}"]`);
      const h = card ? card.offsetHeight : 230;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + w);
      maxY = Math.max(maxY, p.y + h);
    }
    const contentW = Math.max(300, maxX - minX + 64);
    const contentH = Math.max(240, maxY - minY + 72);
    const minZoom = vr.width < 600 ? 0.42 : 0.55;
    this.zoom = Math.max(minZoom, Math.min(1.05, Math.min(vr.width / contentW, vr.height / contentH)));
    this.panX = Math.round((vr.width - (maxX - minX) * this.zoom) * 0.5 - minX * this.zoom);
    this.panY = Math.max(12, Math.round((vr.height - (maxY - minY) * this.zoom) * 0.5 - minY * this.zoom));
    this.applyTransform();
  }

  bindViewportInteractions() {
    // Capture-phase multi-touch tracker so 2-finger pinch-to-zoom + pan works anywhere on patchbay
    this.viewport.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activeTouches.size >= 2) {
        // Cancel any in-progress 1-finger pan, node drag, or draft cable
        if (this.panState) {
          this.panState = null;
          this.viewport.classList.remove('panning');
        }
        if (this.activeNodeDragCancel) {
          this.activeNodeDragCancel();
          this.activeNodeDragCancel = null;
        }
        if (this.portDrag) {
          this.portDrag = null;
          this.pendingPort = null;
          this.dragWire = null;
          this.clearPortHighlights();
          this.renderCables();
        }
        const [p1, p2] = Array.from(this.activeTouches.values());
        const vr = this.viewport.getBoundingClientRect();
        const startMidX = (p1.x + p2.x) / 2;
        const startMidY = (p1.y + p2.y) / 2;
        const startDist = Math.max(20, Math.hypot(p1.x - p2.x, p1.y - p2.y));
        this.pinchState = {
          startDist,
          startZoom: this.zoom,
          worldMidX: (startMidX - vr.left - this.panX) / this.zoom,
          worldMidY: (startMidY - vr.top - this.panY) / this.zoom,
        };
        for (const pid of this.activeTouches.keys()) {
          try { this.viewport.setPointerCapture(pid); } catch {}
        }
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    this.viewport.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch' || !this.activeTouches.has(e.pointerId)) return;
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinchState && this.activeTouches.size >= 2) {
        e.preventDefault();
        e.stopPropagation();
        const [p1, p2] = Array.from(this.activeTouches.values());
        const curDist = Math.max(20, Math.hypot(p1.x - p2.x, p1.y - p2.y));
        const curMidX = (p1.x + p2.x) / 2;
        const curMidY = (p1.y + p2.y) / 2;
        const vr = this.viewport.getBoundingClientRect();
        const nextZoom = Math.max(0.38, Math.min(1.5, this.pinchState.startZoom * (curDist / this.pinchState.startDist)));
        this.zoom = nextZoom;
        this.panX = (curMidX - vr.left) - this.pinchState.worldMidX * nextZoom;
        this.panY = (curMidY - vr.top) - this.pinchState.worldMidY * nextZoom;
        this.applyTransform();
      }
    }, true);

    const releaseTouch = (e) => {
      if (e.pointerType !== 'touch') return;
      if (this.activeTouches.delete(e.pointerId) && this.activeTouches.size < 2) {
        this.pinchState = null;
      }
    };
    window.addEventListener('pointerup', releaseTouch);
    window.addEventListener('pointercancel', releaseTouch);

    // 1-finger background touch pan & mouse pan
    this.viewport.addEventListener('pointerdown', (e) => {
      if (this.pinchState || this.activeTouches.size >= 2) return;
      if (e.target !== this.viewport && e.target !== this.world) return;
      if (e.pointerType !== 'mouse' || e.button === 0 || e.button === 1) {
        e.preventDefault();
        this.pendingPort = null;
        this.dragWire = null;
        this.portDrag = null;
        this.clearPortHighlights();
        this.store.selectModule(null);
        this.store.selectCable(null);
        this.renderCables();
        this.panState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origPanX: this.panX,
          origPanY: this.panY,
        };
        this.viewport.classList.add('panning');
        try { this.viewport.setPointerCapture(e.pointerId); } catch {}
      }
    });

    this.viewport.addEventListener('pointermove', (e) => {
      if (this.pinchState) return;
      if (this.portDrag && e.pointerId === this.portDrag.pointerId) {
        e.preventDefault();
        if (!this.portDrag.dragged && Math.hypot(e.clientX - this.portDrag.startX, e.clientY - this.portDrag.startY) > 10) {
          this.portDrag.dragged = true;
        }
        const snap = this.findTargetPortAt(e.clientX, e.clientY, this.portDrag.origin, this.portDrag.isTouch);
        this.dragWire = snap
          ? (this.getPortCenterWorld(snap.slot, snap.dir, snap.port) || this.screenToWorld(e.clientX, e.clientY))
          : this.screenToWorld(e.clientX, e.clientY);
        this.renderCables();
        return;
      }
      if (this.panState && e.pointerId === this.panState.pointerId) {
        this.panX = this.panState.origPanX + (e.clientX - this.panState.startX);
        this.panY = this.panState.origPanY + (e.clientY - this.panState.startY);
        this.applyTransform();
        return;
      }
      if (this.pendingPort) {
        this.dragWire = this.screenToWorld(e.clientX, e.clientY);
        this.renderCables();
      }
    });

    const stopViewportPointer = (e) => {
      if (this.portDrag && e.pointerId === this.portDrag.pointerId) {
        const pd = this.portDrag;
        this.portDrag = null;
        if (e.type === 'pointercancel') {
          this.pendingPort = null;
          this.dragWire = null;
          this.clearPortHighlights();
          this.renderCables();
        } else if (pd.dragged) {
          const target = this.findTargetPortAt(e.clientX, e.clientY, pd.origin, pd.isTouch);
          if (target) {
            this.completePortConnection(pd.origin, target);
          } else {
            this.pendingPort = null;
            this.dragWire = null;
            this.clearPortHighlights();
            this.renderCables();
          }
        }
      }
      if (this.panState && e.pointerId === this.panState.pointerId) {
        this.panState = null;
        this.viewport.classList.remove('panning');
      }
    };
    this.viewport.addEventListener('pointerup', stopViewportPointer);
    this.viewport.addEventListener('pointercancel', stopViewportPointer);

    // Zoom with Ctrl+Scroll or wheel pan
    this.viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const vr = this.viewport.getBoundingClientRect();
        const mx = e.clientX - vr.left;
        const my = e.clientY - vr.top;
        const prevZ = this.zoom;
        const nextZ = Math.max(0.45, Math.min(1.4, prevZ * (e.deltaY < 0 ? 1.09 : 0.92)));
        this.panX = mx - ((mx - this.panX) / prevZ) * nextZ;
        this.panY = my - ((my - this.panY) / prevZ) * nextZ;
        this.zoom = nextZ;
        this.applyTransform();
      } else {
        this.panX -= e.deltaX * 0.7;
        this.panY -= e.deltaY * 0.7;
        this.applyTransform();
      }
    }, { passive: false });

    // Accept Sample drag-drop directly from Left Browser onto Modular Canvas!
    this.viewport.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-studio-sample')) e.preventDefault();
    });
    this.viewport.addEventListener('drop', async (e) => {
      const raw = e.dataTransfer.getData('application/x-studio-sample');
      if (raw === '') return;
      e.preventDefault();
      const smpIdx = Number(raw);
      const pos = this.screenToWorld(e.clientX, e.clientY);
      const slot = await this.addModule(5, pos);
      if (slot !== null && slot < 24) {
        const m = this.store.rack.modules.find((x) => x.slot === slot);
        if (m) {
          m.params[0] = 6 + smpIdx;
          this.bridge.send({ type: 'rack_set_param', slot, paramIdx: 0, value: 6 + smpIdx });
          this.store.emit('rack');
          this.store.toast(`Spawned DMA Sampler loaded with SMP-0${smpIdx + 1}`, 'success');
        }
      }
    });
  }

  bindStore() {
    const refresh = () => {
      if (this.store.activeView !== 'modular') return;
      if (this.mount.querySelector('.pfader-track.dragging, .knob.dragging')) return;
      this.render();
    };
    this.store.on('rack', refresh);
    this.store.on('song', () => {
      if (this.store.activeView === 'modular') {
        if (this.store.rack.modules.length === 0) this.render();
        else this.renderToolbar();
      }
    });
    this.store.on('samples', refresh);
    this.store.on('selection', () => {
      if (this.store.activeView === 'modular') {
        this.syncSelectionClasses();
        this.renderCables();
      }
    });
    this.store.on('view', () => {
      if (this.store.activeView === 'modular') {
        this.render();
        requestAnimationFrame(() => this.fitToView());
      }
    });
    this.store.on('theme', () => { if (this.store.activeView === 'modular') this.render(); });
    this.store.on('all', refresh);
  }

  async addModule(kind, customPos = null) {
    const s = this.store;
    const spot = customPos || findOpenLaneSpot(kind, s.rack.modules, s.rack.positions);
    const snap = await this.bridge.request({ type: 'rack_add_module', slot: 255, kind });
    if (!snap || snap.addedSlot >= 24) {
      s.toast('Rack full (max 24 modules)', 'danger');
      return null;
    }
    const nextPos = { ...s.rack.positions, [snap.addedSlot]: { x: Math.round(spot.x), y: Math.round(spot.y) } };
    s.rack = unpackRackSnapshot(snap, nextPos);
    s.selectModule(snap.addedSlot);
    s.markDirty(`Add Module: ${MODULE_SPECS[kind].name}`);
    s.emit('rack');
    return snap.addedSlot;
  }

  renderToolbar() {
    const s = this.store;
    const linkedIdx = s.getRackLinkedTrack();
    const isSoloed = linkedIdx >= 0 && !!s.song?.tracks[linkedIdx]?.solo;
    const hasMixer = s.rack.modules.some((m) => m.kind === 11);
    this.toolbar.innerHTML = '';

    const routeOpts = [
      ...TRACK_SPECS.map((t) => ({ value: t.idx, label: `${t.code} ${t.name}` })),
      { value: -1, label: 'Keys Only (Unlinked)' },
    ];
    const routeSel = createSelect({
      options: routeOpts,
      value: linkedIdx,
      store: s,
      info: 'Choose which loop channel (CH1–CH6) is synthesized live by this Modular Rack',
      onChange: (val) => {
        s.setRackLinkedTrack(Number(val));
        this.renderToolbar();
      },
    });

    const soloBtn = el('button', {
      type: 'button',
      class: `btn btn-sm${isSoloed ? ' sig-amber-on' : ''}`,
      disabled: linkedIdx < 0,
      title: 'Solo the Modular-linked channel to hear ONLY the Modular Rack during loop playback',
      onClick: () => {
        if (linkedIdx < 0 || !s.song) return;
        const tr = s.song.tracks[linkedIdx];
        tr.solo = !tr.solo;
        this.bridge.send({ type: 'seq_set_track_param', trk: linkedIdx, param: 3, value: tr.solo ? 1 : 0 });
        s.markDirty(`${tr.solo ? 'Solo' : 'Unsolo'} Modular (${TRACK_SPECS[linkedIdx].code})`);
        s.emit('song');
        this.renderToolbar();
      },
    }, isSoloed ? 'Soloed' : 'Solo Rack');

    this.toolbar.append(
      el(
        'div',
        { class: 'pane-bar-group', style: { flexShrink: 0 } },
        el('span', { class: `led-dot ${linkedIdx >= 0 && hasMixer ? 'cyan' : ''}` }),
        el('span', { style: { fontWeight: 600, fontSize: '11.5px', whiteSpace: 'nowrap' } }, 'Loop Voice'),
        routeSel.el,
        soloBtn,
        !hasMixer && s.rack.modules.length > 0
          ? el('span', { class: 'badge-hw', style: { borderColor: 'var(--signal-amber)', color: 'var(--signal-amber)' } }, 'NO MIXER OUT')
          : null
      ),
      el(
        'div',
        { class: 'pane-bar-group', style: { flexShrink: 0 } },
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          style: { touchAction: 'none' },
          onPointerdown: (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            this.bridge.noteDown('mod_aud', 62, 0.92);
          },
          onPointerup: () => this.bridge.noteUp('mod_aud'),
          onPointercancel: () => this.bridge.noteUp('mod_aud'),
          onPointerleave: () => this.bridge.noteUp('mod_aud'),
        }, '▶ Hold D4'),
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onClick: () => s.loadInitPatch() }, 'Init'),
        el('button', {
          type: 'button', class: 'btn btn-sm btn-ghost',
          onClick: () => {
            s.rack.positions = autoLayoutPositions(s.rack.modules);
            this.render();
            requestAnimationFrame(() => { this.repackOverlapsFromDOM(); this.fitToView(); });
          },
        }, 'Align'),
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onClick: () => this.fitToView() }, 'Fit'),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => s.bounceRackToSample() }, '→ Sample')
      )
    );
  }

  render() {
    const s = this.store;
    this.renderToolbar();
    this.nodesLayer.innerHTML = '';
    this.portEls.clear();
    this.vuFills.clear();

    if (s.rack.modules.length === 0) {
      const lt = s.getRackLinkedTrack();
      this.panX = 16;
      this.panY = 8;
      this.zoom = 0.92;
      this.nodesLayer.appendChild(
        el(
          'div',
          {
            style: {
              position: 'absolute', left: '140px', top: '120px', width: '420px',
              padding: '18px', background: 'var(--surface-2)', border: '1px solid var(--signal-cyan)',
              pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: '10px',
            },
          },
          el('strong', { style: { fontSize: '13px' } }, lt >= 0 ? `Modular Rack Empty — ${TRACK_SPECS[lt].code} (${TRACK_SPECS[lt].name}) Silenced` : 'Modular Rack Empty'),
          el('p', { style: { fontSize: '11.5px', color: 'var(--ink-secondary)' } },
            lt >= 0
              ? `${TRACK_SPECS[lt].code} is routed through this rack. Add modules from the left palette (including Master Mixer) or load a starter patch to hear ${TRACK_SPECS[lt].code} again.`
              : 'Add modules from the left palette or load a starter patch.'
          ),
          el(
            'div',
            { style: { display: 'flex', gap: '8px' } },
            el('button', { type: 'button', class: 'btn btn-solid', onClick: async () => { await s.loadFactoryPatch(0); requestAnimationFrame(() => this.fitToView()); } }, 'Restore Lead Pulse'),
            el('button', { type: 'button', class: 'btn', onClick: async () => { await s.loadInitPatch(); requestAnimationFrame(() => this.fitToView()); } }, 'Load Minimal Init Patch')
          )
        )
      );
      this.applyTransform();
      this.renderCables();
      return;
    }

    const connectedPorts = new Set();
    for (const c of s.rack.cables) {
      connectedPorts.add(`${c.srcMod}:out:${c.srcPort}`);
      connectedPorts.add(`${c.dstMod}:in:${c.dstPort}`);
    }

    for (const mod of s.rack.modules) {
      const spec = MODULE_SPECS[mod.kind];
      if (!spec) continue;
      const pos = s.rack.positions[mod.slot] || { x: LANE_X[spec.category] || 28, y: 44 };
      const vuFill = el('div', { class: 'mod-vu-fill' });
      this.vuFills.set(mod.slot, vuFill);

      // Optional live vector visualizer per module type
      let visNode = null;
      let repaintVis = () => {};
      if (spec.hasWaveEditor) {
        const waveEd = createWaveRamEditor({
          wave: mod.wave,
          store: s,
          onDraw: (idx, val4, full) => {
            mod.wave = full;
            this.bridge.send({ type: 'rack_set_wave_ram', slot: mod.slot, stepIdx: idx, val4 });
          },
          onOp: (op) => {
            this.bridge.send({ type: 'rack_wave_op', slot: mod.slot, op, seed: (Date.now() & 0xffff) >>> 0 });
            s.markDirty(`Wave RAM Op (M${mod.slot})`);
          },
          onCommit: () => s.markDirty(`Draw Wave RAM (M${mod.slot})`),
        });
        visNode = waveEd.el;
      } else if (spec.hasVisual) {
        const vCanv = el('canvas', { class: 'vec-canvas', width: spec.width - 18, height: 44 });
        repaintVis = () => {
          if (spec.hasVisual === 'adsr') {
            drawAdsrGraphic(vCanv, { attack: mod.params[0], decay: mod.params[1], sustain: mod.params[2], release: mod.params[3], stepped: mod.params[4] > 0.5 });
          } else if (spec.hasVisual === 'filter') {
            drawFilterGraphic(vCanv, { mode: Math.round(mod.params[0]), cutoff: mod.params[1], reso: mod.params[2] });
          } else if (spec.hasVisual === 'lfo') {
            drawLfoGraphic(vCanv, { shape: Math.round(mod.params[0]), rate: mod.params[1], depth: mod.params[2], bipolar: mod.params[3] > 0.5 });
          }
        };
        visNode = el('div', { class: 'vec-box', style: { height: '44px' } }, vCanv);
        requestAnimationFrame(repaintVis);
      }

      // Parameters: switches/selects on top, continuous rotary knobs grouped in .knob-grid-2 / .knob-grid-3!
      const body = el('div', { class: 'mod-card-body' }, visNode);
      const barParams = spec.params.filter((p) => p.type === 'bar');
      const knobEls = [];
      for (const p of spec.params) {
        const val = mod.params[p.idx];
        const onParam = (nextVal, commit) => {
          mod.params[p.idx] = nextVal;
          this.bridge.send({ type: 'rack_set_param', slot: mod.slot, paramIdx: p.idx, value: nextVal, readWave: !!p.readWave });
          repaintVis();
          if (commit) s.markDirty(`${spec.name} ${p.label}`, { coalesceKey: `mod_${mod.slot}_${p.idx}` });
        };

        if (p.type === 'seg') {
          body.appendChild(createSegmented({ label: p.label, labels: p.labels, value: val, store: s, onChange: (v) => onParam(v, true) }).el);
        } else if (p.type === 'select') {
          const opts = p.dynamicSamples ? getDmaVoiceLabels(s.samples) : p.labels;
          body.appendChild(createSelect({ label: p.label, options: opts, value: Math.round(val), store: s, onChange: (v) => onParam(Number(v), true) }).el);
        } else {
          knobEls.push(createKnob({
            label: p.label, value: val, min: p.min, max: p.max, step: p.step, def: p.def,
            log: p.log, bipolar: p.bipolar, size: 'sm', fmt: p.fmt, store: s,
            onChange: (v) => onParam(v, false),
            onCommit: (v) => onParam(v, true),
          }).el);
        }
      }
      if (knobEls.length > 0) {
        const gridCls = barParams.length === 3 || barParams.length >= 5 ? 'knob-grid-3' : 'knob-grid-2';
        body.appendChild(el('div', { class: gridCls }, knobEls));
      }

      // Ports bar (Inputs left, Outputs right)
      const mkPort = (dir, p) => {
        const key = `${mod.slot}:${dir}:${p.port}`;
        const pEl = el(
          'div',
          {
            class: `mod-port${connectedPorts.has(key) ? ' connected' : ''}`,
            dataset: { slot: mod.slot, dir, port: p.port, sig: p.sig },
            onPointerdown: (e) => {
              if (this.pinchState || this.activeTouches.size >= 2) return;
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              e.stopPropagation();
              e.preventDefault();
              this.handlePortClick({ slot: mod.slot, dir, port: p.port, sig: p.sig }, e);
            },
          },
          dir === 'in' ? el('span', { class: `port-jack sig-${p.sig}` }) : null,
          el('span', {}, p.name),
          dir === 'out' ? el('span', { class: `port-jack sig-${p.sig}` }) : null
        );
        attachInfoHover(pEl, s, `${spec.name} [${p.name}] (${dir.toUpperCase()} · ${p.sig.toUpperCase()}) — Click to start or complete patch cable`);
        this.portEls.set(key, pEl);
        return pEl;
      };

      const portsBar = el(
        'div',
        { class: 'mod-ports-bar' },
        el('div', { class: 'mod-port-col' }, spec.inputs.map((p) => mkPort('in', p))),
        el('div', { class: 'mod-port-col', style: { justifyContent: 'flex-end' } }, spec.outputs.map((p) => mkPort('out', p)))
      );

      // Draggable Card Header
      const head = el(
        'div',
        { class: 'mod-card-head' },
        el('div', { class: 'mod-card-title' }, el('span', { class: 'badge-hw' }, spec.code), el('span', {}, spec.name)),
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          el('div', { class: 'mod-vu-bar', title: 'Live module output level' }, vuFill),
          el('button', {
            type: 'button',
            class: 'btn btn-icon btn-sm btn-ghost',
            title: `Remove ${spec.name}`,
            onClick: (e) => {
              e.stopPropagation();
              this.bridge.send({ type: 'rack_remove_module', slot: mod.slot });
              s.rack.modules = s.rack.modules.filter((m) => m.slot !== mod.slot);
              s.rack.cables = s.rack.cables.filter((c) => c.srcMod !== mod.slot && c.dstMod !== mod.slot);
              if (s.selectedModuleSlot === mod.slot) s.selectModule(null);
              s.markDirty(`Remove ${spec.name}`);
              s.emit('rack');
            },
          }, '×')
        )
      );

      const card = el(
        'div',
        {
          class: `mod-card${s.selectedModuleSlot === mod.slot ? ' selected' : ''}`,
          dataset: { slot: mod.slot },
          style: { left: `${pos.x}px`, top: `${pos.y}px`, width: `${spec.width}px` },
          onPointerdown: () => s.selectModule(mod.slot),
          onMouseenter: () => { this.hoveredSlot = mod.slot; this.renderCables(); },
          onMouseleave: () => { this.hoveredSlot = null; this.renderCables(); },
        },
        head,
        body,
        portsBar
      );

      // Smooth node dragging (mouse + touch; cancels cleanly if 2nd finger starts pinch!)
      let dragNode = false;
      let dragPid = null;
      let dx = 0, dy = 0, origX = 0, origY = 0;
      head.addEventListener('pointerdown', (e) => {
        if (this.pinchState || this.activeTouches.size >= 2) return;
        if ((e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('button')) return;
        e.stopPropagation();
        e.preventDefault();
        s.selectModule(mod.slot);
        dragNode = true;
        dragPid = e.pointerId;
        this.activeNodeDragCancel = () => { dragNode = false; dragPid = null; };
        const wPos = this.screenToWorld(e.clientX, e.clientY);
        dx = wPos.x; dy = wPos.y;
        origX = pos.x; origY = pos.y;
        try { head.setPointerCapture(e.pointerId); } catch {}
      });
      head.addEventListener('pointermove', (e) => {
        if (!dragNode || e.pointerId !== dragPid) return;
        if (this.pinchState || this.activeTouches.size >= 2) {
          dragNode = false;
          dragPid = null;
          return;
        }
        const wPos = this.screenToWorld(e.clientX, e.clientY);
        pos.x = Math.max(8, Math.round(origX + (wPos.x - dx)));
        pos.y = Math.max(30, Math.round(origY + (wPos.y - dy)));
        s.rack.positions[mod.slot] = { x: pos.x, y: pos.y };
        card.style.left = `${pos.x}px`;
        card.style.top = `${pos.y}px`;
        this.renderCables();
      });
      const finishNodeDrag = (e) => {
        if (!dragNode || (e?.pointerId !== undefined && e.pointerId !== dragPid)) return;
        dragNode = false;
        dragPid = null;
        this.activeNodeDragCancel = null;
        s.markDirty(`Move ${spec.name}`, { coalesceKey: `move_m_${mod.slot}` });
      };
      head.addEventListener('pointerup', finishNodeDrag);
      head.addEventListener('pointercancel', () => {
        dragNode = false;
        dragPid = null;
        this.activeNodeDragCancel = null;
      });

      this.nodesLayer.appendChild(card);
    }

    this.applyTransform();
    requestAnimationFrame(() => {
      this.repackOverlapsFromDOM();
      this.renderCables();
    });
  }

  /**
   * Resolves any vertical card overlap within the same lane using exact measured DOM heights.
   */
  repackOverlapsFromDOM() {
    const s = this.store;
    const cards = Array.from(this.nodesLayer.querySelectorAll('.mod-card')).map((node) => {
      const slot = Number(node.dataset.slot);
      const pos = s.rack.positions[slot] || { x: 28, y: 40 };
      return { node, slot, pos, w: node.offsetWidth || 240, h: node.offsetHeight || 220 };
    });
    cards.sort((a, b) => a.pos.y - b.pos.y);
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i];
        const b = cards[j];
        const xOverlap = a.pos.x < b.pos.x + b.w + 10 && a.pos.x + a.w + 10 > b.pos.x;
        if (xOverlap && b.pos.y < a.pos.y + a.h + 22) {
          b.pos.y = a.pos.y + a.h + 22;
          b.node.style.top = `${b.pos.y}px`;
          s.rack.positions[b.slot] = { x: b.pos.x, y: b.pos.y };
        }
      }
    }
  }

  syncSelectionClasses() {
    const sel = this.store.selectedModuleSlot;
    this.nodesLayer.querySelectorAll('.mod-card').forEach((n) => {
      n.classList.toggle('selected', Number(n.dataset.slot) === sel);
    });
  }

  findTargetPortAt(clientX, clientY, origin, isTouch = false) {
    const isValid = (cand) => {
      if (!cand || cand.slot === origin.slot || cand.dir === origin.dir) return false;
      const src = origin.dir === 'out' ? origin : cand;
      const dst = origin.dir === 'in' ? origin : cand;
      return arePortsCompatible(src.sig, dst.sig);
    };

    const hitEl = document.elementFromPoint(clientX, clientY)?.closest?.('.mod-port');
    if (hitEl && this.viewport.contains(hitEl)) {
      const cand = {
        slot: Number(hitEl.dataset.slot),
        dir: hitEl.dataset.dir,
        port: Number(hitEl.dataset.port),
        sig: hitEl.dataset.sig,
      };
      if (isValid(cand)) return cand;
    }

    const maxRadius = isTouch ? 36 : 18;
    let best = null;
    let bestDist = maxRadius;
    for (const [, pEl] of this.portEls) {
      const cand = {
        slot: Number(pEl.dataset.slot),
        dir: pEl.dataset.dir,
        port: Number(pEl.dataset.port),
        sig: pEl.dataset.sig,
      };
      if (!isValid(cand)) continue;
      const r = pEl.getBoundingClientRect();
      const dx = Math.max(r.left - clientX, 0, clientX - r.right);
      const dy = Math.max(r.top - clientY, 0, clientY - r.bottom);
      const dist = Math.hypot(dx, dy);
      if (dist <= bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    return best;
  }

  completePortConnection(a, b) {
    const s = this.store;
    this.pendingPort = null;
    this.dragWire = null;
    this.portDrag = null;
    this.clearPortHighlights();

    if (a.slot === b.slot || a.dir === b.dir) {
      this.renderCables();
      return;
    }

    const src = a.dir === 'out' ? a : b;
    const dst = a.dir === 'in' ? a : b;

    if (!arePortsCompatible(src.sig, dst.sig)) {
      s.toast(`Incompatible signal types: ${src.sig.toUpperCase()} → ${dst.sig.toUpperCase()}`, 'danger');
      this.renderCables();
      return;
    }

    this.bridge.send({ type: 'rack_connect', srcMod: src.slot, srcPort: src.port, dstMod: dst.slot, dstPort: dst.port, amount: 1.0 });
    const exists = s.rack.cables.find((c) => c.srcMod === src.slot && c.srcPort === src.port && c.dstMod === dst.slot && c.dstPort === dst.port);
    if (!exists) {
      s.rack.cables.push({ id: s.rack.cables.length, srcMod: src.slot, srcPort: src.port, dstMod: dst.slot, dstPort: dst.port, amount: 1.0 });
    }
    const key = `${src.slot}:${src.port}->${dst.slot}:${dst.port}`;
    s.selectCable(key);
    s.markDirty('Connect Patch Cable');
    s.emit('rack');
  }

  handlePortClick(info, ev) {
    const s = this.store;
    if (!this.pendingPort) {
      this.pendingPort = info;
      this.dragWire = this.screenToWorld(ev.clientX, ev.clientY);
      this.portDrag = {
        pointerId: ev.pointerId,
        origin: info,
        startX: ev.clientX,
        startY: ev.clientY,
        dragged: false,
        isTouch: ev.pointerType === 'touch',
      };
      try { this.viewport.setPointerCapture(ev.pointerId); } catch {}
      this.highlightCompatiblePorts(info);
      this.renderCables();
      s.setInfo(`Patching from ${info.sig.toUpperCase()} port — drag or tap a highlighted compatible port (Esc to cancel)`);
      return;
    }

    this.completePortConnection(this.pendingPort, info);
  }

  highlightCompatiblePorts(origin) {
    for (const [, pEl] of this.portEls) {
      const slot = Number(pEl.dataset.slot);
      const dir = pEl.dataset.dir;
      const sig = pEl.dataset.sig;
      if (slot === origin.slot || dir === origin.dir) {
        pEl.classList.add('incompatible');
        continue;
      }
      const ok = origin.dir === 'out' ? arePortsCompatible(origin.sig, sig) : arePortsCompatible(sig, origin.sig);
      pEl.classList.toggle('compatible', ok);
      pEl.classList.toggle('incompatible', !ok);
    }
  }

  clearPortHighlights() {
    for (const [, pEl] of this.portEls) {
      pEl.classList.remove('compatible', 'incompatible');
    }
  }

  getPortCenterWorld(slot, dir, port) {
    const pEl = this.portEls.get(`${slot}:${dir}:${port}`);
    if (!pEl) return null;
    const jack = pEl.querySelector('.port-jack') || pEl;
    const r = jack.getBoundingClientRect();
    return this.screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  bezierPath(x1, y1, x2, y2, ox = 0, oy = 0) {
    const dx = Math.abs(x2 - x1);
    const bend = Math.max(48, Math.min(180, dx * 0.45 + 32));
    // Subtle physical patch-cord gravity sag
    const sag = Math.min(46, dx * 0.14 + 14);
    return `M ${x1 + ox} ${y1 + oy} C ${x1 + bend + ox} ${y1 + sag + oy}, ${x2 - bend + ox} ${y2 + sag + oy}, ${x2 + ox} ${y2 + oy}`;
  }

  renderCables() {
    const ns = 'http://www.w3.org/2000/svg';
    const s = this.store;
    this.svg.innerHTML = '';
    this.cablePulses.clear();

    for (const c of s.rack.cables) {
      const p1 = this.getPortCenterWorld(c.srcMod, 'out', c.srcPort);
      const p2 = this.getPortCenterWorld(c.dstMod, 'in', c.dstPort);
      if (!p1 || !p2) continue;

      const srcMod = s.rack.modules.find((m) => m.slot === c.srcMod);
      const srcPort = MODULE_SPECS[srcMod?.kind]?.outputs.find((o) => o.port === c.srcPort);
      const sig = srcPort?.sig || 'audio';
      const key = `${c.srcMod}:${c.srcPort}->${c.dstMod}:${c.dstPort}`;
      const isSel = s.selectedCableKey === key;
      const dim = this.hoveredSlot !== null && c.srcMod !== this.hoveredSlot && c.dstMod !== this.hoveredSlot && !isSel;
      const d = this.bezierPath(p1.x, p1.y, p2.x, p2.y);

      // 3D Physical Patch-Cord Drop Shadow cast onto backplane
      const shad = document.createElementNS(ns, 'path');
      shad.setAttribute('d', this.bezierPath(p1.x, p1.y, p2.x, p2.y, 2, 5));
      shad.setAttribute('fill', 'none');
      shad.setAttribute('stroke', 'rgba(0, 0, 0, 0.58)');
      shad.setAttribute('stroke-width', isSel ? '5.2' : '4.0');
      shad.setAttribute('opacity', dim ? '0.18' : '1');
      shad.style.pointerEvents = 'none';

      // Rubberized braided cable jacket
      const vis = document.createElementNS(ns, 'path');
      vis.setAttribute('d', d);
      vis.setAttribute('class', `cable-vis sig-${sig}${isSel ? ' is-selected' : ''}${dim ? ' is-dimmed' : ''}`);
      vis.setAttribute('stroke-width', isSel ? '4.0' : '3.2');

      // Subtle glossy specular cord highlight along top edge
      const sheen = document.createElementNS(ns, 'path');
      sheen.setAttribute('d', this.bezierPath(p1.x, p1.y, p2.x, p2.y, 0, -0.7));
      sheen.setAttribute('fill', 'none');
      sheen.setAttribute('stroke', 'rgba(255, 224, 228, 0.22)');
      sheen.setAttribute('stroke-width', '0.9');
      sheen.setAttribute('opacity', dim ? '0.08' : '1');
      sheen.style.pointerEvents = 'none';

      const pulse = document.createElementNS(ns, 'path');
      pulse.setAttribute('d', d);
      pulse.setAttribute('class', 'cable-pulse');
      pulse.setAttribute('stroke', sig === 'gate' ? '#f59e0b' : '#ff4256');
      pulse.setAttribute('stroke-dasharray', '12 24');
      pulse.setAttribute('opacity', '0');

      const hit = document.createElementNS(ns, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('class', 'cable-hit');
      hit.addEventListener('click', (e) => {
        e.stopPropagation();
        s.selectCable(key);
        s.setInfo('Cable selected — Adjust Attenuverter gain in Right Inspector, or Right-Click cable to disconnect');
      });
      hit.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.bridge.send({ type: 'rack_disconnect_pair', srcMod: c.srcMod, srcPort: c.srcPort, dstMod: c.dstMod, dstPort: c.dstPort });
        s.rack.cables = s.rack.cables.filter((x) => x !== c);
        if (s.selectedCableKey === key) s.selectCable(null);
        s.markDirty('Disconnect Patch Cable');
        s.emit('rack');
      });

      this.svg.append(shad, vis, sheen, pulse, hit);
      this.cablePulses.set(key, { pulse, srcMod: c.srcMod });
    }

    // Active draft cable while patching
    if (this.pendingPort && this.dragWire) {
      const p1 = this.getPortCenterWorld(this.pendingPort.slot, this.pendingPort.dir, this.pendingPort.port);
      if (p1) {
        const draft = document.createElementNS(ns, 'path');
        const d = this.pendingPort.dir === 'out'
          ? this.bezierPath(p1.x, p1.y, this.dragWire.x, this.dragWire.y)
          : this.bezierPath(this.dragWire.x, this.dragWire.y, p1.x, p1.y);
        draft.setAttribute('d', d);
        draft.setAttribute('fill', 'none');
        draft.setAttribute('stroke', 'var(--signal-cyan)');
        draft.setAttribute('stroke-width', '2.2');
        draft.setAttribute('stroke-dasharray', '5 4');
        this.svg.appendChild(draft);
      }
    }
  }

  tickTelemetry() {
    const s = this.store;
    if (s.activeView !== 'modular') return;
    const levels = s.telemetry.levels;

    for (const [slot, fill] of this.vuFills) {
      const v = levels[slot] || 0;
      fill.style.width = `${Math.min(100, Math.round(v * 100))}%`;
    }

    // Signal-only cable activity (ZERO idle jitter when silent!)
    this.pulsePhase = (this.pulsePhase + 1.4) % 36;
    for (const { pulse, srcMod } of this.cablePulses.values()) {
      const v = levels[srcMod] || 0;
      if (v > 0.015) {
        pulse.setAttribute('opacity', String(Math.min(0.95, v * 1.15)));
        pulse.setAttribute('stroke-dashoffset', String(-this.pulsePhase));
      } else {
        pulse.setAttribute('opacity', '0');
      }
    }
  }
}
