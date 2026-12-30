const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const {
  DEFAULT_CONFIG,
  FusionKitController,
  findConfirmEntry,
  findKitEntry,
  kitVariants,
  scoreKitEntry
} = require('../src/modules/fusion-kit')
const { itemSearchText, windowTitle } = require('../src/modules/fusion-lobby')

function nbtString(value) {
  return { type: 'string', value }
}

function nbtCompound(value) {
  return { type: 'compound', value }
}

function nbtList(elementType, value) {
  return { type: 'list', value: { type: elementType, value } }
}

function nbtChatLine(text) {
  return nbtCompound({
    extra: nbtList('compound', [...text].map(character => nbtCompound({
      text: nbtString(character)
    }))),
    text: nbtString('')
  })
}

function makeKitWindow({ kitSlot = 22, label = 'ᴍᴀɴʜᴜɴᴛ ᴋɪᴛ' } = {}) {
  const slots = Array(90).fill(null)
  slots[0] = { name: 'black_stained_glass_pane', displayName: '', count: 1 }
  slots[kitSlot] = {
    name: 'diamond_sword',
    displayName: 'Diamond Sword',
    customName: nbtChatLine(label),
    components: [
      { type: 'custom_name', data: nbtChatLine(label) },
      { type: 'lore', data: [nbtChatLine('ᴄʟɪᴄᴋ ᴛᴏ ꜱᴇʟᴇᴄᴛ')] }
    ],
    count: 1
  }
  return {
    title: nbtChatLine('ᴋɪᴛ ꜱᴇʟᴇᴄᴛᴏʀ'),
    inventoryStart: 54,
    slots
  }
}

function makeConfirmWindow({ equipSlot = 15, label = 'ᴄʟɪᴄᴋ ᴛᴏ ᴇǫᴜɪᴘ' } = {}) {
  const slots = Array(63).fill(null)
  slots[equipSlot] = {
    name: 'lime_stained_glass_pane',
    displayName: 'Lime Stained Glass Pane',
    customName: nbtChatLine(label),
    components: [{ type: 'custom_name', data: nbtChatLine(label) }],
    count: 1
  }
  slots[22] = {
    name: 'diamond_sword',
    displayName: 'Diamond Sword',
    customName: nbtChatLine('ᴍᴀɴʜᴜɴᴛ ᴋɪᴛ'),
    count: 1
  }
  return {
    title: nbtChatLine('ᴄᴏɴꜰɪʀᴍ ᴋɪᴛ'),
    inventoryStart: 27,
    slots
  }
}

function selectorItem(slot = 39, overrides = {}) {
  return {
    name: 'book',
    displayName: 'KIT SELECTOR',
    customName: nbtChatLine('ᴋɪᴛ ꜱᴇʟᴇᴄᴛᴏʀ'),
    slot,
    count: 1,
    ...overrides
  }
}

function replaceItems(target, items) {
  target.splice(0, target.length, ...items)
}

