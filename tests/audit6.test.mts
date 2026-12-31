// tests/audit6.test.mts — CE-A6-001: object-model PDF encryption must never
// leave readable string/stream content in the output, across adversarial and
// fuzzed structures, for BOTH schemes. The encryptor now walks pdf-lib's parsed
// object graph (no text-boundary scanning), so crafted stream bytes / escaped
// metadata can no longer shift object boundaries.
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFDict } from 'pdf-lib'
import { protectPDF } from '../utils/pdfCrypto'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`), process.exitCode = 1) }
const te = new TextEncoder()
const fileOf = (b: Uint8Array, n = 'a.pdf') => new File([b as any], n, { type: 'application/pdf' })

// Build a PDF stuffed with secrets in every place encryption must cover:
// metadata strings (with escapes + boundary bait), a page, and an UNCOMPRESSED
// raw stream whose bytes literally contain endstream/endobj/">> stream".
async function adversary(seed: string): Promise<{ bytes: Uint8Array; markers: string[] }> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([320, 200])
  page.drawText(`visible ${seed}`, { x: 20, y: 150, size: 11 })
  const m = (s: string) => `SEC_${seed}_${s}`
  doc.setTitle(`${m('TITLE')} (a >> stream b) \\051 \\(nested\\) end`)
  doc.setAuthor(`${m('AUTHOR')}_endobj_decoy`)
  doc.setSubject(`${m('SUBJ')}_endstream_decoy`)
  doc.setKeywords([m('KW1'), m('KW2')])
  const payload = te.encode(
    `${m('STREAM')} confidential line one\n` +
    `bytes with endstream and endobj and >> stream bait inline\n` +
    `${m('STREAM')} confidential line two with )()( parens\n`)
  const dict = doc.context.obj({}) as PDFDict
  dict.set(PDFName.of('Length'), PDFNumber.of(payload.length))
  const ref = doc.context.register(PDFRawStream.of(dict, payload))
  doc.catalog.set(PDFName.of(`CE_Adv_${seed}`), ref)
  const bytes = await doc.save({ useObjectStreams: false })
  return { bytes, markers: [m('TITLE'), m('AUTHOR'), m('SUBJ'), m('KW1'), m('KW2'), m('STREAM'), `visible ${seed}`] }
}

console.log('audit-6: object-model encryption — no plaintext leak (CE-A6-001)')

for (const scheme of ['aes256', 'rc4'] as const) {
  // Adversarial structural cases
  for (const seed of ['A1', 'B2', 'C3']) {
    const { bytes, markers } = await adversary(seed)
    const blob = await protectPDF(fileOf(bytes), 'pw123456', { scheme })
    const out = new Uint8Array(await blob.arrayBuffer())
    const s = Buffer.from(out).toString('latin1')
    const leaked = markers.filter(mk => s.includes(mk))
    ok(leaked.length === 0, `${scheme}/${seed}: no secret markers survive (leaked: ${leaked.join(',') || 'none'})`)
    ok(s.startsWith('%PDF'), `${scheme}/${seed}: output is a PDF`)
    ok(s.includes('/Encrypt') || s.includes('/Filter /Standard') || s.includes('/Filter/Standard'), `${scheme}/${seed}: has an Encrypt dictionary`)
  }
}

// AESV3 handler tokens present on the default scheme
{
  const { bytes } = await adversary('H')
  const out = Buffer.from(await (await protectPDF(fileOf(bytes), 'pw123456')).arrayBuffer()).toString('latin1')
  ok(out.includes('AESV3'), 'default scheme advertises AESV3 (PDF 2.0, V5/R6)')
}

// Fuzz: many random payloads, both schemes — none may leak.
console.log('audit-6: fuzz — random secret payloads never leak')
let fuzzLeaks = 0
for (let i = 0; i < 24; i++) {
  const scheme = i % 2 === 0 ? 'aes256' : 'rc4'
  const doc = await PDFDocument.create()
  doc.addPage([200, 200]).drawText('p', { x: 10, y: 10 })
  const secret = `FUZZ_${i}_` + Array.from({ length: 20 }, () => Math.floor(Math.random() * 36).toString(36)).join('')
  doc.setTitle(secret + ' ) ( \\ >> stream endstream endobj')
  const pl = te.encode(secret + ' stream-body endstream endobj ' + secret)
  const d = doc.context.obj({}) as PDFDict
  d.set(PDFName.of('Length'), PDFNumber.of(pl.length))
  doc.catalog.set(PDFName.of('CE_F'), doc.context.register(PDFRawStream.of(d, pl)))
  const bytes = await doc.save({ useObjectStreams: false })
  const out = Buffer.from(await (await protectPDF(fileOf(bytes), 'pw', { scheme })).arrayBuffer()).toString('latin1')
  if (out.includes(secret)) fuzzLeaks++
}
ok(fuzzLeaks === 0, `24 fuzzed documents, 0 leaks (found ${fuzzLeaks})`)

console.log(`\n${passed} passed, ${failed} failed`)
