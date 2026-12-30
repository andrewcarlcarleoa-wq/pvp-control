const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const AutoEmeraldController = require('../src/modules/auto-emerald')
const { Vec3 } = require('../src/modules/util')

test('active auto emerald does not block unrelated commands', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8')
  assert.doesNotMatch(source, /autoEmerald\.isActive\(\)\s*&&/)
  assert.doesNotMatch(source, /An auto emerald task is active/)
})

function controllerFixture(config = {}, inventorySlots = []) {
  const bot = new EventEmitter()
  bot.entity = { id: 1, position: new Vec3(0, 0, 0) }
  bot.entities = {}
  bot.inventory = { slots: inventorySlots.length ? inventorySlots : Array(46).fill(null) }
  bot.pathfinder = { setGoal() {} }

  const combat = {
    enabled: true,
    behavior: 'guard',
    interval: {},
    tickBusy: false,
    setEnabled(enabled) { this.enabled = enabled },
    stop() { this.interval = null },
    start() { this.interval = {} }
  }
  const inventory = {
    humanize: null,
    autoCleanPaused: false,
    itemFullText(item) {
      return `${item?.name || ''} ${item?.displayName || ''} ${JSON.stringify(item?.components || [])}`.toLowerCase()
    },
    keepItem(item) {
      return Boolean(item?.name?.endsWith('_sword') || item?.name === 'mace')
    }
  }
  return {
    bot,
    combat,
    inventory,
    controller: new AutoEmeraldController(bot, config, inventory, combat)
  }
}

test('fletcher profession detection scans metadata values, not a hard-coded index', () => {
  const { controller } = controllerFixture({ fletcher: { profession: 4 } })
  const entity = { metadata: { 20: { villagerProfession: 4 } } }
  assert.equal(controller.hasFletcherProfession(entity), true)
  assert.equal(controller.hasFletcherProfession({ metadata: { 20: { villagerProfession: 3 } } }), false)
})

test('fisherman and fletcher profession metadata supports current villager data and villager variants', () => {
  const { controller } = controllerFixture({
    fisherman: { profession: 6 },
    fletcher: { profession: 7 }
  })
  const fisherman = { metadata: { 18: { villagerData: { villagerProfession: 6 } } } }
  const fletcher = { metadata: { 18: { villagerData: { villagerProfession: 7 } } } }

  assert.equal(controller.hasFishermanProfession(fisherman), true)
  assert.equal(controller.hasFletcherProfession(fletcher), true)
  assert.equal(controller.isVillager({ name: 'villager_v2' }), true)
})

test('villager search closes stale windows and waits before opening the next trade', async () => {
  const { bot, controller } = controllerFixture({
    inputItem: 'string',
    fisherman: { profession: 6 },
    fletcher: { profession: 7 }
  })
  const makeWindow = trades => {
    const window = {
      title: 'Villager',
      trades,
      close() {
        return new Promise(resolve => setTimeout(() => {
          if (bot.currentWindow === window) bot.currentWindow = null
          resolve()
        }, 10))
      }
    }
    return window
  }
  bot.currentWindow = makeWindow([])
  const fisherman = {
    name: 'villager',
    position: new Vec3(1, 0, 0),
    metadata: { 18: { villagerData: { villagerProfession: 6 } } }
  }
  const fletcher = {
    name: 'villager_v2',
    position: new Vec3(2, 0, 0),
    metadata: { 18: { villagerData: { villagerProfession: 7 } } }
  }
  bot.entities = { 1: fisherman, 2: fletcher }
  let opened = 0
  controller.openVillager = async entity => {
    assert.equal(bot.currentWindow, null)
    opened += 1
    const trades = entity === fletcher
      ? [{ inputItem1: { name: 'string' }, outputItem: { name: 'emerald' } }]
      : []
    const window = makeWindow(trades)
    bot.currentWindow = window
    controller.window = window
    return window
  }

  const target = await controller.locateFletcher()

  assert.equal(target.entity, fletcher)
  assert.equal(opened, 2)
})