function makeBot(options = {}) {
  const bot = new EventEmitter()
  bot.username = options.username || 'K1c8375c'
  bot.quickBarSlot = 0
  bot.heldItem = null
  bot.currentWindow = null
  bot.activations = 0
  bot.clicks = []
  bot.closedWindows = []
  bot.entity = { position: options.position || { x: 0, y: 64, z: 0 } }
  bot.game = { dimension: options.dimension || 'minecraft:overworld' }

  const items = options.items || [selectorItem()]
  const selectorWindow = options.selectorWindow || null
  const confirmWindow = options.confirmWindow || null
  const kitSlot = options.kitSlot ?? 22
  const confirmSlot = options.confirmSlot ?? 15
  const kitItems = options.kitItems || [
    { name: 'diamond_sword', displayName: 'Diamond Sword', slot: 36, count: 1 },
    { name: 'golden_apple', displayName: 'Golden Apple', slot: 37, count: 64 },
    { name: 'ender_pearl', displayName: 'Ender Pearl', slot: 38, count: 16 }
  ]

  bot.setQuickBarSlot = slot => {
    bot.quickBarSlot = slot
    bot.heldItem = items.find(item => item.slot === slot + 36) || bot.heldItem
  }
  bot.activateItem = () => {
    bot.activations += 1
    if (!selectorWindow) return
    setTimeout(() => {
      if (!selectorWindow || bot.currentWindow) return
      bot.currentWindow = selectorWindow
      bot.emit('windowOpen', selectorWindow)
    }, options.windowOpenDelayMs ?? 2)
  }
  bot.clickWindow = async slot => {
    bot.clicks.push(slot)
    const window = bot.currentWindow
    if (window === selectorWindow && slot === kitSlot) {
      if (confirmWindow) {
        if (options.confirmAfterClose) {
          bot.currentWindow = null
          bot.emit('windowClose', window)
          setTimeout(() => {
            bot.currentWindow = confirmWindow
            bot.emit('windowOpen', confirmWindow)
          }, options.confirmOpenDelayMs ?? 40)
          return
        }
        setTimeout(() => {
          if (bot.currentWindow === selectorWindow) {
            bot.currentWindow = confirmWindow
            bot.emit('windowOpen', confirmWindow)
          }
        }, options.confirmOpenDelayMs ?? 2)
        return
      }
      if (!options.keepInventoryOnKit) replaceItems(items, kitItems)
      if (options.moveOnClick) bot.entity.position = options.moveTo || { x: 20, y: 64, z: 0 }
      if (!options.keepSelectorOpen) {
        bot.currentWindow = null
        bot.emit('windowClose', window)
      }
      return
    }
    if (window === confirmWindow && slot === confirmSlot) {
      if (!options.keepInventoryOnKit) replaceItems(items, kitItems)
      if (options.moveOnClick) bot.entity.position = options.moveTo || { x: 20, y: 64, z: 0 }
      if (!options.keepConfirmationOpen) {
        bot.currentWindow = null
        bot.emit('windowClose', window)
      }
    }
  }
  bot.closeWindow = window => {
    if (!window) return
    bot.closedWindows.push(window)
    if (bot.currentWindow === window) bot.currentWindow = null
    bot.emit('windowClose', window)
  }

  const inventory = {
    isMending: Boolean(options.isMending),
    items: () => items,
    equipHand: async item => {
      if (item.slot >= 36 && item.slot <= 44) {
        bot.quickBarSlot = item.slot - 36
        bot.heldItem = item
        return true
      }
      // Emulate mineflayer's equip-to-hand swap: the stack moves into the
      // selected hotbar slot and the old hotbar stack takes its place.
      const destination = 36 + bot.quickBarSlot
      const existing = items.find(entry => entry.slot === destination)
      if (existing) existing.slot = item.slot
      item.slot = destination
      bot.heldItem = item
      return true
    }
  }

  return { bot, inventory, items, kitItems, selectorWindow, confirmWindow }
}

function testConfig(overrides = {}) {
  return {
    enabled: true,
    hosts: ['fusion-network.xyz'],
    startDelayMs: 1,
    maxAttempts: 2,
    retryCooldownMs: 1,
    targetKit: 'MANHUNT KIT',
    ...overrides,
    selector: {
      ...DEFAULT_CONFIG.selector,
      equipDelayMinMs: 0,
      equipDelayMaxMs: 0,
      openDelayMinMs: 0,
      openDelayMaxMs: 0,
      openCheckDelayMs: 5,
      windowTimeoutMs: 400,
      windowCheckIntervalMs: 5,
      itemWaitMs: 80,
      itemPollMs: 5,
      ...(overrides.selector || {})
    },
    kit: {
      ...DEFAULT_CONFIG.kit,
      clickDelayMinMs: 0,
      clickDelayMaxMs: 0,
      findTimeoutMs: 300,
      resultTimeoutMs: 400,
      ...(overrides.kit || {})
    },
    confirm: {
      ...DEFAULT_CONFIG.confirm,
      clickDelayMinMs: 0,
      clickDelayMaxMs: 0,
      windowTimeoutMs: 300,
      closeTimeoutMs: 300,
      closeGraceMs: 20,
      ...(overrides.confirm || {})
    },
    inventory: {
      ...DEFAULT_CONFIG.inventory,
      settleMs: 10,
      timeoutMs: 300,
      pollIntervalMs: 5,
      ...(overrides.inventory || {})
    }
  }
}

async function waitFor(predicate, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('test state did not advance')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('defaults match the requested kit-selector delays and hotbar slot', () => {
  assert.equal(DEFAULT_CONFIG.targetKit, 'MANHUNT KIT')
  assert.equal(DEFAULT_CONFIG.startDelayMs, 2500)
  assert.equal(DEFAULT_CONFIG.selector.preferredHotbarIndex, 3)
  assert.deepEqual(DEFAULT_CONFIG.selector.preferredHotbarIndices, [3, 0])
  assert.equal(DEFAULT_CONFIG.selector.equipDelayMinMs, 200)
  assert.equal(DEFAULT_CONFIG.selector.equipDelayMaxMs, 400)
  assert.equal(DEFAULT_CONFIG.kit.clickDelayMinMs, 250)
  assert.equal(DEFAULT_CONFIG.kit.clickDelayMaxMs, 450)
  assert.equal(DEFAULT_CONFIG.confirm.clickDelayMinMs, 200)
  assert.equal(DEFAULT_CONFIG.confirm.clickDelayMaxMs, 350)
})

test('is disabled outside the configured Fusion host', () => {
  const { bot, inventory } = makeBot()
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'benchmark.playwithbao.com',
    log: () => {}
  })

  assert.equal(controller.start(), false)
  assert.equal(controller.active, false)
  assert.equal(controller.state, 'DISABLED')
  controller.stop('test complete')
})

