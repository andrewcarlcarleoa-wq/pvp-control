const { goals } = require('mineflayer-pathfinder')
const { entityDistance, sleep } = require('./util')

const PREMIUM_PROMPT = 'Are you using a premium account?'
const TERMINAL_STATES = new Set(['DONE', 'STOPPED', 'DISABLED'])

function normalizedText(value) {
  return String(value || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function chatJson(message) {
  if (message && typeof message.toJSON === 'function') return message.toJSON()
  return message?.json || message
}

function collectChatText(value, output = []) {
  if (typeof value === 'string') {
    output.push(value)
    return output
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectChatText(entry, output)
    return output
  }
  if (!value || typeof value !== 'object') return output

  if (typeof value.text === 'string') output.push(value.text)
  if (typeof value.translate === 'string') output.push(value.translate)
  for (const key of ['extra', 'with', 'content', 'contents']) {
    if (value[key] !== undefined) collectChatText(value[key], output)
  }
  return output
}

function collectNoClickEvents(value, events = []) {
  if (Array.isArray(value)) {
    for (const entry of value) collectNoClickEvents(entry, events)
    return events
  }
  if (!value || typeof value !== 'object') return events

  if (typeof value.text === 'string' && normalizedText(value.text) === 'no' && value.clickEvent) {
    events.push(value.clickEvent)
  }
  for (const key of ['extra', 'with', 'content', 'contents']) {
    if (value[key] !== undefined) collectNoClickEvents(value[key], events)
  }
  return events
}

function premiumNoAction(message, fallbackText = '') {
  const json = chatJson(message)
  const text = collectChatText(json).join(' ') || fallbackText
  if (!normalizedText(text).includes(normalizedText(PREMIUM_PROMPT))) {
    return { matched: false }
  }

  const events = collectNoClickEvents(json)
  if (events.length !== 1) {
    return { matched: true, reason: 'Expected exactly one clickable No option in the prompt component' }
  }

  const event = events[0]
  if (event.action !== 'run_command' || typeof event.value !== 'string' ||
      !event.value.startsWith('/') || /[\r\n\u0000]/.test(event.value) || event.value.length > 256) {
    return { matched: true, reason: 'The No option does not contain a safe run_command action' }
  }

  return { matched: true, command: event.value }
}

function authActionFromText(text, config = {}) {
  const lower = normalizedText(text)
  const loginPatterns = config.loginPatterns || ['/login', 'login password', 'please login', 'use /login']
  const registerPatterns = config.registerPatterns || ['/register', 'register password', 'please register', 'use /register']

  if (loginPatterns.some(pattern => lower.includes(normalizedText(pattern)))) return 'login'
  if (registerPatterns.some(pattern => lower.includes(normalizedText(pattern)))) return 'register'
  return null
}

function collectItemText(value, output = []) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object') {
        collectItemText(parsed, output)
        return output
      }
    } catch (_) {}
    output.push(value)
    return output
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectItemText(entry, output)
    return output
  }
  if (!value || typeof value !== 'object') return output

  if (typeof value.text === 'string') output.push(value.text)
  for (const key of ['extra', 'with', 'value', 'data', 'contents']) {
    if (value[key] !== undefined) collectItemText(value[key], output)
  }
  return output
}

function itemMetadataText(item) {
  const values = [item?.displayName]
  const display = item?.nbt?.value?.display?.value || item?.nbt?.display?.value || item?.nbt?.display
  if (display && typeof display === 'object') {
    values.push(display.Name, display.Lore)
  }

  const components = Array.isArray(item?.components)
    ? item.components.map(component => [component?.type, component?.data])
    : item?.componentMap instanceof Map
      ? [...item.componentMap.entries()]
      : []
  for (const [type, data] of components) {
    if (/custom_name|display_name|lore/i.test(String(type || ''))) values.push(data)
  }

  return normalizedText(collectItemText(values).join(' '))
}

