// utils/pdfCryptoAES.ts
// Native PDF 2.0 (ISO 32000-2) AES-256 encryption — Standard Security Handler
// V=5, R=6, /CFM AESV3. Produces files that any compliant reader (Acrobat,
// Chrome, pdf.js, Preview) opens with the password. Pure client-side.
//
// Pure-JS AES (encrypt) is used only for the small, no-padding operations the
// R6 key-derivation needs; document object bodies use the Web Crypto API.

// ───────────────────────── AES core (encrypt only) ─────────────────────────
const SBOX = new Uint8Array(256)
;(() => {
  let p = 1, q = 1
  do {
    p = p ^ ((p << 1) & 0xff) ^ ((p & 0x80) ? 0x1b : 0)
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff
    if (q & 0x80) q ^= 0x09
    const xformed = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4))
    SBOX[p] = (xformed ^ 0x63) & 0xff
  } while (p !== 1)
  SBOX[0] = 0x63
})()

const RCON = new Uint8Array(15)
;(() => { let c = 1; for (let i = 1; i < 15; i++) { RCON[i] = c; c = ((c << 1) ^ ((c & 0x80) ? 0x11b : 0)) & 0xff } })()

function expandKey(key: Uint8Array): Uint8Array {
  const Nk = key.length / 4, Nr = Nk + 6, total = 4 * (Nr + 1)
  const w = new Uint8Array(total * 4)
  w.set(key)
  for (let i = Nk; i < total; i++) {
    let t0 = w[(i - 1) * 4], t1 = w[(i - 1) * 4 + 1], t2 = w[(i - 1) * 4 + 2], t3 = w[(i - 1) * 4 + 3]
    if (i % Nk === 0) {
      const a = t0; t0 = SBOX[t1] ^ RCON[i / Nk]; t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[a]
    } else if (Nk > 6 && i % Nk === 4) {
      t0 = SBOX[t0]; t1 = SBOX[t1]; t2 = SBOX[t2]; t3 = SBOX[t3]
    }
    w[i * 4] = w[(i - Nk) * 4] ^ t0
    w[i * 4 + 1] = w[(i - Nk) * 4 + 1] ^ t1
    w[i * 4 + 2] = w[(i - Nk) * 4 + 2] ^ t2
    w[i * 4 + 3] = w[(i - Nk) * 4 + 3] ^ t3
  }
  return w
}

const xtime = (x: number) => ((x << 1) ^ ((x & 0x80) ? 0x1b : 0)) & 0xff
const mul = (a: number, b: number) => {
  let r = 0
  for (let i = 0; i < 8; i++) { if (b & 1) r ^= a; const hi = a & 0x80; a = (a << 1) & 0xff; if (hi) a ^= 0x1b; b >>= 1 }
  return r & 0xff
}

function encryptBlock(inp: Uint8Array, w: Uint8Array, Nr: number): Uint8Array {
  const s = inp.slice(0, 16)
  const addRK = (r: number) => { for (let i = 0; i < 16; i++) s[i] ^= w[r * 16 + i] }
  addRK(0)
  for (let round = 1; round < Nr; round++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]]
    // ShiftRows (column-major state: index = col*4 + row)
    const t = s.slice()
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) s[c * 4 + r] = t[((c + r) % 4) * 4 + r]
    // MixColumns
    for (let c = 0; c < 4; c++) {
      const i = c * 4, a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3]
      s[i]     = xtime(a0) ^ (xtime(a1) ^ a1) ^ a2 ^ a3
      s[i + 1] = a0 ^ xtime(a1) ^ (xtime(a2) ^ a2) ^ a3
      s[i + 2] = a0 ^ a1 ^ xtime(a2) ^ (xtime(a3) ^ a3)
      s[i + 3] = (xtime(a0) ^ a0) ^ a1 ^ a2 ^ xtime(a3)
    }
    addRK(round)
  }
  for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]]
  const t = s.slice()
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) s[c * 4 + r] = t[((c + r) % 4) * 4 + r]
  addRK(Nr)
  return s
}

/** AES-CBC encrypt with NO padding. data length must be a multiple of 16. */
export function aesCbcNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const w = expandKey(key), Nr = key.length / 4 + 6
  const out = new Uint8Array(data.length)
  let prev: Uint8Array = iv.slice(0, 16)
  for (let off = 0; off < data.length; off += 16) {
    const blk = data.slice(off, off + 16)
    for (let i = 0; i < 16; i++) blk[i] ^= prev[i]
    const ct = encryptBlock(blk, w, Nr)
    out.set(ct, off)
    prev = ct
  }
  return out
}

