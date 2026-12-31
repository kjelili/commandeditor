/**
 * Cryptographic Signing Utilities
 * Zero-knowledge e-signatures with audit trails
 * All operations use Web Crypto API - no server involved
 */

import type { 
  SignerIdentity, 
  SignatureField, 
  AuditEntry, 
  SigningCertificate 
} from '../types';

export class CryptoSigner {
  private keyPair: CryptoKeyPair | null = null;
  private signerId: string = '';

  async generateIdentity(name: string, email: string): Promise<SignerIdentity> {
    this.keyPair = await crypto.subtle.generateKey(
      {
        name: 'ECDSA',
        namedCurve: 'P-256',
      },
      true, // extractable
      ['sign', 'verify']
    );

    const publicKeyJwk = await crypto.subtle.exportKey('jwk', this.keyPair.publicKey);
    this.signerId = await this.hashString(email + Date.now().toString());

    return {
      id: this.signerId,
      name,
      email,
      publicKeyJwk,
      timestamp: Date.now(),
    };
  }

  async signDocument(pdfBytes: Uint8Array): Promise<{ signature: string; hash: string }> {
    if (!this.keyPair) throw new Error('Identity not generated');

    const hash = await this.hashBytes(pdfBytes);
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.keyPair.privateKey,
      pdfBytes as BufferSource
    );

