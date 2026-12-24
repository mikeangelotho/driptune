// Post-Quantum Cryptography Keygen, Hybrid KEM, Composite Signature, Encrypted Vault & Capability Token Core.
// Built for 2026-2027 standards:
// - NIST FIPS 203 (ML-KEM-512 / ML-KEM-768 / ML-KEM-1024)
// - NIST FIPS 204 (ML-DSA-44 / ML-DSA-65 / ML-DSA-87)
// - NIST FIPS 205 (SLH-DSA stateless hash-based signatures)
// - CFRG X-Wing Hybrid KEM (ML-KEM-768 + X25519, SHA3-256 domain-separated combiner)
// - Hybrid Level-5 KEM (ML-KEM-1024 + X25519, NIST SP 800-56Cr2 ML-KEM-first combiner)
// - IETF LAMPS-aligned Composite Signatures (ML-DSA-65+Ed25519, ML-DSA-87+Ed25519)
// - NSA CNSA 2.0 (Jan 1, 2027 NSS Level-5 compliance: ML-KEM-1024 + ML-DSA-87)
// - RFC 9106 Argon2id + AES-256-GCM AAD-bound encrypted key vault + explicit buffer zeroization
// Zero external dependencies — uses native Node.js 25+ / OpenSSL 3.5+ cryptographic primitives.

import crypto from 'node:crypto';

export const PQC_FORMAT_VERSION = 'pqc-vault/2026.1';
export const TOKEN_PREFIX = 'pqct1';
export const ENVELOPE_VERSION = 'pqe1';

// Exact 6-byte CFRG X-Wing domain separator label (`\./^\` -> 0x5c 0x2e 0x2f 0x5e 0x5c 0x5c)
const XWING_LABEL = Buffer.from([0x5c, 0x2e, 0x2f, 0x5e, 0x5c, 0x5c]);
const HYBRID_L5_LABEL = Buffer.from('PQC-HYBRID-MLKEM1024-X25519-V1', 'ascii');
const COMPOSITE_DOMAIN_PREFIX = Buffer.from('CompositeSig2026:', 'ascii');

/**
 * Crypto-agile registry of supported 2026-2027 PQC & Hybrid profiles.
 */
