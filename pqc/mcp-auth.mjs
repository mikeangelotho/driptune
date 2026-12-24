// Reusable HTTP & MCP Integration Layer for the 2026-2027 Post-Quantum Keygen System.
// Provides:
// 1) Shared `/api/pqc/*` REST routes for both Studio web UIs (twin Security & Keygen modal)
// 2) Optional/configurable PQCT1 bearer token verification for Streamable HTTP MCP endpoints
// 3) Full set of MCP tools (`pqc_*`) so agents can generate, rotate, revoke, audit, sign,
//    encapsulate, seal/open envelopes, and issue/verify capability tokens.

import { PqcKeystore } from './keystore.mjs';
import { deriveSessionKeys, getRuntimeCapabilities, PQC_PROFILES } from './pqc-core.mjs';

export function createPqcService({ vaultPath, audience = '*', requireAuth = false } = {}) {
  const keystore = new PqcKeystore(vaultPath);
  let enforceHttpAuth = !!requireAuth || process.env.STUDIO_MCP_REQUIRE_PQC_AUTH === '1';

  function verifyAuthHeader(req) {
    if (!enforceHttpAuth) return { ok: true, mode: 'open-localhost' };
    const auth = req.headers?.authorization || req.headers?.['x-pqc-token'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(auth).trim();
    if (!token) {
      return { ok: false, status: 401, error: 'Missing PQCT1 post-quantum capability token (Authorization: Bearer pqct1...)' };
    }
    const res = keystore.verifyToken(token, { expectedAud: audience });
    if (!res.valid) {
      return { ok: false, status: 403, error: `Invalid PQC token: ${res.reason}` };
    }
    return { ok: true, mode: 'pqc-verified', auth: res };
  }

  /**
   * Handles `/api/pqc/*` routes inside a studio HTTP server.
   * Returns `true` if the request was handled, `false` otherwise.
   */
  async function handleHttpRoute(req, res, urlPath, readJsonBody, sendJson) {
    if (!urlPath.startsWith('/api/pqc/')) return false;

    if (urlPath === '/api/pqc/status' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        enforceHttpAuth,
        audience,
        runtime: getRuntimeCapabilities(),
        keystore: keystore.summary(),
        audit: keystore.audit(),
      });
      return true;
    }

    if (urlPath === '/api/pqc/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (typeof body?.enforceHttpAuth === 'boolean') {
        enforceHttpAuth = body.enforceHttpAuth;
      }
      sendJson(res, 200, { ok: true, enforceHttpAuth });
      return true;
    }

    if (urlPath === '/api/pqc/generate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const key = keystore.generateKey(body?.profile || 'composite-mldsa87-ed25519', {
        label: body?.label,
        ttlDays: body?.ttlDays ? Number(body.ttlDays) : 365,
        passphrase: body?.passphrase || null,
        setActive: body?.setActive !== false,
      });
      sendJson(res, 200, { ok: true, key, keystore: keystore.summary() });
      return true;
    }

    if (urlPath === '/api/pqc/rotate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = keystore.rotateKey(body?.target || 'sig', {
        profile: body?.profile,
        label: body?.label,
        passphrase: body?.passphrase || null,
      });
      sendJson(res, 200, { ok: true, ...result, keystore: keystore.summary() });
      return true;
    }

    if (urlPath === '/api/pqc/revoke' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const key = keystore.revokeKey(body?.kid, body?.reason || 'studio-ui-revoke');
      sendJson(res, 200, { ok: true, key, keystore: keystore.summary() });
      return true;
    }

    if (urlPath === '/api/pqc/encrypt-key' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const out = keystore.encryptKeyAtRest(body?.kid, body?.passphrase);
      sendJson(res, 200, { ok: true, ...out, keystore: keystore.summary() });
      return true;
    }

    if (urlPath === '/api/pqc/token/issue' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const issued = keystore.issueToken({
        sub: body?.sub || 'agent',
        aud: body?.aud || audience,
        scopes: Array.isArray(body?.scopes) ? body.scopes : ['*'],
        ttlSeconds: body?.ttlSeconds ? Number(body.ttlSeconds) : 86400,
      }, { kid: body?.kid || null, passphrase: body?.passphrase || null });
      sendJson(res, 200, { ok: true, ...issued });
      return true;
    }

    if (urlPath === '/api/pqc/token/verify' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const verdict = keystore.verifyToken(body?.token || '', {
        expectedAud: body?.aud || null,
        requiredScope: body?.scope || null,
      });
      sendJson(res, 200, { ok: true, ...verdict });
      return true;
    }

    if (urlPath === '/api/pqc/public-bundle' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, bundle: keystore.exportPublicBundle() });
      return true;
    }

    if (urlPath === '/api/pqc/envelope/seal' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const envelope = keystore.seal(body?.plaintext || '', {
        recipientKid: body?.recipientKid || null,
        signWithKid: body?.sign ? 'active' : null,
        passphrase: body?.passphrase || null,
      });
      sendJson(res, 200, { ok: true, envelope });
      return true;
    }

    if (urlPath === '/api/pqc/envelope/open' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const pt = keystore.open(body?.envelope, { passphrase: body?.passphrase || null });
      sendJson(res, 200, { ok: true, plaintext: pt.toString('utf8') });
      return true;
    }

    return false;
  }

  /**
   * Returns MCP tool definitions + executor for PQC keygen operations.
   */
  function getMcpTools() {
    const profileIds = Object.keys(PQC_PROFILES);
    return [
      {
        name: 'pqc_status',
        description: 'Inspect 2026-2027 post-quantum keystore status, active signing & KEM keys, runtime FIPS 203/204/205 capabilities, and CNSA 2.0 compliance audit.',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => ({
          enforceHttpAuth,
          audience,
          runtime: getRuntimeCapabilities(),
          keystore: keystore.summary(),
          audit: keystore.audit(),
        }),
      },
      {
        name: 'pqc_generate_keypair',
        description: 'Generate a new post-quantum or hybrid keypair (X-Wing, Hybrid ML-KEM-1024+X25519, Composite ML-DSA-87+Ed25519, ML-DSA, SLH-DSA) with optional Argon2id+AES-256-GCM encryption at rest.',
        inputSchema: {
          type: 'object',
          properties: {
            profile: { type: 'string', enum: profileIds, description: 'PQC/Hybrid algorithm profile (default: composite-mldsa87-ed25519)' },
            label: { type: 'string', description: 'Human-readable key label' },
            ttlDays: { type: 'number', description: 'Key validity in days (1-3650, default 365)' },
            passphrase: { type: 'string', description: 'Optional passphrase (>=8 chars) for Argon2id+AES-256-GCM encryption at rest' },
            setActive: { type: 'boolean', description: 'Set as active signing/KEM key (default true)' },
          },
        },
        handler: async (args) => keystore.generateKey(args.profile || 'composite-mldsa87-ed25519', {
          label: args.label,
          ttlDays: args.ttlDays,
          passphrase: args.passphrase,
          setActive: args.setActive !== false,
        }),
      },
      {
        name: 'pqc_rotate_key',
        description: 'Perform zero-downtime key rotation on active signing ("sig"), KEM ("kem"), or a specific key ID. Retires previous key for grace-period verification.',
        inputSchema: {
          type: 'object',
          properties: {
            target: { type: 'string', description: '"sig", "kem", or specific kid (default: "sig")' },
            profile: { type: 'string', enum: profileIds, description: 'Optional new profile for crypto-agility migration' },
            label: { type: 'string' },
            passphrase: { type: 'string' },
          },
        },
        handler: async (args) => keystore.rotateKey(args.target || 'sig', {
          profile: args.profile,
          label: args.label,
          passphrase: args.passphrase,
        }),
      },
      {
        name: 'pqc_revoke_key',
        description: 'Revoke a post-quantum key by kid immediately.',
        inputSchema: {
          type: 'object',
          required: ['kid'],
          properties: {
            kid: { type: 'string' },
            reason: { type: 'string' },
          },
        },
        handler: async (args) => keystore.revokeKey(args.kid, args.reason || 'mcp-revocation'),
      },
      {
        name: 'pqc_issue_token',
        description: 'Issue a post-quantum signed PQCT1 capability token for authenticating MCP / studio API clients.',
        inputSchema: {
          type: 'object',
          properties: {
            sub: { type: 'string', description: 'Subject / agent identifier (default: "agent")' },
            aud: { type: 'string', description: 'Audience (default: server audience)' },
            scopes: { type: 'array', items: { type: 'string' }, description: 'Authorized scopes (default: ["*"])' },
            ttlSeconds: { type: 'number', description: 'Token lifetime in seconds (default: 86400)' },
            kid: { type: 'string', description: 'Optional signing key ID' },
            passphrase: { type: 'string' },
          },
        },
        handler: async (args) => keystore.issueToken({
          sub: args.sub || 'agent',
          aud: args.aud || audience,
          scopes: args.scopes || ['*'],
          ttlSeconds: args.ttlSeconds || 86400,
        }, { kid: args.kid || null, passphrase: args.passphrase || null }),
      },
      {
        name: 'pqc_verify_token',
        description: 'Verify a PQCT1 post-quantum capability token against the keystore.',
        inputSchema: {
          type: 'object',
          required: ['token'],
          properties: {
            token: { type: 'string' },
            aud: { type: 'string' },
            scope: { type: 'string' },
          },
        },
        handler: async (args) => keystore.verifyToken(args.token, {
          expectedAud: args.aud || null,
          requiredScope: args.scope || null,
        }),
      },
      {
        name: 'pqc_seal_envelope',
        description: 'Encrypt plaintext using Hybrid Post-Quantum KEM (X-Wing / ML-KEM-1024+X25519) + HKDF-SHA-512 + AES-256-GCM authenticated envelope, optionally signed with ML-DSA/Composite signature.',
        inputSchema: {
          type: 'object',
          required: ['plaintext'],
          properties: {
            plaintext: { type: 'string' },
            recipientKid: { type: 'string' },
            sign: { type: 'boolean', description: 'Attach sender PQC signature (default true)' },
            passphrase: { type: 'string' },
          },
        },
        handler: async (args) => keystore.seal(args.plaintext, {
          recipientKid: args.recipientKid || null,
          signWithKid: args.sign === false ? null : 'active',
          passphrase: args.passphrase || null,
        }),
      },
      {
        name: 'pqc_open_envelope',
        description: 'Decapsulate, decrypt, and verify a PQE1 post-quantum sealed envelope.',
        inputSchema: {
          type: 'object',
          required: ['envelope'],
          properties: {
            envelope: { type: 'object' },
            passphrase: { type: 'string' },
          },
        },
        handler: async (args) => ({
          plaintext: keystore.open(args.envelope, { passphrase: args.passphrase || null }).toString('utf8'),
        }),
      },
      {
        name: 'pqc_export_public_bundle',
        description: 'Export all non-revoked public keys (SPKI PEM/base64url + SHA3-256 fingerprints) for safe distribution.',
        inputSchema: { type: 'object', properties: {} },
        handler: async () => keystore.exportPublicBundle(),
      },
      {
        name: 'pqc_set_auth_enforcement',
        description: 'Toggle mandatory PQCT1 post-quantum bearer token enforcement on the HTTP MCP endpoint.',
        inputSchema: {
          type: 'object',
          required: ['enforce'],
          properties: {
            enforce: { type: 'boolean' },
          },
        },
        handler: async (args) => {
          enforceHttpAuth = !!args.enforce;
          return { enforceHttpAuth };
        },
      },
      {
        name: 'pqc_kem_encapsulate',
        description: 'Encapsulate a fresh post-quantum / hybrid KEM shared secret and optionally derive directional HKDF-SHA-512 session keys.',
        inputSchema: {
          type: 'object',
          properties: {
            kid: { type: 'string', description: 'Optional recipient KEM key ID (defaults to active KEM key)' },
            transcript: { type: 'string', description: 'Optional session transcript context for directional key derivation' },
          },
        },
        handler: async (args) => {
          const enc = keystore.encapsulate(args.kid || null);
          const session = deriveSessionKeys(enc.sharedSecretB64, {
            transcript: args.transcript || `studio-session:${audience}`,
          });
          return { ...enc, session };
        },
      },
      {
        name: 'pqc_kem_decapsulate',
        description: 'Decapsulate a hybrid/PQC KEM ciphertext and derive matching directional HKDF-SHA-512 session keys.',
        inputSchema: {
          type: 'object',
          required: ['ciphertext'],
          properties: {
            ciphertext: { type: 'object', description: 'KEM ciphertext object from pqc_kem_encapsulate' },
            kid: { type: 'string' },
            passphrase: { type: 'string' },
            transcript: { type: 'string' },
          },
        },
        handler: async (args) => {
          const dec = keystore.decapsulate(args.ciphertext, {
            kid: args.kid || null,
            passphrase: args.passphrase || null,
          });
          const session = deriveSessionKeys(dec.sharedSecretB64, {
            transcript: args.transcript || `studio-session:${audience}`,
          });
          return { ...dec, session };
        },
      },
    ];
  }

  return {
    keystore,
    verifyAuthHeader,
    handleHttpRoute,
    getMcpTools,
    getEnforceHttpAuth: () => enforceHttpAuth,
  };
}
