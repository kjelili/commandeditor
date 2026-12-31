// tests/securityAudit.test.mts — regression guards for the security-audit fixes
// CE-001 (signature verification), CE-007 (content fingerprint), CE-008 (redaction).
import assert from 'node:assert'
import { cryptoSigner } from '../utils/cryptoSign'
import { docFingerprint } from '../utils/versionHistory'
import { redactPDF } from '../utils/pdfOperations'
import { PDFDocument } from 'pdf-lib'

let passed = 0
async function ok(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (e: any) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1 }
}
const enc = (s: string) => new TextEncoder().encode(s)

console.log('security-audit regressions')

// ── CE-001 ────────────────────────────────────────────────────────────────
await ok('CE-001: unsigned certificate is REJECTED even when hash matches', async () => {
  const id = await cryptoSigner.generateIdentity('A', 'a@example.com')
  const bytes = enc('a confidential contract')
  const cert = await cryptoSigner.createCertificate('c.pdf', bytes, [id], [], []) // no signatures
  const res = await cryptoSigner.verifyCertificate(cert, bytes)
  assert.equal(res.hashMatch, true, 'hash should still match')
  assert.equal(res.valid, false, 'unsigned cert must NOT be valid')
  assert.equal(res.signaturesValid, false)
})

await ok('CE-001: a properly signed certificate is ACCEPTED', async () => {
  const id = await cryptoSigner.generateIdentity('A', 'a@example.com')
  const bytes = enc('a signed contract')
  const hash = await (cryptoSigner as any).hashBytes(bytes)
  const createdAt = Date.now()
  const certificateId = await cryptoSigner.deriveCertificateId(hash, createdAt)
  const mh = await cryptoSigner.computeManifestHash(hash, [id], [], { certificateId, createdAt, documentName: 'c.pdf' })
  const entry = await cryptoSigner.createAuditEntry('signed', id, hash, { manifestHash: mh })
  const cert = await cryptoSigner.createCertificate('c.pdf', bytes, [id], [], [entry], { certificateId, createdAt })
  const res = await cryptoSigner.verifyCertificate(cert, bytes)
  assert.equal(res.valid, true, 'validly signed cert should be valid')
})

await ok('CE-001: partial signing (a required signer missing) is REJECTED', async () => {
  const a = await cryptoSigner.generateIdentity('A', 'a@example.com')
  const bytes = enc('two-party contract')
  const hash = await (cryptoSigner as any).hashBytes(bytes)
  const entryA = await cryptoSigner.createAuditEntry('signed', a, hash)
  const b = await cryptoSigner.generateIdentity('B', 'b@example.com') // required but never signs
  const cert = await cryptoSigner.createCertificate('c.pdf', bytes, [a, b], [], [entryA])
  const res = await cryptoSigner.verifyCertificate(cert, bytes)
  assert.equal(res.valid, false, 'must fail when a required signer has not signed')
})

// ── CE-007 ────────────────────────────────────────────────────────────────
await ok('CE-007: same name+size but different content → DIFFERENT fingerprints', async () => {
  const f1 = new File([enc('alpha content here')], 'same.pdf')
  const f2 = new File([enc('bravo content here')], 'same.pdf') // identical length & name
  assert.equal(f1.size, f2.size, 'precondition: equal sizes')
  const a = await docFingerprint(f1)
  const b = await docFingerprint(f2)
  assert.notEqual(a, b, 'different bytes must not collide')
})

await ok('CE-007: identical content → SAME fingerprint', async () => {
  const a = await docFingerprint(new File([enc('identical')], 'x.pdf'))
  const b = await docFingerprint(new File([enc('identical')], 'y.pdf'))
  assert.equal(a, b)
})

// ── CE-008 ────────────────────────────────────────────────────────────────
async function onePage(): Promise<File> {
  const d = await PDFDocument.create(); d.addPage([300, 300])
  const bytes = await d.save()
  return new File([bytes as unknown as BlobPart], 't.pdf', { type: 'application/pdf' })
}
await ok('CE-008: headless redaction REFUSES to emit unrasterized output by default', async () => {
  const f = await onePage()
  await assert.rejects(
    () => redactPDF(f, [{ page: 1, x: 10, y: 10, w: 100, h: 20 }]),
    /requires a browser canvas|recoverable text/i,
    'must refuse boxes-only output without a rasterizer'
  )
})
await ok('CE-008: explicit opt-in still allowed (box-drawing path for tests)', async () => {
  const f = await onePage()
  const out = await redactPDF(f, [{ page: 1, x: 10, y: 10, w: 100, h: 20 }], undefined, { allowUnrasterized: true })
  assert.ok(out.size > 0)
})

console.log(`\n${passed} passed`)