function windowTitleText(window) {
  const title = window?.title
  if (typeof title === 'string') return normalizedText(title)
  if (title && typeof title.toString === 'function' && title.toString !== Object.prototype.toString) {
    return normalizedText(title.toString())
  }
  return normalizedText(collectChatText(title).join(' '))
}

function menuEntries(window, phrase) {
  const slots = Array.isArray(window?.slots) ? window.slots : []
  const inventoryStart = Number.isInteger(window?.inventoryStart)
    ? window.inventoryStart
    : Math.max(0, slots.length - 36)
  const target = normalizedText(phrase)

  return slots.slice(0, inventoryStart)
    .map((item, slot) => ({ item, slot }))
    .filter(({ item }) => item && itemMetadataText(item).includes(target))
}

function entityText(entity) {
  const parts = [
    entity?.username,
    entity?.name,
    entity?.displayName?.toString?.(),
  ]
  try {
    parts.push(JSON.stringify(entity?.metadata || {}))
  } catch (_) {}
  return normalizedText(parts.filter(Boolean).join(' ')).replace(/[_-]+/g, ' ')
}

class ServerJourney {
  constructor(bot, inventory, config = {}, options = {}) {
    this.bot = bot
    this.inventory = inventory
    this.config = config
    this.serverAuth = options.serverAuth || {}
    this.sendAuth = options.sendAuth || (() => false)
    this.onComplete = options.onComplete || (() => {})
    this.requestPremiumRejoin = options.requestPremiumRejoin || (() => {})
    this.resumeAfterPremium = options.resumeAfterPremium === true
    this.log = options.log || ((state, reason) => bot.emit('botInfo', `Server journey ${state}: ${reason}`))
    this.enabled = config.enabled !== false
    this.timeoutMs = Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : 30000
    this.pollIntervalMs = Number.isFinite(config.pollIntervalMs) && config.pollIntervalMs > 0
      ? config.pollIntervalMs
      : 200
    this.state = this.enabled ? 'IDLE' : 'DISABLED'
    this.spawnCount = 0
    this.premiumAccepted = this.resumeAfterPremium
    this.premiumRejoinRequested = false
    this.startupReady = false
    this.authenticated = false
    this.authenticatedSpawnObserved = false
    this.authSpawnBaseline = null
    this.authActionsSent = new Set()
    this.lastAuthAction = null
    this.currentMenuKind = ''
    this.selectedWindow = null
    this.waitForPreviousClose = false
    this.transitionEvents = null
    this.lastWindowReason = ''
    this.lastNpcScanLogAt = 0
    this.busy = false
    this.stepTimer = null
    this.pollTimer = null

    this.boundSpawn = () => this.handleSpawn()
    this.boundWindowOpen = window => this.handleWindowOpen(window)
    this.boundWindowClose = window => this.handleWindowClose(window)
    this.boundEnd = reason => this.stop(`connection ended${reason ? `: ${String(reason)}` : ''}`)
  }

  start() {
    if (!this.enabled || this.state !== 'IDLE') return
    this.bot.on('spawn', this.boundSpawn)
    this.bot.on('windowOpen', this.boundWindowOpen)
    this.bot.on('windowClose', this.boundWindowClose)
    this.bot.on('end', this.boundEnd)
    if (this.resumeAfterPremium) {
      this.setState('WAIT_AUTH_PROMPT', 'reconnected after selecting No; waiting for server authentication')
    } else {
      this.setState('WAIT_PREMIUM_PROMPT', 'waiting for the structured premium-account question')
    }
  }

  setStartupReady() {
    this.startupReady = true
    this.advanceAfterAuthentication()
  }

