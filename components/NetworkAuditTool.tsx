'use client'

import { useRef, useState } from 'react'
import { startNetworkAudit, stopNetworkAudit, AuditReport } from '@/utils/enterprise'

/**
 * Proof of No Upload — v10 trust signal.
 *
 * Every competitor *says* "private". This makes it verifiable: start an
 * audit, run any tools on real documents, then stop. The auditor wraps
 * fetch/XHR/WebSocket/sendBeacon and counts every byte that tried to leave
 * the device during the window. A CLEAN verdict means no cross-origin,
 * data-bearing requests were observed on the monitored channels — strong
 * evidence, not an absolute guarantee.
 */
export default function NetworkAuditTool() {
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<AuditReport | null>(null)
  const startRef = useRef<string>('')

  const start = () => {
    startRef.current = new Date().toISOString()
    startNetworkAudit()
    setReport(null); setRunning(true)
  }
  const stop = () => {
    setReport(stopNetworkAudit(startRef.current))
    setRunning(false)
  }

  const downloadReport = async () => {
    if (!report) return
    // A6-006: this is a self-generated, client-side report. We attach a SHA-256
    // integrity digest of the exact report payload so anyone can verify the file
    // has not been altered since download — but we do NOT call it "signed": a
    // browser-side signature would use a key the page itself holds and proves
    // nothing to a third party. The label and the embedded note say so plainly.
    const payload = JSON.stringify(report, null, 2)
    let integritySha256 = 'unavailable'
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
      integritySha256 = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
    } catch { /* digest unavailable — leave marked unavailable rather than imply integrity */ }
    const envelope = {
      report,
      integritySha256,
      integrityNote: 'SHA-256 digest of this file\'s `report` field, computed on your device. This is an integrity checksum you can re-verify locally — not a cryptographic signature and not third-party attestation.',
      generatedAt: new Date().toISOString(),
    }
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `commandeditor-no-upload-audit-${Date.now()}.json`
    a.click()
  }

  return (
    <div className="card space-y-4 animate-scale-in">
      <div className="flex items-center gap-3"><span className="text-xl">🕵️</span>
        <div><p className="font-semibold text-sm">Network Activity Monitor</p>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Watch the page&apos;s outgoing network activity for yourself — a strong indicator, not absolute proof</p></div>
      </div>

      <ol className="text-xs space-y-1 pl-4 list-decimal" style={{ color: 'var(--ink-muted)' }}>
        <li>Start the audit below.</li>
        <li>Run any tools on real documents — merge, redact, sign, AI assistant…</li>
        <li>Stop the audit. Observed outgoing requests are counted and listed.</li>
      </ol>
      <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
        Monitors fetch, XHR, sendBeacon, WebSocket, WebRTC and EventSource on this page
        (including data placed in URL parameters). It cannot observe traffic originating
        inside Web Workers or a browser extension, so a CLEAN result is strong evidence —
        not an absolute guarantee. For formal assurance, capture traffic with your browser&apos;s
        DevTools Network panel.
      </p>

      {running ? (
        <button onClick={stop} className="btn-primary w-full" style={{ background: '#dc2626' }}>
          ⏹ Stop audit &amp; show verdict
        </button>
      ) : (
        <button onClick={start} className="btn-primary w-full" style={{ background: '#059669' }}>
          ▶ Start network audit
        </button>
      )}
      {running && (
        <p className="text-xs text-center animate-pulse" style={{ color: 'var(--ink-muted)' }}>
          Auditing… go use the toolkit, then come back and stop.
        </p>
      )}

      {report && (
        <div className="space-y-3">
          <div className="px-4 py-3 rounded-xl text-center"
               style={{ background: report.verdict === 'CLEAN' ? 'var(--green-light)' : 'var(--red-light, #fee2e2)' }}>
            <p className="font-bold text-sm">
              {report.verdict === 'CLEAN' ? '✓ No data-bearing egress requests observed (evidence, not a guarantee)' : `⚠ ${report.egressRequests} data-bearing request${report.egressRequests !== 1 ? 's' : ''} observed — review the list below`}
            </p>
            <p className="text-xs mt-1" style={{ color: 'var(--ink-muted)' }}>
              {(report.durationMs / 1000).toFixed(0)}s window · {report.totalBytesOut.toLocaleString()} document bytes out
            </p>
            {report.analyticsPings > 0 && (
              <p className="text-xs mt-1" style={{ color: 'var(--ink-muted)' }}>
                + {report.analyticsPings} anonymous analytics ping{report.analyticsPings !== 1 ? 's' : ''} (event counts only — no file content)
              </p>
            )}
          </div>
          {report.requests.length > 0 && (
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {report.requests.map((r, i) => (
                <div key={i} className="text-xs px-3 py-1.5 rounded-lg font-mono break-all"
                     style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--ink-muted)' }}>[{r.kind}{r.analytics ? ' · analytics' : ''}]</span> {r.url} — {r.bytes} B
                </div>
              ))}
            </div>
          )}
          <button onClick={downloadReport} className="btn-ghost text-xs w-full">⬇ Download audit report (JSON + SHA-256 integrity digest)</button>
        </div>
      )}
    </div>
  )
}
