'use strict'

// Integration coverage for the write-hook path: the unit tests only prove the
// rotation math, not that a spoofed packet actually reaches the socket.

const test = require('node:test')
const assert = require('node:assert')
const EventEmitter = require('node:events')
const { HumanSpoofer } = require('../src')

function makeBot () {
  const client = new EventEmitter()
  client.state = 'play'
  client.sent = []
  client.write = function write (name, packet) {
    client.sent.push({ name, packet })
    return true
  }
  return {
    username: 'tester',
    _client: client,
    entity: { yaw: 0, pitch: 0, onGround: true },
    health: 20,
    getControlState: () => false,
    look: async () => {}
  }
}

test('look packets leave the hook quantized to the sensitivity grid', () => {
  const bot = makeBot()
  const spoofer = new HumanSpoofer(bot, {
    statusFile: false,
    idle: { enabled: false },
    brand: { enabled: false },
    rotation: { mouseSensitivity: 0.5 }
  })
  spoofer.start()

  let yaw = 0
  let pitch = 0
  for (let i = 0; i < 120; i++) {
    yaw = (yaw + (Math.random() - 0.5) * 3 + 360) % 360
    pitch = Math.max(-89, Math.min(89, pitch + (Math.random() - 0.5) * 1.5))
    bot._client.write('look', { yaw, pitch, onGround: true })
  }

  const looks = bot._client.sent.filter(entry => entry.name === 'look')
  assert.equal(looks.length, 120)

  let previous = null
  let checked = 0
  for (const { packet } of looks) {
    const counts = packet.yaw / spoofer.rotation.step
    // float32 wire precision, not double
    assert.ok(Math.abs(counts - Math.round(counts)) < 1e-3, `yaw ${packet.yaw} off grid`)
    if (previous !== null) {
      const delta = packet.yaw - previous
      const deltaCounts = delta / spoofer.rotation.step
      assert.ok(Math.abs(deltaCounts - Math.round(deltaCounts)) < 1e-3, `delta ${delta} off grid`)
      checked++
    }
    previous = packet.yaw
  }
  assert.ok(checked > 100)
  assert.equal(spoofer.rotation.stats().delivered, 120)
  spoofer.stop()
})

test('non-look packets pass through untouched', () => {
  const bot = makeBot()
  const spoofer = new HumanSpoofer(bot, {
    statusFile: false,
    idle: { enabled: false },
    brand: { enabled: false },
    rotation: { mouseSensitivity: 0.5 }
  })
  spoofer.start()
  bot._client.write('position', { x: 1, y: 2, z: 3, onGround: true })
  bot._client.write('chat_message', { message: 'hi' })
  assert.deepEqual(bot._client.sent.map(entry => entry.name), ['position', 'chat_message'])
  assert.deepEqual(bot._client.sent[0].packet, { x: 1, y: 2, z: 3, onGround: true })
  spoofer.stop()
})

test('an existing write wrapper (tick_end patch) still runs after the spoofer', () => {
  const bot = makeBot()
  const inner = bot._client.write
  const order = []
  bot._client.write = function wrapped (name, packet) {
    order.push(`before:${name}`)
    const result = inner.call(this, name, packet)
    order.push(`after:${name}`)
    return result
  }

  const spoofer = new HumanSpoofer(bot, {
    statusFile: false,
    idle: { enabled: false },
    brand: { enabled: false },
    rotation: { mouseSensitivity: 0.5 }
  })
  spoofer.start()
  bot._client.write('look', { yaw: 45.6789, pitch: 10.1112, onGround: true })

  assert.deepEqual(order, ['before:look', 'after:look'])
  assert.equal(bot._client.sent.length, 1)
  assert.ok(Number.isFinite(bot._client.sent[0].packet.yaw))
  spoofer.stop()
})

test('stop restores the original write function', () => {
  const bot = makeBot()
  const original = bot._client.write
  const spoofer = new HumanSpoofer(bot, { statusFile: false, idle: { enabled: false }, brand: { enabled: false } })
  spoofer.start()
  assert.notEqual(bot._client.write, original)
  spoofer.stop()
  assert.equal(bot._client.write, original)
})
