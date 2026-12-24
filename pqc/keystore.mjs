// File-backed Atomic Post-Quantum Keystore Manager.
// Supports both passphrase-encrypted (Argon2id + AES-256-GCM) and auto-provisioned local dev vaults,
// zero-downtime key rotation, revocation, capability token issuance/verification, and audit logging.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  auditKeyCompliance,
  decryptSecretMaterial,
  encryptSecretMaterial,
  generateKeypair,
  getRuntimeCapabilities,
  issueCapabilityToken,
  kemDecapsulate,
  kemEncapsulate,
  openEnvelope,
  PQC_FORMAT_VERSION,
  PQC_PROFILES,
  pqcSign,
  pqcVerify,
  sealEnvelope,
  toPublicKeyRecord,
  verifyCapabilityToken,
} from './pqc-core.mjs';

export const DEFAULT_VAULT_DIR = path.join(os.homedir(), '.studio-pqc');
export const DEFAULT_VAULT_FILE = path.join(DEFAULT_VAULT_DIR, 'keystore.json');

function atomicWriteJson(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export class PqcKeystore {
  constructor(vaultPath = DEFAULT_VAULT_FILE, opts = {}) {
    this.vaultPath = path.resolve(vaultPath);
    this.passphrase = opts.passphrase || process.env.STUDIO_PQC_PASSPHRASE || null;
    this.data = null;
    this.loadOrInit(opts);
  }

  loadOrInit(opts = {}) {
    if (fs.existsSync(this.vaultPath)) {
      this.data = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      if (!Array.isArray(this.data.keys)) this.data.keys = [];
      if (!Array.isArray(this.data.auditLog)) this.data.auditLog = [];
      return;
    }

    this.data = {
      version: PQC_FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      activeSigningKid: null,
      activeKemKid: null,
      keys: [],
      auditLog: [],
    };

    if (opts.autoBootstrap !== false) {
      // Bootstrap default 2026-2027 defense-in-depth pair:
      // 1) Composite ML-DSA-87 + Ed25519 (CNSA 2.0 Level-5 + classical Ed25519 hybrid signing)
      // 2) Hybrid ML-KEM-1024 + X25519 (CNSA 2.0 Level-5 + classical X25519 hybrid KEM)
      const sig = this.generateKey('composite-mldsa87-ed25519', {
        label: 'studio-mcp-signing-primary',
        setActive: true,
        passphrase: this.passphrase,
      });
      const kem = this.generateKey('hybrid-mlkem1024-x25519', {
        label: 'studio-mcp-kem-primary',
        setActive: true,
        passphrase: this.passphrase,
      });
      this._log('vault.bootstrap', { sigKid: sig.kid, kemKid: kem.kid });
      this.save();
    }
  }

  save() {
    this.data.updatedAt = new Date().toISOString();
    atomicWriteJson(this.vaultPath, this.data);
  }

  _log(event, detail = {}) {
    this.data.auditLog.push({ ts: new Date().toISOString(), event, ...detail });
    if (this.data.auditLog.length > 200) {
      this.data.auditLog = this.data.auditLog.slice(-200);
    }
  }

  listKeys() {
    return this.data.keys.map((k) => ({
      ...toPublicKeyRecord(k),
      encrypted: !!k.encryptedSecret,
      isActiveSigning: k.kid === this.data.activeSigningKid,
      isActiveKem: k.kid === this.data.activeKemKid,
    }));
  }

  getRecord(kid) {
    return this.data.keys.find((k) => k.kid === kid) || null;
  }

  getPublicKey(kid) {
    const rec = this.getRecord(kid);
    return rec ? toPublicKeyRecord(rec) : null;
  }

  getActiveSigningRecord() {
    return this.getRecord(this.data.activeSigningKid) || this.data.keys.find((k) => k.kind === 'sig' && k.status === 'active') || null;
  }

  getActiveKemRecord() {
    return this.getRecord(this.data.activeKemKid) || this.data.keys.find((k) => k.kind === 'kem' && k.status === 'active') || null;
  }

  _unlock(rec, passphrase = null) {
    if (!rec) throw new Error('Key record not found');
    if (rec.secretKey) return rec;
    if (!rec.encryptedSecret) throw new Error(`Key ${rec.kid} has no private key material`);
    const pass = passphrase || this.passphrase;
    if (!pass) throw new Error(`Key ${rec.kid} is encrypted — provide passphrase or set STUDIO_PQC_PASSPHRASE`);
    const secretKey = decryptSecretMaterial(rec.encryptedSecret, pass, rec);
    return { ...rec, secretKey };
  }

  generateKey(profileId = 'composite-mldsa87-ed25519', opts = {}) {
    const raw = generateKeypair(profileId, opts);
    const pass = opts.passphrase ?? this.passphrase;
    let stored = raw;
    if (pass) {
      const { secretKey, ...rest } = raw;
      stored = {
        ...rest,
        encryptedSecret: encryptSecretMaterial(secretKey, pass, rest),
      };
    }
    this.data.keys.push(stored);

    if (opts.setActive !== false) {
      if (stored.kind === 'sig' && (!this.data.activeSigningKid || opts.setActive === true)) {
        this.data.activeSigningKid = stored.kid;
      }
      if (stored.kind === 'kem' && (!this.data.activeKemKid || opts.setActive === true)) {
        this.data.activeKemKid = stored.kid;
      }
    }

    this._log('key.generate', { kid: stored.kid, profile: stored.profile, encrypted: !!stored.encryptedSecret });
    this.save();
    return toPublicKeyRecord(stored);
  }

  rotateKey(kindOrKid, opts = {}) {
    let oldRec = this.getRecord(kindOrKid);
    if (!oldRec) {
      if (kindOrKid === 'sig' || kindOrKid === 'signing') oldRec = this.getActiveSigningRecord();
      else if (kindOrKid === 'kem' || kindOrKid === 'encryption') oldRec = this.getActiveKemRecord();
    }
    const profileId = opts.profile || oldRec?.profile || (kindOrKid === 'kem' ? 'hybrid-mlkem1024-x25519' : 'composite-mldsa87-ed25519');
    if (oldRec && oldRec.status === 'active') {
      oldRec.status = 'retired';
      oldRec.retiredAt = new Date().toISOString();
    }
    const next = this.generateKey(profileId, {
      label: opts.label || (oldRec ? `${oldRec.label}-rot` : `${profileId}-rot`),
      ttlDays: opts.ttlDays || 365,
      rotatedFrom: oldRec?.kid || null,
      setActive: true,
      passphrase: opts.passphrase ?? this.passphrase,
    });
    this._log('key.rotate', { previousKid: oldRec?.kid || null, newKid: next.kid, profile: profileId });
    this.save();
    return { previousKid: oldRec?.kid || null, newKey: next };
  }

  revokeKey(kid, reason = 'manual-revocation') {
    const rec = this.getRecord(kid);
    if (!rec) throw new Error(`Key not found: ${kid}`);
    rec.status = 'revoked';
    rec.revokedAt = new Date().toISOString();
    rec.revokeReason = reason;
    if (this.data.activeSigningKid === kid) {
      const replacement = this.data.keys.find((k) => k.kind === 'sig' && k.status === 'active');
      this.data.activeSigningKid = replacement ? replacement.kid : null;
    }
    if (this.data.activeKemKid === kid) {
      const replacement = this.data.keys.find((k) => k.kind === 'kem' && k.status === 'active');
      this.data.activeKemKid = replacement ? replacement.kid : null;
    }
    this._log('key.revoke', { kid, reason });
    this.save();
    return toPublicKeyRecord(rec);
  }

  encryptKeyAtRest(kid, passphrase) {
    const rec = this.getRecord(kid);
    if (!rec) throw new Error(`Key not found: ${kid}`);
    if (rec.encryptedSecret) return { kid, alreadyEncrypted: true };
    if (!rec.secretKey) throw new Error(`Key ${kid} has no private key`);
    rec.encryptedSecret = encryptSecretMaterial(rec.secretKey, passphrase, rec);
    delete rec.secretKey;
    this._log('key.encrypt', { kid, scheme: 'argon2id-aes-256-gcm' });
    this.save();
    return { kid, encrypted: true };
  }

  sign(message, { kid = null, context = '', passphrase = null } = {}) {
    const rec = kid ? this.getRecord(kid) : this.getActiveSigningRecord();
    if (!rec) throw new Error('No active PQC signing key available');
    if (rec.status === 'revoked') throw new Error(`Key ${rec.kid} is revoked`);
    const unlocked = this._unlock(rec, passphrase);
    return pqcSign(unlocked, message, context);
  }

  verify(message, signatureObj) {
    const rec = this.getRecord(signatureObj?.kid);
    if (!rec || rec.status === 'revoked') return false;
    return pqcVerify(rec, message, signatureObj);
  }

  issueToken(claims = {}, { kid = null, passphrase = null } = {}) {
    const rec = kid ? this.getRecord(kid) : this.getActiveSigningRecord();
    if (!rec) throw new Error('No active PQC signing key available');
    if (rec.status === 'revoked') throw new Error(`Key ${rec.kid} is revoked`);
    const unlocked = this._unlock(rec, passphrase);
    const issued = issueCapabilityToken(unlocked, claims);
    this._log('token.issue', { kid: rec.kid, sub: issued.payload.sub, aud: issued.payload.aud, exp: issued.payload.exp });
    this.save();
    return issued;
  }

  verifyToken(token, opts = {}) {
    return verifyCapabilityToken(token, (kid) => this.getRecord(kid), opts);
  }

  encapsulate(kid = null) {
    const rec = kid ? this.getRecord(kid) : this.getActiveKemRecord();
    if (!rec) throw new Error('No active PQC KEM key available');
    if (rec.status === 'revoked') throw new Error(`Key ${rec.kid} is revoked`);
    return kemEncapsulate(rec);
  }

  decapsulate(ciphertext, { kid = null, passphrase = null } = {}) {
    const rec = kid ? this.getRecord(kid) : this.getActiveKemRecord();
    if (!rec) throw new Error('No active PQC KEM key available');
    if (rec.status === 'revoked') throw new Error(`Key ${rec.kid} is revoked`);
    const unlocked = this._unlock(rec, passphrase);
    return kemDecapsulate(unlocked, ciphertext);
  }

  seal(plaintext, { recipientKid = null, signWithKid = null, passphrase = null } = {}) {
    const recip = recipientKid ? this.getRecord(recipientKid) : this.getActiveKemRecord();
    if (!recip) throw new Error('No recipient KEM key found');
    let signer = null;
    if (signWithKid) {
      const sRec = signWithKid === 'active' ? this.getActiveSigningRecord() : this.getRecord(signWithKid);
      if (sRec) signer = this._unlock(sRec, passphrase);
    }
    return sealEnvelope(recip, plaintext, signer);
  }

  open(envelope, { passphrase = null } = {}) {
    const recip = this.getRecord(envelope?.kid);
    if (!recip) throw new Error(`Recipient KEM key not found: ${envelope?.kid}`);
    const unlocked = this._unlock(recip, passphrase);
    const senderPub = envelope?.signature?.kid ? this.getRecord(envelope.signature.kid) : null;
    return openEnvelope(unlocked, envelope, senderPub);
  }

  exportPublicBundle() {
    return {
      version: PQC_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      activeSigningKid: this.data.activeSigningKid,
      activeKemKid: this.data.activeKemKid,
      keys: this.data.keys.filter((k) => k.status !== 'revoked').map(toPublicKeyRecord),
    };
  }

  audit() {
    const runtime = getRuntimeCapabilities();
    const keyAudits = this.data.keys.map((k) => auditKeyCompliance(k));
    const activeSig = this.getActiveSigningRecord();
    const activeKem = this.getActiveKemRecord();
    return {
      vaultPath: this.vaultPath,
      runtime: {
        nodeVersion: runtime.nodeVersion,
        opensslVersion: runtime.opensslVersion,
        argon2id: runtime.argon2id,
      },
      activeSigningKid: activeSig?.kid || null,
      activeKemKid: activeKem?.kid || null,
      totalKeys: this.data.keys.length,
      cnsa2Ready: !!(activeSig?.cnsa2Compliant && activeKem?.cnsa2Compliant),
      hybridReady: !!(activeSig?.hybrid && activeKem?.hybrid),
      keys: keyAudits,
      recentAuditEvents: this.data.auditLog.slice(-15),
    };
  }

  summary() {
    return {
      vaultPath: this.vaultPath,
      activeSigningKid: this.data.activeSigningKid,
      activeKemKid: this.data.activeKemKid,
      keys: this.listKeys(),
      profiles: Object.values(PQC_PROFILES),
    };
  }
}
