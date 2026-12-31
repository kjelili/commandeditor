/**
 * Enterprise & trust extensions — v10
 *
 * - Policy presets: one-tap enforcement profiles for regulated industries
 *   (legal / healthcare / government) — no server needed, policies live in
 *   the browser and gate which tools are available.
 * - TSP-ready signing package: exports everything a qualified trust service
 *   provider needs (document hash, ECDSA signature, certificate) in a
 *   standards-shaped JSON bundle, so a user can upgrade a CommandEditor
 *   signature to a qualified/eIDAS one.
 * - Proof-of-No-Upload audit: instruments fetch/XHR/WebSocket/beacon for a
 *   timed session and produces a verifiable report that zero document bytes
 *   left the device.
 */

// ─── POLICY PRESETS ────────────────────────────────────────────────────────
export interface PolicyPreset {
  id: string
  label: string
  emoji: string
  desc: string
  disabledTools: string[]
  enforce: string[]
}

export const POLICY_PRESETS: PolicyPreset[] = [
  {
    id: 'none', label: 'No policy', emoji: '🔓',
    desc: 'Full toolkit, no restrictions.',
    disabledTools: [], enforce: [],
  },
  {
    id: 'legal', label: 'Legal / Law firm', emoji: '⚖️',
    desc: 'Custody logging and Bates numbering encouraged; cloud connectors disabled to keep client data off third-party drives.',
    disabledTools: ['cloudconnect'],
    enforce: ['Log every export to the chain-of-custody', 'Bates-stamp production sets', 'Redact before sharing'],
  },
  {
    id: 'healthcare', label: 'Healthcare / HIPAA-style', emoji: '🏥',
    desc: 'PII scanner and auto-redact pushed forward; cloud connectors and share URLs disabled.',
    disabledTools: ['cloudconnect', 'recipe'],
    enforce: ['Run PII Scan before any export', 'Auto-redact identifiers', 'Encrypt with AES-256 before transfer'],
  },
  {
    id: 'government', label: 'Government / Air-gapped', emoji: '🏛',
    desc: 'Strictest mode: no cloud, no external links, no AI model downloads. Designed for fully offline, air-gapped stations.',
    disabledTools: ['cloudconnect', 'recipe', 'translate', 'aiassistant'],
    enforce: ['Work offline — the full toolkit functions air-gapped', 'Tamper-seal every output', 'Verify custody chain before release'],
  },
]

const POLICY_KEY = 'commandeditor-policy'

export function getActivePolicy(): PolicyPreset {
  try {
    const id = localStorage.getItem(POLICY_KEY)
    return POLICY_PRESETS.find((p) => p.id === id) || POLICY_PRESETS[0]
  } catch { return POLICY_PRESETS[0] }
}

export function setActivePolicy(id: string): void {
  localStorage.setItem(POLICY_KEY, id)
  // Broadcast so open tool grids can re-filter immediately
  window.dispatchEvent(new CustomEvent('commandeditor-policy-changed', { detail: id }))
}

// A6-004: the SINGLE authorization gate for tool access. Hiding disabled tools
// from the grid is cosmetic — a tool could still be opened via a ?tool= deep
// link, a voice command, a recipe, or a keyboard shortcut. Every path that
// activates a tool MUST consult this function, so an enforced policy cannot be
// bypassed by reaching a tool through a different entry point.
export function isToolAllowed(toolId: string | null | undefined, policy: PolicyPreset = getActivePolicy()): boolean {
  if (!toolId) return true
  return !policy.disabledTools.includes(toolId)
}

// ─── TSP-READY SIGNING PACKAGE ─────────────────────────────────────────────
// CommandEditor signatures are ECDSA P-256 over SHA-256 — cryptographically
// sound, but not "qualified" under eIDAS because the key isn't held by a
// Qualified Trust Service Provider. This export produces the exact package a
// TSP needs to countersign: the document digest, the existing signature, the
// public key, and RFC-3161-ready metadata — plus links to validate.
export interface SigningPackage {
  standard: 'CE-SIGN-1'
  document: { name: string; sha256: string; bytes: number }
  signature: { algorithm: string; value: string; publicKeyJwk: any; signer: string; timestamp: string } | null
  tspInstructions: string[]
  validators: Array<{ name: string; url: string }>
}