test('matches MANHUNT KIT through live raw-NBT small capitals and lore', () => {
  const window = makeKitWindow()
  assert.equal(windowTitle(window), 'kit selector')
  assert.match(itemSearchText(window.slots[22]), /manhunt kit/)
  assert.ok(kitVariants('MANHUNT KIT', { manhunt: ['manhunt kit'] }).includes('manhuntkit'))
  assert.ok(scoreKitEntry(window.slots[22], 'MANHUNT KIT', {}) >= 100)

  const entry = findKitEntry(window, 'MANHUNT KIT')
  assert.equal(entry.slot, 22)
  assert.equal(entry.matched, true)
  assert.equal(entry.fallback, false)
})

test('uses the configured grid slot only when no kit label matches', () => {
  const window = makeKitWindow({ label: 'ᴄʟɪᴄᴋ ᴛᴏ ꜱᴇʟᴇᴄᴛ' })
  window.slots[31] = { name: 'diamond_sword', displayName: 'Diamond Sword', count: 1 }

  const dynamic = findKitEntry(window, 'MANHUNT KIT')
  assert.equal(dynamic, null)
  const fallback = findKitEntry(window, 'MANHUNT KIT', { targetSlot: 31 })
  assert.equal(fallback.slot, 31)
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.matched, false)
})

test('prefers a named confirmation control over the configured fallback slot', () => {
  const window = makeConfirmWindow({ equipSlot: 11 })
  const entry = findConfirmEntry(window, 'MANHUNT KIT', {
    phrases: ['click to equip', 'equip'],
    slot: 15
  })
  assert.equal(entry.slot, 11)
  assert.equal(entry.matched, true)
})

test('confirmation slot fallback and single-entry fallback both work', () => {
  const window = makeConfirmWindow()
  window.slots[15] = { name: 'lime_stained_glass_pane', displayName: '', count: 1 }
  const fallback = findConfirmEntry(window, 'UNRELATED KIT', {
    phrases: ['equip'],
    slot: 15,
    onlyEntryFallback: false
  })
  assert.equal(fallback.slot, 15)
  assert.equal(fallback.fallback, true)

  const single = makeConfirmWindow({ label: 'ʀᴇᴀᴅʏ' })
  single.slots[22] = null
  const only = findConfirmEntry(single, 'UNRELATED KIT', { phrases: ['equip'] })
  assert.equal(only.slot, 15)
  assert.equal(only.fallback, true)
})

test('resolves per-bot kits first, then per-mode kits, then the fleet default', () => {
  const { bot, inventory } = makeBot()
  const configured = new FusionKitController(bot, testConfig({
    botKits: { k1c8375c: 'MACE' },
    modeKits: { smp: 'SMP' }
  }), inventory, {
    host: 'fusion-network.xyz',
    getMode: () => 'smp',
    log: () => {}
  })
  assert.equal(configured.resolveTargetKit(), 'MACE')

  const byMode = new FusionKitController(bot, testConfig({
    modeKits: { smp: 'SMP' }
  }), inventory, {
    host: 'fusion-network.xyz',
    getMode: () => 'smp',
    log: () => {}
  })
  assert.equal(byMode.resolveTargetKit(), 'SMP')

  const fallback = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    getMode: () => 'mixed',
    log: () => {}
  })
  assert.equal(fallback.resolveTargetKit(), 'MANHUNT KIT')
})

test('opens hotbar-4 KIT SELECTOR, clicks the kit, and hand off after inventory changes', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({ selectorWindow: window })
  const ready = []
  const failed = []
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  bot.on('fusionKitReady', status => ready.push(status))
  bot.on('fusionKitFailed', status => failed.push(status))
  assert.equal(controller.start(), true)

  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.equal(bot.activations, 1)
  assert.equal(bot.quickBarSlot, 3)
  assert.deepEqual(bot.clicks, [22])
  assert.equal(controller.inventoryChanged, true)
  assert.equal(controller.verifiedBy, 'inventory')
  assert.equal(ready.length, 1)
  assert.equal(failed.length, 0)
  assert.equal(ready[0].targetKit, 'manhunt kit')
  assert.equal(ready[0].kit.slot, 22)
  assert.equal(ready[0].kit.matched, true)
  controller.stop('test complete')
})

