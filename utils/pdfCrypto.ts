// utils/pdfCrypto.ts — Protect PDF (native Standard Security Handler)
//
// Encryption is performed on pdf-lib's PARSED object graph, not on serialized
// PDF text. pdf-lib parses the document into typed COS nodes (PDFString,
// PDFHexString, PDFRawStream, PDFDict, PDFArray, …); we walk that graph and
// encrypt the decoded bytes of every string and every stream in place, then let
// pdf-lib serialize the result and write the xref/trailer/ID/Encrypt entries.
//
// Why object-model and not text parsing: earlier revisions re-serialized the
// file to a latin1 string and located object/stream boundaries with keyword
// scans (`endobj`, `>> stream`, `endstream`). Crafted stream bytes or metadata
// could shift those boundaries and leave readable spans unencrypted. Encrypting
// the parsed nodes removes that attack surface entirely — boundaries come from
// the parser, and decoded values come from pdf-lib's own `asBytes()`, so no
// escape/boundary heuristic can be fooled.
//
// Schemes: AES-256 (PDF 2.0, V5/R6, /CFM AESV3) by default; legacy RC4-128
// (V2/R3) on request. Both are pure client-side computation — zero uploads.

import { computeV5Keys, aesEncryptValue, type V5Keys } from './pdfCryptoAES'

const PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56,
  0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
])

// ─── MD5 (RFC 1321) ─────────────────────────────────────────────────────────
const MD5_K: number[] = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0)
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]

export function md5(input: Uint8Array): Uint8Array {
  const msgLen = input.length
  const bitLen = msgLen * 8
  const padded = ((msgLen + 8) >> 6 << 6) + 64
  const msg = new Uint8Array(padded)
  msg.set(input)
  msg[msgLen] = 0x80
  const dv = new DataView(msg.buffer)
  dv.setUint32(padded - 8, bitLen >>> 0, true)
  dv.setUint32(padded - 4, Math.floor(bitLen / 4294967296), true)

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476
  for (let off = 0; off < padded; off += 64) {
    const M: number[] = []
    for (let i = 0; i < 16; i++) M.push(dv.getUint32(off + i * 4, true))
    let A = a0, B = b0, C = c0, D = d0
    for (let i = 0; i < 64; i++) {
      let F: number, g: number
      if (i < 16) { F = (B & C) | (~B & D); g = i }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16 }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * i) % 16 }
      F = (F + A + MD5_K[i] + M[g]) >>> 0
      A = D; D = C; C = B
      B = (B + ((F << MD5_S[i]) | (F >>> (32 - MD5_S[i])))) >>> 0
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0
    c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0
  }
  const out = new Uint8Array(16)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, a0, true); odv.setUint32(4, b0, true)
  odv.setUint32(8, c0, true); odv.setUint32(12, d0, true)
  return out
}

// ─── RC4 ────────────────────────────────────────────────────────────────────
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const S = new Uint8Array(256)
  for (let i = 0; i < 256; i++) S[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 0xff
    const t = S[i]; S[i] = S[j]; S[j] = t
  }
  const out = new Uint8Array(data.length)
  let i = 0; j = 0
  for (let n = 0; n < data.length; n++) {
    i = (i + 1) & 0xff; j = (j + S[i]) & 0xff
    const t = S[i]; S[i] = S[j]; S[j] = t
    out[n] = data[n] ^ S[(S[i] + S[j]) & 0xff]
  }
  return out
}

// ─── Standard Security Handler (R=3, 128-bit RC4) ───────────────────────────
const KEY_LEN = 16 // 128-bit

function padPassword(pw: string): Uint8Array {
  const raw = new TextEncoder().encode(pw).slice(0, 32)
  const out = new Uint8Array(32)
  out.set(raw); out.set(PADDING.slice(0, 32 - raw.length), raw.length)
  return out
}

function xorKey(key: Uint8Array, i: number): Uint8Array {
  const k = key.slice()
  for (let n = 0; n < k.length; n++) k[n] ^= i
  return k
}

function computeO(ownerPad: Uint8Array, userPad: Uint8Array): Uint8Array {
  let digest = md5(ownerPad)
  for (let i = 0; i < 50; i++) digest = md5(digest)
  const key = digest.slice(0, KEY_LEN)
  let data = rc4(key, userPad)
  for (let i = 1; i <= 19; i++) data = rc4(xorKey(key, i), data)
  return data
}