export const PQC_PROFILES = {
  // ── Hybrid & Post-Quantum Key Encapsulation (KEM) ──────────────────────────
  'x-wing': {
    id: 'x-wing',
    kind: 'kem',
    label: 'X-Wing Hybrid KEM (ML-KEM-768 + X25519)',
    standards: ['FIPS 203', 'CFRG X-Wing', 'RFC 7748'],
    nistLevel: 3,
    hybrid: true,
    cnsa2Compliant: false,
    recommended: true,
    pqcAlg: 'ml-kem-768',
    classicalAlg: 'x25519',
    notes: 'Defense-in-depth general-purpose hybrid KEM; IND-CCA secure if either ML-KEM-768 or X25519 holds.',
  },
  'hybrid-mlkem1024-x25519': {
    id: 'hybrid-mlkem1024-x25519',
    kind: 'kem',
    label: 'Hybrid Level-5 KEM (ML-KEM-1024 + X25519)',
    standards: ['FIPS 203', 'CNSA 2.0', 'SP 800-56Cr2'],
    nistLevel: 5,
    hybrid: true,
    cnsa2Compliant: true,
    recommended: true,
    pqcAlg: 'ml-kem-1024',
    classicalAlg: 'x25519',
    notes: 'Maximum security margin: CNSA 2.0 Level-5 ML-KEM-1024 combined with X25519 (ML-KEM-first FIPS combiner).',
  },
  'ml-kem-1024': {
    id: 'ml-kem-1024',
    kind: 'kem',
    label: 'ML-KEM-1024 (Pure CNSA 2.0)',
    standards: ['FIPS 203', 'CNSA 2.0'],
    nistLevel: 5,
    hybrid: false,
    cnsa2Compliant: true,
    recommended: false,
    pqcAlg: 'ml-kem-1024',
    classicalAlg: null,
    notes: 'Pure lattice KEM mandated by CNSA 2.0 for 2027+ NSS acquisitions.',
  },
  'ml-kem-768': {
    id: 'ml-kem-768',
    kind: 'kem',
    label: 'ML-KEM-768 (Pure NIST Level 3)',
    standards: ['FIPS 203'],
    nistLevel: 3,
    hybrid: false,
    cnsa2Compliant: false,
    recommended: false,
    pqcAlg: 'ml-kem-768',
    classicalAlg: null,
    notes: 'NIST default balanced lattice KEM (192-bit classical equivalent).',
  },

  // ── Hybrid & Post-Quantum Digital Signatures ───────────────────────────────
  'composite-mldsa87-ed25519': {
    id: 'composite-mldsa87-ed25519',
    kind: 'sig',
    label: 'Composite Level-5 Sig (ML-DSA-87 + Ed25519)',
    standards: ['FIPS 204', 'CNSA 2.0', 'IETF LAMPS Composite', 'RFC 8032'],
    nistLevel: 5,
    hybrid: true,
    cnsa2Compliant: true,
    recommended: true,
    pqcAlg: 'ml-dsa-87',
    classicalAlg: 'ed25519',
    notes: 'Default 2026-2027 defense-in-depth signing profile: requires BOTH ML-DSA-87 and Ed25519 verification.',
  },
  'composite-mldsa65-ed25519': {
    id: 'composite-mldsa65-ed25519',
    kind: 'sig',
    label: 'Composite Level-3 Sig (ML-DSA-65 + Ed25519)',
    standards: ['FIPS 204', 'IETF LAMPS Composite', 'RFC 8032'],
    nistLevel: 3,
    hybrid: true,
    cnsa2Compliant: false,
    recommended: true,
    pqcAlg: 'ml-dsa-65',
    classicalAlg: 'ed25519',
    notes: 'Compact hybrid signing profile combining ML-DSA-65 and Ed25519.',
  },
  'ml-dsa-87': {
    id: 'ml-dsa-87',
    kind: 'sig',
    label: 'ML-DSA-87 (Pure CNSA 2.0)',
    standards: ['FIPS 204', 'CNSA 2.0'],
    nistLevel: 5,
    hybrid: false,
    cnsa2Compliant: true,
    recommended: false,
    pqcAlg: 'ml-dsa-87',
    classicalAlg: null,
    notes: 'Pure lattice digital signature mandated by CNSA 2.0 (2027+).',
  },
  'ml-dsa-65': {
    id: 'ml-dsa-65',
    kind: 'sig',
    label: 'ML-DSA-65 (Pure NIST Level 3)',
    standards: ['FIPS 204'],
    nistLevel: 3,
    hybrid: false,
    cnsa2Compliant: false,
    recommended: false,
    pqcAlg: 'ml-dsa-65',
    classicalAlg: null,
    notes: 'NIST default balanced lattice digital signature.',
  },
  'slh-dsa-shake-256s': {
    id: 'slh-dsa-shake-256s',
    kind: 'sig',
    label: 'SLH-DSA-SHAKE-256s (Hash-Based Backup)',
    standards: ['FIPS 205'],
    nistLevel: 5,
    hybrid: false,
    cnsa2Compliant: false,
    recommended: false,
    pqcAlg: 'slh-dsa-shake-256s',
    classicalAlg: null,
    notes: 'Conservative stateless hash-based backup signature with zero lattice assumptions (ideal for long-term root/archival signing).',
  },
  'slh-dsa-sha2-128s': {
    id: 'slh-dsa-sha2-128s',
    kind: 'sig',
    label: 'SLH-DSA-SHA2-128s (Compact Hash-Based)',
    standards: ['FIPS 205'],
    nistLevel: 1,
    hybrid: false,
    cnsa2Compliant: false,
    recommended: false,
    pqcAlg: 'slh-dsa-sha2-128s',
    classicalAlg: null,
    notes: 'Compact stateless hash-based signature (~7.8 KB signatures, zero lattice assumptions).',
  },
};

export function b64uEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

export function b64uDecode(str) {
  return Buffer.from(String(str), 'base64url');
}

/**
 * Overwrites sensitive byte buffers in place to reduce secret lifetime in heap memory.
 */
export function zeroize(...buffers) {
  for (const b of buffers) {
    if (!b) continue;
    if (Buffer.isBuffer(b) || ArrayBuffer.isView(b)) {
      b.fill(0);
    }
  }
}

export function getRuntimeCapabilities() {
  const supported = {};
  const probes = [
    'ml-kem-512', 'ml-kem-768', 'ml-kem-1024',
    'ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87',
    'slh-dsa-sha2-128s', 'slh-dsa-shake-256s',
    'x25519', 'ed25519',
  ];
  for (const alg of probes) {
    try {
      crypto.generateKeyPairSync(alg);
      supported[alg] = true;
    } catch {
      supported[alg] = false;
    }
  }
  return {
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl || 'unknown',
    argon2id: typeof crypto.argon2Sync === 'function',
    encapsulate: typeof crypto.encapsulate === 'function',
    decapsulate: typeof crypto.decapsulate === 'function',
    algorithms: supported,
    profiles: Object.values(PQC_PROFILES).map((p) => ({
      ...p,
      available: !!supported[p.pqcAlg] && (!p.classicalAlg || !!supported[p.classicalAlg]),
    })),
  };
}

function spkiDer(keyObj) {
  return keyObj.export({ type: 'spki', format: 'der' });
}

function pkcs8Der(keyObj) {
  return keyObj.export({ type: 'pkcs8', format: 'der' });
}

function spkiPem(keyObj) {
  return keyObj.export({ type: 'spki', format: 'pem' });
}

