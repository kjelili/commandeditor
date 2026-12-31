// tests/audit6sign.test.mts — CE-A6-002: all security-relevant certificate
// metadata is now bound into the signed manifest. Editing any of it must fail
// verification (previously these verified successfully after tampering).
import assert from 'node:assert'
import { CryptoSigner } from '../utils/cryptoSign'
import { PDFDocument } from 'pdf-lib'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`), process.exitCode = 1) }

async function signed() {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('Alice', 'a@x')
  const doc = await PDFDocument.create(); doc.addPage([300, 300])
  const finalBytes = await doc.save()
  const finalHash = await (A as any).hashBytes(finalBytes)
  const fields = [{ id: 'f1', pageIndex: 0, x: 10, y: 10, width: 100, height: 40, signerId: idA.id, signed: true, timestamp: 1700000000000, signatureData: 'data:image/png;base64,AAAA' }] as any
  const createdAt = Date.now()
  const certificateId = await A.deriveCertificateId(finalHash, createdAt)
  const manifestHash = await A.computeManifestHash(finalHash, [idA], fields, { certificateId, createdAt, documentName: 'contract.pdf' })
  const eA = await A.createAuditEntry('signed', idA, finalHash, { fieldId: 'f1', manifestHash })
  const cert = await A.createCertificate('contract.pdf', finalBytes, [idA], fields, [eA], { certificateId, createdAt })
  return { A, cert, finalBytes }
}
// deep clone that preserves structure (JsonWebKey etc are plain objects)
const clone = (c: any) => JSON.parse(JSON.stringify(c))

console.log('audit-6: certificate metadata authentication (CE-A6-002)')

{
  const { A, cert, finalBytes } = await signed()
  ok((await A.verifyCertificate(cert, finalBytes)).valid === true, 'baseline: untampered certificate verifies')
}
{
  const { A, cert, finalBytes } = await signed()
  const t = clone(cert); t.certificateId = t.certificateId.slice(0, -2) + 'ff'
  ok((await A.verifyCertificate(t, finalBytes)).valid === false, 'tampered certificate id → rejected')
}
{
  const { A, cert, finalBytes } = await signed()
  const t = clone(cert); t.createdAt = t.createdAt + 86400000
  ok((await A.verifyCertificate(t, finalBytes)).valid === false, 'tampered creation date → rejected')
}
{
  const { A, cert, finalBytes } = await signed()
  const t = clone(cert); t.documentName = 'totally-different-name.pdf'
  ok((await A.verifyCertificate(t, finalBytes)).valid === false, 'tampered document name → rejected')
}
{
  const { A, cert, finalBytes } = await signed()
  const t = clone(cert); t.signatureFields[0].timestamp = 1
  ok((await A.verifyCertificate(t, finalBytes)).valid === false, 'tampered signature-field timestamp → rejected')
}
{
  const { A, cert, finalBytes } = await signed()
  const t = clone(cert); t.signatureFields[0].signatureData = 'data:image/png;base64,BBBB'
  ok((await A.verifyCertificate(t, finalBytes)).valid === false, 'tampered signature image data → rejected')
}

console.log(`\n${passed} passed, ${failed} failed`)
assert.strictEqual(failed, 0)
