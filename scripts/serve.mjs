// Zero-dependency ESM HTTP Server for Audio Sequencer.
// Mounts:
// - Streamable HTTP MCP (`/mcp`) with optional PQCT1 Post-Quantum Auth
// - Live Browser UI SSE Command Bridge (`/api/bridge/*`)
// - 2026-2027 Post-Quantum Keygen & Token Vault API (`/api/pqc/*`)
// - Safe Local Workspace Read/Write API (`/api/workspace/*`)
// - Static Studio Web UI (`web/`)

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPqcService } from '../pqc/mcp-auth.mjs';
import { createMcpServer, LiveUiBridge } from '../pqc/mcp-runtime.mjs';
import { createSequencerController } from '../mcp/engine-controller.mjs';
import { createSequencerMcpToolset } from '../mcp/tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '..', 'web');
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.zip': 'application/zip',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

function readRawBody(req, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

async function start() {
  const headlessEngine = await createSequencerController();
  const workspace = headlessEngine.workspace;
  const liveUiBridge = new LiveUiBridge();
  const pqcService = createPqcService({ audience: 'sequencer-mcp' });
  const toolset = createSequencerMcpToolset({ headlessEngine, liveUiBridge, pqcService });
  const mcpServer = createMcpServer({
    name: 'audio-sequencer-mcp',
    version: '1.0.0',
    description: 'Full-parity Audio Sequencer MCP server (Live UI SSE Bridge + Headless WebAssembly + 2026-2027 PQC Security).',
    tools: toolset.tools,
    resources: toolset.resources,
    readResource: toolset.readResource,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const urlPath = u.pathname;

      // 1. Streamable HTTP MCP Endpoint (POST/GET /mcp)
      if (urlPath === '/mcp') {
        await mcpServer.handleHttpMcp(req, res, readJsonBody, sendJson, pqcService.verifyAuthHeader);
        return;
      }

      // 2. Live Browser UI SSE Command Bridge (/api/bridge/*)
      if (urlPath === '/api/bridge/events' && req.method === 'GET') {
        liveUiBridge.handleSse(req, res);
        return;
      }
      if (urlPath === '/api/bridge/hello' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, liveUiBridge.handleHello(body));
        return;
      }
      if (urlPath === '/api/bridge/result' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, liveUiBridge.handleCommandResult(body));
        return;
      }
      if (urlPath === '/api/bridge/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, ...liveUiBridge.status(), toolCount: toolset.tools.length });
        return;
      }

      // 3. 2026-2027 Post-Quantum Keygen & Token Vault API (/api/pqc/*)
      if (urlPath.startsWith('/api/pqc/')) {
        const handled = await pqcService.handleHttpRoute(req, res, urlPath, readJsonBody, sendJson);
        if (handled) return;
      }

      // 4. Safe Local Workspace Bridge (/api/workspace/*)
      if (urlPath === '/api/workspace/list' && req.method === 'GET') {
        sendJson(res, 200, workspace.list());
        return;
      }
      if (urlPath === '/api/workspace/file' && req.method === 'GET') {
        const rel = u.searchParams.get('rel') || '';
        const full = workspace.safePath(rel);
        if (!full || !fs.existsSync(full)) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Workspace file not found');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        res.end(fs.readFileSync(full));
        return;
      }
      if (urlPath === '/api/workspace/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const files = Array.isArray(body?.files) ? body.files : (body?.rel ? [body] : []);
        const result = workspace.saveFiles(files);
        sendJson(res, 200, result);
        return;
      }

      // 5. Static Web Studio Files
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, rel);
      if (!fullPath.startsWith(WEB_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end(`Not found: ${rel}`);
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        res.end(data);
      });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
  });

  server.listen(PORT, HOST, () => {
    const lanIps = Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i.address);
    console.log(`Audio Sequencer listening on ${HOST}:${PORT}`);
    console.log(`Local Studio UI:           http://127.0.0.1:${PORT}`);
    for (const ip of lanIps) {
      console.log(`Network Studio UI:         http://${ip}:${PORT}`);
    }
    console.log(`MCP Streamable HTTP:       http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/mcp (${toolset.tools.length} tools, PQC auth ${pqcService.getEnforceHttpAuth() ? 'ENFORCED' : 'optional'})`);
    console.log(`Workspace folder:          ${workspace.root}`);
  });
}

start().catch((err) => {
  console.error('Failed to start Audio Sequencer server:', err);
  process.exit(1);
});