function pkcs8Pem(keyObj) {
  return keyObj.export({ type: 'pkcs8', format: 'pem' });
}

/**
 * Extracts the raw 32-byte X25519 public key from a SubjectPublicKeyInfo DER buffer.
 */
function extractRawX25519Pub(spkiBuf) {
  // RFC 8410 SPKI for X25519 is always 44 bytes: 12-byte ASN.1 header + 32-byte raw key
  if (spkiBuf.length < 32) throw new Error('Invalid X25519 SPKI buffer');
  return spkiBuf.subarray(spkiBuf.length - 32);
}

/**
 * Computes canonical SHA3-256 fingerprint & Key ID (`kid`) over all public key material.
 */
export function computeKeyFingerprint(profileId, publicMaterial) {
  const h = crypto.createHash('sha3-256');
  h.update(Buffer.from(`pqc-kid-v1:${profileId}:`, 'utf8'));
  h.update(Buffer.from(publicMaterial.pqcSpkiB64, 'base64url'));
  if (publicMaterial.classicalSpkiB64) {
    h.update(Buffer.from('|', 'ascii'));
    h.update(Buffer.from(publicMaterial.classicalSpkiB64, 'base64url'));
  }
  const digest = h.digest();
  const fpHex = digest.toString('hex');
  const shortTag = digest.subarray(0, 12).toString('base64url');
  const prefix = profileId.replace(/[^a-z0-9]/gi, '').slice(0, 10).toLowerCase();
  return {
    kid: `pqc_${prefix}_${shortTag}`,
    fingerprintSha3_256: fpHex,
  };
}

/**
 * Generates a fresh 2026-2027 PQC or Hybrid keypair record (public + secret material).
 * Supports optional expiration, label, usage metadata, and seed entropy tracking.
 */
export function generateKeypair(profileId = 'composite-mldsa87-ed25519', opts = {}) {
  const profile = PQC_PROFILES[profileId];
  if (!profile) {
    throw new Error(`Unknown PQC profile: "${profileId}". Supported: ${Object.keys(PQC_PROFILES).join(', ')}`);
  }

  const pqcPair = crypto.generateKeyPairSync(profile.pqcAlg);
  const classicalPair = profile.classicalAlg ? crypto.generateKeyPairSync(profile.classicalAlg) : null;

  const pqcPubDer = spkiDer(pqcPair.publicKey);
  const pqcPrivDer = pkcs8Der(pqcPair.privateKey);
  const clsPubDer = classicalPair ? spkiDer(classicalPair.publicKey) : null;
  const clsPrivDer = classicalPair ? pkcs8Der(classicalPair.privateKey) : null;

  // Auxiliary 256-bit HKDF root seed for symmetric subkey derivation (SP 800-133 Rev. 3)
  const auxSeed = crypto.randomBytes(32);

  const publicMaterial = {
    pqcAlg: profile.pqcAlg,
    pqcSpkiB64: b64uEncode(pqcPubDer),
    pqcSpkiPem: spkiPem(pqcPair.publicKey),
    pqcPublicBytes: pqcPubDer.length,
    ...(clsPubDer
      ? {
          classicalAlg: profile.classicalAlg,
          classicalSpkiB64: b64uEncode(clsPubDer),
          classicalSpkiPem: spkiPem(classicalPair.publicKey),
          classicalPublicBytes: clsPubDer.length,
        }
      : {}),
  };

  const secretMaterial = {
    pqcPkcs8B64: b64uEncode(pqcPrivDer),
    pqcSecretBytes: pqcPrivDer.length,
    ...(clsPrivDer
      ? {
          classicalPkcs8B64: b64uEncode(clsPrivDer),
          classicalSecretBytes: clsPrivDer.length,
        }
      : {}),
    auxSeedB64: b64uEncode(auxSeed),
  };

  zeroize(pqcPrivDer, clsPrivDer, auxSeed);

  const { kid, fingerprintSha3_256 } = computeKeyFingerprint(profile.id, publicMaterial);
  const now = new Date();
  const ttlDays = Number.isFinite(opts.ttlDays) ? Math.max(1, Math.min(3650, opts.ttlDays)) : 365;
  const expiresAt = new Date(now.getTime() + ttlDays * 86400_000).toISOString();

  return {
    version: PQC_FORMAT_VERSION,
    kid,
    profile: profile.id,
    kind: profile.kind,
    label: String(opts.label || `${profile.id}-${shortDate(now)}`),
    usage: opts.usage || (profile.kind === 'kem' ? ['encapsulate', 'decapsulate', 'envelope'] : ['sign', 'verify', 'mcp-auth']),
    standards: profile.standards,
    nistLevel: profile.nistLevel,
    hybrid: profile.hybrid,
    cnsa2Compliant: profile.cnsa2Compliant,
    status: 'active',
    createdAt: now.toISOString(),
    expiresAt,
    rotatedFrom: opts.rotatedFrom || null,
    revokedAt: null,
    fingerprintSha3_256,
    publicKey: publicMaterial,
    secretKey: secretMaterial,
  };
}