test('accepts a confirmed arena transfer when a queued kit leaves the inventory unchanged', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    keepInventoryOnKit: true,
    moveOnClick: true
  })
  const ready = []
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  bot.on('fusionKitReady', status => ready.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.equal(controller.inventoryChanged, false)
  assert.equal(controller.verifiedBy, 'transfer')
  assert.ok(controller.movedDistance >= 8)
  assert.equal(ready[0].verifiedBy, 'transfer')
  controller.stop('test complete')
})

test('fails when the GUI closes with neither kit items nor a transfer', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    keepInventoryOnKit: true
  })
  const controller = new FusionKitController(bot, testConfig({
    maxAttempts: 1,
    inventory: { timeoutMs: 120 }
  }), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  const failed = []
  bot.on('fusionKitFailed', status => failed.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'FAILED')

  assert.equal(failed.length, 1)
  assert.match(failed[0].lastError, /no transfer was observed/)
  controller.stop('test complete')
})

test('finds the live recovery_compass selector in hotbar 1 when its label is missing', async () => {
  const window = makeKitWindow()
  const liveSelector = selectorItem(36, {
    name: 'recovery_compass',
    displayName: '',
    customName: null
  })
  const { bot, inventory } = makeBot({
    items: [liveSelector],
    selectorWindow: window
  })
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.equal(bot.quickBarSlot, 0)
  assert.deepEqual(bot.clicks, [22])
  controller.stop('test complete')
})

test('clicks the equip control in a confirmation sub-menu', async () => {
  const window = makeKitWindow()
  const confirmation = makeConfirmWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    confirmWindow: confirmation
  })
  const ready = []
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  bot.on('fusionKitReady', status => ready.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.deepEqual(bot.clicks, [22, 15])
  assert.equal(ready.length, 1)
  assert.equal(ready[0].confirm.slot, 15)
  controller.stop('test complete')
})

test('adopts a MANHUNT-style sub-menu that opens after the selector closes', async () => {
  const window = makeKitWindow()
  const confirmation = makeConfirmWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    confirmWindow: confirmation,
    confirmAfterClose: true,
    confirmOpenDelayMs: 40
  })
  const ready = []
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  bot.on('fusionKitReady', status => ready.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.deepEqual(bot.clicks, [22, 15])
  assert.equal(controller.verifiedBy, 'inventory')
  assert.equal(ready.length, 1)
  controller.stop('test complete')
})

test('closes a selector that stays open after applying the kit', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    keepSelectorOpen: true
  })
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.deepEqual(bot.closedWindows, [window])
  assert.equal(controller.inventoryChanged, true)
  controller.stop('test complete')
})

test('equips a selector from the main inventory and verifies the swapped hand item', async () => {
  const item = selectorItem(20)
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({
    items: [item, { name: 'iron_sword', displayName: 'Iron Sword', slot: 36, count: 1 }],
    selectorWindow: window
  })
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'COMPLETE')

  assert.equal(bot.heldItem.name, 'book')
  assert.equal(bot.heldItem.slot, 36)
  assert.equal(bot.activations, 1)
  controller.stop('test complete')
})

test('does not click a container before the selector is actually held', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({ selectorWindow: window })
  // Simulate a stale equip that reports success without moving the item.
  inventory.equipHand = async () => true
  const controller = new FusionKitController(bot, testConfig({
    maxAttempts: 1,
    selector: { itemWaitMs: 30 }
  }), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  const failed = []
  bot.on('fusionKitFailed', status => failed.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'FAILED')

  assert.equal(bot.activations, 0)
  assert.deepEqual(bot.clicks, [])
  assert.equal(failed.length, 1)
  assert.match(failed[0].lastError, /not in hand|not found/)
  controller.stop('test complete')
})

test('retries a missing selector and reports failure after the attempt limit', async () => {
  const { bot, inventory } = makeBot({ items: [] })
  const controller = new FusionKitController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  const failed = []
  bot.on('fusionKitFailed', status => failed.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'FAILED')

  assert.equal(controller.attempts, 2)
  assert.equal(failed.length, 1)
  assert.match(failed[0].lastError, /KIT SELECTOR item was not found/)
  controller.stop('test complete')
})

test('waits while mending owns the hand instead of clicking the selector', async () => {
  const window = makeKitWindow()
  const { bot, inventory } = makeBot({
    selectorWindow: window,
    isMending: true
  })
  const controller = new FusionKitController(bot, testConfig({
    maxAttempts: 1,
    retryCooldownMs: 1
  }), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  const failed = []
  bot.on('fusionKitFailed', status => failed.push(status))

  controller.start()
  controller.begin('test')
  await waitFor(() => controller.state === 'FAILED')

  assert.equal(bot.activations, 0)
  assert.match(failed[0].lastError, /mending owns the hand/)
  controller.stop('test complete')
})
