const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const {
  DEFAULT_CONFIG,
  FusionLobbyController,
  findMenuEntry,
  itemSearchText,
  windowEntries,
  windowTitle
} = require('../src/modules/fusion-lobby')

function point(x, y, z) {
  return { x, y, z }
}

function makeWindow({ targetSlot = 11, targetDisplay = 'PVP PRACTICE', includeTarget = true } = {}) {
  const slots = Array(63).fill(null)
  if (includeTarget) {
    slots[targetSlot] = {
      name: 'player_head',
      displayName: targetDisplay,
      customName: { text: targetDisplay },
      count: 1,
      components: []
    }
  }
  slots[27] = { name: 'black_stained_glass_pane', displayName: '', count: 1 }
  return {
    title: { text: 'SERVER SELECTOR' },
    inventoryStart: 27,
    slots
  }
}

// Fusion's DeluxeMenus GUIs arrive as raw prismarine-nbt with one text node
// per character, exactly as captured from the live server. These helpers keep
// the regression honest instead of testing only friendly string components.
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

function liveFusionWindow() {
  const title = nbtChatLine('ꜱᴇʀᴠᴇʀ ꜱᴇʟᴇᴄᴛᴏʀ')
  const practiceName = nbtChatLine('⚔ ᴘᴠᴘ ᴘʀᴀᴄᴛɪᴄᴇ ⚔')
  const slots = Array(63).fill(null)
  slots[11] = {
    name: 'player_head',
    displayName: 'Player Head',
    customName: practiceName,
    components: [
      { type: 'custom_name', data: practiceName },
      { type: 'lore', data: [nbtChatLine('⚔ ᴄᴏᴍᴘᴇᴛɪᴛɪᴠᴇ ᴘᴠᴘ')] }
    ]
  }
  return { title, inventoryStart: 27, slots }
}

function makeBot(options = {}) {
  const bot = new EventEmitter()
  const compassSlot = options.compassSlot ?? 40
  const compassItems = options.compassItems || [{
    name: 'compass',
    displayName: 'GAMEMODE SELECTOR',
    customName: { text: 'GAMEMODE SELECTOR' },
    slot: compassSlot,
    count: 1
  }]

  bot.entity = { position: point(10000, 100, 10000), yaw: 0, pitch: 0 }
  bot.entities = {}
  bot.game = { dimension: 'minecraft:overworld' }
  bot.currentWindow = null
  bot.quickBarSlot = 0
  bot.heldItem = null
  bot.activations = 0
  bot.clicks = []
  bot.closedWindows = []
  bot.scoreboard = {
    sidebar: {
      title: 'FUSION NETWORK',
      items: [
        { name: 'line-1', displayName: { text: 'SERVER: LOBBY' } },
        { name: 'line-2', displayName: { text: 'Players: 55' } }
      ]
    }
  }
  bot.scoreboards = { sidebar: bot.scoreboard.sidebar }
  bot._client = new EventEmitter()

  bot.setQuickBarSlot = slot => {
    bot.quickBarSlot = slot
    bot.heldItem = compassItems.find(item => item.slot === slot + 36) || bot.heldItem
  }
  bot.activateItem = () => {
    bot.activations += 1
    if (options.window) {
      setTimeout(() => {
        bot.currentWindow = options.window
        bot.emit('windowOpen', options.window)
      }, options.windowOpenDelayMs ?? 2)
    }
  }
  bot.clickWindow = async slot => {
    bot.clicks.push(slot)
    const window = bot.currentWindow
    bot.currentWindow = null
    if (window) bot.emit('windowClose', window)
    if (options.transferOnClick !== false) {
      setTimeout(() => {
        bot.entity.position = point(200, 80, 200)
        bot.game.dimension = 'minecraft:the_nether'
        if (options.removeCompass !== false) compassItems.length = 0
        bot.scoreboard.sidebar.items = [
          { name: 'line-1', displayName: { text: 'PVP PRACTICE' } }
        ]
        bot.emit('spawn')
      }, options.transferDelayMs ?? 20)
    }
  }
  bot.closeWindow = window => {
    bot.closedWindows.push(window)
    bot.currentWindow = null
    bot.emit('windowClose', window)
  }

  const inventory = {
    items: () => compassItems,
    equipHand: async item => {
      bot.heldItem = item
      if (item.slot >= 36 && item.slot <= 44) bot.quickBarSlot = item.slot - 36
      return true
    }
  }

  return { bot, inventory, compassItems }
}

