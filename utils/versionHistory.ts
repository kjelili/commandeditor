// ─── VERSION TIME-TRAVEL ───────────────────────────────────────────────────
// Every completed operation automatically snapshots its output into
// IndexedDB, keyed by the source document's fingerprint. The user can browse
// the session's versions, restore any of them as the current output, or diff
// a snapshot's text against the current result. All local — no server, no
// account, clears with the browser's site data.

export interface VersionSnapshot {
  id: string
  docKey: string      // fingerprint of the ORIGINAL uploaded file
  ts: number
  label: string       // tool id that produced it (or 'restore')
  sizeKB: number
  bytes: ArrayBuffer
}

const DB_NAME = 'ce_version_history'
const STORE = 'snapshots'
const MAX_PER_DOC = 20

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
    req.onupgradeneeded = e => {
      const db = (e.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('docKey', 'docKey', { unique: false })
      }
    }
  })
}

export async function docFingerprint(file: File): Promise<string> {
  // CE-007: fingerprint the actual file CONTENTS (SHA-256), not name + size.
  // Two different documents that merely share a filename and byte length used
  // to collide onto the same version history; hashing the bytes fixes that.
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}

export async function saveSnapshot(docKey: string, bytes: ArrayBuffer, label: string): Promise<void> {
  try {
    const db = await openDb()
    const snap: VersionSnapshot = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      docKey, ts: Date.now(), label,
      sizeKB: Math.round(bytes.byteLength / 1024),
      bytes,
    }
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).add(snap)
    await new Promise<void>(r => { tx.oncomplete = () => r(); tx.onerror = () => r() })

    // Trim to the newest MAX_PER_DOC for this document
    const all = await listSnapshots(docKey)
    if (all.length > MAX_PER_DOC) {
      const excess = all.slice(0, all.length - MAX_PER_DOC)
      const tx2 = db.transaction(STORE, 'readwrite')
      for (const s of excess) tx2.objectStore(STORE).delete(s.id)
      await new Promise<void>(r => { tx2.oncomplete = () => r(); tx2.onerror = () => r() })
    }
    db.close()
  } catch { /* snapshotting must never break the main flow */ }
}

export async function listSnapshots(docKey: string): Promise<VersionSnapshot[]> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const req = tx.objectStore(STORE).index('docKey').getAll(docKey)
    req.onsuccess = () => { resolve((req.result as VersionSnapshot[]).sort((a, b) => a.ts - b.ts)); db.close() }
    req.onerror = () => reject(req.error)
  })
}

export async function deleteSnapshot(id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).delete(id)
  await new Promise<void>(r => { tx.oncomplete = () => r(); tx.onerror = () => r() })
  db.close()
}

export async function clearSnapshots(docKey: string): Promise<void> {
  const all = await listSnapshots(docKey)
  for (const s of all) await deleteSnapshot(s.id)
}

// ── Text diff between two PDF byte arrays ──────────────────────────────────

export interface DiffLine { kind: 'same' | 'added' | 'removed'; text: string }

export async function diffSnapshotsText(a: ArrayBuffer, b: ArrayBuffer): Promise<DiffLine[]> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

  const extract = async (buf: ArrayBuffer): Promise<string[]> => {
    const doc = await pdfjs.getDocument({ standardFontDataUrl: '/pdf-standard-fonts/', data: buf }).promise
    const lines: string[] = []
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const tc = await page.getTextContent()
      lines.push(...tc.items.map((it: any) => it.str).filter((s: string) => s.trim()))
      page.cleanup()
    }
    await doc.destroy()
    return lines
  }

  const [laFull, lbFull] = await Promise.all([extract(a.slice(0)), extract(b.slice(0))])

  // LCS is O(n·m) in memory — cap line counts so huge documents degrade to a
  // prefix diff instead of exhausting the browser tab.
  const MAX_LINES = 1500
  const la = laFull.slice(0, MAX_LINES)
  const lb = lbFull.slice(0, MAX_LINES)

  // Simple LCS diff
  const n = la.length, m = lb.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = la[i] === lb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])

  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (la[i] === lb[j]) { out.push({ kind: 'same', text: la[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ kind: 'removed', text: la[i] }); i++ }
    else { out.push({ kind: 'added', text: lb[j] }); j++ }
  }
  while (i < n) out.push({ kind: 'removed', text: la[i++] })
  while (j < m) out.push({ kind: 'added', text: lb[j++] })
  if (laFull.length > MAX_LINES || lbFull.length > MAX_LINES)
    out.push({ kind: 'added', text: `… diff truncated to the first ${MAX_LINES} text lines (document too large) …` })
  return out
}

// ─── CE-006: one-shot wipe of ALL on-device document data ───────────────────
// Clears version-history snapshots, the on-device AI index, recent-file names,
// per-document annotations and the custody chain from this browser. Does not
// touch UI preferences (theme, tour) or cloud OAuth tokens.
export interface ClearResult { ok: boolean; failures: string[] }

export async function clearAllDocumentData(): Promise<ClearResult> {
  const failures: string[] = []

  // CE-006: delete each IndexedDB store and VERIFY it actually went away. A
  // blocked delete (an open connection elsewhere) or an error must count as a
  // failure — never report success for a deletion that did not happen.
  const deleteDb = (name: string) =>
    new Promise<void>((resolve) => {
      let settled = false
      const done = (ok: boolean, why?: string) => {
        if (settled) return
        settled = true
        if (!ok) failures.push(why || name)
        resolve()
      }
      try {
        const req = indexedDB.deleteDatabase(name)
        req.onsuccess = () => done(true)
        req.onerror = () => done(false, `${name} (error)`)
        // A blocked delete has NOT completed — an open connection is holding it.
        req.onblocked = () => done(false, `${name} (blocked — close other tabs)`)
        // Safety timeout: if nothing fires, treat as failure rather than success.
        setTimeout(() => done(false, `${name} (timed out)`), 5000)
      } catch (e: any) {
        done(false, `${name} (${e?.message || 'exception'})`)
      }
    })

  await Promise.all([deleteDb(DB_NAME), deleteDb('CommandEditor_AI')])

  // localStorage keys derived from the user's documents — including fingerprint
  // and notarization (OpenTimestamps) records, which were previously missed.
  try {
    const exact = new Set([
      'commandeditor-recent',
      'commandeditor-custody-chain',
      'commandeditor-fingerprints', // document fingerprint registry
      'ce-ots-proofs',              // notarization / OpenTimestamps proofs
      'commandeditor-timelock',     // time-locked document bundles
    ])
    const drop: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k) continue
      if (exact.has(k) || k.startsWith('commandeditor-annot-')) drop.push(k)
    }
    for (const k of drop) {
      try {
        localStorage.removeItem(k)
        if (localStorage.getItem(k) !== null) failures.push(k) // verify removal
      } catch {
        failures.push(k)
      }
    }
  } catch (e: any) {
    failures.push(`localStorage (${e?.message || 'unavailable'})`)
  }

  return { ok: failures.length === 0, failures }
}
