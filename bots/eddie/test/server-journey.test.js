const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const {
  PREMIUM_PROMPT,
  ServerJourney,
  menuEntries,
  premiumNoAction
} = require('../src/modules/server-journey')

function premiumMessage(noEvent = { action: 'run_command', value: '/premium no' }) {
  return {
    toJSON: () => ({
      text: '',
      extra: [
        { text: PREMIUM_PROMPT },
        { text: ' Yes', clickEvent: { action: 'run_command', value: '/premium yes' } },
        { text: ' No', clickEvent: noEvent }
      ]
    })
  }
}

function menu(title, label, slot) {
  const slots = Array(45).fill(null)
  slots[slot] = {
    name: 'paper',
    displayName: label,
    nbt: { value: { display: { value: { Lore: { value: ['Click to join'] } } } } }
  }
  return { title, inventoryStart: 9, slots }
}

function point(x, y, z) {
  return {
    x, y, z,
    distanceTo(other) {
      return Math.hypot(this.x - other.x, this.y - other.y, this.z - other.z)
    },
    offset(dx, dy, dz) {
      return point(this.x + dx, this.y + dy, this.z + dz)
    }
  }
}

function makeBot() {
  const bot = new EventEmitter()
  bot.entity = { position: point(0, 0, 0) }
  bot.entities = {}
  bot.currentWindow = null
  bot.commands = []
  bot.clicks = []
  bot.activations = 0
  bot.activatedEntities = []
  bot.chat = command => bot.commands.push(command)
  bot.activateItem = () => { bot.activations += 1 }
  bot.activateEntity = entity => bot.activatedEntities.push(entity)
  bot.lookAt = async () => {}
  bot.clickWindow = async slot => {
    bot.clicks.push(slot)
    const closed = bot.currentWindow
    bot.currentWindow = null
    bot.emit('windowClose', closed)
  }
  return bot
}

