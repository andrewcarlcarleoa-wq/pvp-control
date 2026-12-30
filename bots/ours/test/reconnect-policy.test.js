const assert = require('node:assert/strict')
const test = require('node:test')

const { createReconnectPlan } = require('../src/modules/reconnect-policy')

test('ordinary connection losses retry with capped exponential backoff', () => {
  const connection = {
    autoReconnect: true,
    reconnectDelayMs: 2000,
    maxReconnectDelayMs: 10000
  }

  assert.deepEqual(createReconnectPlan(connection, 0), { attempt: 1, delayMs: 2000 })
  assert.deepEqual(createReconnectPlan(connection, 1), { attempt: 2, delayMs: 4000 })
  assert.deepEqual(createReconnectPlan(connection, 4), { attempt: 5, delayMs: 10000 })
})

test('reconnect can be disabled or suppressed for intentional shutdown', () => {
  assert.equal(createReconnectPlan({ autoReconnect: false }), null)
  assert.equal(createReconnectPlan({}, 0, true), null)
})
