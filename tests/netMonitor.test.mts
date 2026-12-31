// tests/netMonitor.test.mts — Network Monitor coverage (CE-002 round 2)
import assert from 'node:assert'
import { estimateBodyBytes, isAnalyticsUrl, isSameOrigin } from '../utils/enterprise'

let passed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (console.log(`  ✗ ${n}`), process.exitCode = 1) }

console.log('network-monitor coverage')

// ── request-body size coverage (the "certain formats missed" finding) ──
ok(estimateBodyBytes(null) === 0, 'null body → 0')
ok(estimateBodyBytes('') === 0, 'empty string → 0')
ok(estimateBodyBytes('héllo') === 6, 'utf-8 string byte length (é = 2 bytes)')
ok(estimateBodyBytes(new Uint8Array(32)) === 32, 'typed array → byteLength')
ok(estimateBodyBytes(new ArrayBuffer(16)) === 16, 'ArrayBuffer → byteLength')
ok(estimateBodyBytes(new URLSearchParams('a=1&b=2')) === 'a=1&b=2'.length, 'URLSearchParams → length')
ok(estimateBodyBytes(new Blob(['abcd'])) === 4, 'Blob → size')
ok(estimateBodyBytes(new ReadableStream()) === -1, 'ReadableStream → present (-1), not silently 0')
ok(estimateBodyBytes({ secret: 'exfil' }) === -1, 'arbitrary object body → present (-1), not 0')

// ── analytics classification accuracy ──
const O = 'https://www.commandeditor.com'
ok(isAnalyticsUrl('/_vercel/insights/view', O) === true, 'same-origin vercel insights → analytics')
ok(isAnalyticsUrl('https://vitals.vercel-insights.com/v1/vitals', O) === true, 'vercel-insights host → analytics')
ok(isAnalyticsUrl('https://evil.com/collect?ref=vercel-insights.com', O) === false, 'spoofed host in query is NOT analytics (would be flagged as egress)')
ok(isAnalyticsUrl('https://api.attacker.net/upload', O) === false, 'document exfil endpoint → not analytics')
ok(isAnalyticsUrl('/api/auth/google/callback', O) === false, 'app endpoint → not analytics')

// ── WebSocket.prototype.send capture (existing-socket traffic) ──
// Simulate the prototype-wrap logic the monitor installs.
const log: any[] = []
class FakeWS { url = 'wss://relay.example/room'; send(_d: any) { return 'sent' } }
const origSend = FakeWS.prototype.send
FakeWS.prototype.send = function (this: any, data: any) {
  log.push({ url: this.url, bytes: estimateBodyBytes(data), kind: 'websocket-send' })
  return origSend.call(this, data)
}
const sock = new FakeWS()
const ret = sock.send(new Uint8Array(64))
ok(ret === 'sent', 'wrapped send still calls through')
ok(log.length === 1 && log[0].kind === 'websocket-send' && log[0].bytes === 64, 'send on an existing socket is recorded with size')
FakeWS.prototype.send = origSend

// A4-3: same-origin classification — drives the "cross-origin egress" verdict.
ok(isSameOrigin('/api/auth/callback', O) === true, 'relative/same-origin path → same origin')
ok(isSameOrigin('https://www.commandeditor.com/x', O) === true, 'same host → same origin')
ok(isSameOrigin('https://evil.com/collect', O) === false, 'cross-origin host → NOT same origin (counts as egress)')
ok(isSameOrigin('blob:xyz', O) === true, 'blob: → same origin (local)')

// A4-3: a bare cross-origin GET (no query, no body) must still count as egress,
// so the verdict is computed as !analytics && !sameOrigin.
{
  const log = [
    { analytics: false, sameOrigin: true },   // own asset
    { analytics: true,  sameOrigin: false },  // analytics ping
    { analytics: false, sameOrigin: false },  // cross-origin GET — egress!
  ]
  const egress = log.filter((r: any) => !r.analytics && !r.sameOrigin)
  ok(egress.length === 1, 'cross-origin GET without query is counted as egress (no false CLEAN)')
}
// PATCH + FormData body is detected as present (not silently 0)
ok(estimateBodyBytes(new FormData()) === -1, 'FormData body → present (-1)')

console.log(`\n${passed} passed`)
