# CommandEditor — OWASP ASVS 5.0 Control Mapping

**Standard:** OWASP Application Security Verification Standard v5.0.0 (May 2025)
**Target level:** L2 (standard assurance for an application handling user documents)
**Scope of this document:** a self-assessment control map to orient an independent
penetration test and a formal ASVS assessment. It is **not** a certification and
**not** a substitute for independent verification. Status values are the project's
own claims with code evidence; an assessor should confirm each one.

Requirement IDs use the ASVS format `v5.0.0-<chapter>.<section>.<requirement>`.

---

## 1. Architecture context (read first)

CommandEditor is a **client-side-only** web application:

- A statically-rendered Next.js app served by Vercel's edge. **No application
  backend, no API tier, no server-side database, no server-side user accounts or
  sessions.** All document processing runs in the browser (WASM/JS); files never
  leave the device.
- The only first-party server-side surface is **HTTP response headers** (edge
  middleware + `vercel.json`) and static asset delivery.
- The only outbound authenticated integrations are **optional** OAuth connections
  to third-party cloud storage (Google Drive, Dropbox, OneDrive), used purely to
  read/write the user's own files at the user's request.

This architecture removes or reshapes large parts of ASVS that assume a server
trust boundary. Where a chapter is **Not applicable (N/A)**, the reason is stated;
an assessor should confirm the premise rather than the control.

> **Important honesty note on client-side controls.** Any control enforced only in
> the browser (for example the enterprise policy tool-gate, §V8) is a **usability
> and defense-in-depth** measure, not a server-enforced security boundary. A
> determined local user can alter client code. These are documented as such and
> must not be assessed as if they were server-side access controls.

---

## 2. Status legend

| Status | Meaning |
|--------|---------|
| **Met** | Control implemented; evidence cited; project believes it satisfies L2. |
| **Partial** | Implemented but with a known limitation or pending live verification. |
| **Gap** | Known shortfall; remediation planned/queued. |
| **N/A** | Not applicable to this architecture (reason given). |

---

## 3. Chapter-by-chapter mapping

### V1 — Encoding and Sanitization
**Relevance: High.** The app renders untrusted content: converted-document HTML,
AI-assistant output, and file metadata.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Output encoding / injection prevention (v5.0.0-1.2) | **Partial** | Untrusted HTML (conversion output, AI output) is sanitized before rendering; `dangerouslySetInnerHTML` sites must each be confirmed to route through the sanitizer. Assessor action: enumerate every `dangerouslySetInnerHTML` and confirm sanitization. |
| Safe deserialization (v5.0.0-1.5) | **Met** | No untrusted server-side deserialization; client parses PDF/office formats in sandboxed WASM/JS. |

### V2 — Validation and Business Logic
**Relevance: Medium** (business logic is client-side).

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Input validation of file/user input | **Partial** | PDF/structure parsing uses hardened libraries (pdf-lib object model); the PDF **encryptor** was re-architected to operate on the parsed object graph so malformed/crafted input cannot shift parse boundaries (`utils/pdfCrypto.ts`). Document-fuzz + strict-reader validation in `tests/audit6*.mts`. |
| Business-logic limits | **N/A (server)** | No server-side business transactions. |

### V3 — Web Frontend Security
**Relevance: High.** This is the app's primary attack surface.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Content-Security-Policy (script) | **Partial** | Nonce-based CSP via `middleware.ts`; `script-src` drops `'unsafe-inline'` (nonce + `strict-dynamic`). **Pending live verification on a preview deployment** (hydration + runtime script loading). |
| Clickjacking / framing | **Met** | `X-Frame-Options: DENY` and `frame-ancestors 'none'` (`vercel.json`, middleware CSP). |
| Other headers (nosniff, Referrer-Policy, Permissions-Policy, HSTS) | **Met** | `vercel.json` headers block. |
| CORS | **N/A (no first-party API)** | No first-party cross-origin API to misconfigure. |