function shortDate(d) {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Strips all secret material from a key record, returning a safe public key bundle.
 */
export function toPublicKeyRecord(record) {
  if (!record) return null;
  const { secretKey: _omit, encryptedSecret: _omit2, ...pub } = record;
  return pub;
}

// ── Argon2id + AES-256-GCM Encrypted Private Key Envelope ───────────────────

export function encryptSecretMaterial(secretObj, passphrase, aadMeta) {
  if (!passphrase || typeof passphrase !== 'string' || passphrase.length < 8) {
    throw new Error('Passphrase must be at least 8 characters for Argon2id vault encryption');
  }
  const salt = crypto.randomBytes(16);
  const nonce = crypto.randomBytes(12);
  const kdfParams = {
    alg: 'argon2id',
    memoryKiB: 65536, // 64 MiB (OWASP 2026 baseline)
    passes: 3,
    parallelism: 1,
    tagLength: 32,
  };

  const kek = crypto.argon2Sync('argon2id', {
    message: Buffer.from(passphrase, 'utf8'),
    nonce: salt,
    memory: kdfParams.memoryKiB,
    passes: kdfParams.passes,
    parallelism: kdfParams.parallelism,
    tagLength: kdfParams.tagLength,
  });

  const aad = Buffer.from(JSON.stringify({
    v: PQC_FORMAT_VERSION,
    kid: aadMeta.kid,
    profile: aadMeta.profile,
    createdAt: aadMeta.createdAt,
  }), 'utf8');

  const plaintext = Buffer.from(JSON.stringify(secretObj), 'utf8');
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', kek, nonce);
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      scheme: 'argon2id-aes-256-gcm',
      kdf: kdfParams,
      saltB64: b64uEncode(salt),
      nonceB64: b64uEncode(nonce),
      tagB64: b64uEncode(tag),
      ciphertextB64: b64uEncode(ct),
    };
  } finally {
    zeroize(kek, plaintext);
  }
}

export function decryptSecretMaterial(enc, passphrase, aadMeta) {
  if (!enc || enc.scheme !== 'argon2id-aes-256-gcm') {
    throw new Error('Unsupported encrypted secret envelope');
  }
  const salt = b64uDecode(enc.saltB64);
  const nonce = b64uDecode(enc.nonceB64);
  const tag = b64uDecode(enc.tagB64);
  const ct = b64uDecode(enc.ciphertextB64);

  const kek = crypto.argon2Sync('argon2id', {
    message: Buffer.from(passphrase, 'utf8'),
    nonce: salt,
    memory: enc.kdf?.memoryKiB || 65536,
    passes: enc.kdf?.passes || 3,
    parallelism: enc.kdf?.parallelism || 1,
    tagLength: enc.kdf?.tagLength || 32,
  });

  const aad = Buffer.from(JSON.stringify({
    v: PQC_FORMAT_VERSION,
    kid: aadMeta.kid,
    profile: aadMeta.profile,
    createdAt: aadMeta.createdAt,
  }), 'utf8');

  let plain = null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } finally {
    zeroize(kek, plain);
  }
}

// ── Hybrid & Pure Post-Quantum KEM (FIPS 203 + X-Wing + Hybrid L5) ──────────

/**
 * Encapsulates a fresh 256-bit post-quantum shared secret to a recipient's KEM public key record.
 */