test('late villager trade-list rejection is contained after the window timeout', async () => {
  const { bot, controller } = controllerFixture({ windowTimeoutMs: 30 })
  bot._client = new EventEmitter()
  bot.supportFeature = () => false
  controller.moveNear = async () => {}
  const warnings = []
  let rejectOpen
  bot.openVillager = () => {
    const opening = new Promise((_, reject) => {
      rejectOpen = reject
      setTimeout(() => reject(new Error('late window-open timeout')), 60)
    })
    bot._client.on('trade_list', async () => opening)
    return opening
  }
  bot.on('botWarning', message => warnings.push(message))

  const opening = controller.openVillager({ position: new Vec3(1, 0, 0) })
  await new Promise(resolve => setTimeout(resolve, 5))
  bot._client.emit('trade_list')
  await assert.rejects(opening, /Villager window timed out/)
  await new Promise(resolve => setTimeout(resolve, 35))

  assert.equal(typeof rejectOpen, 'function')
  assert.ok(warnings.some(message => message.includes('late villager trade update')))
  assert.equal(bot._client.listenerCount('trade_list'), 0)
})

test('deposit discovery keeps every nearby chest result without a 512-chest cap', () => {
  const { bot, controller } = controllerFixture()
  const found = Array.from({ length: 600 }, (_, index) => new Vec3(index, 2, 0))
  bot.findBlocks = options => {
    assert.equal(options.count, Number.MAX_SAFE_INTEGER)
    return found
  }

  assert.equal(controller.depositChestPositions().length, found.length)
})

test('dump chest discovery falls back to nearby chests without hard-coded coordinates', () => {
  const { bot, controller } = controllerFixture({ depositChestSearchRadius: 32 })
  bot.findBlocks = options => {
    assert.equal(options.maxDistance, 32)
    return [new Vec3(4, 5, 6), new Vec3(7, 8, 9)]
  }

  assert.deepEqual(controller.dumpChestPositions().map(position => controller.chestPositionKey(position)), [
    '4,5,6',
    '7,8,9'
  ])
})

test('input discovery scans all nearby chests for tripwire hooks', () => {
  const { bot, controller } = controllerFixture({
    inputChestSearchRadius: 48,
    tripwireChest: { x: 1, y: 2, z: 3 }
  })
  bot.findBlocks = options => {
    assert.equal(options.maxDistance, 48)
    assert.equal(options.count, Number.MAX_SAFE_INTEGER)
    assert.equal(options.matching({ name: 'trapped_chest' }), true)
    return [new Vec3(4, 5, 6), new Vec3(7, 8, 9)]
  }

  assert.deepEqual(controller.inputChestPositions().map(position => controller.chestPositionKey(position)), [
    '1,2,3',
    '4,5,6',
    '7,8,9'
  ])
})

test('/string input requests match the string trade item', async () => {
  const { bot, controller } = controllerFixture({
    inputItem: 'string',
    inputCommand: '/string',
    inputCooldownMs: 30000
  })
  let command
  bot.chat = value => { command = value }

  await controller.requestInput()

  assert.equal(controller.inputItemName, 'string')
  assert.equal(command, '/string')
  assert.equal(controller.inputRequests, 1)
  assert.ok(controller.nextInputAt > Date.now())
})

test('server cooldown-ready message immediately enables the next /string request', () => {
  const { controller } = controllerFixture({ inputCommand: '/string' })
  controller.active = true
  controller.nextInputAt = Date.now() + 30000

  controller.observeMessage('Cooldown: 24 seconds left')
  assert.ok(controller.nextInputAt > Date.now())

  controller.observeMessage('You can use /string again!')
  assert.ok(controller.nextInputAt <= Date.now())
})

test('no nearby villager keeps Auto Emerald searching until stopped', async () => {
  const { controller, combat } = controllerFixture({
    tpa: { enabled: false },
    villagerRetryMs: 20000
  })
  const command = controller.handle(['emerald'], { source: 'console' })
  const runner = controller.runner
  const message = await command

  assert.equal(message, 'No nearby trade found yet; Auto Emerald will keep searching.')
  assert.equal(controller.isActive(), true)
  assert.equal(await controller.handle(['emerald', 'stop']), 'Stopping auto emerald')
  await runner
  assert.equal(controller.isActive(), false)
  assert.equal(combat.enabled, true)
  assert.equal(combat.behavior, 'guard')
})

