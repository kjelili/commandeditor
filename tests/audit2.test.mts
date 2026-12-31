// tests/audit2.test.mts — second-audit regressions: CE-001 signature↔document binding.
import assert from 'node:assert'
import { CryptoSigner } from '../utils/cryptoSign'
import { PDFDocument } from 'pdf-lib'

let passed = 0
async function ok(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (e: any) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1 }
}
const enc = (s: string) => new TextEncoder().encode(s)
const hashOf = (signer: any, bytes: Uint8Array) => signer.hashBytes(bytes)

console.log('second-audit regressions (CE-001 binding)')

await ok('valid single-signer certificate is accepted', async () => {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('A', 'a@x')
  const bytes = enc('final contract v1')
  const h = await hashOf(A, bytes)
  const createdAt = Date.now()
  const certificateId = await A.deriveCertificateId(h, createdAt)
  const mh = await A.computeManifestHash(h, [idA], [], { certificateId, createdAt, documentName: 'c.pdf' })
  const eA = await A.createAuditEntry('signed', idA, h, { manifestHash: mh })
  const cert = await A.createCertificate('c.pdf', bytes, [idA], [], [eA], { certificateId, createdAt })
  assert.equal((await A.verifyCertificate(cert, bytes)).valid, true)
})

await ok('CE-001: signature made for a DIFFERENT document is rejected', async () => {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('A', 'a@x')
  const bytes = enc('the real document')
  const otherHash = await hashOf(A, enc('some other document'))
  // A validly signs an entry, but bound to a DIFFERENT document hash.
  const eWrong = await A.createAuditEntry('signed', idA, otherHash)
  const cert = await A.createCertificate('c.pdf', bytes, [idA], [], [eWrong])
  const res = await A.verifyCertificate(cert, bytes)
  assert.equal(res.hashMatch, true, 'document itself is unmodified')
  assert.equal(res.valid, false, 'a signature for another document must not validate')
})

await ok('CE-001: two registered signers, both signed this document → valid', async () => {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('A', 'a@x')
  const B = new CryptoSigner(); const idB = await B.generateIdentity('B', 'b@x')
  const bytes = enc('two-party agreement')
  const h = await hashOf(A, bytes)
  const createdAt = Date.now()
  const certificateId = await A.deriveCertificateId(h, createdAt)
  const mh = await A.computeManifestHash(h, [idA, idB], [], { certificateId, createdAt, documentName: 'c.pdf' })
  const eA = await A.createAuditEntry('signed', idA, h, { manifestHash: mh }) // signed with A's own key
  const eB = await B.createAuditEntry('signed', idB, h, { manifestHash: mh }) // signed with B's own key
  const cert = await A.createCertificate('c.pdf', bytes, [idA, idB], [], [eA, eB], { certificateId, createdAt })
  assert.equal((await A.verifyCertificate(cert, bytes)).valid, true)
})

await ok('CE-001: two signers but one has not validly signed this document → rejected', async () => {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('A', 'a@x')
  const B = new CryptoSigner(); const idB = await B.generateIdentity('B', 'b@x')
  const bytes = enc('two-party agreement')
  const h = await hashOf(A, bytes)
  const otherHash = await hashOf(A, enc('different doc'))
  const eA = await A.createAuditEntry('signed', idA, h)
  const eBwrong = await B.createAuditEntry('signed', idB, otherHash) // B signed a different doc
  const cert = await A.createCertificate('c.pdf', bytes, [idA, idB], [], [eA, eBwrong])
  assert.equal((await A.verifyCertificate(cert, bytes)).valid, false)
})

await ok('CE-001: end-to-end signing workflow (final-PDF binding) verifies', async () => {
  // Mirrors ESignatureWorkflow.handleFinalize: two signers with their OWN keys,
  // visible signatures embedded to produce the FINAL pdf, entries signed over the
  // FINAL hash, cert built over the FINAL bytes.
  const A = new CryptoSigner(); const idA = await A.generateIdentity('A', 'a@x')
  const B = new CryptoSigner(); const idB = await B.generateIdentity('B', 'b@x')

  const doc = await PDFDocument.create(); doc.addPage([400, 400])
  const original = await doc.save()
  // "embed visible signatures" → modify → final bytes
  const doc2 = await PDFDocument.load(original)
  doc2.getPage(0).drawText('Signed by A and B', { x: 20, y: 20, size: 10 })
  const finalBytes = await doc2.save()

  const finalHash = await (A as any).hashBytes(finalBytes)
  const createdAt = Date.now()
  const certificateId = await A.deriveCertificateId(finalHash, createdAt)
  const mh = await A.computeManifestHash(finalHash, [idA, idB], [], { certificateId, createdAt, documentName: 'c.pdf' })
  const eA = await A.createAuditEntry('signed', idA, finalHash, { manifestHash: mh })
  const eB = await B.createAuditEntry('signed', idB, finalHash, { manifestHash: mh })
  const cert = await A.createCertificate('c.pdf', finalBytes, [idA, idB], [], [eA, eB], { certificateId, createdAt })

  const good = await A.verifyCertificate(cert, finalBytes)
  assert.equal(good.valid, true, 'cert must verify against the FINAL delivered PDF')
  // And it must NOT verify against the pre-signature original.
  const bad = await A.verifyCertificate(cert, original)
  assert.equal(bad.valid, false, 'must not verify against the pre-signature document')
})

console.log(`\n${passed} passed`)