export async function buildSigningPackage(
  file: File,
  existingCertJson?: string
): Promise<SigningPackage> {
  const buf = await file.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buf)
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')

  let signature: SigningPackage['signature'] = null
  if (existingCertJson) {
    try {
      const cert = JSON.parse(existingCertJson)
      signature = {
        algorithm: cert.algorithm || 'ECDSA-P256-SHA256',
        value: cert.signature || cert.sig || '',
        publicKeyJwk: cert.publicKey || cert.publicKeyJwk || null,
        signer: cert.signer || cert.name || 'Unknown',
        timestamp: cert.timestamp || new Date().toISOString(),
      }
    } catch { /* no valid cert pasted — package is unsigned */ }
  }

  return {
    standard: 'CE-SIGN-1',
    document: { name: file.name, sha256, bytes: buf.byteLength },
    signature,
    tspInstructions: [
      '1. Send document.sha256 (not the document) to your Qualified Trust Service Provider.',
      '2. Request a qualified signature/seal over that digest (eIDAS Art. 32/42).',
      '3. The TSP returns a qualified certificate + signature value.',
      '4. Attach both to this package to produce a qualified electronic signature.',
      '5. For timestamping, submit the digest to any RFC-3161 TSA.',
    ],
    validators: [
      { name: 'EU DSS validation (eIDAS)', url: 'https://ec.europa.eu/digital-building-blocks/DSS/webapp-demo/validation' },
      { name: 'EU Trusted List Browser', url: 'https://eidas.ec.europa.eu/efda/trust-services/browse/eidas/tls' },
    ],
  }
}

// ─── PROOF-OF-NO-UPLOAD NETWORK AUDIT ──────────────────────────────────────
// Wraps every network egress primitive for a timed window and counts bytes.
// If the user runs tools during the window and the counter stays at zero,
// that is a live, verifiable demonstration that documents never leave.
export interface AuditReport {
  startedAt: string
  durationMs: number
  requests: Array<{ url: string; bytes: number; queryBytes?: number; kind: string; analytics?: boolean; sameOrigin?: boolean }>
  totalBytesOut: number           // sum of KNOWN outbound bytes (body + query)
  unknownSizeRequests: number     // A6-003: requests carrying a body of unknown size (never counted as 0)
  analyticsPings: number
  egressRequests: number           // count of requests that count as document egress
  verdict: 'CLEAN' | 'ACTIVITY'
}

let auditActive = false
let auditLog: Array<{ url: string; bytes: number; queryBytes?: number; kind: string; analytics?: boolean; sameOrigin?: boolean }> = []

// Known anonymous, cookieless analytics endpoints (Vercel Web/Speed Insights).
// These carry event names/counts only — never document content — so they are
// labelled and excluded from the file-privacy verdict rather than hidden.
export function isAnalyticsUrl(url: string, pageOrigin?: string): boolean {
  // Classify by the request's actual destination, not a loose substring, so a
  // document exfiltration to evil.com/?ref=vercel-insights.com is NOT hidden as
  // "analytics". Only genuine Vercel analytics endpoints count.
  const raw = String(url || '')
  let host = '', path = raw
  try {
    const base = pageOrigin || (typeof location !== 'undefined' ? location.href : 'https://x')
    const u = new URL(raw, base)
    host = u.hostname.toLowerCase()
    path = u.pathname
  } catch { /* relative / malformed — fall back to path checks below */ }
  const vercelHost = host === 'vercel-insights.com' || host.endsWith('.vercel-insights.com') || host === 'vitals.vercel-insights.com'
  const vercelPath = /^\/_vercel\/(insights|speed-insights)\b/.test(path)
  // A5-003: an analytics-like PATH only counts as analytics on our own origin;
  // the same path on an unrelated host must NOT be excused as analytics.
  return vercelHost || (vercelPath && isSameOrigin(raw, pageOrigin))
}