test('auto emerald stop cancels pending waits and restores combat', async () => {
  const { controller, combat, inventory } = controllerFixture({ tpa: { enabled: false } })
  inventory.lastCleanAt = 0
  controller.locateFletcher = async () => {
    await Promise.all([
      controller.wait(20000),
      controller.actionDelay('test', 20000, 20000)
    ])
    return null
  }
  const startup = controller.handle(['emerald'])
  const runner = controller.runner
  await Promise.resolve()

  assert.equal(await controller.handle(['emerald', 'stop']), 'Stopping auto emerald')
  assert.equal(await startup, 'Auto emerald stopped')
  await runner
  assert.equal(controller.isActive(), false)
  assert.equal(combat.enabled, true)
  assert.equal(inventory.autoCleanPaused, false)
  assert.ok(inventory.lastCleanAt > 0)
})

test('string-to-emerald trade lookup uses live item names and gem-safe dump selection', () => {
  const slots = Array(46).fill(null)
  slots[9] = { name: 'nautilus_shell', count: 1, components: [{ type: 'custom_data', data: { name: 'mecha gem' } }] }
  slots[10] = { name: 'diamond_sword', count: 1 }
  slots[11] = { name: 'string', count: 32 }
  slots[12] = { name: 'emerald', count: 3 }
  slots[13] = { name: 'stone', count: 64 }
  slots[14] = { name: 'bread', count: 4 }
  slots[36] = slots[9]
  slots[37] = slots[10]
  const { controller } = controllerFixture({
    inputItem: 'string',
    protectedKeywords: ['bliss', 'gem', 'mecha']
  }, slots)

  assert.equal(controller.findInputEmeraldTrade([
    { inputItem1: { name: 'string', count: 20 }, outputItem: { name: 'emerald', count: 1 }, realPrice: 21 }
  ]), 0)
  assert.deepEqual(controller.dumpCandidates().map(({ item }) => item.name), ['emerald', 'stone', 'bread'])
  assert.equal(controller.safeHotbarIndex(), 2)
})

test('chest selection falls back to a safe hotbar item without selecting the gem or combat gear', () => {
  const slots = Array(46).fill(null)
  slots[36] = { name: 'diamond_sword', count: 1 }
  slots[37] = { name: 'bread', count: 4 }
  slots[38] = { name: 'nautilus_shell', count: 1, displayName: 'mecha gem' }
  for (let slot = 39; slot <= 44; slot += 1) {
    slots[slot] = { name: 'iron_sword', count: 1 }
  }
  const { controller } = controllerFixture({}, slots)

  assert.equal(controller.safeHotbarIndex(), 1)

  slots[37] = { name: 'diamond_helmet', count: 1 }
  assert.equal(controller.safeHotbarIndex(), -1)
})

test('dump chests skip tripwire hooks and deposits wait for input to run out', async () => {
  const slots = Array(46).fill(null)
  slots[9] = { name: 'tripwire_hook', type: 1, count: 32 }
  slots[10] = { name: 'emerald', type: 2, count: 3 }
  slots[11] = { name: 'stone', type: 3, count: 64 }
  const { bot, controller } = controllerFixture({}, slots)
  const clicked = []
  const windowSlots = Array(63).fill(null)
  for (let slot = 9; slot <= 11; slot += 1) {
    const item = slots[slot]
    windowSlots[27 + slot - 9] = { name: item.name, type: item.type, count: item.count }
  }
  bot.clickWindow = async slot => {
    clicked.push(slot)
    windowSlots[slot] = null
  }
  controller.actionDelay = async () => true

  const result = await controller.transferFromOpenChest({ inventoryStart: 27, slots: windowSlots })
  assert.deepEqual(clicked, [28, 29])
  assert.equal(result.moved, 2)

  let chestOpens = 0
  controller.config.depositChest = { x: 1, y: 2, z: 3 }
  controller.openChest = async () => { chestOpens += 1 }
  await controller.scheduledDeposit()
  assert.equal(chestOpens, 0)
})

test('emergency emerald deposit frees space without depositing string', async () => {
  const position = { x: 1, y: 2, z: 3 }
  const slots = Array(46).fill(null)
  slots[9] = { name: 'string', type: 1, count: 32 }
  slots[10] = { name: 'emerald', type: 2, count: 8 }
  const { bot, controller } = controllerFixture({ inputItem: 'string', depositChest: position }, slots)
  const window = {
    inventoryStart: 2,
    slots: [null, null, ...slots.slice(9, 45)],
    close() { bot.currentWindow = null }
  }
  let transferArgs
  controller.openChest = async () => {
    bot.currentWindow = window
    controller.window = window
    return window
  }
  controller.transferFromOpenChest = async (...args) => {
    transferArgs = args.slice(1)
    window.slots[3] = null
    slots[10] = null
    return { moved: 1, blocked: 0 }
  }

  await controller.depositEmeralds(true)

  assert.deepEqual(transferArgs, [true, true])
  assert.equal(slots[9].name, 'string')
  assert.equal(slots[10], null)
})