async function waitFor(predicate) {
  const deadline = Date.now() + 1500
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('test state did not advance')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('requires a single verified run_command on the exact No option', () => {
  assert.deepEqual(premiumNoAction(premiumMessage()), { matched: true, command: '/premium no' })
  assert.equal(premiumNoAction(premiumMessage({ action: 'suggest_command', value: '/premium no' })).command, undefined)
  assert.equal(premiumNoAction({ text: PREMIUM_PROMPT }).command, undefined)
  assert.equal(premiumNoAction({ text: 'Are you using a premium account? extra' }).matched, true)
  assert.equal(premiumNoAction({ text: 'Welcome' }).matched, false)
})

test('matches menu entries only from displayed metadata in container slots', () => {
  const window = menu('Server Selector', 'PvP Practice', 4)
  window.slots[12] = { name: 'paper', displayName: 'Manhunt Kit' }
  assert.deepEqual(menuEntries(window, 'pvp practice').map(entry => entry.slot), [4])
  assert.deepEqual(menuEntries(menu('Server Selector', 'PvP Practice', 12), 'pvp practice'), [])
})

test('pauses for manual handling when the No action is missing or not executable', () => {
  const bot = makeBot()
  const logs = []
  const journey = new ServerJourney(bot, { items: () => [] }, {}, {
    log: (state, reason) => logs.push({ state, reason })
  })

  journey.start()
  journey.handleMessage(premiumMessage({ action: 'suggest_command', value: '/premium no' }))
  assert.equal(journey.state, 'STOPPED')
  assert.deepEqual(bot.commands, [])
  assert.match(logs.at(-1).reason, /manual handling/)
})

test('handles a login prompt that arrives before the premium prompt', async () => {
  const bot = makeBot()
  const inventory = {
    items: () => [{ name: 'compass', slot: 0 }],
    equipHand: async () => true
  }
  const authActions = []
  const journey = new ServerJourney(bot, inventory, { timeoutMs: 2000, pollIntervalMs: 5 }, {
    sendAuth: action => { authActions.push(action); return true }
  })

  journey.start()
  journey.handleMessage({ toString: () => 'Use the command /login <password>.' })
  assert.deepEqual(authActions, ['login'])
  bot.emit('spawn')
  journey.handleMessage({ toString: () => 'Your login session has been continued.' })
  bot.emit('spawn')
  journey.setStartupReady()
  await waitFor(() => journey.state === 'WAIT_SERVER_SELECTOR' && bot.activations === 1)
  journey.stop('test complete')
})

test('uses the named PvP Practice NPC when the selector window does not open', async () => {
  const bot = makeBot()
  const npc = {
    type: 'mob',
    name: 'villager',
    displayName: 'Villager',
    metadata: [{ text: 'PvP Practice' }],
    position: point(2, 0, 0),
    isValid: true
  }
  bot.entities.npc = npc
  const inventory = {
    items: () => [{ name: 'compass', slot: 0 }],
    equipHand: async () => true
  }
  const logs = []
  const journey = new ServerJourney(bot, inventory, { timeoutMs: 60, pollIntervalMs: 5 }, {
    sendAuth: () => true,
    log: (state, reason) => logs.push({ state, reason })
  })

  journey.start()
  journey.handleMessage({ toString: () => 'Use the command /login <password>.' })
  journey.handleMessage({ toString: () => 'You are now logged in' })
  bot.emit('spawn')
  journey.setStartupReady()
  await waitFor(() => journey.state === 'WAIT_SERVER_SELECTOR' && bot.activations === 1)
  await waitFor(() => journey.state === 'WAIT_PRACTICE_TRANSITION' && bot.activatedEntities.length === 1)
  assert.equal(bot.activatedEntities[0], npc)
  assert.ok(logs.some(entry => entry.reason.includes('right-clicked verified PvP Practice NPC')))

  bot.emit('spawn')
  await waitFor(() => journey.state === 'WAIT_MANHUNT_SELECTOR' && bot.activations === 2)
  journey.stop('test complete')
})

test('resolves a text-display nameplate to the nearby NPC entity', () => {
  const bot = makeBot()
  const npc = {
    type: 'player',
    name: 'player',
    username: 'network_npc',
    position: point(4, 0, 4),
    isValid: true
  }
  bot.entities.nameplate = {
    type: 'other',
    name: 'text_display',
    metadata: [{ text: 'PvP Practice - Click to Join' }],
    position: point(4, 2, 4),
    isValid: true
  }
  bot.entities.npc = npc
  const journey = new ServerJourney(bot, { items: () => [] })

  assert.equal(journey.findPracticeNpc(), npc)
})

test('waits through the lobby, PvP selector, Manhunt selector, and final map spawn', async () => {
  const bot = makeBot()
  const compass = { name: 'compass', slot: 0 }
  const inventory = {
    items: () => [compass],
    equipHand: async () => true
  }
  const authActions = []
  const journey = new ServerJourney(bot, inventory, { timeoutMs: 2000, pollIntervalMs: 5 }, {
    serverAuth: {},
    sendAuth: action => { authActions.push(action); return true }
  })

  journey.start()
  journey.handleMessage(premiumMessage())
  assert.deepEqual(bot.commands, ['/premium no'])
  assert.equal(journey.state, 'WAIT_REJOIN')
  journey.stop('test simulates the requested reconnect')

  const resumedJourney = new ServerJourney(bot, inventory, { timeoutMs: 2000, pollIntervalMs: 5 }, {
    resumeAfterPremium: true,
    serverAuth: {},
    sendAuth: action => { authActions.push(action); return true }
  })
  resumedJourney.start()
  assert.equal(resumedJourney.state, 'WAIT_AUTH_PROMPT')

  resumedJourney.handleMessage({ toString: () => 'Please use /login <password>' })
  assert.deepEqual(authActions, ['login'])
  resumedJourney.handleMessage({ toString: () => 'You are now logged in' })
  bot.emit('spawn')
  resumedJourney.setStartupReady()
  await waitFor(() => resumedJourney.state === 'WAIT_SERVER_SELECTOR' && bot.activations === 1)

  bot.currentWindow = menu('Shop', 'PvP Practice', 3)
  bot.emit('windowOpen', bot.currentWindow)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(resumedJourney.state, 'WAIT_SERVER_SELECTOR')
  assert.deepEqual(bot.clicks, [])

  bot.currentWindow = menu('Server Selector', '', 3)
  bot.emit('windowOpen', bot.currentWindow)
  setTimeout(() => { bot.currentWindow.slots[3].displayName = 'PvP Practice' }, 15)
  await waitFor(() => resumedJourney.state === 'WAIT_PRACTICE_TRANSITION' && bot.clicks.length === 1)
  bot.emit('spawn')
  await waitFor(() => resumedJourney.state === 'WAIT_MANHUNT_SELECTOR' && bot.activations === 2)

  bot.currentWindow = menu('MANHUNT', 'Manhunt Kit', 5)
  bot.emit('windowOpen', bot.currentWindow)
  await waitFor(() => resumedJourney.state === 'WAIT_MANHUNT_MENU' && bot.clicks.length === 2)

  bot.currentWindow = menu('MANHUNT KIT', 'Manhunt Kit', 7)
  bot.emit('windowOpen', bot.currentWindow)
  await waitFor(() => resumedJourney.state === 'WAIT_GAME_SPAWN' && bot.clicks.length === 3)
  bot.emit('spawn')

  assert.equal(resumedJourney.state, 'DONE')
  assert.deepEqual(bot.clicks, [3, 5, 7])
})

test('a newly opened Manhunt submenu is handled even without a windowClose event', async () => {
  const bot = makeBot()
  const inventory = { items: () => [{ name: 'compass', slot: 0 }], equipHand: async () => true }
  const journey = new ServerJourney(bot, inventory, { timeoutMs: 2000, pollIntervalMs: 5 }, {
    resumeAfterPremium: true,
    sendAuth: () => true
  })
  const originalClickWindow = bot.clickWindow
  bot.clickWindow = async slot => {
    if (slot === 5) {
      bot.clicks.push(slot)
      return
    }
    return originalClickWindow(slot)
  }

  journey.start()
  journey.handleMessage({ toString: () => 'Already logged in' })
  bot.emit('spawn')
  journey.setStartupReady()
  await waitFor(() => journey.state === 'WAIT_SERVER_SELECTOR' && bot.activations === 1)
  bot.currentWindow = menu('Server Selector', 'PvP Practice', 3)
  bot.emit('windowOpen', bot.currentWindow)
  await waitFor(() => journey.state === 'WAIT_PRACTICE_TRANSITION' && bot.clicks.length === 1)
  bot.emit('spawn')
  await waitFor(() => journey.state === 'WAIT_MANHUNT_SELECTOR' && bot.activations === 2)
  bot.currentWindow = menu('MANHUNT', 'Manhunt Kit', 5)
  bot.emit('windowOpen', bot.currentWindow)
  await waitFor(() => journey.state === 'WAIT_MANHUNT_MENU' && bot.clicks.length === 2)
  bot.currentWindow = menu('MANHUNT KIT', 'Manhunt Kit', 7)
  bot.emit('windowOpen', bot.currentWindow)
  await waitFor(() => journey.state === 'WAIT_GAME_SPAWN' && bot.clicks.length === 3)
  journey.stop('test complete')
})

test('pathfinds toward the verified PvP Practice NPC when it is beyond reach', async () => {
  const bot = makeBot()
  const npc = {
    type: 'mob', name: 'villager', displayName: 'Villager',
    metadata: [{ text: 'PvP Practice' }], position: point(12, 0, 0), isValid: true
  }
  bot.entities.npc = npc
  const goals = []
  bot.pathfinder = {
    setGoal(goal) {
      goals.push(goal)
      bot.entity.position = point(10, 0, 0)
    }
  }
  const inventory = { items: () => [{ name: 'compass', slot: 0 }], equipHand: async () => true }
  const journey = new ServerJourney(bot, inventory, { timeoutMs: 60, pollIntervalMs: 5 }, {
    resumeAfterPremium: true,
    sendAuth: () => true
  })

  journey.start()
  journey.handleMessage({ toString: () => 'Already logged in' })
  bot.emit('spawn')
  journey.setStartupReady()
  await waitFor(() => journey.state === 'WAIT_SERVER_SELECTOR' && bot.activations === 1)
  await waitFor(() => journey.state === 'WAIT_PRACTICE_TRANSITION' && bot.activatedEntities.length === 1)
  const movementGoals = goals.filter(Boolean)
  assert.equal(movementGoals.length, 1)
  assert.equal(movementGoals[0].constructor.name, 'GoalNear')
  assert.equal(bot.activatedEntities[0], npc)
  journey.stop('test complete')
})

test('register prompt wins over stale alreadyRegistered state and duplicate prompt is not resent', () => {
  const bot = makeBot()
  const journey = new ServerJourney(bot, { items: () => [] }, {}, {
    resumeAfterPremium: true,
    serverAuth: { alreadyRegistered: true },
    sendAuth: action => { bot.commands.push(action); return true }
  })

  journey.start()
  journey.handleMessage({ toString: () => 'Please /register <password> <password>' })
  journey.handleMessage({ toString: () => 'Please /register <password> <password>' })
  journey.stop('test complete')
  assert.deepEqual(bot.commands, ['register'])
})
