// tests/pdfCryptoAES.test.mts — native AES-256 (PDF 2.0, V5/R6) encryption.
import { PDFDocument } from 'pdf-lib'
import { protectPDF } from '../utils/pdfCrypto'
import { aesEcbBlock } from '../utils/pdfCryptoAES'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`)) }
const hex = (u: Uint8Array) => Array.from(u, b => b.toString(16).padStart(2, '0')).join('')
const fromHex = (s: string) => new Uint8Array(s.match(/../g)!.map(h => parseInt(h, 16)))

console.log('pdfCryptoAES tests')

// FIPS-197 AES-256 known-answer (guards the core cipher)
ok(hex(aesEcbBlock(fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'),
  fromHex('00112233445566778899aabbccddeeff'))) === '8ea2b7ca516745bfeafc49904b496089', 'AES-256 FIPS-197 vector')

async function makePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle('Confidential'); const page = doc.addPage([400, 400])
  page.drawText('CLASSIFIED PAYLOAD', { x: 40, y: 300, size: 18, font: await doc.embedFont('Helvetica') })
  return await doc.save()
}
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs' as any)
;(pdfjs as any).GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).pathname
const openWith = async (bytes: Uint8Array, password: string) => {
  const d = await (pdfjs as any).getDocument({ data: bytes.slice(), password }).promise
  const pg = await d.getPage(1); const tc = await pg.getTextContent()
  const text = tc.items.map((i: any) => i.str).join(''); await d.destroy(); return { pages: d.numPages, text }
}

const base = await makePdf()
const file = () => new File([base as unknown as BlobPart], 'c.pdf', { type: 'application/pdf' })

// Default scheme must be AES-256 (V5/R6/AESV3) — NOT legacy RC4.
const aesBytes = new Uint8Array(await (await protectPDF(file(), 'pw-strong')).arrayBuffer())
const aesText = new TextDecoder('latin1').decode(aesBytes)
ok(/\/V 5\b/.test(aesText) && /\/R 6\b/.test(aesText), 'default scheme is V5/R6')
ok(aesText.includes('/CFM /AESV3'), 'default uses AESV3 (AES-256)')
ok(!aesText.includes('/V 2') && !aesText.includes('AESV3') === false, 'not legacy RC4 by default')
ok(!aesText.includes('CLASSIFIED PAYLOAD'), 'content encrypted')

// pdf.js interop: correct password opens, wrong rejected.
let rej = false
try { await openWith(aesBytes, 'nope') } catch { rej = true }
ok(rej, 'AES-256: wrong password rejected')
const okOpen = await openWith(aesBytes, 'pw-strong')
ok(okOpen.pages === 1 && okOpen.text.includes('CLASSIFIED PAYLOAD'), 'AES-256: opens + decrypts with pdf.js')

// Legacy RC4 still available on request and still interoperable.
const rc4Bytes = new Uint8Array(await (await protectPDF(file(), 'pw-strong', { scheme: 'rc4' })).arrayBuffer())
const rc4Text = new TextDecoder('latin1').decode(rc4Bytes)
ok(/\/V 2\b/.test(rc4Text) && /\/R 3\b/.test(rc4Text), 'scheme:rc4 still produces V2/R3')
const rc4Open = await openWith(rc4Bytes, 'pw-strong')
ok(rc4Open.text.includes('CLASSIFIED PAYLOAD'), 'RC4 legacy: still opens with pdf.js')

// CE-004 regression: every stream /Length must equal the actual encrypted bytes
// between `stream` and `endstream` (strict parsers like pypdf/MuPDF rely on it).
{
  const lenMatches = [...aesText.matchAll(/\/Length (\d+)[\s\S]*?stream\r?\n/g)]
  // Parse each stream object and compare declared vs actual length.
  let allConsistent = true
  const re = /\/Length (\d+)\s*>>\s*stream\r?\n/g
  let m: RegExpExecArray | null
  while ((m = re.exec(aesText)) !== null) {
    const declared = parseInt(m[1], 10)
    const dataStart = m.index + m[0].length
    const endIdx = aesText.indexOf('endstream', dataStart)
    let actual = endIdx - dataStart
    // trim the single EOL before endstream
    if (aesText[dataStart + actual - 1] === '\n') actual--
    if (aesText[dataStart + actual - 1] === '\r') actual--
    if (actual !== declared) { allConsistent = false; break }
  }
  ok(allConsistent, 'AES-256: every stream /Length matches its encrypted byte count')
}

// A4-1 regression: metadata strings containing the word "stream" must still be
// encrypted (the scanner must not mistake them for the stream keyword).
{
  const d2 = await PDFDocument.create()
  d2.setTitle('live stream recording >> secret note')
  d2.addPage([300, 300])
  const b2 = await d2.save({ useObjectStreams: false })
  const enc2 = new Uint8Array(await (await protectPDF(new File([b2 as unknown as BlobPart], 's.pdf'), 'pw')).arrayBuffer())
  const txt2 = new TextDecoder('latin1').decode(enc2)
  ok(!txt2.includes('live stream recording'), 'A4-1: "stream" in metadata is NOT left in plaintext')
  const d3 = await (pdfjs as any).getDocument({ data: enc2.slice(), password: 'pw' }).promise
  ok(d3.numPages === 1, 'A4-1: still opens in pdf.js after the fix')
  await d3.destroy()
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