test('a trade may use the slot freed by consuming a whole tripwire-hook stack', () => {
  const slots = Array.from({ length: 46 }, (_, slot) =>
    slot >= 9 && slot <= 44 ? { name: 'stone', count: 64 } : null)
  slots[9] = { name: 'tripwire_hook', count: 20 }
  const { controller } = controllerFixture({}, slots)

  assert.equal(controller.tradeCapacity(20, 1, 1), 1)
  slots[9].count = 64
  assert.equal(controller.tradeCapacity(20, 1, 1), 0)
})

test('a safe multi-stack batch frees inventory space when every slot is occupied', () => {
  const slots = Array.from({ length: 46 }, (_, slot) =>
    slot >= 9 && slot <= 44 ? { name: 'stone', count: 64 } : null)
  slots[9] = { name: 'tripwire_hook', count: 64 }
  slots[10] = { name: 'tripwire_hook', count: 64 }
  const { controller } = controllerFixture({}, slots)

  assert.equal(controller.tradeCapacity(20, 1, 6), 6)
  assert.equal(controller.maxTradesPerBatch(20, 12, 0), 6)
  assert.equal(controller.maxTradesPerBatch(20, 12, 64), 3)
})

test('trade counts use the active villager window inventory instead of stale player slots', () => {
  const slots = Array(46).fill(null)
  slots[9] = { name: 'tripwire_hook', count: 20 }
  const { controller } = controllerFixture({}, slots)
  const windowSlots = Array(39).fill(null)
  windowSlots[3] = { name: 'emerald', count: 2 }
  windowSlots[4] = { name: 'tripwire_hook', count: 40 }
  const window = { inventoryStart: 3, slots: windowSlots }

  assert.equal(controller.countItem('tripwire_hook', window), 40)
  assert.equal(controller.countItem('emerald', window), 2)
  assert.equal(controller.tradeCapacity(20, 1, 1, window), 1)
})

test('trade progress waits for delayed inventory updates before classifying a batch', async () => {
  const slots = Array(46).fill(null)
  slots[9] = { name: 'string', count: 57 }
  const { controller } = controllerFixture({ inputItem: 'string' }, slots)
  let updatePending = true
  controller.wait = async () => {
    if (updatePending) {
      slots[9] = null
      slots[10] = { name: 'emerald', count: 3 }
      updatePending = false
    }
    return true
  }

  const result = await controller.waitForTradeProgress({}, 57, 0, 19, 1, 3)

  assert.deepEqual(result, { progressed: true, verifiedTrades: 3, afterInput: 0, afterEmerald: 3 })
})

test('trading loop records delayed server updates and does not reopen after valid trades', async () => {
  const { bot, controller } = controllerFixture({ inputItem: 'string', tradeBatchSize: 1 })
  const windowSlots = Array(39).fill(null)
  windowSlots[3] = { name: 'string', type: 1, count: 57 }
  const trade = {
    inputItem1: { name: 'string' },
    outputItem: { name: 'emerald', count: 1 },
    realPrice: 19,
    maximumNbTradeUses: 2,
    nbTradeUses: 0
  }
  const window = { inventoryStart: 3, slots: windowSlots, trades: [trade] }
  const warnings = []
  let tradeCalls = 0
  controller.active = true
  controller.abortController = new AbortController()
  controller.nextDepositAt = Date.now() + 60000
  controller.fletcher = { position: new Vec3(1, 0, 0) }
  controller.window = window
  bot.currentWindow = window
  bot.trade = async () => {
    tradeCalls += 1
    setTimeout(() => {
      windowSlots[3].count -= 19
      windowSlots[4] = {
        name: 'emerald',
        type: 2,
        count: (windowSlots[4]?.count || 0) + 1
      }
      trade.nbTradeUses += 1
    }, 150)
  }
  controller.closeOwnedWindow = () => {
    controller.window = null
    bot.currentWindow = null
  }
  controller.wait = async ms => {
    if (ms === 5000 && controller.tradeCount === 2) {
      controller.requestStop('test completed')
      return false
    }
    return new Promise(resolve => setTimeout(() => resolve(true), ms))
  }
  bot.on('botWarning', message => warnings.push(message))

  await controller.tradingLoop(window)

  assert.equal(tradeCalls, 2)
  assert.equal(controller.tradeCount, 2)
  assert.equal(windowSlots[3].count, 19)
  assert.equal(windowSlots[4].count, 2)
  assert.deepEqual(warnings, [])
})