/** AES-ECB encrypt of a single 16-byte block (used for /Perms). */
export function aesEcbBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  const w = expandKey(key), Nr = key.length / 4 + 6
  return encryptBlock(block.slice(0, 16), w, Nr)
}

// ───────────────────────── hashing (Web Crypto) ────────────────────────────
async function sha(algo: 'SHA-256' | 'SHA-384' | 'SHA-512', data: Uint8Array): Promise<Uint8Array> {
  const d = await crypto.subtle.digest(algo, data as unknown as BufferSource)
  return new Uint8Array(d)
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((a, p) => a + p.length, 0)
  const out = new Uint8Array(len); let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

/** ISO 32000-2 Algorithm 2.B — the R6 password hash. */
async function hash2B(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let K = await sha('SHA-256', concat(password, salt, udata))
  for (let round = 0; ; round++) {
    const seq = concat(password, K, udata)
    const K1 = new Uint8Array(seq.length * 64)
    for (let i = 0; i < 64; i++) K1.set(seq, i * seq.length)
    const E = aesCbcNoPad(K.slice(0, 16), K.slice(16, 32), K1)
    let sum = 0; for (let i = 0; i < 16; i++) sum += E[i]
    const mod = sum % 3
    K = await sha(mod === 0 ? 'SHA-256' : mod === 1 ? 'SHA-384' : 'SHA-512', E)
    if (round >= 63 && E[E.length - 1] <= round - 32) break
  }
  return K.slice(0, 32)
}

// ───────────────────────── key material (Algorithms 8–10) ──────────────────
export interface V5Keys {
  fileKey: Uint8Array
  U: Uint8Array; UE: Uint8Array
  O: Uint8Array; OE: Uint8Array
  Perms: Uint8Array
  P: number
}
const te = new TextEncoder()
function pw(s: string): Uint8Array {
  // PDF 2.0 uses the UTF-8 (SASLprep) bytes of the password, truncated to 127.
  return te.encode(s).slice(0, 127)
}

export async function computeV5Keys(userPassword: string, ownerPassword: string, P: number, encryptMetadata = true): Promise<V5Keys> {
  const fileKey = crypto.getRandomValues(new Uint8Array(32))
  const up = pw(userPassword), op = pw(ownerPassword)

  // /U and /UE (Algorithm 8)
  const uValSalt = crypto.getRandomValues(new Uint8Array(8))
  const uKeySalt = crypto.getRandomValues(new Uint8Array(8))
  const uHash = await hash2B(up, uValSalt, new Uint8Array(0))
  const U = concat(uHash, uValSalt, uKeySalt) // 48 bytes
  const uInterKey = await hash2B(up, uKeySalt, new Uint8Array(0))
  const UE = aesCbcNoPad(uInterKey, new Uint8Array(16), fileKey)

  // /O and /OE (Algorithm 9) — owner hash includes the 48-byte U
  const oValSalt = crypto.getRandomValues(new Uint8Array(8))
  const oKeySalt = crypto.getRandomValues(new Uint8Array(8))
  const oHash = await hash2B(op, oValSalt, U)
  const O = concat(oHash, oValSalt, oKeySalt)
  const oInterKey = await hash2B(op, oKeySalt, U)
  const OE = aesCbcNoPad(oInterKey, new Uint8Array(16), fileKey)

  // /Perms (Algorithm 10)
  const perms = new Uint8Array(16)
  const dv = new DataView(perms.buffer)
  dv.setInt32(0, P | 0, true)          // P, little-endian
  perms[4] = perms[5] = perms[6] = perms[7] = 0xff
  perms[8] = encryptMetadata ? 0x54 : 0x46 // 'T' / 'F'
  perms[9] = 0x61; perms[10] = 0x64; perms[11] = 0x62 // 'a','d','b'
  crypto.getRandomValues(perms.subarray(12, 16))
  const Perms = aesEcbBlock(fileKey, perms)

  return { fileKey, U, UE, O, OE, Perms, P }
}

// ───────────────────────── object encryption (AESV3) ───────────────────────
/** Encrypt one string/stream value: iv(16) || AES-256-CBC(PKCS7) under fileKey. */
export async function aesEncryptValue(fileKey: Uint8Array, raw: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(16))
  const k = await crypto.subtle.importKey('raw', fileKey as unknown as BufferSource, 'AES-CBC', false, ['encrypt'])
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, raw as unknown as BufferSource))
  return concat(iv, ct)
}
