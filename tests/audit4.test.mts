// tests/audit4.test.mts — A4-2: signing certificate manifest authentication.
import assert from 'node:assert'
import { CryptoSigner } from '../utils/cryptoSign'
import { PDFDocument } from 'pdf-lib'

let passed = 0
async function ok(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (e: any) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1 }
}
const clone = (o: any) => JSON.parse(JSON.stringify(o))

async function makeSignedCert() {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('Alice', 'a@x')
  const B = new CryptoSigner(); const idB = await B.generateIdentity('Bob', 'b@x')
  const doc = await PDFDocument.create(); doc.addPage([300, 300])
  const finalBytes = await doc.save()
  const finalHash = await (A as any).hashBytes(finalBytes)
  const fields = [
    { id: 'f1', pageIndex: 0, x: 10, y: 10, width: 100, height: 40, signerId: idA.id, signed: true },
    { id: 'f2', pageIndex: 0, x: 10, y: 60, width: 100, height: 40, signerId: idB.id, signed: true },
  ] as any
  const createdAt = Date.now()
  const certificateId = await A.deriveCertificateId(finalHash, createdAt)
  const manifestHash = await A.computeManifestHash(finalHash, [idA, idB], fields, { certificateId, createdAt, documentName: 'c.pdf' })
  const eA = await A.createAuditEntry('signed', idA, finalHash, { fieldId: 'f1', manifestHash })
  const eB = await B.createAuditEntry('signed', idB, finalHash, { fieldId: 'f2', manifestHash })
  const cert = await A.createCertificate('c.pdf', finalBytes, [idA, idB], fields, [eA, eB], { certificateId, createdAt })
  return { A, cert, finalBytes }
}

console.log('audit-4: certificate manifest authentication')

await ok('valid two-signer manifest certificate accepted', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  assert.equal((await A.verifyCertificate(cert, finalBytes)).valid, true)
})

await ok('A4-2: removing a signer + their audit entry is DETECTED', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  const tampered = clone(cert)
  tampered.signers = [cert.signers[0]]                 // drop Bob
  tampered.auditTrail = [cert.auditTrail[0]]           // drop Bob's entry
  const res = await A.verifyCertificate(tampered, finalBytes)
  assert.equal(res.valid, false, 'manifest must no longer match after signer removal')
})

await ok('A4-2: altering a signer identity is DETECTED', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  const tampered = clone(cert)
  tampered.signers[1].email = 'attacker@evil.com'      // change Bob's identity
  assert.equal((await A.verifyCertificate(tampered, finalBytes)).valid, false)
})

await ok('A4-2: altering signature-field metadata is DETECTED', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  const tampered = clone(cert)
  tampered.signatureFields[0].x = 999                  // move a field
  assert.equal((await A.verifyCertificate(tampered, finalBytes)).valid, false)
})

await ok('A5-002: legacy certificate WITHOUT an authenticated manifest is rejected', async () => {
  const A = new CryptoSigner(); const idA = await A.generateIdentity('Alice', 'a@x')
  const doc = await PDFDocument.create(); doc.addPage([300, 300])
  const finalBytes = await doc.save()
  const finalHash = await (A as any).hashBytes(finalBytes)
  const e = await A.createAuditEntry('signed', idA, finalHash) // NO manifestHash
  const cert = await A.createCertificate('c.pdf', finalBytes, [idA], [], [e])
  assert.equal((await A.verifyCertificate(cert, finalBytes)).valid, false)
})

await ok('A5-002: flipping a signature-field "signed" flag is detected', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  const tampered = clone(cert)
  tampered.signatureFields[0].signed = false
  assert.equal((await A.verifyCertificate(tampered, finalBytes)).valid, false)
})

await ok('A5-002: declared signer key not matching the verified key is rejected', async () => {
  const { A, cert, finalBytes } = await makeSignedCert()
  const other = new CryptoSigner(); const idOther = await other.generateIdentity('X', 'x@x')
  const tampered = clone(cert)
  tampered.signers[1].publicKeyJwk = idOther.publicKeyJwk // keep id, swap key
  assert.equal((await A.verifyCertificate(tampered, finalBytes)).valid, false)
})

console.log(`\n${passed} passed`)
