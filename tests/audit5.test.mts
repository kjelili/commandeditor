// tests/audit5.test.mts — CE-A5-001: PDF-encryption plaintext-leak hardening
// (string-aware stream detection) + fail-closed self-verification.
import { PDFDocument } from 'pdf-lib'
import { protectPDF } from '../utils/pdfCrypto'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`)) }
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs' as any)
;(pdfjs as any).GlobalWorkerOptions.workerSrc =
  new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).pathname

console.log('audit-5: PDF encryption leak hardening')

// Metadata crafted to fool keyword-matching stream detection.
const CASES = [
  'ordinary title',
  'a title with >> stream embedded',
  'tricky: a) b( c >> stream endstream xref',
  'hex-ish <deadbeef> and (parens) >>stream',
]

for (let i = 0; i < CASES.length; i++) {
  const t = CASES[i]
  const doc = await PDFDocument.create()
  doc.setTitle(t); doc.setAuthor(`AUTHMARK_${i}`); doc.setSubject(`SUBJMARK_${i}`)
  const pg = doc.addPage([300, 300])
  pg.drawText(`CONTENTMARK_${i}`, { x: 20, y: 250, size: 12, font: await doc.embedFont('Helvetica') })
  const base = await doc.save({ useObjectStreams: false })

  for (const scheme of ['aes256', 'rc4'] as const) {
    const blob = await protectPDF(new File([base as unknown as BlobPart], 'x.pdf'), 'pw-5', { scheme })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const txt = new TextDecoder('latin1').decode(bytes)
    const leak = txt.includes(t) || txt.includes(`AUTHMARK_${i}`) || txt.includes(`SUBJMARK_${i}`) || txt.includes(`CONTENTMARK_${i}`)
    ok(!leak, `${scheme} #${i}: no plaintext leak for "${t.slice(0, 28)}…"`)
    const d = await (pdfjs as any).getDocument({ data: bytes.slice(), password: 'pw-5' }).promise
    const tc = await (await d.getPage(1)).getTextContent()
    ok(tc.items.map((x: any) => x.str).join('').includes(`CONTENTMARK_${i}`), `${scheme} #${i}: decrypts + recovers content`)
    await d.destroy()
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