// True when the request targets the page's own origin (the app loading its own
// assets) — such traffic is not document egress and is excluded from the verdict.
export function isSameOrigin(url: string, pageOrigin?: string): boolean {
  try {
    const base = pageOrigin || (typeof location !== 'undefined' ? location.origin : 'https://x')
    const u = new URL(String(url || ''), base)
    if (u.protocol === 'blob:' || u.protocol === 'data:') return true
    const originHost = (pageOrigin || (typeof location !== 'undefined' ? location.origin : '')).replace(/^https?:\/\//, '')
    return u.host === originHost
  } catch { return true } // relative URL → same-origin
}
let restoreFns: Array<() => void> = []

export function estimateBodyBytes(body: any): number {
  if (body === null || body === undefined || body === '') return 0
  if (typeof body === 'string') {
    try { return new TextEncoder().encode(body).length } catch { return body.length }
  }
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return (body as ArrayBufferView).byteLength
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString().length
  if (typeof FormData !== 'undefined' && body instanceof FormData) return -1 // present, size unknown
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return -1 // streamed upload — present, size unknown
  // Any other non-empty body (e.g. a plain object serialized elsewhere) is
  // present with unknown size — report -1 so it is never silently treated as 0.
  return -1
}

// A6-003: measure the data a URL carries in its QUERY STRING. Document
// exfiltration can ride in query parameters of an otherwise same-origin or
// analytics request (e.g. /api/log?doc=<base64>), which would otherwise be
// excused. We count the decoded length of all parameter VALUES (not keys), so
// trivial params like ?v=3 stay small while a smuggled document reads large.
export function queryBytes(url: string): number {
  try {
    const base = typeof location !== 'undefined' ? location.href : 'https://x'
    const u = new URL(String(url || ''), base)
    let n = 0
    u.searchParams.forEach((v) => { n += (() => { try { return new TextEncoder().encode(v).length } catch { return v.length } })() })
    return n
  } catch { return 0 }
}

// How much data a logged request carries (body + query). -1 (body present,
// unknown size) is treated as "carries data".
const QUERY_DATA_THRESHOLD = 256 // bytes of query-value data that look like a payload, not params
function carriesData(r: { bytes: number; queryBytes?: number }): boolean {
  return r.bytes !== 0 || (r.queryBytes || 0) >= QUERY_DATA_THRESHOLD
}

export function startNetworkAudit(): void {
  if (auditActive) return
  auditActive = true
  auditLog = []
  restoreFns = []

  const w = window as any

  const origFetch = w.fetch.bind(w)
  w.fetch = (input: any, init: any = {}) => {
    // A5-003: input can be a string, a URL object, or a Request object; extract
    // the URL and body from whichever form is used.
    const isReq = input && typeof input === 'object' && !(input instanceof URL) && 'url' in input
    const url = input instanceof URL ? input.href
      : typeof input === 'string' ? input
      : (input?.url || input?.href || '')
    let bytes = estimateBodyBytes(init?.body)
    if (bytes === 0 && isReq && (input as any).body != null) bytes = -1 // body on the Request object
    const method = (init?.method || (isReq ? (input as any).method : '') || 'GET').toUpperCase()
    // A4-3/A5-003: record EVERY request (any method, URL/Request form, body or
    // not); the verdict distinguishes same-origin asset loads and analytics from
    // cross-origin or data-bearing egress.
    auditLog.push({ url, bytes, queryBytes: queryBytes(url), kind: `fetch:${method}`, analytics: isAnalyticsUrl(url), sameOrigin: isSameOrigin(url) })
    return origFetch(input, init)
  }
  restoreFns.push(() => { w.fetch = origFetch })

  const OrigXHR = w.XMLHttpRequest
  w.XMLHttpRequest = class extends OrigXHR {
    open(method: string, url: any, ...rest: any[]) { (this as any).__ceAudit = { method, url: url instanceof URL ? url.href : String(url) }; return super.open(method, url, ...rest as [any, any, any]) }
    send(body?: any) {
      const meta = (this as any).__ceAudit
      const bytes = estimateBodyBytes(body)
      if (meta) {
        auditLog.push({ url: meta.url, bytes, queryBytes: queryBytes(meta.url), kind: `xhr:${meta.method || 'GET'}`, analytics: isAnalyticsUrl(meta.url), sameOrigin: isSameOrigin(meta.url) })
      }
      return super.send(body)
    }
  }
  restoreFns.push(() => { w.XMLHttpRequest = OrigXHR })

  const origBeacon = navigator.sendBeacon?.bind(navigator)
  if (origBeacon) {
    navigator.sendBeacon = (url: string, data?: any) => {
      auditLog.push({ url, bytes: estimateBodyBytes(data), queryBytes: queryBytes(url), kind: 'beacon', analytics: isAnalyticsUrl(url), sameOrigin: isSameOrigin(url) })
      return origBeacon(url, data)
    }
    restoreFns.push(() => { navigator.sendBeacon = origBeacon })
  }

  const OrigWS = w.WebSocket
  w.WebSocket = class extends OrigWS {
    constructor(url: string, protocols?: any) {
      super(url, protocols)
      auditLog.push({ url, bytes: 0, kind: 'websocket', analytics: isAnalyticsUrl(url), sameOrigin: isSameOrigin(url) })
    }
  }
  restoreFns.push(() => { w.WebSocket = OrigWS })

  // CE-002: patch WebSocket.prototype.send so OUTGOING MESSAGES on any socket —
  // including ones opened before the audit started — are recorded, not just new
  // connections.
  if (OrigWS && OrigWS.prototype && typeof OrigWS.prototype.send === 'function') {
    const origSend = OrigWS.prototype.send
    OrigWS.prototype.send = function (this: WebSocket, data: any) {
      try {
        auditLog.push({ url: this.url || 'websocket', bytes: estimateBodyBytes(data), kind: 'websocket-send', analytics: isAnalyticsUrl(this.url || ''), sameOrigin: isSameOrigin(this.url || '') })
      } catch { /* never break the send */ }
      return origSend.call(this, data)
    }
    restoreFns.push(() => { OrigWS.prototype.send = origSend })
  }

  // CE-002: WebRTC is a peer-to-peer egress channel — record any peer
  // connection opened during the window.
  const OrigRTC = w.RTCPeerConnection
  if (OrigRTC) {
    w.RTCPeerConnection = class extends OrigRTC {
      constructor(...args: any[]) {
        super(...args)
        auditLog.push({ url: 'webrtc:peer-connection', bytes: 0, kind: 'webrtc', analytics: false })
      }
    }
    restoreFns.push(() => { w.RTCPeerConnection = OrigRTC })
  }

  // CE-002: server-sent events (EventSource) open a long-lived connection.
  const OrigES = w.EventSource
  if (OrigES) {
    w.EventSource = class extends OrigES {
      constructor(url: string, cfg?: any) {
        super(url, cfg)
        auditLog.push({ url, bytes: 0, kind: 'eventsource', analytics: isAnalyticsUrl(url), sameOrigin: isSameOrigin(url) })
      }
    }
    restoreFns.push(() => { w.EventSource = OrigES })
  }
}

export function stopNetworkAudit(startedAt: string): AuditReport {
  restoreFns.forEach((fn) => { try { fn() } catch {} })
  restoreFns = []
  auditActive = false
  // Document egress = any request that is NOT excused. A request is excused only
  // when it carries no payload AND is either a same-origin asset load or a genuine
  // anonymous analytics ping. A6-003 closes three gaps:
  //   • data smuggled in the query string (even same-origin) now counts (carriesData)
  //   • an "analytics" endpoint that receives a body/payload is NOT excused
  //   • a body of unknown size (-1) is reported honestly, never as 0 bytes
  const isExcused = (r: typeof auditLog[number]) => {
    if (carriesData(r)) return false                 // anything carrying a payload is scrutinised
    return !!r.analytics || !!r.sameOrigin           // payload-free asset load / analytics ping
  }
  const docEgress = auditLog.filter((r) => !isExcused(r))
  // Only genuine payload-free analytics pings are counted as such.
  const analyticsPings = auditLog.filter((r) => r.analytics && !carriesData(r)).length
  const totalBytesOut = docEgress.reduce(
    (a, r) => a + Math.max(0, r.bytes) + Math.max(0, r.queryBytes || 0), 0)
  const unknownSizeRequests = docEgress.filter((r) => r.bytes === -1).length
  return {
    startedAt,
    durationMs: Date.now() - new Date(startedAt).getTime(),
    requests: [...auditLog],
    totalBytesOut,
    unknownSizeRequests,
    analyticsPings,
    egressRequests: docEgress.length,
    // CLEAN = no DOCUMENT data left the device. Payload-free same-origin asset
    // loads and anonymous analytics pings are listed for transparency but do not
    // fail the verdict.
    verdict: docEgress.length === 0 ? 'CLEAN' : 'ACTIVITY',
  }
}