    return {
      signature: this.arrayBufferToBase64(signature),
      hash,
    };
  }

  async createAuditEntry(
    action: AuditEntry['action'],
    identity: SignerIdentity,
    documentHash: string,
    details: Record<string, unknown> = {}
  ): Promise<AuditEntry> {
    const entry: AuditEntry = {
      action,
      actor: identity,
      timestamp: Date.now(),
      documentHash,
      details,
    };

    // Sign the audit entry itself
    const entryData = new TextEncoder().encode(JSON.stringify(entry));
    if (this.keyPair) {
      const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        this.keyPair.privateKey,
        entryData
      );
      entry.signature = this.arrayBufferToBase64(sig);
    }

    return entry;
  }

  async verifySignature(
    pdfBytes: Uint8Array,
    signature: string,
    publicKeyJwk: JsonWebKey
  ): Promise<boolean> {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    return crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      this.base64ToArrayBuffer(signature),
      pdfBytes as BufferSource
    );
  }

  /** Deterministically derive a certificate id from the signed document hash and
   *  creation time, so the id is reproducible and can be bound into the manifest. */
  async deriveCertificateId(documentHash: string, createdAt: number): Promise<string> {
    return this.hashString(documentHash + ':' + String(createdAt));
  }

  async createCertificate(
    documentName: string,
    documentBytes: Uint8Array,
    signers: SignerIdentity[],
    fields: SignatureField[],
    auditTrail: AuditEntry[],
    opts?: { certificateId?: string; createdAt?: number }
  ): Promise<SigningCertificate> {
    const hash = await this.hashBytes(documentBytes);
    // A6-002: use the SAME id/date that were bound into the signed manifest, so
    // verification can authenticate them. Fall back to fresh values only when a
    // caller does not pre-generate them (they are still covered by the manifest
    // via verifyCertificate, which recomputes from the cert's own fields).
    const createdAt = opts?.createdAt ?? Date.now();
    const certId = opts?.certificateId ?? await this.deriveCertificateId(hash, createdAt);

    return {
      documentHash: hash,
      documentName,
      createdAt,
      signers,
      auditTrail,
      signatureFields: fields,
      certificateId: certId,
    };
  }

  // ── Canonical manifest (A4-2) ──────────────────────────────────────────────
  // A stable, deterministic serialization of everything the certificate asserts,
  // so a signature over it detects removal of a signer, alteration of the signer
  // list/identities, or tampering with signature-field metadata.
  private canonical(obj: unknown): string {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj)
    if (Array.isArray(obj)) return '[' + obj.map((x) => this.canonical(x)).join(',') + ']'
    const o = obj as Record<string, unknown>
    return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + this.canonical(o[k])).join(',') + '}'
  }

  async computeManifestHash(
    documentHash: string,
    signers: SignerIdentity[],
    fields: SignatureField[],
    meta?: { certificateId?: string; createdAt?: number; documentName?: string }
  ): Promise<string> {
    // A6-002: the manifest now binds ALL security-relevant certificate metadata —
    // certificate id, creation time, document name — and, per signature field,
    // the timestamp and the signature image data. Previously these were unsigned,
    // so they could be altered while the certificate still verified. Binding them
    // means any such edit changes the manifest hash and fails verification.
    const manifest = {
      documentHash,
      certificateId: meta?.certificateId ?? '',
      createdAt: meta?.createdAt ?? 0,
      documentName: meta?.documentName ?? '',
      signers: (signers || []).map((s) => ({ id: s.id, name: s.name, email: s.email, publicKeyJwk: s.publicKeyJwk })),
      fields: (fields || []).map((f) => ({
        id: f.id, signerId: f.signerId, pageIndex: f.pageIndex,
        x: f.x, y: f.y, width: f.width, height: f.height, signed: !!f.signed,
        timestamp: f.timestamp ?? null,
        signatureData: f.signatureData ?? null,
      })),
    }
    return this.hashString(this.canonical(manifest))
  }

  async verifyCertificate(cert: SigningCertificate, pdfBytes: Uint8Array): Promise<{
    valid: boolean;
    hashMatch: boolean;
    signaturesValid: boolean;
    details: string[];
  }> {
    const details: string[] = [];
    const currentHash = await this.hashBytes(pdfBytes);
    const hashMatch = currentHash === cert.documentHash;

    // A4-2: recompute the canonical manifest from the certificate as presented.
    // Each signed entry embeds (and signs) the manifest hash it was created with;
    // if the signer list, identities, public keys or field metadata were altered
    // — or a signer was removed — the recomputed hash no longer matches.
    const expectedManifest = await this.computeManifestHash(
      cert.documentHash, cert.signers, cert.signatureFields,
      { certificateId: cert.certificateId, createdAt: cert.createdAt, documentName: cert.documentName }
    );

    if (hashMatch) {
      details.push('✓ Document hash matches certificate');
    } else {
      details.push('✗ Document has been modified since signing');
    }

    // CE-001: a certificate is only valid if it actually carries verified
    // signatures. signaturesValid starts true but we additionally require at
    // least one VALID signing signature, and a valid signature from every
    // required signer. An unsigned (or partially signed) certificate must fail.
    let signaturesValid = true;
    let validSignedCount = 0;
    const signedBy = new Set<string>();
    for (const entry of cert.auditTrail) {
      if (entry.signature && entry.actor.publicKeyJwk) {
        const entryData = new TextEncoder().encode(
          JSON.stringify({ ...entry, signature: undefined })
        );
        const publicKey = await crypto.subtle.importKey(
          'jwk',
          entry.actor.publicKeyJwk,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        const valid = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          publicKey,
          this.base64ToArrayBuffer(entry.signature),
          entryData
        );
        if (!valid) {
          signaturesValid = false;
          details.push(`✗ Invalid audit signature from ${entry.actor.name}`);
        } else {
          if (entry.action === 'signed') {
            // CE-001: bind the signature to THIS document.
            // A5-002: require an authenticated manifest (no legacy bypass) and
            // bind the declared signer identity to the key that actually verified.
            const providedManifest = (entry.details as any)?.manifestHash;
            const declared = (cert.signers || []).find((sg) => sg.id === entry.actor.id);
            const identityOk = !!declared
              && JSON.stringify(declared.publicKeyJwk) === JSON.stringify(entry.actor.publicKeyJwk);
            if (entry.documentHash !== cert.documentHash) {
              signaturesValid = false;
              details.push(`✗ Signature from ${entry.actor.name} is for a different document`);
            } else if (providedManifest === undefined) {
              signaturesValid = false;
              details.push(`✗ Signature from ${entry.actor.name} has no authenticated manifest (unverifiable / legacy)`);
            } else if (providedManifest !== expectedManifest) {
              signaturesValid = false;
              details.push(`✗ Certificate manifest altered — signature from ${entry.actor.name} no longer covers the current signer list / fields`);
            } else if (!identityOk) {
              signaturesValid = false;
              details.push(`✗ Declared signer for ${entry.actor.name} does not match the verified signing key`);
            } else {
              validSignedCount++;
              signedBy.add(entry.actor.id);
              details.push(`✓ Valid signature from ${entry.actor.name}, bound to this document and manifest`);
            }
          } else {
            details.push(`✓ Valid audit signature from ${entry.actor.name}`);
          }
        }
      } else if (entry.action === 'signed') {
        // A signing action with no cryptographic signature is not acceptable.
        signaturesValid = false;
        details.push(`✗ Signing entry without a digital signature from ${entry.actor?.name ?? 'unknown signer'}`);
      }
    }

    // Reject certificates that carry no valid signatures at all.
    if (validSignedCount === 0) {
      signaturesValid = false;
      details.push('✗ Certificate contains no valid digital signatures');
    }

    // Require a valid signature from every declared signer.
    const requiredSigners = cert.signers ?? [];
    const missing = requiredSigners.filter((signer) => !signedBy.has(signer.id));
    const signersComplete = missing.length === 0;
    if (requiredSigners.length > 0 && !signersComplete) {
      details.push(`✗ Missing valid signature from: ${missing.map((s) => s.name).join(', ')}`);
    }

    const allSignaturesValid = signaturesValid && validSignedCount > 0 && signersComplete;

    return {
      valid: hashMatch && allSignaturesValid,
      hashMatch,
      signaturesValid: allSignaturesValid,
      details,
    };
  }

  // Multi-party signing: encrypt state for next signer
  async encryptForNextSigner(
    data: unknown,
    recipientPublicKeyJwk: JsonWebKey
  ): Promise<{ encryptedData: string; wrappedKey: string }> {
    // Generate AES key
    const aesKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );

    // Encrypt data
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(data));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      plaintext
    );

    // Wrap AES key with recipient's public key using ECDH
    const recipientPublicKey = await crypto.subtle.importKey(
      'jwk',
      recipientPublicKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );

    // For ECDH, we need a temporary key pair
    const tempKeyPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );

    const derivedKey = await crypto.subtle.deriveKey(
      { name: 'ECDH', public: recipientPublicKey },
      tempKeyPair.privateKey,
      { name: 'AES-GCM', length: 256 },
      true,
      ['wrapKey', 'unwrapKey']
    );

    // A5-007: AES-GCM wrapping REQUIRES a 96-bit IV. Passing the bare string
    // 'AES-GCM' omits it and throws, so key-wrap never worked. Generate a
    // dedicated wrap IV and carry it in the envelope for the unwrap side.
    const wrapIv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await crypto.subtle.wrapKey(
      'raw',
      aesKey,
      derivedKey,
      { name: 'AES-GCM', iv: wrapIv }
    );

    const tempPublicKeyJwk = await crypto.subtle.exportKey('jwk', tempKeyPair.publicKey);

    return {
      encryptedData: this.arrayBufferToBase64(
        new Uint8Array([...iv, ...new Uint8Array(ciphertext)]).buffer
      ),
      wrappedKey: JSON.stringify({
        wrappedKey: this.arrayBufferToBase64(wrappedKey),
        wrapIv: this.arrayBufferToBase64(wrapIv.buffer),
        tempPublicKey: tempPublicKeyJwk,
      }),
    };
  }

  async decryptFromPreviousSigner(
    encryptedData: string,
    wrappedKeyInfo: string,
    privateKey: CryptoKey
  ): Promise<unknown> {
    const { wrappedKey, wrapIv, tempPublicKey } = JSON.parse(wrappedKeyInfo);

    const tempPublicKeyCrypto = await crypto.subtle.importKey(
      'jwk',
      tempPublicKey,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );

    const derivedKey = await crypto.subtle.deriveKey(
      { name: 'ECDH', public: tempPublicKeyCrypto },
      privateKey,
      { name: 'AES-GCM', length: 256 },
      true,
      ['wrapKey', 'unwrapKey']
    );

    // A5-007: feed the same wrap IV used during wrapKey. Older envelopes that
    // lack it cannot be unwrapped (they were never valid), so fail clearly.
    if (!wrapIv) {
      throw new Error('Encrypted key envelope is missing its wrap IV and cannot be decrypted.');
    }
    const aesKey = await crypto.subtle.unwrapKey(
      'raw',
      this.base64ToArrayBuffer(wrappedKey),
      derivedKey,
      { name: 'AES-GCM', iv: new Uint8Array(this.base64ToArrayBuffer(wrapIv)) },
      { name: 'AES-GCM', length: 256 },
      true,
      ['decrypt']
    );

    const data = this.base64ToArrayBuffer(encryptedData);
    const iv = data.slice(0, 12);
    const ciphertext = data.slice(12);

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv) },
      aesKey,
      ciphertext
    );

    return JSON.parse(new TextDecoder().decode(decrypted));
  }

  private async hashBytes(data: Uint8Array): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', data as BufferSource);
    return Array.from(new Uint8Array(hash))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  private async hashString(str: string): Promise<string> {
    const encoder = new TextEncoder();
    return this.hashBytes(encoder.encode(str));
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}

export const cryptoSigner = new CryptoSigner();
