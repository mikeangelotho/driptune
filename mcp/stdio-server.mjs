#!/usr/bin/env node
// Audio Sequencer MCP Server — Stdio Entry Point (Dual-Mode: Live HTTP Proxy OR Headless WASM).
// Probes `${STUDIO_URL || 'http://127.0.0.1:4173'}/mcp` (350ms). If the live studio HTTP server
// is running, proxies every JSON-RPC message over HTTP (with optional PQCT1 Bearer token) so
// agents drive the live open browser studio! If offline, boots the native headless WASM MCP server.

import readline from 'node:readline';
import { createPqcService } from '../pqc/mcp-auth.mjs';
import { createMcpServer } from '../pqc/mcp-runtime.mjs';
import { createSequencerController } from './engine-controller.mjs';
import { createSequencerMcpToolset } from './tools.mjs';

const STUDIO_URL = (process.env.STUDIO_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const MCP_ENDPOINT = `${STUDIO_URL}/mcp`;
const PQC_TOKEN = process.env.STUDIO_PQC_TOKEN || '';

async function probeLiveServer(timeoutMs = 350) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers = PQC_TOKEN ? { Authorization: `Bearer ${PQC_TOKEN}` } : {};
    const resp = await fetch(MCP_ENDPOINT, { method: 'GET', headers, signal: ac.signal });
    return resp.ok || resp.status === 401 || resp.status === 403;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function startHttpProxyStdio() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (PQC_TOKEN) headers.Authorization = `Bearer ${PQC_TOKEN}`;
      const resp = await fetch(MCP_ENDPOINT, {
        method: 'POST',
        headers,
        body: trimmed,
      });
      if (resp.status === 202) return; // JSON-RPC notification accepted with empty body
      const text = await resp.text();
      if (text.trim()) {
        process.stdout.write(`${text.trim()}\n`);
      }
    } catch (err) {
      let id = null;
      try { id = JSON.parse(trimmed)?.id ?? null; } catch {}
      const errResp = {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: `Live studio proxy error: ${err?.message || String(err)}` },
      };
      process.stdout.write(`${JSON.stringify(errResp)}\n`);
    }
  });
}

async function main() {
  const liveUp = process.env.STUDIO_FORCE_HEADLESS === '1' ? false : await probeLiveServer(350);
  if (liveUp) {
    startHttpProxyStdio();
    return;
  }

  const headlessEngine = await createSequencerController();
  const pqcService = createPqcService({ audience: 'sequencer-mcp', requireAuth: false });
  const toolset = createSequencerMcpToolset({ headlessEngine, liveUiBridge: null, pqcService });
  const mcpServer = createMcpServer({
    name: 'audio-sequencer-mcp',
    version: '1.0.0',
    description: 'Full-parity Audio Sequencer MCP server (Compose, Synth, Modular, SFX, 8-Bit Sampler, Mixer, WASM WAV/ZIP Export, and 2026-2027 PQC Keygen).',
    tools: toolset.tools,
    resources: toolset.resources,
    readResource: toolset.readResource,
  });

  mcpServer.startStdio();
}

main().catch((err) => {
  process.stderr.write(`audio-sequencer-mcp fatal error: ${err?.stack || err}\n`);
  process.exit(1);
});
