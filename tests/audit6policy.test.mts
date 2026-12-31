// tests/audit6policy.test.mts — CE-A6-004: enterprise policy enforcement is
// centralized in isToolAllowed(), so a disabled tool is refused regardless of
// which entry point (grid, ?tool= deep link, voice, recipe, keyboard) requests it.
import assert from 'node:assert'
import { isToolAllowed, setActivePolicy, getActivePolicy, POLICY_PRESETS } from '../utils/enterprise'

let passed = 0, failed = 0
const ok = (c: boolean, n: string) => { c ? (passed++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`), process.exitCode = 1) }

// jsdom-free: provide the minimal storage + event surface setActivePolicy uses.
const store: Record<string, string> = {}
const g = globalThis as any
g.localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] } }
g.window = { dispatchEvent: () => true }
g.CustomEvent = class { constructor(public type: string, public init?: any) {} }

console.log('audit-6: centralized policy enforcement (CE-A6-004)')

const legal = POLICY_PRESETS.find(p => p.id === 'legal')!
ok(legal.disabledTools.includes('cloudconnect'), 'fixture: legal policy disables cloudconnect')

// No policy → everything allowed.
ok(isToolAllowed('cloudconnect') === true, 'no policy: cloudconnect allowed')

// Enforced policy → disabled tool refused by the central gate.
setActivePolicy('legal')
ok(getActivePolicy().id === 'legal', 'legal policy is active')
ok(isToolAllowed('cloudconnect') === false, 'legal policy: cloudconnect refused by central gate')
ok(isToolAllowed('merge') === true, 'legal policy: an allowed tool still passes')

// The gate is independent of entry point — same answer for an explicit policy arg
ok(isToolAllowed('cloudconnect', legal) === false, 'explicit policy arg: cloudconnect refused')

// Empty / home selection is always allowed.
ok(isToolAllowed('') === true && isToolAllowed(null) === true, 'empty selection always allowed')

setActivePolicy('none')
ok(isToolAllowed('cloudconnect') === true, 'clearing policy re-allows the tool')

console.log(`\n${passed} passed, ${failed} failed`)
assert.strictEqual(failed, 0)