test('empty tripwire-hook inventory is refilled from storage without depositing or moving other items', async () => {
  const { controller } = controllerFixture({ inputChests: [{ x: 1, y: 2, z: 3 }] })
  const slots = Array(39).fill(null)
  slots[0] = { name: 'tripwire_hook', type: 1, metadata: 0, count: 64 }
  slots[1] = { name: 'emerald', type: 2, metadata: 0, count: 8 }
  const window = {
    inventoryStart: 3,
    slots,
    async withdraw(type, metadata, count) {
      slots[0] = null
      slots[3] = { name: 'tripwire_hook', type, metadata, count }
    }
  }
  controller.openChest = async () => window
  controller.closeOwnedWindow = () => {}
  controller.actionDelay = async () => true

  assert.equal(await controller.withdrawInputFromStorage(), 64)
  assert.equal(controller.countItem('tripwire_hook', window), 64)
  assert.equal(slots[1].name, 'emerald')
})

test('input lookup checks every configured chest, including dump and emerald chests', async () => {
  const first = { x: 1, y: 2, z: 3 }
  const second = { x: 4, y: 5, z: 6 }
  const deposit = { x: 7, y: 8, z: 9 }
  const { controller } = controllerFixture({
    inputChests: [first],
    dumpChests: [first, second],
    depositChest: deposit
  })
  const visited = []
  let storedString = 0
  controller.openChest = async position => {
    visited.push(position)
    const slots = Array(39).fill(null)
    let remaining = storedString
    for (let slot = 3; slot < 39 && remaining > 0; slot += 1) {
      const count = Math.min(64, remaining)
      slots[slot] = { name: 'tripwire_hook', type: 1, metadata: 0, count }
      remaining -= count
    }
    slots[0] = { name: 'tripwire_hook', type: 1, metadata: 0, count: 64 }
    return {
      inventoryStart: 3,
      slots,
      async withdraw(type, metadata, count) {
        slots[0] = null
        storedString += count
        let pending = storedString
        for (let slot = 3; slot < 39; slot += 1) {
          if (pending <= 0) break
          const amount = Math.min(64, pending)
          slots[slot] = { name: 'tripwire_hook', type, metadata, count: amount }
          pending -= amount
        }
      }
    }
  }
  controller.closeOwnedWindow = () => {}
  controller.actionDelay = async () => true

  assert.equal(await controller.withdrawInputFromStorage(), 192)
  assert.deepEqual(visited.map(position => controller.chestPositionKey(position)), [
    '1,2,3',
    '4,5,6',
    '7,8,9'
  ])
})

test('owned windows use their close hook so villager trade listeners are removed', () => {
  const { bot, controller } = controllerFixture()
  let closed = false
  const window = {
    close() {
      closed = true
      bot.currentWindow = null
      return Promise.resolve()
    }
  }
  bot.currentWindow = window
  controller.window = window

  controller.closeOwnedWindow()

  assert.equal(closed, true)
  assert.equal(controller.window, null)
})

test('full inventory waits for safe chest space instead of dropping trade input', async () => {
  const { bot, controller } = controllerFixture({ inputItem: 'string' })
  const window = {
    inventoryStart: 3,
    slots: Array(39).fill(null),
    trades: [{
      realPrice: 19,
      maximumNbTradeUses: 12,
      nbTradeUses: 0,
      outputItem: { count: 1 }
    }]
  }
  let depositAllowedDuringTrade = false
  let dropped = false
  controller.active = true
  controller.abortController = new AbortController()
  controller.nextDepositAt = Date.now() + 30000
  controller.countItem = name => name === 'string' ? 64 : 0
  controller.isInventoryFull = () => false
  controller.findInputEmeraldTrade = () => 0
  controller.tradeCapacity = () => 0
  controller.dumpCandidates = () => []
  controller.depositEmeralds = async allowInput => {
    depositAllowedDuringTrade = allowInput
    return false
  }
  controller.wait = async () => {
    controller.requestStop('test completed')
    return false
  }
  bot.tossStack = async () => { dropped = true }
  bot.currentWindow = window
  controller.window = window

  await controller.tradingLoop(window)

  assert.equal(depositAllowedDuringTrade, true)
  assert.equal(dropped, false)
  assert.equal(controller.stopRequested, true)
})

