// Shared Zero-Dependency MCP Server Runtime (JSON-RPC 2.0 over Streamable HTTP + stdio)
// + Live Browser UI SSE Command Bridge for dual-mode (Live UI + Headless WASM) execution.
// Compatible with MCP 2025-03-26, 2025-11-25 (initialize handshake), and 2026-07-28 (stateless server/discover).

import crypto from 'node:crypto';
import readline from 'node:readline';

export const SUPPORTED_MCP_VERSIONS = ['2026-07-28', '2025-11-25', '2025-03-26'];

/**
 * Coordinates live browser UI tabs connected via SSE (`/api/bridge/events`).
 * Allows MCP tools to execute directly inside an open browser UI window with real-time visual feedback,
 * and falls back seamlessly to the headless WASM engine when no browser is connected.
 */
export class LiveUiBridge {
  constructor() {
    this.clients = new Map(); // clientId -> { res, connectedAt, meta }
    this.pending = new Map(); // cmdId -> { resolve, reject, timer }
  }

  hasConnectedClient() {
    return this.clients.size > 0;
  }

  status() {
    return {
      connectedClients: this.clients.size,
      mode: this.clients.size > 0 ? 'live-ui' : 'headless-wasm',
      clients: Array.from(this.clients.entries()).map(([id, c]) => ({
        id,
        connectedAt: c.connectedAt,
        meta: c.meta,
      })),
    };
  }

  handleSse(req, res) {
    const clientId = crypto.randomBytes(8).toString('hex');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const entry = { res, connectedAt: new Date().toISOString(), meta: {} };
    this.clients.set(clientId, entry);

    const sendEvent = (event, data) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        this.clients.delete(clientId);
      }
    };

    sendEvent('hello', { clientId, connectedAt: entry.connectedAt });

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        this.clients.delete(clientId);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      this.clients.delete(clientId);
    });
  }

  handleHello(body) {
    const client = this.clients.get(body?.clientId);
    if (client && body?.meta) {
      client.meta = body.meta;
    }
    return { ok: true, status: this.status() };
  }

  handleCommandResult(body) {
    const cmdId = body?.cmdId;
    const p = this.pending.get(cmdId);
    if (!p) return { ok: false, error: 'Unknown or expired cmdId' };
    clearTimeout(p.timer);
    this.pending.delete(cmdId);
    if (body.ok) {
      p.resolve(body.result);
    } else {
      p.reject(new Error(body.error || 'Live UI command failed'));
    }
    return { ok: true };
  }

  /**
   * Dispatches an action to the most recently connected live browser tab and awaits its JSON result.
   */
  dispatch(action, args = {}, timeoutMs = 15000) {
    if (this.clients.size === 0) {
      return Promise.reject(new Error('No live browser UI connected'));
    }
    const entries = Array.from(this.clients.entries());
    const [clientId, client] = entries[entries.length - 1];
    const cmdId = crypto.randomBytes(10).toString('hex');

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(cmdId);
        reject(new Error(`Live UI bridge timed out waiting for "${action}" (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(cmdId, { resolve, reject, timer });
      try {
        client.res.write(`event: command\ndata: ${JSON.stringify({ cmdId, action, args })}\n\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(cmdId);
        this.clients.delete(clientId);
        reject(err);
      }
    });
  }
}

/**
 * Formats a tool return value into valid MCP `tools/call` content blocks.
 * Handlers may return:
 * - `{ __mcpContent: [...] }` for custom mixed text + image content blocks
 * - Any plain JS value/object -> JSON text block
 */
function formatToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.__mcpContent)) {
    return { content: value.__mcpContent, isError: false };
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? { ok: true }, null, 2);
  return {
    content: [{ type: 'text', text }],
    isError: false,
  };
}

/**
 * Creates a full MCP JSON-RPC 2.0 server router supporting tools & resources.
 */
export function createMcpServer({
  name,
  version = '1.0.0',
  description = '',
  tools = [],
  resources = [],
  readResource = null,
}) {
  const toolMap = new Map();
  for (const t of tools) {
    toolMap.set(t.name, t);
  }

  const serverInfo = { name, version, description };
  const capabilities = {
    tools: { listChanged: false },
    resources: { listChanged: false },
  };

  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    try {
      // Handshake & Discovery (supports both 2025-11-25 initialize & 2026-07-28 server/discover)
      if (method === 'initialize') {
        const reqVer = params?.protocolVersion;
        const protocolVersion = SUPPORTED_MCP_VERSIONS.includes(reqVer) ? reqVer : '2025-11-25';
        return {
          jsonrpc: '2.0',
          id,
          result: { protocolVersion, capabilities, serverInfo },
        };
      }

      if (method === 'server/discover') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersions: SUPPORTED_MCP_VERSIONS,
            capabilities,
            serverInfo,
          },
        };
      }

      if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: { pong: true, ts: Date.now() } };
      }

      if (method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema || { type: 'object', properties: {} },
            })),
          },
        };
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        const tool = toolMap.get(toolName);
        if (!tool) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          };
        }
        try {
          const out = await tool.handler(toolArgs);
          return {
            jsonrpc: '2.0',
            id,
            result: formatToolResult(out),
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2) }],
              isError: true,
            },
          };
        }
      }

      if (method === 'resources/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: resources.map((r) => ({
              uri: r.uri,
              name: r.name,
              description: r.description,
              mimeType: r.mimeType || 'application/json',
            })),
          },
        };
      }

      if (method === 'resources/read') {
        const uri = params?.uri;
        if (!readResource) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: 'Resources not enabled on this server' },
          };
        }
        const contents = await readResource(uri);
        return {
          jsonrpc: '2.0',
          id,
          result: { contents },
        };
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || String(err) },
      };
    }
  }

  /**
   * Streamable HTTP MCP endpoint handler (`POST /mcp`, `GET /mcp`).
   */
  async function handleHttpMcp(req, res, readJsonBody, sendJson, verifyAuth = null) {
    if (verifyAuth) {
      const check = verifyAuth(req);
      if (!check.ok) {
        sendJson(res, check.status || 401, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: check.error },
        });
        return;
      }
    }

    if (req.method === 'GET') {
      // Discovery info / health probe
      sendJson(res, 200, {
        protocolVersions: SUPPORTED_MCP_VERSIONS,
        serverInfo,
        capabilities,
        toolCount: tools.length,
        resourceCount: resources.length,
      });
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }

    const payload = await readJsonBody(req);
    const wantsSse = String(req.headers.accept || '').includes('text/event-stream');

    let response;
    if (Array.isArray(payload)) {
      const results = [];
      for (const m of payload) {
        const r = await handleJsonRpcMessage(m);
        if (r !== null) results.push(r);
      }
      if (results.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      response = results;
    } else {
      response = await handleJsonRpcMessage(payload);
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
    }

    if (wantsSse) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
      res.end();
      return;
    }

    sendJson(res, 200, response);
  }

  /**
   * Starts newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout.
   */
  function startStdio() {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const out = [];
          for (const item of parsed) {
            const r = await handleJsonRpcMessage(item);
            if (r !== null) out.push(r);
          }
          if (out.length > 0) process.stdout.write(`${JSON.stringify(out)}\n`);
        } else {
          const r = await handleJsonRpcMessage(parsed);
          if (r !== null) process.stdout.write(`${JSON.stringify(r)}\n`);
        }
      } catch (err) {
        const errResp = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err?.message || String(err)}` },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
      }
    });
  }

  return {
    serverInfo,
    tools,
    resources,
    handleJsonRpcMessage,
    handleHttpMcp,
    startStdio,
  };
}
