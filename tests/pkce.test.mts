// tests/pkce.test.mts — PKCE primitives (RFC 7636). The S256 transform is
// checked against the official test vector from RFC 7636 Appendix B.
import assert from 'node:assert'
import { codeChallengeS256, generateCodeVerifier, beginPkce, completePkce, exchangeCodeForToken } from '../lib/oauthPkce'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`), process.exitCode = 1) }

// in-memory sessionStorage
const mem: Record<string, string> = {}
;(globalThis as any).sessionStorage = {
  getItem: (k: string) => (k in mem ? mem[k] : null),
  setItem: (k: string, v: string) => { mem[k] = String(v) },
  removeItem: (k: string) => { delete mem[k] },
}

console.log('PKCE primitives (RFC 7636)')

// RFC 7636 Appendix B official test vector.
{
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
  const expected = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
  ok((await codeChallengeS256(verifier)) === expected, 'S256 challenge matches RFC 7636 Appendix B vector')
}

// generated verifier is URL-safe and 43+ chars (RFC 7636 §4.1: 43–128)
{
  const v = generateCodeVerifier()
  ok(/^[A-Za-z0-9_-]{43,128}$/.test(v), 'generated verifier is URL-safe and correct length')
}

// begin/complete round-trip
{
  const { state, verifier, challenge } = await beginPkce('google_drive')
  ok(!!state && !!verifier && !!challenge, 'beginPkce returns state, verifier, challenge')
  ok((await codeChallengeS256(verifier)) === challenge, 'stored verifier matches issued challenge')
  const r = completePkce('google_drive', state)
  ok(r?.verifier === verifier, 'completePkce returns the verifier for a matching state')
  ok(completePkce('google_drive', state) === null, 'completePkce is one-time (replay rejected)')
}

// forged / mismatched state rejected
{
  await beginPkce('dropbox')
  ok(completePkce('dropbox', 'attacker-state') === null, 'mismatched state rejected')
  ok(completePkce('onedrive', 'anything') === null, 'no pending exchange → rejected')
}

// token exchange posts correct PKCE params and parses the token
{
  const calls: any[] = []
  ;(globalThis as any).fetch = async (url: string, init: any) => {
    calls.push({ url, body: init.body })
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'AT123', expires_in: 3600, refresh_token: 'RT' }) }
  }
  const t = await exchangeCodeForToken({ tokenUrl: 'https://oauth2.googleapis.com/token', clientId: 'cid', code: 'CODE', verifier: 'VER', redirectUri: 'https://app/cb' })
  ok(t.accessToken === 'AT123' && t.expiresIn === 3600 && t.refreshToken === 'RT', 'parses access/refresh token + expiry')
  const body = calls[0].body as string
  ok(body.includes('grant_type=authorization_code') && body.includes('code_verifier=VER') && body.includes('code=CODE') && !body.includes('client_secret'), 'posts PKCE params, no client secret')
}

// token exchange surfaces provider errors
{
  ;(globalThis as any).fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'bad code' }) })
  let threw = ''
  try { await exchangeCodeForToken({ tokenUrl: 'x', clientId: 'c', code: 'c', verifier: 'v', redirectUri: 'r' }) } catch (e: any) { threw = e.message }
  ok(/bad code|invalid_grant/.test(threw), 'surfaces provider token-exchange error')
}

console.log(`\n${passed} passed, ${failed} failed`)
assert.strictEqual(failed, 0)