  setState(state, reason) {
    this.clearTimers()
    this.state = state
    this.lastWindowReason = ''
    this.log(state, reason)
    if (TERMINAL_STATES.has(state)) return

    const timeoutMs = state === 'WAIT_SERVER_SELECTOR' ? Math.min(this.timeoutMs, 5000) : this.timeoutMs
    this.stepTimer = setTimeout(() => {
      const detail = this.lastWindowReason ? `; last observation: ${this.lastWindowReason}` : ''
      if (state === 'WAIT_SERVER_SELECTOR' && this.config.practiceNpcFallback !== false) {
        this.beginPracticeNpcFallback(`selector timed out${detail}`)
        return
      }
      this.stop(`timed out waiting in ${state}${detail}`)
    }, timeoutMs)
  }

  clearTimers() {
    if (this.stepTimer) clearTimeout(this.stepTimer)
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.stepTimer = null
    this.pollTimer = null
  }

  cleanup() {
    this.clearTimers()
    this.bot.removeListener('spawn', this.boundSpawn)
    this.bot.removeListener('windowOpen', this.boundWindowOpen)
    this.bot.removeListener('windowClose', this.boundWindowClose)
    this.bot.removeListener('end', this.boundEnd)
  }

  stop(reason) {
    if (TERMINAL_STATES.has(this.state)) return
    const previousState = this.state
    this.state = 'STOPPED'
    this.cleanup()
    this.log('STOPPED', `state=${previousState}; reason=${reason}`)
  }

  complete() {
    if (TERMINAL_STATES.has(this.state)) return
    this.state = 'DONE'
    this.cleanup()
    this.log('DONE', 'Manhunt Kit menu closed and the game-map spawn was observed')
    this.bot.emit('kitpvpReady')
    this.onComplete()
  }

  handleMessage(message, text = message?.toString?.() || '') {
    if (!this.enabled || TERMINAL_STATES.has(this.state)) return
    const prompt = premiumNoAction(message, text)

    if (prompt.matched && !this.premiumAccepted) {
      const promptStates = ['WAIT_PREMIUM_PROMPT', 'WAIT_AUTH_PROMPT', 'WAIT_AUTH_RESULT', 'WAIT_LOBBY_SPAWN']
      if (!promptStates.includes(this.state)) {
        this.stop(`premium prompt appeared in unexpected state ${this.state}; manual handling is required`)
        return
      }
      if (!prompt.command) {
        this.stop(`premium prompt needs manual handling: ${prompt.reason}`)
        return
      }

      this.premiumAccepted = true
      this.premiumSpawnBaseline = this.spawnCount
      this.premiumRejoinRequested = true
      this.setState('WAIT_REJOIN', 'verified No action sent; reconnecting because the server requires a rejoin')
      try {
        this.bot.chat(prompt.command)
        this.requestPremiumRejoin()
      } catch (error) {
        this.stop(`could not execute verified No action: ${error.message}`)
      }
      return
    }

    if (!['WAIT_PREMIUM_PROMPT', 'WAIT_AUTH_PROMPT', 'WAIT_AUTH_RESULT'].includes(this.state)) return

    const action = authActionFromText(text, this.serverAuth)
    if (action) {
      this.handleAuthPrompt(action)
      return
    }

    if (this.isAuthFailure(text)) {
      this.stop('server rejected authentication; manual handling is required')
      return
    }

    if (this.isAuthSuccess(text)) {
      this.authenticated = true
      this.authenticatedSpawnObserved = this.spawnCount > 0
      this.setState('WAIT_LOBBY_SPAWN', 'server authentication confirmed; waiting for the lobby spawn')
      this.advanceAfterAuthentication()
    }
  }

