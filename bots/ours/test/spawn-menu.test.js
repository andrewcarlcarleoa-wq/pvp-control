const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const Vec3 = require('vec3')

const MinigameController = require('../src/modules/minigame')

function spawnWindow(slots) {
  return {
    title: 'Spawns | Page 1/1',
    inventoryStart: 27,
    slots
  }
}

function makeBot() {
  const bot = new EventEmitter()
  const clicks = []
  bot.chat = () => {}
  bot.entity = { position: new Vec3(0, 0, 0) }
  bot.currentWindow = null
  bot.clickWindow = async (slot, button, mode) => {
    clicks.push({ slot, button, mode })
    bot.currentWindow = null
    bot.entity.position = new Vec3(10, 0, 0)
  }
  return { bot, clicks }
}

test('spawn command clicks the RANDOM SPAWN ender pearl', async () => {
  const { bot, clicks } = makeBot()
  const controller = new MinigameController(bot, {
    spawnMenu: { clickDelayMs: 1, windowTimeoutMs: 500, teleportWaitMs: 500 }
  })
  const slots = Array(27).fill(null)
  slots[13] = { name: 'ender_pearl', displayName: 'RANDOM SPAWN', count: 1 }
  bot.chat = message => {
    assert.equal(message, '/spawn')
    setTimeout(() => {
      bot.currentWindow = spawnWindow(slots)
      bot.emit('windowOpen', bot.currentWindow)
    }, 10)
  }

  const clicked = await controller.teleportSpawn()
  assert.equal(clicked, true)
  assert.deepEqual(clicks, [{ slot: 13, button: 0, mode: 0 }])
})

test('spawn command uses an already open spawn window', async () => {
  const { bot, clicks } = makeBot()
  const controller = new MinigameController(bot, {
    spawnMenu: { clickDelayMs: 1, windowTimeoutMs: 100, teleportWaitMs: 500 }
  })
  const slots = Array(27).fill(null)
  slots[4] = { name: 'ender_pearl', displayName: 'RANDOM SPAWN', count: 1 }
  bot.currentWindow = spawnWindow(slots)
  bot.chat = () => { throw new Error('/spawn should not be sent when the menu is open') }

  const clicked = await controller.teleportSpawn()
  assert.equal(clicked, true)
  assert.deepEqual(clicks, [{ slot: 4, button: 0, mode: 0 }])
})

test('spawn command ignores unrelated windows', async () => {
  const { bot, clicks } = makeBot()
  const controller = new MinigameController(bot, {
    spawnMenu: { clickDelayMs: 1, windowTimeoutMs: 100, teleportWaitMs: 100 }
  })
  const slots = Array(27).fill(null)
  slots[13] = { name: 'ender_pearl', displayName: 'RANDOM SPAWN', count: 1 }
  bot.currentWindow = { title: 'Kits', slots }
  bot.chat = () => {}

  const clicked = await controller.teleportSpawn()
  assert.equal(clicked, false)
  assert.deepEqual(clicks, [])
})
