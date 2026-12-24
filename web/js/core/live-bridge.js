// Shared Twin Live Agent Bridge Client (SSE + Command Dispatch).
// Connects the running browser studio UI to the local server's `/api/bridge/events` SSE channel
// so MCP agents can invoke ANY user action live in the open browser window with real-time feedback.

export function startLiveBridge({ appKind, actions, onStatus = () => {} }) {
  let es = null;
  let clientId = null;
  let reconnectTimer = null;
  let connected = false;

  const setStatus = (state, detail = '') => {
    connected = state === 'connected';
    onStatus({ state, connected, clientId, detail });
  };

  async function postJson(url, body) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      // ignore transient disconnect
    }
  }

  function connect() {
    if (typeof EventSource === 'undefined') {
      setStatus('offline', 'EventSource unavailable');
      return;
    }
    try {
      es = new EventSource('/api/bridge/events');
    } catch {
      scheduleReconnect();
      return;
    }

    es.addEventListener('hello', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        clientId = data.clientId;
        setStatus('connected', clientId);
        postJson('/api/bridge/hello', {
          clientId,
          meta: { appKind, url: window.location.href, ua: navigator.userAgent.slice(0, 64) },
        });
      } catch {
        setStatus('connected');
      }
    });

    es.addEventListener('command', async (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      const { cmdId, action, args } = msg;
      try {
        const fn = actions[action];
        if (typeof fn !== 'function') {
          throw new Error(`Unsupported live UI action: "${action}"`);
        }
        const result = await fn(args || {});
        await postJson('/api/bridge/result', { cmdId, ok: true, result });
      } catch (err) {
        await postJson('/api/bridge/result', {
          cmdId,
          ok: false,
          error: err?.message || String(err),
        });
      }
    });

    es.onerror = () => {
      if (es) {
        es.close();
        es = null;
      }
      setStatus('reconnecting');
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 2500);
  }

  connect();

  return {
    isConnected: () => connected,
    getClientId: () => clientId,
    close: () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (es) es.close();
    },
  };
}