export function kemEncapsulate(recipientPubRecord) {
  const profile = PQC_PROFILES[recipientPubRecord.profile];
  if (!profile || profile.kind !== 'kem') {
    throw new Error(`Key "${recipientPubRecord.kid}" is not a KEM key (profile: ${recipientPubRecord.profile})`);
  }

  const pqcPubKey = crypto.createPublicKey({
    key: b64uDecode(recipientPubRecord.publicKey.pqcSpkiB64),
    format: 'der',
    type: 'spki',
  });
  const pqcEnc = crypto.encapsulate(pqcPubKey);

  if (!profile.hybrid) {
    return {
      profile: profile.id,
      kid: recipientPubRecord.kid,
      sharedSecretB64: b64uEncode(pqcEnc.sharedKey),
      ciphertext: {
        pqcCtB64: b64uEncode(pqcEnc.ciphertext),
      },
    };
  }

  // Hybrid KEM (X-Wing or Hybrid Level-5): ephemeral X25519 + ML-KEM combined with domain separation
  const recipientXPubDer = b64uDecode(recipientPubRecord.publicKey.classicalSpkiB64);
  const recipientXPubKey = crypto.createPublicKey({ key: recipientXPubDer, format: 'der', type: 'spki' });
  const ephX = crypto.generateKeyPairSync('x25519');
  const ephXPubDer = spkiDer(ephX.publicKey);
  const ssX = crypto.diffieHellman({ privateKey: ephX.privateKey, publicKey: recipientXPubKey });

  const rawCtX = extractRawX25519Pub(ephXPubDer);
  const rawPkX = extractRawX25519Pub(recipientXPubDer);

  let combinedSecret;
  if (profile.id === 'x-wing') {
    // CFRG X-Wing Combiner: SHA3-256(ss_M || ss_X || ct_X || pk_X || XWingLabel)
    combinedSecret = crypto.createHash('sha3-256')
      .update(pqcEnc.sharedKey)
      .update(ssX)
      .update(rawCtX)
      .update(rawPkX)
      .update(XWING_LABEL)
      .digest();
  } else {
    // Hybrid Level-5 (ML-KEM-1024 + X25519): ML-KEM first per NIST SP 800-56Cr2, HKDF-SHA-512
    const ikm = Buffer.concat([pqcEnc.sharedKey, ssX]);
    const info = Buffer.concat([HYBRID_L5_LABEL, rawCtX, rawPkX]);
    combinedSecret = Buffer.from(crypto.hkdfSync('sha512', ikm, Buffer.alloc(0), info, 32));
    zeroize(ikm);
  }

  zeroize(pqcEnc.sharedKey, ssX);

  return {
    profile: profile.id,
    kid: recipientPubRecord.kid,
    sharedSecretB64: b64uEncode(combinedSecret),
    ciphertext: {
      pqcCtB64: b64uEncode(pqcEnc.ciphertext),
      classicalEphSpkiB64: b64uEncode(ephXPubDer),
    },
  };
}

/**
 * Decapsulates a KEM ciphertext using the recipient's full key record (with unlocked secretKey).
 */
export function kemDecapsulate(recipientKeyRecord, ciphertext) {
  const profile = PQC_PROFILES[recipientKeyRecord.profile];
  if (!profile || profile.kind !== 'kem') {
    throw new Error(`Key "${recipientKeyRecord.kid}" is not a KEM key`);
  }
  if (!recipientKeyRecord.secretKey) {
    throw new Error(`Private key for "${recipientKeyRecord.kid}" is locked or missing`);
  }

  const pqcPrivDer = b64uDecode(recipientKeyRecord.secretKey.pqcPkcs8B64);
  const pqcPrivKey = crypto.createPrivateKey({ key: pqcPrivDer, format: 'der', type: 'pkcs8' });
  const pqcCt = b64uDecode(ciphertext.pqcCtB64);
  const ssM = crypto.decapsulate(pqcPrivKey, pqcCt);
  zeroize(pqcPrivDer);

  if (!profile.hybrid) {
    return {
      profile: profile.id,
      kid: recipientKeyRecord.kid,
      sharedSecretB64: b64uEncode(ssM),
    };
  }

  const clsPrivDer = b64uDecode(recipientKeyRecord.secretKey.classicalPkcs8B64);
  const clsPrivKey = crypto.createPrivateKey({ key: clsPrivDer, format: 'der', type: 'pkcs8' });
  const ephXPubDer = b64uDecode(ciphertext.classicalEphSpkiB64);
  const ephXPubKey = crypto.createPublicKey({ key: ephXPubDer, format: 'der', type: 'spki' });
  const recipientXPubDer = b64uDecode(recipientKeyRecord.publicKey.classicalSpkiB64);
  const ssX = crypto.diffieHellman({ privateKey: clsPrivKey, publicKey: ephXPubKey });
  zeroize(clsPrivDer);

  const rawCtX = extractRawX25519Pub(ephXPubDer);
  const rawPkX = extractRawX25519Pub(recipientXPubDer);

  let combinedSecret;
  if (profile.id === 'x-wing') {
    combinedSecret = crypto.createHash('sha3-256')
      .update(ssM)
      .update(ssX)
      .update(rawCtX)
      .update(rawPkX)
      .update(XWING_LABEL)
      .digest();
  } else {
    const ikm = Buffer.concat([ssM, ssX]);
    const info = Buffer.concat([HYBRID_L5_LABEL, rawCtX, rawPkX]);
    combinedSecret = Buffer.from(crypto.hkdfSync('sha512', ikm, Buffer.alloc(0), info, 32));
    zeroize(ikm);
  }

  zeroize(ssM, ssX);
  return {
    profile: profile.id,
    kid: recipientKeyRecord.kid,
    sharedSecretB64: b64uEncode(combinedSecret),
  };
}

/**
 * Derives directional AEAD session keys (clientToServer, serverToClient, macKey)
 * from a post-quantum / hybrid KEM shared secret using HKDF-SHA-512 with protocol transcript binding
 * (NIST SP 800-56Cr2 & TLS 1.3 key-schedule best practices).
 */
