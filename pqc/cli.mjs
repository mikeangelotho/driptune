#!/usr/bin/env node
// Post-Quantum Cryptography Keygen CLI (2026-2027 Standards: FIPS 203/204/205, X-Wing, LAMPS Composite, CNSA 2.0).

import fs from 'node:fs';
import { PqcKeystore, DEFAULT_VAULT_FILE } from './keystore.mjs';
import {
  getRuntimeCapabilities,
  PQC_PROFILES,
} from './pqc-core.mjs';

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[a.slice(2)] = next;
          i++;
        } else {
          flags[a.slice(2)] = true;
        }
      }
    } else {
      args.push(a);
    }
  }
  return { cmd: args[0] || 'help', rest: args.slice(1), flags };
}

function out(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

function printHelp() {
  console.log(`Post-Quantum Keygen CLI (2026-2027 NIST FIPS 203/204/205 + Hybrid X-Wing / LAMPS Composite)

Usage: node cli.mjs <command> [options]

Commands:
  profiles                              List supported PQC/Hybrid profiles & runtime capabilities
  list                                  List keys in keystore (public metadata only)
  generate [--profile <id>] [--label <name>] [--ttl <days>] [--passphrase <pw>]
                                        Generate a new PQC or Hybrid keypair
  rotate [sig|kem|<kid>] [--profile <id>] [--passphrase <pw>]
                                        Zero-downtime key rotation (retires previous active key)
  revoke <kid> [--reason <txt>]         Revoke a compromised or retired key
  encrypt-key <kid> --passphrase <pw>   Encrypt an unlocked private key at rest (Argon2id + AES-256-GCM)
  export-pub [--out <file>]             Export public key bundle (safe to distribute)
  token-issue [--sub <name>] [--aud <aud>] [--scopes <a,b>] [--ttl <sec>] [--kid <kid>]
                                        Issue a post-quantum signed PQCT1 MCP capability token
  token-verify <token> [--aud <aud>] [--scope <scope>]
                                        Verify a PQCT1 capability token against keystore
  sign <message> [--kid <kid>]          Sign message with active/specified PQC signing key
  seal <plaintext> [--kid <kemKid>] [--sign]
                                        Hybrid KEM + AES-256-GCM authenticated envelope encryption
  open <envelope.json>                  Decrypt and verify a PQE1 sealed envelope
  audit                                 Run 2026-2027 NIST / CNSA 2.0 / Hybrid compliance audit
  self-test                             Run end-to-end cryptographic roundtrip verification

Global Options:
  --vault <path>                        Keystore path (default: ${DEFAULT_VAULT_FILE})
  --passphrase <pw>                     Vault passphrase (or set STUDIO_PQC_PASSPHRASE)
`);
}

function main() {
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'profiles') {
    out(getRuntimeCapabilities());
    return;
  }

  const vaultPath = flags.vault || process.env.STUDIO_PQC_VAULT || DEFAULT_VAULT_FILE;
  const passphrase = typeof flags.passphrase === 'string' ? flags.passphrase : null;

  if (cmd === 'self-test') {
    const tmpPath = `${vaultPath}.selftest.${process.pid}.json`;
    try {
      const ks = new PqcKeystore(tmpPath, { autoBootstrap: false });
      const results = [];
      for (const profileId of ['x-wing', 'hybrid-mlkem1024-x25519', 'ml-kem-1024']) {
        const pub = ks.generateKey(profileId, { passphrase: 'test-passphrase-2026!' });
        const enc = ks.encapsulate(pub.kid);
        const dec = ks.decapsulate(enc.ciphertext, { kid: pub.kid, passphrase: 'test-passphrase-2026!' });
        const match = enc.sharedSecretB64 === dec.sharedSecretB64;
        const env = ks.seal('Post-quantum secret payload 2026', { recipientKid: pub.kid });
        const opened = ks.open(env, { passphrase: 'test-passphrase-2026!' }).toString('utf8');
        results.push({ profile: profileId, kemRoundtrip: match, envelopeRoundtrip: opened === 'Post-quantum secret payload 2026' });
      }
      for (const profileId of ['composite-mldsa87-ed25519', 'composite-mldsa65-ed25519', 'ml-dsa-87', 'slh-dsa-sha2-128s']) {
        const pub = ks.generateKey(profileId, { passphrase: 'test-passphrase-2026!' });
        const sig = ks.sign('studio-mcp-action', { kid: pub.kid, passphrase: 'test-passphrase-2026!' });
        const sigOk = ks.verify('studio-mcp-action', sig);
        const tamperRejected = !ks.verify('tampered-action', sig);
        const tok = ks.issueToken({ sub: 'agent', aud: 'sequencer-mcp', scopes: ['*'] }, { kid: pub.kid, passphrase: 'test-passphrase-2026!' });
        const tokVer = ks.verifyToken(tok.token, { expectedAud: 'sequencer-mcp' });
        results.push({ profile: profileId, sigOk, tamperRejected, tokenOk: tokVer.valid, sigBytes: sig.totalSigBytes });
      }
      const allOk = results.every((r) => Object.values(r).every((v) => v !== false));
      out({ ok: allOk, results });
      if (!allOk) process.exitCode = 1;
    } finally {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    }
    return;
  }

  const ks = new PqcKeystore(vaultPath, { passphrase });

  switch (cmd) {
    case 'list':
      out(ks.summary());
      break;
    case 'generate': {
      const profile = flags.profile || 'composite-mldsa87-ed25519';
      if (!PQC_PROFILES[profile]) throw new Error(`Unknown profile: ${profile}`);
      const pub = ks.generateKey(profile, {
        label: flags.label,
        ttlDays: flags.ttl ? Number(flags.ttl) : 365,
        passphrase,
        setActive: flags.inactive ? false : true,
      });
      out(pub);
      break;
    }
    case 'rotate': {
      const target = rest[0] || 'sig';
      out(ks.rotateKey(target, { profile: flags.profile, label: flags.label, passphrase }));
      break;
    }
    case 'revoke': {
      if (!rest[0]) throw new Error('Specify <kid> to revoke');
      out(ks.revokeKey(rest[0], flags.reason || 'cli-revocation'));
      break;
    }
    case 'encrypt-key': {
      if (!rest[0] || !passphrase) throw new Error('Usage: encrypt-key <kid> --passphrase <pw>');
      out(ks.encryptKeyAtRest(rest[0], passphrase));
      break;
    }
    case 'export-pub': {
      const bundle = ks.exportPublicBundle();
      if (flags.out) {
        fs.writeFileSync(flags.out, JSON.stringify(bundle, null, 2), 'utf8');
        out({ ok: true, path: flags.out, count: bundle.keys.length });
      } else {
        out(bundle);
      }
      break;
    }
    case 'token-issue': {
      const scopes = flags.scopes ? String(flags.scopes).split(',').map((s) => s.trim()).filter(Boolean) : ['*'];
      out(ks.issueToken({
        sub: flags.sub || 'agent',
        aud: flags.aud || '*',
        scopes,
        ttlSeconds: flags.ttl ? Number(flags.ttl) : 86400,
      }, { kid: flags.kid || null, passphrase }));
      break;
    }
    case 'token-verify': {
      if (!rest[0]) throw new Error('Specify <token> to verify');
      out(ks.verifyToken(rest[0], { expectedAud: flags.aud || null, requiredScope: flags.scope || null }));
      break;
    }
    case 'sign': {
      if (!rest[0]) throw new Error('Specify <message> to sign');
      out(ks.sign(rest[0], { kid: flags.kid || null, context: flags.context || '', passphrase }));
      break;
    }
    case 'seal': {
      if (!rest[0]) throw new Error('Specify <plaintext> to seal');
      out(ks.seal(rest[0], { recipientKid: flags.kid || null, signWithKid: flags.sign ? 'active' : null, passphrase }));
      break;
    }
    case 'open': {
      if (!rest[0]) throw new Error('Specify path to <envelope.json>');
      const env = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
      const pt = ks.open(env, { passphrase });
      out({ plaintext: pt.toString('utf8') });
      break;
    }
    case 'audit':
      out(ks.audit());
      break;
    default:
      printHelp();
      process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exitCode = 1;
}
