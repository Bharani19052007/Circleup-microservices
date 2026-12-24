import test from 'node:test'
import assert from 'node:assert/strict'
import {
    isValidServiceKey,
    verifyServiceKey,
    validateDirectionalServiceKeys,
    authenticateService
} from '../src/grpc/service-auth.js'

// Deterministic dummy values: not real credentials.
const a = 'ab'.repeat(32)
const b = 'cd'.repeat(32)
const c = 'ef'.repeat(32)
const names = ['LOCATION_SERVICE_GRPC_KEY', 'GROUP_TO_LOCATION_GRPC_KEY', 'AUTH_SERVICE_SECRET']
const env = Object.fromEntries(names.map((name, index) => [name, [a, b, c][index]]))
const call = (n, k) => ({ metadata: { get: name => name === 'x-service-name' ? n : k } })

test('accepts exactly 64 hexadecimal characters', () => {
    assert.equal(isValidServiceKey(a), true)
    assert.equal(isValidServiceKey(a.toUpperCase()), true)
})
test('rejects missing, short, long, nonhex, padded and binary keys', () => {
    for (const v of [undefined, null, '', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), a + '\n', ' ' + a, Buffer.from(a)]) {
        assert.equal(isValidServiceKey(v), false)
        assert.equal(verifyServiceKey(v, v), false)
    }
})
test('matches equal decoded keys regardless of hexadecimal case', () => {
    assert.equal(verifyServiceKey(a, a.toUpperCase()), true)
})
test('rejects different keys and malformed expected key', () => {
    assert.equal(verifyServiceKey(a, b), false)
    assert.equal(verifyServiceKey(a, 'bad'), false)
})
test('accepts three distinct valid directions', () => {
    assert.doesNotThrow(() => validateDirectionalServiceKeys(env))
})
test('fails closed on missing or malformed values for every direction', () => {
    for (const name of names) {
        for (const value of [undefined, 'short', 'g'.repeat(64)]) {
            assert.throws(() => validateDirectionalServiceKeys({ ...env, [name]: value }), new RegExp(name))
        }
    }
})
test('rejects reused keys in every pair including uppercase aliases', () => {
    for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
            assert.throws(() => validateDirectionalServiceKeys({ ...env, [names[j]]: env[names[i]].toUpperCase() }), /must be distinct/)
        }
    }
})
test('accepts correct caller name and key', () => {
    assert.equal(authenticateService(call(['group-service'], [b]), 'group-service', b), true)
    assert.equal(authenticateService(call(['auth-user-service'], [c]), 'auth-user-service', c), true)
})
test('rejects missing, duplicated or mismatched metadata', () => {
    for (const [n, k] of [[[], [b]], [['group-service'], []], [['group-service', 'group-service'], [b]], [['group-service'], [b, b]], [['auth-user-service'], [b]], [['group-service'], [a]], [['group-service'], [c]]]) {
        assert.equal(authenticateService(call(n, k), 'group-service', b), false)
    }
})
test('rejects legacy equal short keys', () => {
    assert.equal(authenticateService(call(['group-service'], ['secret']), 'group-service', 'secret'), false)
})