function testConfig(overrides = {}) {
  return {
    enabled: true,
    hosts: ['fusion-network.xyz'],
    initialDelayMs: 5,
    pollIntervalMs: 10,
    retryCooldownMs: 20,
    maxAttempts: 2,
    ...overrides,
    compass: {
      ...DEFAULT_CONFIG.compass,
      equipDelayMinMs: 1,
      equipDelayMaxMs: 2,
      openDelayMinMs: 1,
      openDelayMaxMs: 2,
      ...(overrides.compass || {})
    },
    selector: {
      ...DEFAULT_CONFIG.selector,
      clickDelayMinMs: 1,
      clickDelayMaxMs: 2,
      windowTimeoutMs: 200,
      windowCheckIntervalMs: 3,
      transferTimeoutMs: 500,
      transferSettleMs: 5,
      transferMinMs: 1,
      ...(overrides.selector || {})
    }
  }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('test state did not advance')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('uses the requested human delay ranges and selector slots', () => {
  assert.equal(DEFAULT_CONFIG.compass.equipDelayMinMs, 200)
  assert.equal(DEFAULT_CONFIG.compass.equipDelayMaxMs, 400)
  assert.equal(DEFAULT_CONFIG.selector.clickDelayMinMs, 250)
  assert.equal(DEFAULT_CONFIG.selector.clickDelayMaxMs, 450)
  assert.equal(DEFAULT_CONFIG.compass.preferredHotbarIndex, 4)
  assert.equal(DEFAULT_CONFIG.selector.targetSlot, 11)
  assert.ok(DEFAULT_CONFIG.selector.windowTimeoutMs >= 12000,
    'the live DeluxeMenus selector can open several seconds late')
})

test('is disabled outside the configured Fusion host', () => {
  const { bot, inventory } = makeBot()
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'benchmark.playwithbao.com',
    log: () => {}
  })

  assert.equal(lobby.start(), false)
  bot.emit('spawn')
  assert.equal(bot.activations, 0)
  assert.equal(lobby.state, 'DISABLED')
  lobby.stop('test complete')
})

test('finds PVP PRACTICE by display name and prefers slot 11', () => {
  const window = makeWindow({ targetSlot: 15 })
  window.slots[11] = {
    name: 'player_head',
    displayName: 'PVP PRACTICE',
    customName: { text: 'PVP PRACTICE' }
  }
  assert.match(itemSearchText(window.slots[11]), /pvp practice/)
  assert.deepEqual(windowEntries(window).map(entry => entry.slot), [11, 15])
  assert.equal(findMenuEntry(window, 'pvp practice', 11).slot, 11)

  const dynamic = makeWindow({ targetSlot: 15 })
  assert.equal(findMenuEntry(dynamic, 'pvp practice', 11).slot, 15)
})

test('matches live raw-NBT small-capital titles and PVP PRACTICE labels', () => {
  const window = liveFusionWindow()
  assert.equal(windowTitle(window), 'server selector')
  assert.match(itemSearchText(window.slots[11]), /pvp practice/)
  const target = findMenuEntry(window, 'pvp practice', 11)
  assert.equal(target.slot, 11)
})

test('selects the preferred hotbar-5 GAMEMODE SELECTOR compass and clicks PVP PRACTICE', async () => {
  const window = makeWindow()
  const { bot, inventory } = makeBot({
    window,
    compassItems: [
      { name: 'compass', displayName: 'Compass', slot: 10, count: 1 },
      {
        name: 'compass',
        displayName: 'GAMEMODE SELECTOR',
        customName: { text: 'GAMEMODE SELECTOR' },
        slot: 40,
        count: 1
      }
    ]
  })
  const ready = []
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })
  bot.on('fusionLobbyReady', status => ready.push(status))
  assert.equal(lobby.start(), true)

  bot.emit('spawn')
  await waitFor(() => bot.clicks.length === 1)
  assert.equal(bot.activations, 1)
  assert.equal(bot.quickBarSlot, 4)
  assert.deepEqual(bot.clicks, [11])

  await waitFor(() => lobby.state === 'COMPLETE')
  assert.equal(ready.length, 1)
  assert.equal(ready[0].attempts, 0)
  assert.equal(lobby.status().completedSpawnCount, 2)
  lobby.stop('test complete')
})