test('emerald chest conversion withdraws emeralds, crafts blocks, and stores only blocks', async () => {
  const slots = Array(46).fill(null)
  const { bot, controller } = controllerFixture({
    depositChest: { x: 1, y: 2, z: 3 },
    emeraldBlockCraftBatchSize: 64
  }, slots)
  const chest = Array.from({ length: 9 }, () =>
    ({ name: 'emerald', type: 2, metadata: 0, count: 64, stackSize: 64 }))
  const table = { name: 'crafting_table', position: new Vec3(2, 0, 0) }
  const warnings = []
  let crafted = 0

  bot.on('botWarning', message => warnings.push(message))
  bot.registry = {
    itemsByName: { emerald_block: { id: 133 } },
    blocksByName: { crafting_table: { id: 1 } }
  }
  bot.findBlock = () => table
  bot.setQuickBarSlot = () => {}
  bot.pathfinder.goto = async () => { bot.entity.position = table.position }
  bot.recipesFor = () => [{}]
  bot.craft = async (_recipe, count) => {
    crafted = count
    for (let slot = 9; slot <= 44; slot += 1) slots[slot] = null
    slots[9] = { name: 'emerald_block', type: 3, count, stackSize: 64, slot: 9 }
  }
  controller.actionDelay = async () => true
  controller.openChest = async () => {
    const windowSlots = [...chest, ...slots.slice(9, 45)]
    const window = {
      inventoryStart: 9,
      slots: windowSlots,
      async withdraw(_type, _metadata, count) {
        let remaining = count
        for (let slot = 0; slot < chest.length && remaining > 0; slot += 1) {
          const item = chest[slot]
          if (!item || item.name !== 'emerald') continue
          const amount = Math.min(remaining, item.count)
          item.count -= amount
          remaining -= amount
          if (item.count === 0) {
            chest[slot] = null
            windowSlots[slot] = null
          }
        }
        let toInventory = count
        for (let slot = 9; slot <= 44 && toInventory > 0; slot += 1) {
          if (slots[slot]) continue
          const amount = Math.min(toInventory, 64)
          slots[slot] = { name: 'emerald', type: 2, count: amount, stackSize: 64, slot }
          windowSlots[slot] = slots[slot]
          toInventory -= amount
        }
      },
      close() { bot.currentWindow = null }
    }
    controller.window = window
    bot.currentWindow = window
    return window
  }
  controller.transferFromOpenChest = async (window, itemName) => {
    assert.equal(itemName, 'emerald_block')
    const block = controller.inventorySlot(9, window)
    if (!block) return { moved: 0, blocked: 0 }
    chest[0] = { name: 'emerald_block', type: 3, count: block.count, stackSize: 64 }
    slots[9] = null
    window.slots[9] = null
    return { moved: 1, blocked: 0 }
  }

  await controller.convertFullEmeraldChestToBlocks()

  assert.deepEqual(warnings, [])
  assert.equal(crafted, 64)
  assert.deepEqual(chest.map(item => item?.name || null), ['emerald_block', null, null, null, null, null, null, null, null])
  assert.equal(controller.countItem('tripwire_hook'), 0)
  assert.equal(controller.countItem('emerald'), 0)
  assert.equal(controller.countItem('emerald_block'), 0)
})

