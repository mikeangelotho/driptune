// Shared Twin MCP & Post-Quantum Cryptography (2026-2027) Security Modal.
// Identical UX across Audio Sequencer and Pixel Editor:
// - Inspect MCP Streamable HTTP & stdio endpoints + Live UI Bridge status
// - Generate, rotate, and revoke NIST FIPS 203/204/205 + Hybrid X-Wing / LAMPS Composite keys
// - Issue & copy PQCT1 post-quantum capability tokens for MCP agent authentication
// - Toggle HTTP MCP PQC token enforcement & export public key bundles

import { el } from './controls.js';

export function createPqcSecurityModal({ store, router, appName, port, stdioScriptPath }) {
  let backdrop = null;
  let activeTab = 'keys'; // keys | mcp | tokens
  let statusData = null;
  let bridgeData = null;
  let lastToken = null;
  let loading = false;

  function close() {
    if (backdrop) {
      backdrop.remove();
      backdrop = null;
    }
    router?.popOverlay?.('pqc-security');
  }

  async function api(url, opts = {}) {
    const resp = await fetch(url, {
      cache: 'no-cache',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      ...opts,
    });
    const data = await resp.json();
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    return data;
  }

  async function refresh() {
    loading = true;
    render();
    try {
      const [pqc, br] = await Promise.all([
        api('/api/pqc/status'),
        api('/api/bridge/status').catch(() => ({ connectedClients: 0, mode: 'offline' })),
      ]);
      statusData = pqc;
      bridgeData = br;
    } catch (err) {
      store?.toast?.(`Security API unavailable: ${err.message}`, 'danger');
    } finally {
      loading = false;
      render();
    }
  }

  function copyText(text, label) {
    navigator.clipboard?.writeText(text).then(
      () => store?.toast?.(`Copied ${label}`, 'success'),
      () => store?.toast?.(`Select and copy ${label} manually`, 'info')
    );
  }

  function render() {
    if (!backdrop) return;
    backdrop.innerHTML = '';

    const tabBar = el(
      'div',
      { class: 'seg-group' },
      [
        { id: 'keys',   label: 'PQC Keygen & Vault' },
        { id: 'tokens', label: 'PQCT1 Auth Tokens' },
        { id: 'mcp',    label: 'MCP Server & Bridge' },
      ].map((t) =>
        el('button', {
          type: 'button',
          class: `seg-btn${activeTab === t.id ? ' active' : ''}`,
          onClick: () => { activeTab = t.id; render(); },
        }, t.label)
      )
    );

    const body = el('div', { class: 'modal-body' }, tabBar);

    if (loading && !statusData) {
      body.append(el('div', { class: 'modal-sub' }, 'Loading post-quantum keystore & MCP status…'));
    } else if (statusData) {
      const { runtime, keystore, audit, enforceHttpAuth, audience } = statusData;

      if (activeTab === 'keys') {
        // Compliance summary strip
        body.append(
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' },
              el('span', {}, '2026–2027 Post-Quantum Posture'),
              el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                el('span', { class: 'badge-hw', style: { color: audit.cnsa2Ready ? 'var(--signal-green)' : 'var(--signal-amber)' } },
                  audit.cnsa2Ready ? 'CNSA 2.0 READY' : 'LEVEL 3'
                ),
                el('span', { class: 'badge-hw', style: { color: audit.hybridReady ? 'var(--signal-cyan)' : 'var(--ink-secondary)' } },
                  audit.hybridReady ? 'HYBRID ACTIVE' : 'PURE PQC'
                )
              )
            ),
            el('div', { class: 'mono', style: { fontSize: '10.5px', color: 'var(--ink-secondary)' } },
              `Node ${runtime.nodeVersion} · OpenSSL ${runtime.opensslVersion} · Argon2id ${runtime.argon2id ? 'Native' : 'Off'} · Vault: ${keystore.vaultPath}`
            )
          )
        );

        // Keygen form
        const profileSel = el(
          'select',
          { class: 'daw-select' },
          (keystore.profiles || []).map((p) =>
            el('option', { value: p.id }, `${p.label}${p.recommended ? ' ★' : ''}`)
          )
        );
        const labelInp = el('input', { type: 'text', class: 'daw-input', placeholder: 'e.g. mcp-agent-2027' });
        const passInp = el('input', { type: 'password', class: 'daw-input', placeholder: 'Optional ≥8 char Argon2id passphrase' });
        const ttlInp = el('input', { type: 'number', class: 'daw-input', min: 1, max: 3650, value: 365 });

        body.append(
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' },
              el('span', {}, 'Generate Post-Quantum / Hybrid Keypair'),
              el('span', { class: 'badge-hw' }, 'FIPS 203 / 204 / 205')
            ),
            el('label', { class: 'form-row' }, el('span', {}, 'Algorithm Profile'), profileSel),
            el('div', { class: 'form-grid-3' },
              el('label', { class: 'form-row' }, el('span', {}, 'Key Label'), labelInp),
              el('label', { class: 'form-row' }, el('span', {}, 'TTL (Days)'), ttlInp),
              el('label', { class: 'form-row' }, el('span', {}, 'Vault Passphrase'), passInp)
            ),
            el('div', { style: { display: 'flex', gap: '6px', marginTop: '2px' } },
              el('button', {
                type: 'button',
                class: 'btn btn-solid btn-sm',
                onClick: async () => {
                  try {
                    await api('/api/pqc/generate', {
                      method: 'POST',
                      body: JSON.stringify({
                        profile: profileSel.value,
                        label: labelInp.value.trim() || undefined,
                        ttlDays: Number(ttlInp.value) || 365,
                        passphrase: passInp.value || null,
                        setActive: true,
                      }),
                    });
                    store?.toast?.(`Generated ${profileSel.value} keypair`, 'success');
                    await refresh();
                  } catch (err) {
                    store?.toast?.(`Keygen failed: ${err.message}`, 'danger');
                  }
                },
              }, '+ Generate Keypair'),
              el('button', {
                type: 'button',
                class: 'btn btn-sm',
                onClick: async () => {
                  try {
                    const r = await api('/api/pqc/rotate', { method: 'POST', body: JSON.stringify({ target: 'sig' }) });
                    store?.toast?.(`Rotated signing key → ${r.newKey.kid}`, 'success');
                    await refresh();
                  } catch (err) {
                    store?.toast?.(`Rotate failed: ${err.message}`, 'danger');
                  }
                },
              }, 'Rotate Signing Key'),
              el('button', {
                type: 'button',
                class: 'btn btn-sm',
                onClick: async () => {
                  try {
                    const r = await api('/api/pqc/rotate', { method: 'POST', body: JSON.stringify({ target: 'kem' }) });
                    store?.toast?.(`Rotated KEM key → ${r.newKey.kid}`, 'success');
                    await refresh();
                  } catch (err) {
                    store?.toast?.(`Rotate failed: ${err.message}`, 'danger');
                  }
                },
              }, 'Rotate KEM Key'),
              el('button', {
                type: 'button',
                class: 'btn btn-sm',
                onClick: async () => {
                  try {
                    const res = await api('/api/pqc/public-bundle');
                    copyText(JSON.stringify(res.bundle, null, 2), 'Public Key Bundle JSON');
                  } catch (err) {
                    store?.toast?.(`Export failed: ${err.message}`, 'danger');
                  }
                },
              }, 'Copy Public Bundle')
            )
          )
        );

        // Active & stored keys list
        const keyRows = (keystore.keys || []).slice().reverse().map((k) => {
          const isAct = k.isActiveSigning || k.isActiveKem;
          return el('div', { class: 'pqc-key-row' },
            el('div', { class: 'pqc-key-meta' },
              el('div', { style: { display: 'flex', gap: '5px', alignItems: 'center' } },
                el('span', { class: 'pqc-key-kid' }, k.kid),
                isAct ? el('span', { class: 'badge-hw', style: { color: 'var(--signal-green)' } }, 'ACTIVE') : null,
                k.status === 'retired' ? el('span', { class: 'badge-hw', style: { color: 'var(--signal-amber)' } }, 'RETIRED') : null,
                k.status === 'revoked' ? el('span', { class: 'badge-hw', style: { color: 'var(--signal-red)' } }, 'REVOKED') : null,
                k.encrypted ? el('span', { class: 'badge-hw', style: { color: 'var(--signal-cyan)' } }, 'ARGON2ID') : null
              ),
              el('div', { class: 'pqc-key-sub' },
                `${k.profile} · L${k.nistLevel} · pub ${k.publicKey.pqcPublicBytes}B · sha3:${k.fingerprintSha3_256.slice(0, 16)}…`
              )
            ),
            el('div', { style: { display: 'flex', gap: '4px', flexShrink: 0 } },
              el('button', {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                onClick: () => copyText(k.publicKey.pqcSpkiPem, `${k.kid} SPKI PEM`),
              }, 'PEM'),
              k.status !== 'revoked'
                ? el('button', {
                    type: 'button',
                    class: 'btn btn-sm btn-danger',
                    onClick: async () => {
                      await api('/api/pqc/revoke', { method: 'POST', body: JSON.stringify({ kid: k.kid }) });
                      store?.toast?.(`Revoked ${k.kid}`, 'info');
                      await refresh();
                    },
                  }, 'Revoke')
                : null
            )
          );
        });

        body.append(
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' },
              el('span', {}, `Keystore Inventory (${(keystore.keys || []).length})`),
              el('span', { class: 'mono', style: { fontSize: '10px', color: 'var(--ink-muted)' } }, 'SHA3-256 Fingerprints')
            ),
            el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '185px', overflowY: 'auto' } }, keyRows)
          )
        );
      } else if (activeTab === 'tokens') {
        const subInp = el('input', { type: 'text', class: 'daw-input', value: 'agent-client' });
        const ttlInp = el('input', { type: 'number', class: 'daw-input', min: 60, max: 31536000, value: 86400 });
        const scopeInp = el('input', { type: 'text', class: 'daw-input mono', value: '*' });
        const authChk = el('input', {
          type: 'checkbox',
          checked: !!enforceHttpAuth,
          onChange: async () => {
            try {
              await api('/api/pqc/config', {
                method: 'POST',
                body: JSON.stringify({ enforceHttpAuth: authChk.checked }),
              });
              store?.toast?.(`HTTP MCP PQC Auth ${authChk.checked ? 'ENFORCED' : 'Optional (localhost)'}`, 'info');
              await refresh();
            } catch (err) {
              store?.toast?.(`Config failed: ${err.message}`, 'danger');
            }
          },
        });

        body.append(
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' },
              el('span', {}, 'Issue Post-Quantum Signed Capability Token (PQCT1)'),
              el('span', { class: 'badge-hw' }, 'ML-DSA-87 + Ed25519')
            ),
            el('div', { class: 'form-grid-3' },
              el('label', { class: 'form-row' }, el('span', {}, 'Subject'), subInp),
              el('label', { class: 'form-row' }, el('span', {}, 'TTL (sec)'), ttlInp),
              el('label', { class: 'form-row' }, el('span', {}, 'Scopes (CSV)'), scopeInp)
            ),
            el('label', { class: 'check-row' }, authChk, el('span', {}, 'Require Authorization: Bearer <PQCT1> on HTTP /mcp endpoint')),
            el('div', { style: { display: 'flex', gap: '6px' } },
              el('button', {
                type: 'button',
                class: 'btn btn-solid btn-sm',
                onClick: async () => {
                  try {
                    const scopes = scopeInp.value.split(',').map((s) => s.trim()).filter(Boolean);
                    lastToken = await api('/api/pqc/token/issue', {
                      method: 'POST',
                      body: JSON.stringify({
                        sub: subInp.value.trim() || 'agent',
                        aud: audience,
                        scopes: scopes.length ? scopes : ['*'],
                        ttlSeconds: Number(ttlInp.value) || 86400,
                      }),
                    });
                    copyText(lastToken.token, 'PQCT1 Token');
                    render();
                  } catch (err) {
                    store?.toast?.(`Token issue failed: ${err.message}`, 'danger');
                  }
                },
              }, 'Issue & Copy PQCT1 Token')
            )
          )
        );

        if (lastToken) {
          body.append(
            el('div', { class: 'panel-block' },
              el('div', { class: 'panel-block-title' },
                el('span', {}, `Issued Token (${lastToken.sigBytes} B PQC Signature)`),
                el('button', { type: 'button', class: 'btn btn-sm', onClick: () => copyText(lastToken.token, 'PQCT1 Token') }, 'Copy')
              ),
              el('div', { class: 'code-pre', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '110px' } }, lastToken.token)
            )
          );
        }
      } else {
        const httpUrl = `http://127.0.0.1:${port}/mcp`;
        const mcpConfigSnippet = JSON.stringify({
          mcpServers: {
            [audience]: {
              command: 'node',
              args: [stdioScriptPath],
              env: { STUDIO_URL: `http://127.0.0.1:${port}` },
            },
          },
        }, null, 2);

        body.append(
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' },
              el('span', {}, `${appName} — MCP Server Endpoints`),
              el('span', { class: 'status-led-pill static' },
                el('span', { class: `led-dot ${bridgeData?.connectedClients > 0 ? 'cyan' : 'amber'}` }),
                el('span', { class: 'mono', style: { fontSize: '10px' } },
                  bridgeData?.connectedClients > 0 ? 'Live UI Bridge Active' : 'Headless WASM Mode'
                )
              )
            ),
            el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)' } }, `Streamable HTTP (2025-11-25 / 2026-07-28): ${httpUrl}`),
            el('div', { class: 'mono', style: { fontSize: '11px', color: 'var(--ink-secondary)' } }, `Stdio Transport: node ${stdioScriptPath}`),
            el('div', { style: { display: 'flex', gap: '6px', marginTop: '2px' } },
              el('button', { type: 'button', class: 'btn btn-sm', onClick: () => copyText(httpUrl, 'HTTP MCP URL') }, 'Copy HTTP URL'),
              el('button', { type: 'button', class: 'btn btn-sm', onClick: () => copyText(mcpConfigSnippet, 'MCP Client JSON Config') }, 'Copy MCP Config JSON')
            )
          ),
          el('div', { class: 'panel-block' },
            el('div', { class: 'panel-block-title' }, el('span', {}, 'Agent Client Configuration (stdio)')),
            el('pre', { class: 'code-pre' }, mcpConfigSnippet)
          )
        );
      }
    }

    const card = el(
      'div',
      { class: 'modal-card wide', onClick: (e) => e.stopPropagation() },
      el('div', { class: 'modal-head' },
        el('div', {},
          el('div', { class: 'modal-title' }, 'MCP Bridge & Post-Quantum Keygen'),
          el('div', { class: 'modal-sub' }, 'NIST FIPS 203/204/205 · CFRG X-Wing · LAMPS Composite · CNSA 2.0 (2026–2027)')
        ),
        el('button', { type: 'button', class: 'btn btn-icon btn-ghost', onClick: close }, '×')
      ),
      body,
      el('div', { class: 'modal-foot' },
        el('span', { class: 'modal-sub' }, 'Zero-dependency native OpenSSL 3.5+ post-quantum cryptography'),
        el('div', { style: { display: 'flex', gap: '6px' } },
          el('button', { type: 'button', class: 'btn btn-sm', onClick: refresh }, '↻ Refresh'),
          el('button', { type: 'button', class: 'btn btn-solid btn-sm', onClick: close }, 'Done')
        )
      )
    );

    backdrop.appendChild(card);
  }

  function open(tab = 'keys') {
    activeTab = tab;
    close();
    backdrop = el('div', { class: 'modal-backdrop', onClick: close });
    document.body.appendChild(backdrop);
    router?.pushOverlay?.('pqc-security', close);
    refresh();
  }

  return { open, close };
}