### V4 — API and Web Service
**Relevance: N/A.** No first-party API or web service. (Outbound calls to Google/
Dropbox/Microsoft/Hugging Face CDNs are third-party services governed by their own
controls; egress is monitorable in-app via the Network Activity Monitor.)

### V5 — File Handling
**Relevance: High.** The product is a file toolkit.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Files processed in isolation | **Met** | All processing is client-side in the browser; no server file storage, no path handling on a server. |
| Malicious-file resilience | **Partial** | Parsing relies on library robustness; recommend the pentest include malformed/malicious PDF/office fuzzing against the live build. |
| Output integrity (encryption/redaction) | **Met** | PDF password-protection verified no-leak + round-trip under three independent readers (pypdf strict, PyMuPDF, pikepdf/qpdf); redaction flatten is mandatory (prior audits). |

### V6 — Authentication
**Relevance: Low / third-party only.** No first-party accounts or passwords.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| First-party authentication | **N/A** | No user accounts, no password store. |
| Delegated auth to cloud providers | **Partial** | Migrated from OAuth implicit to **PKCE authorization-code** (`lib/oauthPkce.ts`, RFC 7636; S256 verified against the RFC test vector). **Token exchange pending live verification** with real provider credentials before production. |

### V7 — Session Management
**Relevance: Low.** No server sessions.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Session tokens | **N/A** | No server session. |
| OAuth access-token handling | **Partial** | Access tokens held in `sessionStorage` (cleared on tab close), not `localStorage`; OAuth `state` is CSPRNG-generated, stored once, and validated constant-time (`lib/oauthState.ts`). Token lifetime bounded by provider expiry. |

### V8 — Authorization
**Relevance: Low (client-side policy only).**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Enterprise policy tool-gate | **Partial (defense-in-depth only)** | Centralized in `isToolAllowed()` (`utils/enterprise.ts`); every activation path (grid, `?tool=` deep link, voice, recipe, keyboard) consults it (`app/page.tsx`, `components/PDFTools.tsx`). **This is a client-side UX control, not a server-enforced authorization boundary** — see §1 note. |
| Server-side access control | **N/A** | No server resources to authorize. |

### V9 — Self-contained Tokens
**Relevance: N/A.** The app issues no JWTs/self-contained tokens. (Third-party
OAuth tokens are opaque to the app.)

### V10 — OAuth and OIDC
**Relevance: Medium (cloud connectors).**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Authorization-code + PKCE | **Partial** | Implemented for all three providers (`lib/oauthPkce.ts`, `components/CloudConnector.tsx`); replaces implicit flow. **Live end-to-end verification outstanding.** |
| `state` / CSRF protection | **Met (code)** | CSPRNG `state`, one-time, constant-time validation (`lib/oauthState.ts`, `tests/audit6oauth.test.mts`). |
| Redirect URI / client registration | **Pending** | Each provider's client must register the SPA/PKCE redirect URI and permit secret-less exchange; verify during live testing. |
| Token storage exposure | **Partial** | `sessionStorage`, provider-scoped; no refresh-token persistence beyond session. |

### V11 — Cryptography
**Relevance: High.** The product performs client-side encryption and e-signatures.

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Approved algorithms | **Met** | AES-256 (PDF 2.0 V5/R6, AESV3) default for PDF password protection; legacy RC4-128 available but not default. ECDSA P-256 for e-signatures. Web Crypto + FIPS-197-verified AES core. |
| Key derivation | **Met** | ISO 32000-2 Algorithm 2.B (R6) key derivation; per-object keys for RC4. |
| Signature integrity | **Met** | Signatures bound to the final document hash; **all** security-relevant certificate metadata (id, date, document name, field timestamp + image) bound into an authenticated manifest (`utils/cryptoSign.ts`, `tests/audit6sign.test.mts`). |
| Randomness | **Met** | `crypto.getRandomValues` / Web Crypto throughout. |
| Known limitation | **Gap (disclosed)** | Signatures prove key-controlled authorship + document integrity but do **not** attest real-world signer identity (no PKI/CA); this is disclosed in-product and should remain disclosed. |

