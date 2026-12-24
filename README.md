# driptune

A zero-dependency WebAssembly audio sequencer, synthesizer, modular patchbay, SFX lab, 8-bit sampler, and 6-channel console mixer — built with a hardware-inspired tactile interface for desktop, tablet, and mobile, paired with a full-parity **Model Context Protocol (MCP)** server (**120 tools**, **7 resources**) and a **2026–2027 Post-Quantum Cryptography (PQC)** keygen & authentication vault.

## Features

- **6 Integrated Workspaces (`Alt+1`–`Alt+6`)**:
  - **Compose**: 6-channel Arrangement Timeline, synchronized **Piano Roll** (with touch Erase mode & pinch-zoom), **Step Grid**, **Hex Tracker + 60 Hz Tick Tables**, and docked Track Device Strip.
  - **Synth**: 38-parameter PSG + DMA sound synthesizer with 16 curated presets, 32×4-bit drawable Wave RAM, live CRT oscilloscope, Hold Drone, multi-touch chromatic keystrip, and 1-click sample baking.
  - **Modular**: Pan/pinch-zoom Eurorack patchbay canvas with typed `Audio` / `CV` / `Gate` jacks, cable attenuverters (`-200%..+200%`), and 66 machined rotary knobs.
  - **SFX**: Parametric game-audio workbench with Archetype Seeds, 8-take mutation history strip, and batch `.zip` export.
  - **Sampler**: 8-slot 8-bit sample bank with draggable `IN`/`OUT` trim & loop handles, WAV/audio import, destructive processing, and RIFF `smpl` loop-chunk `.WAV` export.
  - **Mixer**: 6-channel vertical console with bipolar Pan knobs, blood-filled faders, dual L/R VU meters, and Master Bus strip.
- **Desktop, Tablet & Mobile Ready**:
  - Slide-over Library & Inspector drawers on `<= 1100px`, responsive multi-row transport header, safe-area `100dvh` layout, multi-touch 2-octave Piano Drawer, and automatic live WebAssembly `ScriptProcessorNode` fallback when served over plain HTTP on LAN/mesh networks (where `AudioWorklet` is unavailable).
- **Full-Parity MCP Server (120 Tools + 7 Resources)**:
  - Dual-mode execution: drives an open browser tab live via SSE (`/api/bridge/events`) or falls back seamlessly to native Node.js WebAssembly headless execution (`web/engine.wasm`).
- **Bundled 2026–2027 PQC Keygen (`pqc/`)**:
  - NIST FIPS 203 (`ML-KEM-768/1024`), FIPS 204 (`ML-DSA-65/87`), FIPS 205 (`SLH-DSA`), CFRG X-Wing, LAMPS Composite signatures, Argon2id + AES-256-GCM encrypted keystores, CNSA 2.0 compliance auditing, and `PQCT1` bearer tokens for `/mcp`.

## Quick Start

Requires **Node.js 22+** (Node 25+ recommended for native OpenSSL 3.5+ ML-KEM/ML-DSA/SLH-DSA support). Zero npm dependencies.

```bash
node scripts/serve.mjs
```

Or on Windows PowerShell:

```powershell
.\start.ps1
```

- **Studio UI**: `http://127.0.0.1:4173` (listens on `0.0.0.0:4173` by default; override with `HOST` / `PORT`)
- **Streamable HTTP MCP**: `http://127.0.0.1:4173/mcp`
- **PQC Keygen CLI**: `node pqc/cli.mjs self-test`

### MCP Client Configuration (`stdio`)

```json
{
  "mcpServers": {
    "driptune": {
      "command": "node",
      "args": ["mcp/stdio-server.mjs"],
      "env": {
        "STUDIO_URL": "http://127.0.0.1:4173"
      }
    }
  }
}
```

Toggle mandatory `PQCT1` bearer authentication on HTTP `/mcp` via the header Shield button, `STUDIO_MCP_REQUIRE_PQC_AUTH=1`, or the `pqc_set_auth_enforcement` MCP tool.