  handleAuthPrompt(action) {
    if (this.authenticated) return
    if (this.state === 'WAIT_AUTH_RESULT') {
      if (!(this.lastAuthAction === 'register' && action === 'login')) return
    }

    const selectedAction = action
    if (selectedAction === 'register' && this.serverAuth.registrationBlocked) {
      this.stop('server requested registration, but registration is disabled in serverAuth')
      return
    }
    if (this.authActionsSent.has(selectedAction)) return

    this.authActionsSent.add(selectedAction)
    this.lastAuthAction = selectedAction
    this.authSpawnBaseline = this.spawnCount
    this.authenticatedSpawnObserved = false
    this.setState('WAIT_AUTH_RESULT', `server requested ${selectedAction}; waiting for authentication confirmation`)

    let sent = false
    try {
      sent = this.sendAuth(selectedAction)
    } catch (error) {
      this.stop(`could not send server ${selectedAction} command: ${error.message}`)
      return
    }
    if (!sent) this.stop(`server ${selectedAction} command was not sent; manual authentication is required`)
  }

  isAuthSuccess(text) {
    const defaults = [
      'you are now logged in',
      'you are logged in',
      'you have successfully logged',
      'login session has been continued',
      'logged in successfully',
      'successfully logged in',
      'already logged in',
      'already authenticated',
      'registered and logged in'
    ]
    const configured = Array.isArray(this.serverAuth.successPatterns) ? this.serverAuth.successPatterns : []
    const patterns = [...defaults, ...configured]
    const lower = normalizedText(text)
    const registrationSucceeded = this.lastAuthAction === 'register' &&
      ['successfully registered', 'registration successful', 'you have been registered']
        .some(pattern => lower.includes(pattern))
    return registrationSucceeded || patterns.some(pattern => lower.includes(normalizedText(pattern)))
  }

  isAuthFailure(text) {
    const configured = Array.isArray(this.serverAuth.failurePatterns) ? this.serverAuth.failurePatterns : []
    const patterns = configured.length ? configured : [
      'incorrect password',
      'wrong password',
      'invalid password',
      'password is incorrect',
      'authentication failed',
      'too long to register',
      'registration timed out',
      'timed out to register'
    ]
    const lower = normalizedText(text)
    return patterns.some(pattern => lower.includes(normalizedText(pattern)))
  }

  handleSpawn() {
    if (TERMINAL_STATES.has(this.state)) return
    this.spawnCount += 1

    if (this.state === 'WAIT_AUTH_RESULT' && this.authSpawnBaseline !== null &&
        this.spawnCount > this.authSpawnBaseline) {
      this.authenticatedSpawnObserved = true
    } else if (this.state === 'WAIT_LOBBY_SPAWN' && this.authenticated) {
      this.authenticatedSpawnObserved = true
    } else if (this.state === 'WAIT_LOBBY_SPAWN' && this.authSpawnBaseline !== null &&
               this.spawnCount > this.authSpawnBaseline) {
      this.authenticatedSpawnObserved = true
    } else if (this.state === 'WAIT_LOBBY_SPAWN' && this.premiumAccepted &&
               this.authSpawnBaseline === null && this.spawnCount > (this.premiumSpawnBaseline || 0)) {
      this.authenticatedSpawnObserved = true
    } else if (this.state === 'WAIT_AUTH_PROMPT' && this.premiumAccepted &&
               this.spawnCount > (this.premiumSpawnBaseline || 0)) {
      this.authenticatedSpawnObserved = true
    }

    if (this.state === 'WAIT_PRACTICE_TRANSITION' || this.state === 'WAIT_GAME_SPAWN') {
      this.transitionEvents.spawned = true
      this.advanceTransition()
      return
    }

    this.advanceAfterAuthentication()
  }

  advanceAfterAuthentication() {
    if (!this.startupReady || !this.authenticated || !this.authenticatedSpawnObserved ||
        this.state !== 'WAIT_LOBBY_SPAWN') return
    this.beginCompassWait('WAIT_LOBBY_COMPASS', 'WAIT_SERVER_SELECTOR', 'lobby compass')
  }

  handleWindowOpen(window) {
    if (!this.isMenuState()) return
    if (this.state === 'WAIT_MANHUNT_MENU' && this.waitForPreviousClose) {
      const target = this.menuTarget()
      const title = windowTitleText(window)
      const isExpectedNextMenu = title && target.titlePatterns.some(pattern => title.includes(normalizedText(pattern))) &&
        menuEntries(window, target.phrase).length === 1
      if (!isExpectedNextMenu) return
      this.waitForPreviousClose = false
      this.selectedWindow = null
    }
    if (!this.waitForPreviousClose) this.inspectCurrentWindow(window)
  }