export function deriveSessionKeys(sharedSecretB64, { salt = '', transcript = 'studio-pqc-session-v1' } = {}) {
  const ss = b64uDecode(sharedSecretB64);
  const saltBuf = Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt), 'utf8');
  const ctx = Buffer.from(String(transcript), 'utf8');
  try {
    const c2s = Buffer.from(crypto.hkdfSync('sha512', ss, saltBuf, Buffer.concat([ctx, Buffer.from(':c2s-key')]), 32));
    const s2c = Buffer.from(crypto.hkdfSync('sha512', ss, saltBuf, Buffer.concat([ctx, Buffer.from(':s2c-key')]), 32));
    const mac = Buffer.from(crypto.hkdfSync('sha512', ss, saltBuf, Buffer.concat([ctx, Buffer.from(':channel-mac')]), 32));
    return {
      transcript,
      clientToServerKeyB64: b64uEncode(c2s),
      serverToClientKeyB64: b64uEncode(s2c),
      channelMacKeyB64: b64uEncode(mac),
    };
  } finally {
    zeroize(ss);
  }
}

// ── Composite & Pure Post-Quantum Signatures (FIPS 204 / FIPS 205 / LAMPS) ──

function buildCompositeSigningInput(profileId, messageBuf, context = '') {
  const prehash = crypto.createHash('sha512').update(messageBuf).digest();
  const domain = Buffer.from(`${profileId}:${context}`, 'utf8');
  return Buffer.concat([COMPOSITE_DOMAIN_PREFIX, domain, Buffer.from([0x00]), prehash]);
}

export function pqcSign(keyRecord, message, context = '') {
  const profile = PQC_PROFILES[keyRecord.profile];
  if (!profile || profile.kind !== 'sig') {
    throw new Error(`Key "${keyRecord.kid}" is not a signing key`);
  }
  if (!keyRecord.secretKey) {
    throw new Error(`Private key for "${keyRecord.kid}" is locked or missing`);
  }

  const msgBuf = Buffer.isBuffer(message) ? message : Buffer.from(String(message), 'utf8');
  const pqcPrivDer = b64uDecode(keyRecord.secretKey.pqcPkcs8B64);
  const pqcPrivKey = crypto.createPrivateKey({ key: pqcPrivDer, format: 'der', type: 'pkcs8' });

  try {
    if (!profile.hybrid) {
      const signInput = context
        ? Buffer.concat([Buffer.from(`pqc-ctx:${context}\0`, 'utf8'), msgBuf])
        : msgBuf;
      const pqcSig = crypto.sign(null, signInput, pqcPrivKey);
      return {
        profile: profile.id,
        kid: keyRecord.kid,
        context,
        pqcSigB64: b64uEncode(pqcSig),
        totalSigBytes: pqcSig.length,
      };
    }

    const compositeInput = buildCompositeSigningInput(profile.id, msgBuf, context);
    const pqcSig = crypto.sign(null, compositeInput, pqcPrivKey);

    const clsPrivDer = b64uDecode(keyRecord.secretKey.classicalPkcs8B64);
    const clsPrivKey = crypto.createPrivateKey({ key: clsPrivDer, format: 'der', type: 'pkcs8' });
    const clsSig = crypto.sign(null, compositeInput, clsPrivKey);
    zeroize(clsPrivDer);

    return {
      profile: profile.id,
      kid: keyRecord.kid,
      context,
      pqcSigB64: b64uEncode(pqcSig),
      classicalSigB64: b64uEncode(clsSig),
      totalSigBytes: pqcSig.length + clsSig.length,
    };
  } finally {
    zeroize(pqcPrivDer);
  }
}

export function pqcVerify(pubKeyRecord, message, signatureObj) {
  const profile = PQC_PROFILES[pubKeyRecord.profile];
  if (!profile || profile.kind !== 'sig') return false;
  if (!signatureObj || signatureObj.profile !== profile.id) return false;

  const msgBuf = Buffer.isBuffer(message) ? message : Buffer.from(String(message), 'utf8');
  const context = signatureObj.context || '';
  const pqcPubKey = crypto.createPublicKey({
    key: b64uDecode(pubKeyRecord.publicKey.pqcSpkiB64),
    format: 'der',
    type: 'spki',
  });

  if (!profile.hybrid) {
    const signInput = context
      ? Buffer.concat([Buffer.from(`pqc-ctx:${context}\0`, 'utf8'), msgBuf])
      : msgBuf;
    return crypto.verify(null, signInput, pqcPubKey, b64uDecode(signatureObj.pqcSigB64));
  }

  if (!signatureObj.classicalSigB64 || !pubKeyRecord.publicKey.classicalSpkiB64) return false;
  const compositeInput = buildCompositeSigningInput(profile.id, msgBuf, context);
  const pqcOk = crypto.verify(null, compositeInput, pqcPubKey, b64uDecode(signatureObj.pqcSigB64));
  if (!pqcOk) return false;

  const clsPubKey = crypto.createPublicKey({
    key: b64uDecode(pubKeyRecord.publicKey.classicalSpkiB64),
    format: 'der',
    type: 'spki',
  });
  return crypto.verify(null, compositeInput, clsPubKey, b64uDecode(signatureObj.classicalSigB64));
}

