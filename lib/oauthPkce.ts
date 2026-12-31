// lib/oauthPkce.ts — CE-A6-005 (follow-up): PKCE (RFC 7636) authorization-code
// flow helpers for the browser cloud connector, replacing the implicit
// (response_type=token) flow.
//
// Why: the implicit flow returns the access token in the URL fragment, where it
// is exposed to history, referrers, and any script on the callback page. The
// authorization-code + PKCE flow instead returns a single-use `code`, which is
// exchanged for a token over a POST that also proves possession of a secret
// (the code_verifier) the attacker never sees — with no client secret needed, so
// it stays a pure public-client SPA flow.
//
// LIVE-TEST REQUIRED before production: each provider's OAuth client must be
// registered to allow secret-less PKCE token exchange from this origin
// (Dropbox and Microsoft "SPA" redirect URIs support this directly; a Google
// "Web" client may require either SPA/PKCE configuration or a minimal token
// proxy). The token exchange cannot be verified without real credentials.

import { generateOAuthState } from './oauthState'

function base64url(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  const b64 = typeof btoa !== 'undefined' ? btoa(s) : Buffer.from(bytes).toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A high-entropy code_verifier: 32 random bytes → 43-char base64url (RFC 7636 §4.1). */
export function generateCodeVerifier(): string {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return base64url(b)
}

/** S256 code_challenge = base64url(SHA-256(verifier)) (RFC 7636 §4.2). */
export async function codeChallengeS256(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier)
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as BufferSource)
  return base64url(new Uint8Array(digest))
}

const keyFor = (provider: string) => `commandeditor_pkce_${provider}`

function session(): Storage | null {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

export interface PkceStart { state: string; verifier: string; challenge: string }

/** Begin a PKCE exchange: generate state + verifier + challenge, persist
 *  {state, verifier} for one-time use, and return them for the authorize URL. */
export async function beginPkce(provider: string): Promise<PkceStart> {
  const state = generateOAuthState()
  const verifier = generateCodeVerifier()
  const challenge = await codeChallengeS256(verifier)
  session()?.setItem(keyFor(provider), JSON.stringify({ state, verifier }))
  return { state, verifier, challenge }
}

/** Complete the exchange: validate the returned state against the stored one
 *  (constant-time, one-time) and return the verifier, or null if invalid. */
export function completePkce(provider: string, returnedState: string | null | undefined): { verifier: string } | null {
  const s = session()
  if (!s) return null
  const raw = s.getItem(keyFor(provider))
  s.removeItem(keyFor(provider)) // one-time: a replayed callback cannot reuse it
  if (!raw || !returnedState) return null
  try {
    const { state, verifier } = JSON.parse(raw) as { state: string; verifier: string }
    if (!state || state.length !== String(returnedState).length) return null
    let diff = 0
    for (let i = 0; i < state.length; i++) diff |= state.charCodeAt(i) ^ String(returnedState).charCodeAt(i)
    return diff === 0 ? { verifier } : null
  } catch { return null }
}

export interface TokenResult { accessToken: string; expiresIn: number; refreshToken?: string }

/** Exchange an authorization code for an access token at the provider's token
 *  endpoint using PKCE (no client secret). Throws a clear error on failure. */
export async function exchangeCodeForToken(opts: {
  tokenUrl: string
  clientId: string
  code: string
  verifier: string
  redirectUri: string
}): Promise<TokenResult> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: opts.clientId,
    code: opts.code,
    code_verifier: opts.verifier,
    redirect_uri: opts.redirectUri,
  })
  const res = await fetch(opts.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const text = await res.text()
  let json: any = {}
  try { json = JSON.parse(text) } catch { /* non-JSON error body */ }
  if (!res.ok || !json.access_token) {
    const detail = json.error_description || json.error || text.slice(0, 160) || `HTTP ${res.status}`
    throw new Error(`Token exchange failed: ${detail}`)
  }
  return {
    accessToken: json.access_token,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : parseInt(json.expires_in || '3600', 10),
    refreshToken: json.refresh_token,
  }
}