### V12 — Secure Communication
**Relevance: Medium.**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| TLS / HSTS | **Met** | HTTPS-only, HSTS (preloaded) via `vercel.json`; `upgrade-insecure-requests` in CSP. |
| Egress allowlist | **Met** | CSP `connect-src` allowlist; in-app Network Activity Monitor classifies/monitors egress (`utils/enterprise.ts`). |

### V13 — Configuration
**Relevance: Medium.**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Security headers | **Met** | Centralized (`vercel.json` + `middleware.ts`). |
| Secrets management | **Met** | No server secrets; OAuth client IDs are public by design; **no client secrets shipped** (PKCE public-client model). |
| Dependency management | **Gap** | Advisory backlog (mostly transitive, breaking majors deferred). Recommend an `npm/pnpm audit` pass + SCA during the engagement. |
| `powered-by` suppression | **Met** | `poweredByHeader: false`. |

### V14 — Data Protection
**Relevance: High (privacy is the product promise).**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Data minimization / no exfiltration | **Met (verifiable)** | Zero-upload architecture; user can independently verify via the Network Activity Monitor, which now counts query-param data and body-bearing analytics as egress and reports unknown-size bodies honestly (`utils/enterprise.ts`). |
| Client storage hygiene | **Partial** | OAuth tokens in `sessionStorage`; "clear all data" path implemented (prior audits). Assessor should confirm no document content persists to disk/storage. |
| Honest assurance labelling | **Met** | The monitor's downloadable report is labelled accurately (JSON + self-computed SHA-256 integrity digest, explicitly *not* a third-party signature). |

### V15 — Secure Coding and Architecture
**Relevance: Medium.**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Hardened parsing architecture | **Met** | PDF encryption re-architected onto the parsed object model to eliminate text-boundary parsing defects (`utils/pdfCrypto.ts`). |
| Fail-closed design | **Met** | Encryptor refuses to emit output if any original string/stream value survives in the result (self-check). |
| Test coverage of security logic | **Met** | 36 test files / 350+ assertions incl. adversarial + fuzz + RFC vectors; independent strict-reader validation. |

### V16 — Security Logging and Error Handling
**Relevance: Low.**

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Server-side logging | **N/A** | No server. |
| Client error handling | **Partial** | Errors surfaced to the user without leaking sensitive internals; assessor should confirm no token/secret appears in console or error text. |

### V17 — WebRTC
**Relevance: Conditional.** The app includes peer-to-peer features (relay-pinned).

| Area | Status | Evidence / Notes |
|------|--------|------------------|
| Relay/signalling pinning | **Partial** | P2P relay URLs pinned; CSP `connect-src` restricts signalling hosts. Assessor should confirm no unintended peer/data channel egress of document content. |

---

## 4. Known open items (hand these to the pentester)

1. **Independent penetration test** of the deployed build — the actual gate. Nothing
   in this document substitutes for it. Prioritize: malformed-file parsing, the
   client-side crypto (encryption + e-signature) end-to-end, egress behavior, and
   the OAuth flows.
2. **CSP** — verify the nonce-based policy on a preview deployment (hydration, AI
   assistant, pdf.js worker, cloud SDKs) before production promotion.
3. **OAuth PKCE** — live end-to-end verification for Google/Dropbox/OneDrive,
   including provider client registration (SPA/PKCE redirect URIs; confirm Google
   secret-less exchange or introduce a minimal token proxy).
4. **Dependency advisories** — run SCA (`pnpm audit`) and triage; several transitive
   highs are deferred pending breaking-major upgrades.
5. **Signer identity** — confirm the product's disclosure that e-signatures are not
   identity-attesting remains accurate and visible.

## 5. What this document is not

This is a **self-assessment orientation aid**, not an ASVS certification. ASVS L2
verification requires an independent assessor to confirm each requirement against
the running application and the source. Project claims above are made in good faith
with code evidence, but several controls are explicitly **Partial/Gap/Pending** and
must be treated as unverified until the engagement confirms them.

---

*Prepared 2026-12-31. Maps to OWASP ASVS v5.0.0. Review and update each release.*