  handleWindowClose(window) {
    if (this.selectedWindow !== window) return

    if (this.state === 'WAIT_PRACTICE_TRANSITION' || this.state === 'WAIT_GAME_SPAWN') {
      this.transitionEvents.closed = true
      this.advanceTransition()
      return
    }

    if (this.state === 'WAIT_MANHUNT_MENU') {
      this.selectedWindow = null
      this.waitForPreviousClose = false
      this.inspectCurrentWindow(this.bot.currentWindow)
    }
  }

  isMenuState() {
    return ['WAIT_SERVER_SELECTOR', 'WAIT_MANHUNT_SELECTOR', 'WAIT_MANHUNT_MENU'].includes(this.state)
  }

  beginCompassWait(state, menuState, label) {
    this.currentMenuKind = menuState
    this.setState(state, `waiting for ${label} before opening the next selector`)
    this.pollTimer = setInterval(() => this.tryUseCompass(label), this.pollIntervalMs)
    this.tryUseCompass(label)
  }

  findCompass() {
    return this.inventory.items().find(item => String(item?.name || '').replace(/^minecraft:/, '') === 'compass') || null
  }

  async tryUseCompass(label) {
    if (this.busy || TERMINAL_STATES.has(this.state)) return
    if (this.state !== 'WAIT_LOBBY_COMPASS' && this.state !== 'WAIT_PRACTICE_COMPASS') return
    if (this.bot.currentWindow) {
      this.lastWindowReason = 'an unrelated window is open; compass activation was withheld'
      return
    }

    const item = this.findCompass()
    if (!item) {
      this.lastWindowReason = `${label} was not present in the inventory`
      return
    }

    this.busy = true
    const menuState = this.currentMenuKind
    this.setState(menuState, `equipping the compass and waiting for the ${menuState} window`)
    try {
      const equipped = await this.inventory.equipHand(item)
      if (!equipped) {
        this.stop(`could not equip the ${label}; manual handling is required`)
        return
      }
      if (TERMINAL_STATES.has(this.state) || this.state !== menuState) return
      if (this.bot.currentWindow) {
        this.lastWindowReason = 'a window opened before compass activation; activation was withheld'
        return
      }
      this.startMenuPolling()
      this.bot.activateItem()
    } catch (error) {
      this.stop(`could not activate the ${label}: ${error.message}`)
    } finally {
      this.busy = false
    }
  }

  menuTarget() {
    if (this.state === 'WAIT_SERVER_SELECTOR') {
      return {
        phrase: this.config.pvpPracticeLabel || 'pvp practice',
        titlePatterns: this.config.serverSelectorTitlePatterns || ['server', 'selector', 'game']
      }
    }
    if (this.state === 'WAIT_MANHUNT_SELECTOR') {
      return {
        phrase: this.config.manhuntSelectorLabel || 'manhunt kit',
        titlePatterns: this.config.manhuntSelectorTitlePatterns || ['manhunt', 'selector', 'game']
      }
    }
    return {
      phrase: this.config.manhuntMenuLabel || 'manhunt kit',
      titlePatterns: this.config.manhuntMenuTitlePatterns || ['manhunt', 'kit']
    }
  }

