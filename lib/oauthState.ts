// lib/oauthState.ts — CE-A6-005 (partial): cryptographically-secure OAuth
// `state` with one-time storage and VALIDATION on callback.
//
// The connector previously generated state as btoa(JSON.stringify({ provider,
// nonce: Math.random() })) and never checked it on return — so it provided no
// CSRF protection at all. Here state is 256 bits of CSPRNG output, stored in
// sessionStorage (per provider), and consumed exactly once when the callback
// returns; a missing or mismatched state is rejected.
//
// (The implicit→PKCE auth-code flow migration is tracked separately; it needs
// live provider credentials to verify end-to-end.)

function base64url(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  const b64 = typeof btoa !== 'undefined' ? btoa(s) : Buffer.from(bytes).toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 256 bits of CSPRNG output, URL-safe. */
export function generateOAuthState(): string {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return base64url(b)
}

const keyFor = (provider: string) => `commandeditor_oauth_state_${provider}`

function session(): Storage | null {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

export function storeOAuthState(provider: string, state: string): void {
  session()?.setItem(keyFor(provider), state)
}

/** Read the stored state for a provider and delete it (one-time use). */
export function takeOAuthState(provider: string): string | null {
  const s = session()
  if (!s) return null
  const v = s.getItem(keyFor(provider))
  s.removeItem(keyFor(provider))
  return v
}

/** Constant-time string comparison (avoids leaking match position via timing). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Validate a returned state against the stored one, consuming it. A missing,
 *  empty, or mismatched value fails. */
export function validateOAuthState(provider: string, received: string | null | undefined): boolean {
  const expected = takeOAuthState(provider) // one-time: a replayed callback cannot reuse it
  if (!expected || !received) return false
  return timingSafeEqual(expected, String(received))
}