test('a full emerald deposit chest starts block conversion after depositing emeralds', async () => {
  const slots = Array(46).fill(null)
  slots[9] = { name: 'emerald', type: 2, count: 8, slot: 9 }
  const { bot, controller } = controllerFixture({
    depositChest: { x: 1, y: 2, z: 3 }
  }, slots)
  const chestSlots = [
    { name: 'emerald', type: 2, count: 64 },
    { name: 'emerald', type: 2, count: 64 }
  ]
  const windowSlots = [...chestSlots, ...slots.slice(9, 45)]
  const window = {
    inventoryStart: 2,
    slots: windowSlots,
    close() { bot.currentWindow = null }
  }
  let converted = false
  controller.openChest = async () => {
    controller.window = window
    bot.currentWindow = window
    return window
  }
  controller.transferFromOpenChest = async (_window, emeraldOnly) => {
    assert.equal(emeraldOnly, true)
    return { moved: 1, blocked: 0 }
  }
  controller.convertFullEmeraldChestToBlocks = async () => { converted = true }

  await controller.depositEmeralds()

  assert.equal(converted, true)
})

test('deposit searches nearby chests and uses space when the configured chest is full', async () => {
  const primary = { x: 1, y: 2, z: 3 }
  const overflow = { x: 4, y: 5, z: 6 }
  const slots = Array(46).fill(null)
  slots[9] = { name: 'emerald', type: 2, count: 8 }
  const { bot, controller } = controllerFixture({
    depositChest: primary,
    depositChestSearchRadius: 48
  }, slots)
  const makeWindow = chestSlots => ({
    inventoryStart: 2,
    slots: [...chestSlots, ...Array(36).fill(null)]
  })
  const fullWindow = makeWindow([
    { name: 'emerald', type: 2, count: 64 },
    { name: 'emerald', type: 2, count: 64 }
  ])
  const overflowWindow = makeWindow([null, null])
  fullWindow.slots[2] = { name: 'emerald', type: 2, count: 8 }
  overflowWindow.slots[2] = { name: 'emerald', type: 2, count: 8 }

  const opened = []
  let converted = false
  bot.findBlocks = options => {
    assert.equal(options.maxDistance, 48)
    assert.equal(options.count, Number.MAX_SAFE_INTEGER)
    assert.equal(options.matching({ name: 'chest' }), true)
    assert.equal(options.matching({ name: 'stone' }), false)
    return [overflow]
  }
  controller.openChest = async position => {
    opened.push(controller.chestPositionKey(position))
    const window = position.x === primary.x ? fullWindow : overflowWindow
    controller.window = window
    bot.currentWindow = window
    return window
  }
  controller.closeOwnedWindow = () => {
    controller.window = null
    bot.currentWindow = null
  }
  controller.transferFromOpenChest = async (window, emeraldOnly) => {
    assert.equal(emeraldOnly, true)
    window.slots[0] = { name: 'emerald', type: 2, count: 8 }
    window.slots[2] = null
    slots[9] = null
    return { moved: 1, blocked: 0 }
  }
  controller.convertFullEmeraldChestToBlocks = async () => { converted = true }

  await controller.depositEmeralds()

  assert.deepEqual(opened, ['1,2,3', '4,5,6'])
  assert.equal(overflowWindow.slots[0].name, 'emerald')
  assert.equal(slots[9], null)
  assert.equal(converted, false)
})

test('block chest completion requires every chest slot to contain a full emerald-block stack', () => {
  const { controller } = controllerFixture()
  const window = {
    inventoryStart: 2,
    slots: [
      { name: 'emerald_block', count: 64, stackSize: 64 },
      { name: 'emerald_block', count: 64, stackSize: 64 }
    ]
  }

  assert.equal(controller.chestFullWithEmeraldBlocks(window), true)
  window.slots[1].count = 63
  assert.equal(controller.chestFullWithEmeraldBlocks(window), false)
  window.slots[1] = null
  assert.equal(controller.chestFullWithEmeraldBlocks(window), false)
})

test('a completed block chest stops Auto Emerald without requiring emeralds in inventory', async () => {
  const { bot, controller } = controllerFixture({
    depositChest: { x: 1, y: 2, z: 3 }
  })
  const window = {
    inventoryStart: 2,
    slots: [
      { name: 'emerald_block', count: 64, stackSize: 64 },
      { name: 'emerald_block', count: 64, stackSize: 64 },
      ...bot.inventory.slots.slice(9, 45)
    ],
    close() { bot.currentWindow = null }
  }
  controller.active = true
  controller.abortController = new AbortController()
  controller.openChest = async () => {
    controller.window = window
    bot.currentWindow = window
    return window
  }

  await controller.depositEmeralds()

  assert.equal(controller.stopRequested, true)
  assert.equal(controller.phase, 'emerald block chest is full')
})
