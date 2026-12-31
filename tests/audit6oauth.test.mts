// tests/audit6oauth.test.mts — CE-A6-005 (safe hardening): OAuth state is now
// CSPRNG-generated, stored once, and VALIDATED on callback (previously it was
// Math.random()-based and never checked). Token storage also moves off
// localStorage; here we verify the state lifecycle.
import assert from 'node:assert'
import { generateOAuthState, storeOAuthState, takeOAuthState, validateOAuthState } from '../lib/oauthState'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`), process.exitCode = 1) }

// in-memory sessionStorage for the test environment
const mem: Record<string, string> = {}
;(globalThis as any).sessionStorage = {
  getItem: (k: string) => (k in mem ? mem[k] : null),
  setItem: (k: string, v: string) => { mem[k] = String(v) },
  removeItem: (k: string) => { delete mem[k] },
}

console.log('audit-6: OAuth state hardening (CE-A6-005)')

const s1 = generateOAuthState(), s2 = generateOAuthState()
ok(s1.length >= 40 && /^[A-Za-z0-9_-]+$/.test(s1), 'state is long and URL-safe (≥256 bits base64url)')
ok(s1 !== s2, 'successive states are unique')

storeOAuthState('google_drive', s1)
ok(validateOAuthState('google_drive', s1) === true, 'matching state validates')
// one-time: the same state cannot be replayed
ok(validateOAuthState('google_drive', s1) === false, 'state is consumed (replay rejected)')

storeOAuthState('dropbox', s2)
ok(validateOAuthState('dropbox', 'not-the-state') === false, 'mismatched state rejected')
ok(takeOAuthState('dropbox') === null, 'a failed validation still consumed the stored state')

ok(validateOAuthState('onedrive', null) === false, 'missing returned state rejected')
ok(validateOAuthState('onedrive', 'x') === false, 'no stored state → rejected')

// CSRF scenario: attacker-forged callback with a state they never issued
ok(validateOAuthState('google_drive', 'attacker-chosen') === false, 'forged callback (no issued state) rejected')

console.log(`\n${passed} passed, ${failed} failed`)
assert.strictEqual(failed, 0)