// ── Post-Quantum Capability Tokens (`pqct1.<hdr>.<claims>.<sig>`) ───────────

export function issueCapabilityToken(signingKeyRecord, claims = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = Number.isFinite(claims.ttlSeconds) ? Math.max(30, claims.ttlSeconds) : 86400;
  const header = {
    typ: 'PQCT1',
    alg: signingKeyRecord.profile,
    kid: signingKeyRecord.kid,
  };
  const payload = {
    iss: claims.iss || 'studio-pqc-keygen',
    sub: claims.sub || 'agent',
    aud: claims.aud || '*',
    scopes: Array.isArray(claims.scopes) && claims.scopes.length > 0 ? claims.scopes : ['*'],
    iat: nowSec,
    exp: nowSec + ttlSec,
    jti: b64uEncode(crypto.randomBytes(16)),
  };

  const hEnc = b64uEncode(JSON.stringify(header));
  const pEnc = b64uEncode(JSON.stringify(payload));
  const signingInput = `${TOKEN_PREFIX}.${hEnc}.${pEnc}`;
  const sig = pqcSign(signingKeyRecord, Buffer.from(signingInput, 'ascii'), 'pqct1-mcp-auth');
  const sEnc = b64uEncode(JSON.stringify({
    p: sig.pqcSigB64,
    ...(sig.classicalSigB64 ? { c: sig.classicalSigB64 } : {}),
  }));

  return {
    token: `${signingInput}.${sEnc}`,
    header,
    payload,
    sigBytes: sig.totalSigBytes,
  };
}

export function verifyCapabilityToken(token, keyResolver, opts = {}) {
  if (typeof token !== 'string') return { valid: false, reason: 'Token must be a string' };
  const parts = token.trim().split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) {
    return { valid: false, reason: 'Malformed PQCT1 token structure' };
  }

  let header;
  let payload;
  let sigData;
  try {
    header = JSON.parse(b64uDecode(parts[1]).toString('utf8'));
    payload = JSON.parse(b64uDecode(parts[2]).toString('utf8'));
    sigData = JSON.parse(b64uDecode(parts[3]).toString('utf8'));
  } catch {
    return { valid: false, reason: 'Invalid base64url JSON encoding in token' };
  }

  const pubRecord = typeof keyResolver === 'function' ? keyResolver(header.kid) : keyResolver;
  if (!pubRecord) return { valid: false, reason: `Unknown signing key id: ${header.kid}` };
  if (pubRecord.status === 'revoked') return { valid: false, reason: `Signing key ${header.kid} is revoked` };
  if (pubRecord.profile !== header.alg) return { valid: false, reason: 'Token algorithm mismatch with key profile' };

  const nowSec = Math.floor(Date.now() / 1000);
  const skew = opts.clockSkewSec ?? 30;
  if (typeof payload.exp === 'number' && nowSec > payload.exp + skew) {
    return { valid: false, reason: 'Token expired' };
  }
  if (typeof payload.iat === 'number' && payload.iat > nowSec + skew) {
    return { valid: false, reason: 'Token issued in the future' };
  }
  if (opts.expectedAud && payload.aud !== '*' && payload.aud !== opts.expectedAud) {
    return { valid: false, reason: `Token audience mismatch (expected ${opts.expectedAud}, got ${payload.aud})` };
  }
  if (opts.requiredScope && !payload.scopes?.includes('*') && !payload.scopes?.includes(opts.requiredScope)) {
    return { valid: false, reason: `Missing required scope: ${opts.requiredScope}` };
  }

  const signingInput = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const sigObj = {
    profile: header.alg,
    kid: header.kid,
    context: 'pqct1-mcp-auth',
    pqcSigB64: sigData.p,
    ...(sigData.c ? { classicalSigB64: sigData.c } : {}),
  };

  const ok = pqcVerify(pubRecord, Buffer.from(signingInput, 'ascii'), sigObj);
  if (!ok) return { valid: false, reason: 'Post-quantum signature verification failed' };
  return { valid: true, header, payload };
}

// ── Hybrid Post-Quantum Sealed Envelope Encryption (`pqe1`) ─────────────────