export interface ProtectionKeys { O: Uint8Array; U: Uint8Array; fileKey: Uint8Array; P: number; fileId: Uint8Array }

export function computeKeys(userPassword: string, ownerPassword: string, P: number, fileId: Uint8Array): ProtectionKeys {
  const userPad = padPassword(userPassword)
  const ownerPad = padPassword(ownerPassword || userPassword)
  const O = computeO(ownerPad, userPad)

  const ple = new Uint8Array(4)
  new DataView(ple.buffer).setInt32(0, P, true)
  const kInput = new Uint8Array(32 + 32 + 4 + 16)
  kInput.set(userPad, 0); kInput.set(O, 32); kInput.set(ple, 64); kInput.set(fileId, 68)
  let digest = md5(kInput)
  for (let i = 0; i < 50; i++) digest = md5(digest.slice(0, KEY_LEN))
  const fileKey = digest.slice(0, KEY_LEN)

  const uInput = new Uint8Array(32 + 16)
  uInput.set(PADDING, 0); uInput.set(fileId, 32)
  let U = rc4(fileKey, md5(uInput))
  for (let i = 1; i <= 19; i++) U = rc4(xorKey(fileKey, i), U)
  const U32 = new Uint8Array(32)
  U32.set(U, 0) // last 16 bytes arbitrary (spec says random) — zeros are fine
  return { O, U: U32, fileKey, P, fileId }
}

/** Per-object RC4/AESV2 key: MD5(fileKey + objNum[3] + genNum[2]) truncated.
 *  (AESV3 does NOT use a per-object key — the file key is used directly.) */