test('matches a dynamic PVP PRACTICE slot when the icon is not in slot 11', async () => {
  const window = makeWindow({ targetSlot: 15, targetDisplay: 'PVP PRACTICE - CLICK TO JOIN' })
  const { bot, inventory } = makeBot({ window })
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  lobby.start()
  bot.emit('spawn')
  await waitFor(() => bot.clicks.length === 1)
  assert.deepEqual(bot.clicks, [15])
  lobby.stop('test complete')
})

test('adopts a SERVER SELECTOR that opens after the previous attempt timed out', async () => {
  const window = makeWindow()
  const { bot, inventory } = makeBot({
    window,
    windowOpenDelayMs: 400
  })
  const lobby = new FusionLobbyController(bot, testConfig({
    maxAttempts: 1,
    retryCooldownMs: 5000,
    selector: { windowTimeoutMs: 60 }
  }), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  lobby.start()
  bot.emit('spawn')
  await waitFor(() => lobby.state === 'PAUSED')
  await waitFor(() => bot.clicks.length === 1)
  assert.deepEqual(bot.clicks, [11])
  lobby.stop('test complete')
})

test('does not right-click when the compass never reaches the held slot', async () => {
  const window = makeWindow()
  const { bot, inventory } = makeBot({ window })
  inventory.equipHand = async () => true
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  lobby.start()
  bot.emit('spawn')
  await waitFor(() => /compass is not in hand/.test(lobby.lastError))
  assert.equal(bot.activations, 0)
  lobby.stop('test complete')
})

test('does not click a selector without PVP PRACTICE and closes the window for a retry', async () => {
  const window = makeWindow({ includeTarget: false })
  const { bot, inventory } = makeBot({ window, transferOnClick: false })
  const lobby = new FusionLobbyController(bot, testConfig({
    selector: { windowTimeoutMs: 60 }
  }), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  lobby.start()
  bot.emit('spawn')
  await waitFor(() => bot.closedWindows.length === 1)
  assert.equal(bot.clicks.length, 0)
  assert.equal(lobby.state, 'ARMED')
  assert.match(lobby.lastError, /PVP PRACTICE|timed out/)
  lobby.stop('test complete')
})

test('waits for the lobby scoreboard and does not navigate in PvP Practice', async () => {
  const window = makeWindow()
  const { bot, inventory, compassItems } = makeBot({ window })
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  compassItems.length = 0
  bot.scoreboard.sidebar.items = [{ name: 'line-1', displayName: { text: 'PVP PRACTICE' } }]
  lobby.start()
  bot.emit('spawn')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(bot.activations, 0)
  assert.equal(bot.clicks.length, 0)
  lobby.stop('test complete')
})

test('rearms only after a new lobby spawn following a completed transfer', async () => {
  const window = makeWindow()
  const { bot, inventory, compassItems } = makeBot({ window })
  const lobby = new FusionLobbyController(bot, testConfig(), inventory, {
    host: 'fusion-network.xyz',
    log: () => {}
  })

  lobby.start()
  bot.emit('spawn')
  await waitFor(() => lobby.state === 'COMPLETE')
  const firstClicks = bot.clicks.length
  assert.equal(firstClicks, 1)

  // Returning to the lobby starts with a fresh spawn and a new selector.
  compassItems.push({
    name: 'compass',
    displayName: 'GAMEMODE SELECTOR',
    customName: { text: 'GAMEMODE SELECTOR' },
    slot: 40,
    count: 1
  })
  bot.scoreboard.sidebar.items = [{ name: 'line-1', displayName: { text: 'SERVER: LOBBY' } }]
  const nextWindow = makeWindow()
  bot.activations = 0
  bot.activateItem = () => {
    bot.activations += 1
    setTimeout(() => {
      bot.currentWindow = nextWindow
      bot.emit('windowOpen', nextWindow)
    }, 2)
  }
  bot.clickWindow = async slot => {
    bot.clicks.push(slot)
    const current = bot.currentWindow
    bot.currentWindow = null
    if (current) bot.emit('windowClose', current)
  }
  bot.emit('spawn')
  await waitFor(() => bot.clicks.length === firstClicks + 1)
  assert.equal(bot.activations, 1)
  lobby.stop('test complete')
})