  inspectCurrentWindow(window = this.bot.currentWindow) {
    if (!this.isMenuState() || this.waitForPreviousClose || !window) return
    if (this.bot.currentWindow !== window) return

    const target = this.menuTarget()
    const title = windowTitleText(window)
    if (!title || !target.titlePatterns.some(pattern => title.includes(normalizedText(pattern)))) {
      this.lastWindowReason = `window title "${title || '(empty)'}" did not match the expected selector`
      return
    }

    const matches = menuEntries(window, target.phrase)
    if (matches.length > 1) {
      this.stop(`multiple ${target.phrase} items found in verified menu "${title}"`)
      return
    }
    if (matches.length === 0) {
      this.lastWindowReason = `verified menu "${title}" did not yet contain displayed item "${target.phrase}"`
      return
    }

    this.selectMenuItem(window, matches[0], target.phrase).catch(error => {
      this.stop(`menu selection failed in state ${this.state}: ${error.message}`)
    })
  }

  async selectMenuItem(window, entry, phrase) {
    if (this.busy || this.bot.currentWindow !== window || !this.isMenuState()) return
    this.busy = true
    this.selectedWindow = window

    if (this.state === 'WAIT_SERVER_SELECTOR') {
      this.transitionEvents = { closed: false, spawned: false, next: 'WAIT_PRACTICE_COMPASS' }
      this.setState('WAIT_PRACTICE_TRANSITION', `selected displayed item "${phrase}"; waiting for menu close and practice spawn`)
    } else if (this.state === 'WAIT_MANHUNT_SELECTOR') {
      this.waitForPreviousClose = true
      this.setState('WAIT_MANHUNT_MENU', `selected displayed item "${phrase}"; waiting for the following Manhunt menu`)
      this.waitForPreviousClose = true
      this.startMenuPolling()
    } else {
      this.transitionEvents = { closed: false, spawned: false, next: 'DONE' }
      this.setState('WAIT_GAME_SPAWN', `selected displayed item "${phrase}"; waiting for menu close and game-map spawn`)
    }

    try {
      if (this.bot.currentWindow !== window) {
        this.stop('the verified menu changed before its item could be clicked')
        return
      }
      await this.bot.clickWindow(entry.slot, 0, 0)
      this.log(this.state, `clicked displayed item "${phrase}" at verified slot ${entry.slot}`)
    } finally {
      this.busy = false
    }
  }

  startMenuPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => {
      if (!this.waitForPreviousClose) this.inspectCurrentWindow(this.bot.currentWindow)
    }, this.pollIntervalMs)
  }

  findPracticeNpc() {
    const label = normalizedText(this.config.practiceNpcLabel || this.config.pvpPracticeLabel || 'pvp practice')
      .replace(/[_-]+/g, ' ')
    const radius = Number(this.config.practiceNpcSearchRadius) || 64
    const entities = Object.values(this.bot.entities || {})
      .filter(entity => entity && entity !== this.bot.entity && entity.isValid !== false && entity.position)
      .filter(entity => entityDistance(this.bot, entity) <= radius)
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))
    const isDisplay = entity => /(?:armor_stand|text_display|block_display|item_display|interaction)/i
      .test(String(entity.name || ''))
    const namedEntities = entities.filter(entity => entityText(entity).includes(label))
    const namedTarget = namedEntities.find(entity =>
      ['player', 'mob'].includes(entity.type) && !isDisplay(entity))
    if (namedTarget) return namedTarget

    const labelAnchor = namedEntities[0]
    if (!labelAnchor) return null
    return entities.find(entity => {
      if (entity === labelAnchor || !['player', 'mob'].includes(entity.type) || isDisplay(entity)) return false
      const horizontalDistance = Math.hypot(
        entity.position.x - labelAnchor.position.x,
        entity.position.z - labelAnchor.position.z
      )
      return horizontalDistance <= 1.75 && Math.abs(entity.position.y - labelAnchor.position.y) <= 5
    }) || null
  }

  logNpcSearch(reason) {
    const now = Date.now()
    if (now - this.lastNpcScanLogAt < 5000) return
    this.lastNpcScanLogAt = now
    const radius = Number(this.config.practiceNpcSearchRadius) || 64
    const count = Object.values(this.bot.entities || {}).filter(entity =>
      entity?.position && entity !== this.bot.entity && entityDistance(this.bot, entity) <= radius
    ).length
    this.log(this.state, `PvP Practice NPC search: ${reason}; ${count} nearby entities within ${radius} blocks`)
  }

  beginPracticeNpcFallback(reason) {
    this.setState('WAIT_PRACTICE_NPC', `${reason}; searching for the named PvP Practice NPC`)
    this.pollTimer = setInterval(() => this.tryUsePracticeNpc(), this.pollIntervalMs)
    this.tryUsePracticeNpc()
  }

  async tryUsePracticeNpc() {
    if (this.busy || this.state !== 'WAIT_PRACTICE_NPC') return
    if (this.bot.currentWindow) {
      this.lastWindowReason = 'an unverified window is open; NPC interaction was withheld'
      this.logNpcSearch(this.lastWindowReason)
      return
    }

    const entity = this.findPracticeNpc()
    if (!entity) {
      this.lastWindowReason = 'no nearby entity matched the displayed PvP Practice label'
      this.logNpcSearch(this.lastWindowReason)
      return
    }

    this.busy = true
    this.transitionEvents = { closed: true, spawned: false, next: 'WAIT_PRACTICE_COMPASS' }
    this.setState('WAIT_PRACTICE_TRANSITION', 'approaching the verified PvP Practice NPC and waiting for the practice spawn')
    const reach = Number(this.config.practiceNpcReachDistance) || 3.1
    let pathfinderActive = false
    try {
      if (entityDistance(this.bot, entity) > reach) {
        if (!this.bot.pathfinder) {
          this.stop('PvP Practice NPC is out of reach and pathfinding is unavailable')
          return
        }
        pathfinderActive = true
        const destination = entity.position
        this.bot.pathfinder.setGoal(new goals.GoalNear(
          destination.x,
          destination.y,
          destination.z,
          Math.max(1, reach - 0.4)
        ))
        const deadline = Date.now() + (Number(this.config.practiceNpcMoveTimeoutMs) || 15000)
        while (Date.now() < deadline && this.state === 'WAIT_PRACTICE_TRANSITION') {
          if (entity.isValid === false || !entity.position) break
          if (entityDistance(this.bot, entity) <= reach) break
          await sleep(100)
        }
        if (this.state !== 'WAIT_PRACTICE_TRANSITION') return
        if (entityDistance(this.bot, entity) > reach) {
          this.stop('could not reach the verified PvP Practice NPC before the movement timeout')
          return
        }
      }

      if (this.bot.currentWindow) {
        this.stop('a window opened before NPC interaction; interaction was withheld')
        return
      }
      await this.bot.lookAt(entity.position.offset(0, Number(this.config.practiceNpcLookHeight) || 1.6, 0), true)
      if (this.state !== 'WAIT_PRACTICE_TRANSITION') return
      if (this.bot.currentWindow) {
        this.stop('a window opened before NPC interaction; interaction was withheld')
        return
      }
      this.bot.activateEntity(entity)
      this.log(this.state, `right-clicked verified PvP Practice NPC at ${entityDistance(this.bot, entity).toFixed(1)} blocks`)
    } catch (error) {
      this.stop(`could not interact with the verified PvP Practice NPC: ${error.message}`)
    } finally {
      if (pathfinderActive) this.bot.pathfinder?.setGoal(null)
      this.busy = false
    }
  }

  advanceTransition() {
    if (!this.transitionEvents?.closed || !this.transitionEvents?.spawned) return
    const next = this.transitionEvents.next
    this.transitionEvents = null
    this.selectedWindow = null
    if (next === 'DONE') {
      this.complete()
      return
    }
    this.beginCompassWait(next, 'WAIT_MANHUNT_SELECTOR', 'PvP Practice compass')
  }
}

module.exports = {
  PREMIUM_PROMPT,
  ServerJourney,
  authActionFromText,
  entityText,
  itemMetadataText,
  menuEntries,
  premiumNoAction,
  windowTitleText
}