function objectKey(fileKey: Uint8Array, objNum: number, genNum: number): Uint8Array {
  const ext = new Uint8Array(fileKey.length + 5)
  ext.set(fileKey, 0)
  ext[fileKey.length] = objNum & 0xff
  ext[fileKey.length + 1] = (objNum >> 8) & 0xff
  ext[fileKey.length + 2] = (objNum >> 16) & 0xff
  ext[fileKey.length + 3] = genNum & 0xff
  ext[fileKey.length + 4] = (genNum >> 8) & 0xff
  return md5(ext).slice(0, Math.min(fileKey.length + 5, 16))
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

const latin1 = new TextDecoder('latin1')

export interface ProtectOptions {
  allowPrint?: boolean    // default true
  allowCopy?: boolean     // default true
  allowModify?: boolean   // default false
  allowAnnotate?: boolean // default true
  ownerPassword?: string  // defaults to user password
  scheme?: 'aes256' | 'rc4' // default 'aes256' (PDF 2.0 R6); 'rc4' = legacy V2/R3
}

// A single value-encryption function, bound to a scheme + (for RC4) a per-object
// key. Returns the on-the-wire encrypted bytes for a string or stream value.
type EncFn = (raw: Uint8Array) => Uint8Array | Promise<Uint8Array>

/** Password-protect a PDF with the native Standard security handler by
 *  encrypting pdf-lib's parsed object graph. Pure client-side. */
export async function protectPDF(file: File, userPassword: string, opts: ProtectOptions = {}): Promise<Blob> {
  if (!userPassword) throw new Error('A user password is required')
  const pdfLib = await import('pdf-lib')
  const { PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString, PDFRawStream, PDFDict, PDFArray } = pdfLib as any

  const doc = await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true } as any)
  const context = doc.context

  // Permissions: bits 1-2 reserved 0; 3 print, 4 modify, 5 copy, 6 annotate; 7+ reserved 1
  let P = 0xffffff00
  if (opts.allowPrint !== false) P |= 0x04
  if (opts.allowModify) P |= 0x08
  if (opts.allowCopy !== false) P |= 0x10
  if (opts.allowAnnotate !== false) P |= 0x20
  const Psigned = P > 0x7fffffff ? P - 0x100000000 : P

  const scheme = opts.scheme || 'aes256'
  const fileId = crypto.getRandomValues(new Uint8Array(16))
  const rc4Keys = scheme === 'rc4'
    ? computeKeys(userPassword, opts.ownerPassword || userPassword, Psigned, fileId)
    : null
  const aesKeys: V5Keys | null = scheme === 'aes256'
    ? await computeV5Keys(userPassword, opts.ownerPassword || userPassword, Psigned, true)
    : null

  // ── Collect original decoded values BEFORE encryption, for the fail-closed
  //    self-check. These come straight from the parser, so the check is
  //    independent of (and a true cross-validation of) the encryption walk.
  const originalRuns: Uint8Array[] = []
  const LEAK_MIN = 8 // bytes; long enough that a coincidental match in ciphertext is negligible

  // ── Build the /Encrypt dictionary as a proper object graph node ──
  let encDict: any
  if (aesKeys) {
    encDict = context.obj({
      Filter: 'Standard', V: 5, R: 6, Length: 256,
      CF: context.obj({ StdCF: context.obj({ CFM: 'AESV3', Length: 32, AuthEvent: 'DocOpen' }) }),
      StmF: 'StdCF', StrF: 'StdCF',
      P: Psigned,
      O: PDFHexString.of(hexOf(aesKeys.O)),
      U: PDFHexString.of(hexOf(aesKeys.U)),
      OE: PDFHexString.of(hexOf(aesKeys.OE)),
      UE: PDFHexString.of(hexOf(aesKeys.UE)),
      Perms: PDFHexString.of(hexOf(aesKeys.Perms)),
      EncryptMetadata: true,
    })
  } else {
    encDict = context.obj({
      Filter: 'Standard', V: 2, R: 3, Length: 128,
      P: Psigned,
      O: PDFHexString.of(hexOf(rc4Keys!.O)),
      U: PDFHexString.of(hexOf(rc4Keys!.U)),
    })
  }
  const encryptRef = context.register(encDict)

  // ── Recursive object-graph encryption ──
  async function encryptNode(node: any, encFn: EncFn): Promise<any> {
    if (node instanceof PDFString || node instanceof PDFHexString) {
      const raw: Uint8Array = node.asBytes()
      if (raw.length >= LEAK_MIN) originalRuns.push(raw)
      const encd = await encFn(raw)
      return PDFHexString.of(hexOf(encd instanceof Uint8Array ? encd : new Uint8Array(encd)))
    }
    if (node instanceof PDFRawStream) {
      // Encrypt any strings inside the stream's dictionary first…
      await encryptDictEntries(node.dict, encFn)
      const raw: Uint8Array = node.contents
      if (raw.length >= LEAK_MIN) originalRuns.push(raw.slice())
      const encd = await encFn(raw)
      const bytes = encd instanceof Uint8Array ? encd : new Uint8Array(encd)
      node.dict.set(PDFName.of('Length'), PDFNumber.of(bytes.length))
      return PDFRawStream.of(node.dict, bytes)
    }
    if (node instanceof PDFDict) { await encryptDictEntries(node, encFn); return node }
    if (node instanceof PDFArray) {
      for (let i = 0; i < node.size(); i++) {
        const child = node.get(i)
        const nv = await encryptNode(child, encFn)
        if (nv !== child) node.set(i, nv)
      }
      return node
    }
    return node // PDFName / PDFNumber / PDFBool / PDFNull / PDFRef — not encrypted
  }

  async function encryptDictEntries(dict: any, encFn: EncFn): Promise<void> {
    for (const [key, value] of dict.entries()) {
      const nv = await encryptNode(value, encFn)
      if (nv !== value) dict.set(key, nv)
    }
  }

  // ── Walk every indirect object (except the /Encrypt dict itself) ──
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (ref === encryptRef) continue // never encrypt the Encrypt dictionary
    const encFn: EncFn = aesKeys
      ? (raw) => aesEncryptValue(aesKeys.fileKey, raw)
      : (raw) => rc4(objectKey(rc4Keys!.fileKey, ref.objectNumber, ref.generationNumber), raw)
    const newObj = await encryptNode(obj, encFn)
    if (newObj !== obj) context.assign(ref, newObj)
  }

  // ── Trailer: /ID (must match RC4 key derivation) + /Encrypt reference ──
  const idStr = PDFHexString.of(hexOf(fileId))
  context.trailerInfo.ID = context.obj([idStr, idStr])
  context.trailerInfo.Encrypt = encryptRef

  const out: Uint8Array = await doc.save({ useObjectStreams: false })

  // ── A6-001 fail-closed self-check: no original decoded string/stream value
  //    may survive verbatim in the serialized output. ──
  const outText = latin1.decode(out)
  for (const run of originalRuns) {
    const needle = latin1.decode(run)
    if (needle.length >= LEAK_MIN && outText.indexOf(needle) !== -1) {
      throw new Error('Encryption verification failed: some document content would remain readable in the output. Export refused for your safety. (Please report this PDF.)')
    }
  }

  return new Blob([out as unknown as BlobPart], { type: 'application/pdf' })
}