export function sealEnvelope(recipientKemPub, plaintext, senderSigKey = null) {
  const ptBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const encap = kemEncapsulate(recipientKemPub);
  const ss = b64uDecode(encap.sharedSecretB64);
  const nonce = crypto.randomBytes(12);
  const cek = Buffer.from(
    crypto.hkdfSync('sha512', ss, nonce, Buffer.from(`pqe1-cek:${encap.profile}:${encap.kid}`, 'utf8'), 32)
  );
  const aadObj = { v: ENVELOPE_VERSION, kid: encap.kid, profile: encap.profile };
  const aad = Buffer.from(JSON.stringify(aadObj), 'utf8');

  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', cek, nonce);
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(ptBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope = {
      v: ENVELOPE_VERSION,
      kid: encap.kid,
      profile: encap.profile,
      kemCiphertext: encap.ciphertext,
      nonceB64: b64uEncode(nonce),
      tagB64: b64uEncode(tag),
      ciphertextB64: b64uEncode(ct),
    };
    if (senderSigKey) {
      envelope.signature = pqcSign(senderSigKey, Buffer.from(JSON.stringify(envelope), 'utf8'), 'pqe1-envelope');
    }
    return envelope;
  } finally {
    zeroize(ss, cek);
  }
}

export function openEnvelope(recipientKemKey, envelope, senderSigPub = null) {
  if (!envelope || envelope.v !== ENVELOPE_VERSION) {
    throw new Error('Unsupported PQC envelope version');
  }
  if (envelope.signature && senderSigPub) {
    const { signature, ...unsigned } = envelope;
    const valid = pqcVerify(senderSigPub, Buffer.from(JSON.stringify(unsigned), 'utf8'), signature);
    if (!valid) throw new Error('Envelope sender PQC signature verification failed');
  }

  const decap = kemDecapsulate(recipientKemKey, envelope.kemCiphertext);
  const ss = b64uDecode(decap.sharedSecretB64);
  const nonce = b64uDecode(envelope.nonceB64);
  const tag = b64uDecode(envelope.tagB64);
  const ct = b64uDecode(envelope.ciphertextB64);
  const cek = Buffer.from(
    crypto.hkdfSync('sha512', ss, nonce, Buffer.from(`pqe1-cek:${envelope.profile}:${envelope.kid}`, 'utf8'), 32)
  );
  const aad = Buffer.from(JSON.stringify({ v: ENVELOPE_VERSION, kid: envelope.kid, profile: envelope.profile }), 'utf8');

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', cek, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } finally {
    zeroize(ss, cek);
  }
}

// ── 2026-2027 Compliance & Crypto-Agility Audit ─────────────────────────────

export function auditKeyCompliance(record) {
  const profile = PQC_PROFILES[record?.profile];
  const checks = [];
  if (!profile) {
    return { compliant: false, score: 0, checks: [{ id: 'profile', status: 'fail', message: 'Unknown or classical-only key profile' }] };
  }

  const now = Date.now();
  const expMs = record.expiresAt ? Date.parse(record.expiresAt) : Infinity;

  checks.push({
    id: 'nist-fips',
    status: 'pass',
    message: `NIST finalized standard (${profile.standards.join(', ')})`,
  });
  checks.push({
    id: 'hybrid-transition',
    status: profile.hybrid ? 'pass' : 'warn',
    message: profile.hybrid
      ? 'Hybrid defense-in-depth active (protects against both HNDL quantum attacks and novel PQC breaks)'
      : 'Pure PQC mode (consider hybrid X-Wing or Composite ML-DSA+Ed25519 during 2026-2030 transition)',
  });
  checks.push({
    id: 'cnsa-2.0-2027',
    status: profile.cnsa2Compliant ? 'pass' : 'info',
    message: profile.cnsa2Compliant
      ? 'Meets NSA CNSA 2.0 Jan 1, 2027 Level-5 parameter requirement'
      : `NIST Level ${profile.nistLevel} (for CNSA 2.0 NSS acquisitions use ML-KEM-1024 / ML-DSA-87)`,
  });
  checks.push({
    id: 'lifecycle',
    status: record.status === 'revoked' ? 'fail' : expMs < now ? 'fail' : (expMs - now < 30 * 86400_000 ? 'warn' : 'pass'),
    message: record.status === 'revoked'
      ? `Key revoked at ${record.revokedAt}`
      : expMs < now
        ? `Key expired at ${record.expiresAt}`
        : `Key ${record.status}, valid until ${record.expiresAt}`,
  });
  checks.push({
    id: 'at-rest-protection',
    status: record.encryptedSecret ? 'pass' : (record.secretKey ? 'warn' : 'pass'),
    message: record.encryptedSecret
      ? 'Private key encrypted at rest with Argon2id + AES-256-GCM (AAD-bound)'
      : record.secretKey
        ? 'Private key stored unlocked (enable passphrase protection for shared hosts)'
        : 'Public-only key record (zero secret exposure)',
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const warns = checks.filter((c) => c.status === 'warn').length;
  const score = hasFail ? 40 : Math.max(70, 100 - warns * 10);
  return {
    kid: record.kid,
    profile: profile.id,
    nistLevel: profile.nistLevel,
    cnsa2Compliant: profile.cnsa2Compliant,
    hybrid: profile.hybrid,
    compliant: !hasFail,
    score,
    checks,
  };
}
