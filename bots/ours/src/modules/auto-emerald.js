const { goals } = require('mineflayer-pathfinder')
const { Vec3, sleep } = require('./util')

const PLAYER_INVENTORY_START = 9
const PLAYER_INVENTORY_END = 44
const MAX_STACK_SIZE = 64

class AutoEmeraldController {
  constructor(bot, config, inventory, combat) {
    this.bot = bot
    this.config = config || {}
    this.inventory = inventory
    this.combat = combat
    this.active = false
    this.stopRequested = false
    this.phase = 'idle'
    this.runner = null
    this.window = null
    this.fletcher = null
    this.savedCombat = null
    this.villagerTradeListeners = []
    this.timers = new Map()
    this.abortController = null
    this.savedAutoCleanPaused = null
    this.startupResolve = null
    this.startupSettled = false
    this.nextInputAt = 0
    this.nextDepositAt = 0
    this.inputRequests = 0
    this.tradeCount = 0
    this.boundMessage = message => this.observeMessage(message)
  }

  isActive() {
    return this.active
  }

  status() {
    if (!this.active) return 'Auto emerald is stopped'
    return `Auto emerald is running (${this.phase}; ${this.tradeCount} trade(s), ${this.inputRequests} ${this.inputItemName} request(s))`
  }

  get inputItemName() {
    return String(this.config.inputItem || 'tripwire_hook').toLowerCase()
  }

  async handle(args = []) {
    const parts = args.map(value => String(value).toLowerCase())
    if (parts[0] === 'emerald') parts.shift()
    const action = parts[0] || 'start'
    if (action === 'status') return this.status()
    if (action === 'stop') return this.stop()
    if (action === 'start') {
      if (parts.length > 1) return 'Usage: auto emerald [stop|status]'
      return this.start()
    }
    return 'Usage: auto emerald [stop|status]'
  }

  start() {
    if (this.active) return Promise.resolve('Auto emerald is already running')
    if (this.config.enabled === false) return Promise.resolve('Auto emerald is disabled in config')
    if (!this.bot.entity?.position) return Promise.resolve('Cannot start auto emerald before the bot has spawned')

    this.active = true
    this.stopRequested = false
    this.phase = 'starting'
    this.nextInputAt = 0
    this.nextDepositAt = Date.now() + this.number(this.config.depositIntervalMs, 30000)
    this.inputRequests = 0
    this.tradeCount = 0
    this.startupSettled = false
    this.savedAutoCleanPaused = this.inventory.autoCleanPaused
    this.inventory.autoCleanPaused = true
    this.abortController = new AbortController()
    this.bot.on('message', this.boundMessage)

    const startup = new Promise(resolve => {
      this.startupResolve = resolve
    })
    this.runner = this.run()
      .catch(error => {
        if (!this.shouldStop()) this.bot.emit('botWarning', `Auto emerald failed: ${error.message}`)
        this.resolveStartup('Auto emerald failed; check bot logs')
      })
      .finally(() => this.cleanup())
    return startup
  }

  stop() {
    if (!this.active) return 'Auto emerald is stopped'
    this.requestStop('stopped by owner')
    return 'Stopping auto emerald'
  }

  requestStop(reason = 'interrupted') {
    if (!this.active || this.stopRequested) return false
    this.stopRequested = true
    this.phase = reason
    this.abortController?.abort()
    this.cancelTimers()
    try { this.bot.pathfinder?.setGoal(null) } catch (_) {}
    this.closeOwnedWindow()
    this.resolveStartup('Auto emerald stopped')
    return true
  }

  handleHurt(entity) {
    if (!this.active || !this.bot.entity || entity?.id !== this.bot.entity.id) return false
    return this.requestStop('interrupted after taking damage')
  }

  handleDeath() {
    return this.requestStop('interrupted by death')
  }

  disconnect() {
    return this.requestStop('interrupted by disconnect')
  }

  shouldStop() {
    return this.stopRequested || !this.bot.entity
  }

  resolveStartup(message) {
    if (this.startupSettled) return
    this.startupSettled = true
    const resolve = this.startupResolve
    this.startupResolve = null
    resolve?.(message)
  }

  async run() {
    await this.pauseCombat()
    if (this.shouldStop()) return

    let target = null
    while (!target && !this.shouldStop()) {
      this.phase = 'locating fisherman or fletcher'
      target = await this.locateFletcher()
      if (target || this.shouldStop()) break
      this.phase = 'searching for fisherman or fletcher'
      this.resolveStartup('No nearby trade found yet; Auto Emerald will keep searching.')
      await this.wait(this.number(this.config.villagerRetryMs, 5000))
    }
    if (this.shouldStop()) return

    this.fletcher = target.entity
    this.phase = 'trading'
    this.resolveStartup('Auto emerald started')
    await this.tradingLoop(target.window)
  }

  async pauseCombat() {
    this.savedCombat = {
      enabled: this.combat.enabled,
      behavior: this.combat.behavior,
      running: Boolean(this.combat.interval)
    }
    this.combat.setEnabled(false)
    this.combat.stop()
    const timeout = this.number(this.config.combatDrainTimeoutMs, 2500)
    const started = Date.now()
    while (this.combat.tickBusy && !this.shouldStop() && Date.now() - started < timeout) {
      if (!await this.wait(40)) break
    }
    if (this.combat.tickBusy && !this.shouldStop()) {
      throw new Error('Combat was still finishing an action; auto emerald was cancelled safely')
    }
  }

  restoreCombat() {
    const previous = this.savedCombat
    this.savedCombat = null
    if (!previous) return
    this.combat.behavior = previous.behavior
    this.combat.enabled = previous.enabled
    if (previous.running) this.combat.start()
  }

  async cleanup() {
    this.abortController?.abort()
    this.abortController = null
    this.cancelTimers()
    this.closeOwnedWindow()
    try { this.bot.pathfinder?.setGoal(null) } catch (_) {}
    this.closeOwnedWindow()
    try { this.bot.pathfinder?.setGoal(null) } catch (_) {}
    this.bot.removeListener('message', this.boundMessage)
    this.restoreCombat()
    if (this.savedAutoCleanPaused !== null) {
      this.inventory.autoCleanPaused = this.savedAutoCleanPaused
      if (!this.savedAutoCleanPaused && Number.isFinite(this.inventory.lastCleanAt)) {
        this.inventory.lastCleanAt = Date.now()
      }
      this.savedAutoCleanPaused = null
    }
    this.active = false
    this.stopRequested = false
    this.phase = 'idle'
    this.fletcher = null
    this.runner = null
    this.resolveStartup('Auto emerald stopped')
  }

  createTimer(ms) {
    let timer
    let resolve
    const promise = new Promise(done => { resolve = done })
    const cancel = () => {
      if (timer) clearTimeout(timer)
      this.timers.delete(cancel)
      resolve(false)
    }
    timer = setTimeout(() => {
      this.timers.delete(cancel)
      resolve(true)
    }, Math.max(0, ms))
    this.timers.set(cancel, cancel)
    return { promise, cancel }
  }

  async wait(ms) {
    const timer = this.createTimer(ms)
    return timer.promise
  }

  cancelTimers() {
    for (const cancel of [...this.timers.values()]) cancel()
  }

  async withTimeout(promise, ms, message) {
    const timer = this.createTimer(ms)
    try {
      const result = await Promise.race([
        Promise.resolve(promise).then(value => ({ kind: 'value', value })),
        timer.promise.then(completed => ({ kind: completed ? 'timeout' : 'cancelled' }))
      ])
      if (result.kind === 'timeout') throw new Error(message)
      if (result.kind === 'cancelled') throw new Error('Auto emerald stopped')
      return result.value
    } finally {
      timer.cancel()
    }
  }

  async actionDelay(action, minMs = 180, maxMs = 420, speedMultiplier = 1) {
    if (this.shouldStop()) return false
    const speed = this.number(speedMultiplier, 1)
    if (speed <= 1) await this.inventory.humanize?.waitAction?.(action)
    if (this.shouldStop()) return false
    const duration = (minMs + Math.random() * Math.max(0, maxMs - minMs)) / speed
    await sleep(duration, this.abortController?.signal)
    return !this.shouldStop()
  }

  async waitForWindowClose() {
    const deadline = Date.now() + this.number(this.config.windowCloseTimeoutMs, 1500)
    while (this.bot.currentWindow && !this.shouldStop() && Date.now() < deadline) {
      await this.wait(50)
    }
    if (this.bot.currentWindow && !this.shouldStop()) {
      throw new Error('The active window did not close')
    }
  }

  number(value, fallback) {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
  }

  observeMessage(message) {
    if (!this.active) return
    const text = String(message?.toString?.() || message || '')
      .replace(/§./g, '')
      .replace(/\\u00a7./g, '')
    if (/you can use \/string again/i.test(text)) {
      this.nextInputAt = 0
      return
    }
    const cooldown = text.match(/Cooldown:\s*(\d+(?:\.\d+)?)\s*seconds?\s*left/i)
    if (!cooldown) return
    const remaining = Number(cooldown[1])
    if (!Number.isFinite(remaining)) return
    this.nextInputAt = Math.max(this.nextInputAt, Date.now() + remaining * 1000)
  }

  villagers() {
    const radius = this.number(this.config.fletcher?.searchRadius, 48)
    return Object.values(this.bot.entities || {})
      .filter(entity => this.isVillager(entity) && entity.position &&
        entity.isValid !== false &&
        this.bot.entity.position.distanceTo(entity.position) <= radius)
      .sort((a, b) => this.bot.entity.position.distanceTo(a.position) - this.bot.entity.position.distanceTo(b.position))
  }

  isVillager(entity) {
    const name = String(entity?.name || '').replace(/^minecraft:/i, '').toLowerCase()
    return ['villager', 'villager_v2'].includes(name) || entity?.type === 'villager' ||
      entity?.entityType === this.bot.registry?.entitiesByName?.villager?.id
  }

  villagerProfessions(entity) {
    const professions = []
    const visit = (value, key = '') => {
      if (Array.isArray(value)) {
        value.forEach(entry => visit(entry, key))
      } else if (value && typeof value === 'object') {
        for (const [childKey, child] of Object.entries(value)) visit(child, childKey)
      } else if (['profession', 'villagerprofession'].includes(key.toLowerCase())) {
        professions.push(value)
      }
    }
    visit(entity?.metadata)
    return professions
  }

  hasVillagerProfession(entity, profession, configuredId) {
    return this.villagerProfessions(entity).some(value => {
      if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
        return Number(value) === this.number(configuredId, -1)
      }
      return String(value || '').replace(/^minecraft:/i, '').toLowerCase() === profession
    })
  }

  hasFishermanProfession(entity) {
    return this.hasVillagerProfession(entity, 'fisherman', this.config.fisherman?.profession ?? 6)
  }

  hasFletcherProfession(entity) {
    return this.hasVillagerProfession(entity, 'fletcher', this.config.fletcher?.profession ?? 7)
  }

  hasTradeProfession(entity) {
    return this.hasFishermanProfession(entity) || this.hasFletcherProfession(entity)
  }

  async locateFletcher() {
    if (this.bot.currentWindow) {
      this.bot.emit('botInfo', 'Auto emerald closing an existing window before villager search')
      this.window = this.bot.currentWindow
      this.closeOwnedWindow()
      await this.waitForWindowClose()
    }

    let target = await this.inspectVillagers(this.villagers())
    if (target || this.shouldStop()) return target

    const tpa = this.config.tpa || {}
    if (tpa.enabled !== false && tpa.owner) {
      this.phase = 'requesting owner teleport'
      this.bot.chat(`/tpa ${tpa.owner}`)
      if (!await this.wait(this.number(tpa.timeoutMs, 20000))) return null
      if (this.shouldStop()) return null
    }

    const searchPoints = [this.config.hall, this.config.fletcher?.position]
      .filter(point => point && [point.x, point.y, point.z].every(value => Number.isFinite(Number(value))))
    for (const [index, point] of searchPoints.entries()) {
      if (this.shouldStop()) return null
      this.phase = index === 0 ? 'moving to trade hall' : 'searching fisherman or fletcher location'
      try {
        await this.moveNear(new Vec3(Number(point.x), Number(point.y), Number(point.z)), 4.5)
        target = await this.inspectVillagers(this.villagers())
        if (target) return target
      } catch (error) {
        if (this.shouldStop()) return null
        this.bot.emit('botWarning', `Auto emerald could not reach its search point: ${error.message}`)
      }
    }
    if (this.shouldStop()) return null
    target = await this.inspectVillagers(this.villagers())
    return target
  }

  async inspectVillagers(entities) {
    const sorted = [...entities].sort((a, b) =>
      Number(this.hasTradeProfession(b)) - Number(this.hasTradeProfession(a)) ||
      this.bot.entity.position.distanceTo(a.position) - this.bot.entity.position.distanceTo(b.position))

    for (const entity of sorted) {
      if (this.shouldStop()) return null
      try {
        const villager = await this.openVillager(entity)
        const title = this.windowTitle(villager)
        const tradeIndex = this.findInputEmeraldTrade(villager.trades)
        const roleMatches = this.hasTradeProfession(entity) ||
          title.includes('fisherman') || title.includes('fletcher')
        if (tradeIndex >= 0) return { entity, window: villager }
        this.closeOwnedWindow()
        await this.waitForWindowClose()
        if (roleMatches) this.bot.emit('botWarning', `Auto emerald fisherman or fletcher does not offer ${this.inputItemName} for emeralds`)
      } catch (error) {
        if (this.bot.currentWindow && !this.window) this.window = this.bot.currentWindow
        this.closeOwnedWindow()
        await this.waitForWindowClose()
        if (this.shouldStop()) return null
        this.bot.emit('botWarning', `Auto emerald could not inspect a villager: ${error.message}`)
      }
    }
    return null
  }

  async moveNear(position, reach = 4.5) {
    if (this.shouldStop()) throw new Error('Auto emerald stopped')
    if (!this.bot.pathfinder?.goto) throw new Error('Pathfinder is unavailable')
    const goal = new goals.GoalNear(position.x, position.y, position.z, Math.max(1, Math.floor(reach - 1)))
    await this.withTimeout(
      this.bot.pathfinder.goto(goal),
      this.number(this.config.pathTimeoutMs, 20000),
      'Pathfinding timed out'
    )
    if (this.shouldStop()) throw new Error('Auto emerald stopped')
    if (this.bot.entity.position.distanceTo(position) > reach) {
      throw new Error(`Could not get within ${reach} blocks of the target`)
    }
  }

  async openVillager(entity) {
    if (this.shouldStop()) throw new Error('Auto emerald stopped')
    if (this.bot.currentWindow) throw new Error('Another window is already open')
    if (typeof this.bot.openVillager !== 'function') throw new Error('Villager trading is unavailable')
    await this.moveNear(entity.position, 4.5)
    if (this.bot.currentWindow) throw new Error('Another window opened while approaching the villager')
    const client = this.bot._client
    const packet = this.villagerTradeListPacket()
    const previousListeners = new Set(client?.listeners?.(packet) || [])
    try {
      const openPromise = this.bot.openVillager(entity)
      if (client?.listeners && client?.on && client?.removeListener) {
        for (const listener of client.listeners(packet)) {
          if (previousListeners.has(listener)) continue
          const registration = { client, packet, listener: null }
          registration.listener = (...args) => {
            try {
              Promise.resolve(listener.apply(client, args)).catch(error => {
                this.removeVillagerTradeListener(registration)
                this.bot.emit('botWarning', `Auto emerald ignored a late villager trade update: ${error.message}`)
              })
            } catch (error) {
              this.removeVillagerTradeListener(registration)
              this.bot.emit('botWarning', `Auto emerald ignored a late villager trade update: ${error.message}`)
            }
          }
          client.removeListener(packet, listener)
          client.on(packet, registration.listener)
          this.villagerTradeListeners.push(registration)
        }
      }
      const window = await this.withTimeout(
        openPromise,
        this.number(this.config.windowTimeoutMs, 12000),
        'Villager window timed out'
      )
      this.window = window
      return window
    } catch (error) {
      this.removeVillagerTradeListeners()
      if (this.bot.currentWindow) {
        this.window = this.bot.currentWindow
        this.closeOwnedWindow()
      }
      throw error
    }
  }

  villagerTradeListPacket() {
    if (this.bot.supportFeature?.('useMCTrList')) return 'MC|TrList'
    if (this.bot.supportFeature?.('usetraderlist')) return 'minecraft:trader_list'
    return 'trade_list'
  }

  removeVillagerTradeListener(registration) {
    registration.client.removeListener(registration.packet, registration.listener)
    this.villagerTradeListeners = this.villagerTradeListeners.filter(item => item !== registration)
  }

  removeVillagerTradeListeners() {
    for (const registration of this.villagerTradeListeners) {
      registration.client.removeListener(registration.packet, registration.listener)
    }
    this.villagerTradeListeners = []
  }

  windowTitle(window) {
    const title = window?.title
    return String(title?.toString?.() || title || '').replace(/§./g, '').toLowerCase()
  }

  tradeItems(trade) {
    const input = trade?.inputItem1 || trade?.inputs?.[0]
    const output = trade?.outputItem || trade?.outputs?.[0]
    return {
      inputName: String(input?.name || '').toLowerCase(),
      outputName: String(output?.name || '').toLowerCase()
    }
  }

  findInputEmeraldTrade(trades) {
    if (!Array.isArray(trades)) return -1
    return trades.findIndex(trade => {
      const { inputName, outputName } = this.tradeItems(trade)
      return inputName === this.inputItemName && outputName === 'emerald'
    })
  }

  countItem(name, window = null) {
    return this.inventorySlots(window).reduce((total, { item }) =>
      item?.name === name ? total + (Number(item.count) || 1) : total, 0)
  }

  inventorySlot(slot, window = null) {
    if (window && Number.isInteger(window.inventoryStart) && Array.isArray(window.slots)) {
      return window.slots[window.inventoryStart + slot - PLAYER_INVENTORY_START] || null
    }
    return this.bot.inventory?.slots?.[slot] || null
  }

  inventorySlots(window = null) {
    const items = []
    for (let slot = PLAYER_INVENTORY_START; slot <= PLAYER_INVENTORY_END; slot += 1) {
      const item = this.inventorySlot(slot, window)
      if (item) items.push({ slot, item })
    }
    return items
  }

  isInventoryFull(window = null) {
    for (let slot = PLAYER_INVENTORY_START; slot <= PLAYER_INVENTORY_END; slot += 1) {
      if (!this.inventorySlot(slot, window)) return false
    }
    return true
  }

  emeraldCapacity(window = null) {
    let capacity = 0
    for (let slot = PLAYER_INVENTORY_START; slot <= PLAYER_INVENTORY_END; slot += 1) {
      const item = this.inventorySlot(slot, window)
      if (!item) capacity += MAX_STACK_SIZE
      else if (item.name === 'emerald') capacity += Math.max(0, (Number(item.stackSize) || MAX_STACK_SIZE) - (Number(item.count) || 1))
    }
    return capacity
  }

  inputCapacity(window = null) {
    return this.itemCapacity(this.inputItemName, window)
  }

  itemCapacity(name, window = null) {
    let capacity = 0
    for (let slot = PLAYER_INVENTORY_START; slot <= PLAYER_INVENTORY_END; slot += 1) {
      const item = this.inventorySlot(slot, window)
      if (!item) capacity += MAX_STACK_SIZE
      else if (item.name === name) {
        capacity += Math.max(0, (Number(item.stackSize) || MAX_STACK_SIZE) - (Number(item.count) || 1))
      }
    }
    return capacity
  }

  tradeCapacity(realPrice, outputCount, maximumTrades, window = null) {
    const inputStacks = this.inventorySlots(window)
      .filter(({ item }) => item.name === this.inputItemName)
      .map(({ item }) => Number(item.count) || 1)
    const currentCapacity = this.emeraldCapacity(window)

    for (let trades = maximumTrades; trades > 0; trades -= 1) {
      let inputRemaining = trades * realPrice
      let freedSlots = 0
      for (const stackCount of inputStacks) {
        if (inputRemaining <= 0) break
        if (stackCount <= inputRemaining) {
          inputRemaining -= stackCount
          freedSlots += 1
        } else {
          inputRemaining = 0
        }
      }
      if (trades * outputCount <= currentCapacity + freedSlots * MAX_STACK_SIZE) return trades
    }
    return 0
  }

  async waitForTradeProgress(window, beforeInput, beforeEmerald, realPrice, outputCount, expectedTrades) {
    const deadline = Date.now() + this.number(this.config.tradeAckTimeoutMs, 8000)
    let afterInput = this.countItem(this.inputItemName, window)
    let afterEmerald = this.countItem('emerald', window)
    let verifiedTrades = 0
    while (!this.shouldStop() && Date.now() < deadline) {
      verifiedTrades = Math.min(
        expectedTrades,
        Math.floor(Math.max(0, beforeInput - afterInput) / realPrice),
        Math.floor(Math.max(0, afterEmerald - beforeEmerald) / outputCount)
      )
      if (verifiedTrades >= expectedTrades) {
        return { progressed: true, verifiedTrades, afterInput, afterEmerald }
      }
      if (!await this.wait(100)) break
      afterInput = this.countItem(this.inputItemName, window)
      afterEmerald = this.countItem('emerald', window)
    }
    verifiedTrades = Math.min(
      expectedTrades,
      Math.floor(Math.max(0, beforeInput - afterInput) / realPrice),
      Math.floor(Math.max(0, afterEmerald - beforeEmerald) / outputCount)
    )
    return { progressed: verifiedTrades > 0, verifiedTrades, afterInput, afterEmerald }
  }

  maxTradesPerBatch(realPrice, batchLimit, currentOutputCapacity) {
    const inputCapacity = currentOutputCapacity === 0
      ? MAX_STACK_SIZE * 2
      : MAX_STACK_SIZE
    return Math.min(batchLimit, Math.floor(inputCapacity / realPrice))
  }

  isGemItem(item) {
    const fullText = this.inventory.itemFullText?.(item) ||
      `${item?.name || ''} ${item?.displayName || ''}`.toLowerCase()
    const keywords = Array.isArray(this.config.protectedKeywords)
      ? this.config.protectedKeywords
      : ['bliss', 'gem', 'mecha']
    return keywords.some(keyword => fullText.includes(String(keyword).toLowerCase()))
  }

  isProtectedItem(item) {
    return this.isGemItem(item) || this.isProtectedGear(item)
  }

  isProtectedGear(item) {
    const name = item?.name?.toLowerCase()
    if (!name) return false
    return name === 'shield' || name === 'bow' || name === 'crossbow' ||
      name === 'elytra' || name === 'fishing_rod' ||
      name.endsWith('_sword') || name.endsWith('_axe') || name.endsWith('_spear') ||
      name.endsWith('_helmet') || name.endsWith('_chestplate') ||
      name.endsWith('_leggings') || name.endsWith('_boots') || name === 'mace'
  }

  dumpCandidates() {
    return this.inventorySlots().filter(({ item }) => item.name !== this.inputItemName && !this.isProtectedItem(item))
  }

  dumpChestPositions() {
    const positions = new Map()
    for (const position of [
      ...(Array.isArray(this.config.dumpChests) ? this.config.dumpChests : []),
      ...this.depositChestPositions()
    ]) {
      if (!position || !['x', 'y', 'z'].every(axis => Number.isFinite(Number(position[axis])))) continue
      const normalized = new Vec3(
        Math.floor(Number(position.x)),
        Math.floor(Number(position.y)),
        Math.floor(Number(position.z))
      )
      positions.set(this.chestPositionKey(normalized), normalized)
    }
    return [...positions.values()]
  }

  safeHotbarIndex() {
    const slots = this.bot.inventory?.slots || []
    for (let slot = 36; slot <= 44; slot += 1) {
      if (!slots[slot]) return slot - 36
    }
    for (let slot = 36; slot <= 44; slot += 1) {
      if (!this.isGemItem(slots[slot]) && !this.isProtectedGear(slots[slot])) return slot - 36
    }
    return -1
  }

  selectSafeHotbarSlot() {
    const index = this.safeHotbarIndex()
    if (index < 0) throw new Error('No empty or unprotected hotbar slot is available to open a chest safely')
    this.bot.setQuickBarSlot(index)
  }

  chestPositionKey(position) {
    return `${Math.floor(Number(position.x))},${Math.floor(Number(position.y))},${Math.floor(Number(position.z))}`
  }

  depositChestPositions() {
    const positions = new Map()
    const add = position => {
      if (!position || !['x', 'y', 'z'].every(axis => Number.isFinite(Number(position[axis])))) return
      const normalized = new Vec3(
        Math.floor(Number(position.x)),
        Math.floor(Number(position.y)),
        Math.floor(Number(position.z))
      )
      positions.set(this.chestPositionKey(normalized), normalized)
    }

    add(this.config.depositChest)
    if (typeof this.bot.findBlocks === 'function') {
      const found = this.bot.findBlocks({
        matching: block => ['chest', 'trapped_chest'].includes(String(block?.name || '').toLowerCase()),
        maxDistance: this.number(this.config.depositChestSearchRadius, 128),
        count: Number.MAX_SAFE_INTEGER
      })
      for (const position of found || []) add(position)
    }

    const seenContainers = new Set()
    const offsets = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
    return [...positions.values()].filter(position => {
      const key = this.chestPositionKey(position)
      const block = this.bot.blockAt?.(position)
      let containerKey = key
      if (block && ['chest', 'trapped_chest'].includes(block.name)) {
        for (const offset of offsets) {
          const neighbor = position.plus(offset)
          const neighborKey = this.chestPositionKey(neighbor)
          if (positions.has(neighborKey) && this.bot.blockAt?.(neighbor)?.name === block.name) {
            containerKey = [key, neighborKey].sort().join('|')
            break
          }
        }
      }
      if (seenContainers.has(containerKey)) return false
      seenContainers.add(containerKey)
      return true
    })
  }

  async openChest(position) {
    const blockPosition = new Vec3(Math.floor(position.x), Math.floor(position.y), Math.floor(position.z))
    const chestCenter = blockPosition.offset(0.5, 0.5, 0.5)
    await this.moveNear(chestCenter, 4.5)
    const block = this.bot.blockAt(blockPosition)
    if (!block || !['chest', 'trapped_chest'].includes(block.name)) {
      throw new Error(`No chest found at ${blockPosition.x}, ${blockPosition.y}, ${blockPosition.z}`)
    }
    if (this.bot.currentWindow) throw new Error('Another window is already open')
    this.selectSafeHotbarSlot()
    if (!await this.actionDelay('container-open', 160, 320)) throw new Error('Auto emerald stopped')
    const face = this.config.chestFace || { x: 1, y: 0, z: 0 }
    const cursor = new Vec3(1, 0.5, 0.5)
    try {
      const window = await this.withTimeout(
        this.bot.openContainer(block, new Vec3(Number(face.x), Number(face.y), Number(face.z)), cursor),
        this.number(this.config.windowTimeoutMs, 12000),
        'Chest window timed out'
      )
      this.window = window
      return window
    } catch (error) {
      if (this.bot.currentWindow) {
        this.window = this.bot.currentWindow
        this.closeOwnedWindow()
      }
      throw error
    }
  }

  closeOwnedWindow() {
    this.removeVillagerTradeListeners()
    const window = this.window
    this.window = null
    if (!window || this.bot.currentWindow !== window) return
    try {
      if (typeof window.close === 'function') {
        window.close()?.catch?.(() => {})
      } else {
        this.bot.closeWindow(window)?.catch?.(() => {})
      }
    } catch (_) {}
  }

  async transferFromOpenChest(window, emeraldOnly = false, allowInput = false) {
    let moved = 0
    let blocked = 0
    const hasInput = this.countItem(this.inputItemName, window) > 0
    const onlyItemName = emeraldOnly === true ? 'emerald' : emeraldOnly || null
    if (onlyItemName === 'emerald' && hasInput && !allowInput) return { moved, blocked }
    const windowStart = Number.isInteger(window.inventoryStart) ? window.inventoryStart : null
    if (windowStart === null) throw new Error('Chest window has no player-inventory slot mapping')

    for (let slot = PLAYER_INVENTORY_START; slot <= PLAYER_INVENTORY_END; slot += 1) {
      if (this.shouldStop()) break
      const item = this.inventorySlot(slot, window)
      if (!item || (onlyItemName && item.name !== onlyItemName)) continue
      if (!onlyItemName && (item.name === this.inputItemName || this.isProtectedItem(item))) continue
      if (onlyItemName === 'emerald' && !this.chestHasSpaceFor(window, item.name)) break
      const windowSlot = windowStart + slot - PLAYER_INVENTORY_START
      const windowItem = window.slots?.[windowSlot]
      if (!windowItem || windowItem.type !== item.type || windowItem.count !== item.count) continue

      try {
        await this.withTimeout(
          this.bot.clickWindow(windowSlot, 0, 1),
          this.number(this.config.clickTimeoutMs, 5000),
          `Chest transfer timed out for ${item.name}`
        )
        if (!await this.actionDelay('container-transfer', 110, 220)) break
      } catch (error) {
        if (this.shouldStop()) break
        blocked += 1
        this.bot.emit('botWarning', `Auto emerald could not deposit ${item.name}: ${error.message}`)
        continue
      }

      const deadline = Date.now() + this.number(this.config.clickAckTimeoutMs, 1500)
      let updated = false
      while (!this.shouldStop() && Date.now() < deadline) {
        const after = window.slots?.[windowSlot]
        if (!after || after.type !== item.type || after.count < item.count) {
          updated = true
          break
        }
        await this.wait(100)
      }
      if (updated) moved += 1
      else blocked += 1
    }
    return { moved, blocked }
  }

  chestHasSpaceFor(window, itemName) {
    const chestSlots = Number.isInteger(window?.inventoryStart) ? window.inventoryStart : 0
    if (chestSlots < 1) return false
    for (let slot = 0; slot < chestSlots; slot += 1) {
      const item = window.slots?.[slot]
      if (!item) return true
      if (item.name === itemName &&
        Number(item.count) < (Number(item.stackSize) || MAX_STACK_SIZE)) return true
    }
    return false
  }

  async depositEmeralds(allowInput = false) {
    if (this.countItem(this.inputItemName) > 0 && !allowInput) return false
    const positions = this.depositChestPositions()
    if (!positions.length) throw new Error('No emerald deposit chest is configured or found nearby')
    const primaryPosition = this.config.depositChest || positions[0]
    const primaryKey = this.chestPositionKey(primaryPosition)
    this.phase = 'depositing emeralds'
    let primaryFullWithEmeralds = false
    let primaryFullWithEmeraldBlocks = false
    let fallbackHasSpace = false
    let moved = 0
    try {
      for (const position of positions) {
        if (this.shouldStop()) break
        const isPrimary = this.chestPositionKey(position) === primaryKey
        let window
        try {
          window = await this.openChest(position)
          if (isPrimary && this.chestFullWithEmeraldBlocks(window)) {
            primaryFullWithEmeraldBlocks = true
            break
          }
          if (isPrimary) primaryFullWithEmeralds = this.chestFullWithEmeralds(window)

          if (this.countItem('emerald', window) > 0 && this.chestHasSpaceFor(window, 'emerald')) {
            if (!isPrimary) fallbackHasSpace = true
            const before = this.countItem('emerald', window)
            const result = await this.transferFromOpenChest(window, true, allowInput)
            const after = this.countItem('emerald', window)
            moved += result.moved
            if (!result.moved) {
              this.bot.emit('botWarning', `Auto emerald could not deposit emeralds into chest at ${this.chestPositionKey(position)}`)
            }
            if (isPrimary) primaryFullWithEmeralds = this.chestFullWithEmeralds(window)
            if (!isPrimary && after < before) fallbackHasSpace = true
          }
          if (this.countItem('emerald', window) === 0) break
        } catch (error) {
          if (this.shouldStop()) break
          this.bot.emit('botWarning', `Auto emerald could not check deposit chest at ${this.chestPositionKey(position)}: ${error.message}`)
        } finally {
          this.closeOwnedWindow()
        }
      }
    } finally {
      this.closeOwnedWindow()
      if (!this.stopRequested) this.phase = 'trading'
    }
    if (moved) this.bot.emit('botInfo', `Auto emerald deposited ${moved} emerald stack(s)`)
    if (primaryFullWithEmeraldBlocks) {
      this.finishIfChestFullWithBlocks()
    } else if (primaryFullWithEmeralds && !fallbackHasSpace && !this.shouldStop()) {
      await this.convertFullEmeraldChestToBlocks(primaryPosition)
    }
  }

  async scheduledDeposit() {
    if (this.countItem(this.inputItemName) > 0) {
      this.nextDepositAt = Date.now() + this.number(this.config.depositIntervalMs, 30000)
      return
    }
    this.closeOwnedWindow()
    try {
      await this.depositEmeralds()
    } catch (error) {
      if (!this.shouldStop()) this.bot.emit('botWarning', `Auto emerald deposit failed: ${error.message}`)
    }
    this.nextDepositAt = Date.now() + this.number(this.config.depositIntervalMs, 30000)
  }

  chestFullWithEmeralds(window) {
    const chestSlots = Number.isInteger(window?.inventoryStart) ? window.inventoryStart : 0
    if (chestSlots < 1) return false
    let hasEmeralds = false
    for (let slot = 0; slot < chestSlots; slot += 1) {
      const item = window.slots?.[slot]
      if (!item) return false
      if (item.name === 'emerald') hasEmeralds = true
    }
    return hasEmeralds
  }

  chestFullWithEmeraldBlocks(window) {
    const chestSlots = Number.isInteger(window?.inventoryStart) ? window.inventoryStart : 0
    if (chestSlots < 1) return false
    for (let slot = 0; slot < chestSlots; slot += 1) {
      const item = window.slots?.[slot]
      if (item?.name !== 'emerald_block' ||
        !Number.isFinite(Number(item.count)) ||
        Number(item.count) < (Number(item.stackSize) || MAX_STACK_SIZE)) return false
    }
    return true
  }

  finishIfChestFullWithBlocks() {
    this.bot.emit('botInfo', 'Auto emerald finished: the deposit double chest is full of emerald blocks')
    this.requestStop('emerald block chest is full')
  }

  async findCraftingTable() {
    const configured = this.config.craftingTable
    if (configured && Number.isFinite(Number(configured.x)) &&
      Number.isFinite(Number(configured.y)) && Number.isFinite(Number(configured.z))) {
      const block = this.bot.blockAt(new Vec3(
        Math.floor(Number(configured.x)),
        Math.floor(Number(configured.y)),
        Math.floor(Number(configured.z))
      ))
      if (block?.name === 'crafting_table') return block
    }
    const tableId = this.bot.registry?.blocksByName?.crafting_table?.id
    if (!Number.isInteger(tableId) || typeof this.bot.findBlock !== 'function') return null
    return this.bot.findBlock({
      matching: tableId,
      maxDistance: this.number(this.config.craftingTableSearchRadius, 48)
    })
  }

  async convertFullEmeraldChestToBlocks(position = this.config.depositChest) {
    if (!position) return
    const batchSize = Math.min(64, Math.max(1, Math.floor(this.number(this.config.emeraldBlockCraftBatchSize, 64))))
    let cycles = 0
    while (!this.shouldStop() && cycles < 64) {
      cycles += 1
      let window
      let craftCount = 0
      let craftingTable = null
      let emeraldsToWithdraw = 0
      try {
        window = await this.openChest(position)
        if (this.chestFullWithEmeraldBlocks(window)) {
          this.closeOwnedWindow()
          this.finishIfChestFullWithBlocks()
          return
        }
        if (!this.chestFullWithEmeralds(window)) {
          this.closeOwnedWindow()
          return
        }

        const chestSlots = window.inventoryStart
        let chestEmerald
        let chestEmeraldCount = 0
        for (let slot = 0; slot < chestSlots; slot += 1) {
          const item = window.slots?.[slot]
          if (item?.name !== 'emerald') continue
          chestEmerald ||= item
          chestEmeraldCount += Number(item.count) || 1
        }

        const playerEmeralds = this.countItem('emerald', window)
        const withdrawalCapacity = this.emeraldCapacity(window)
        const usableChestEmeralds = Math.min(chestEmeraldCount, withdrawalCapacity)
        const blockCapacity = this.itemCapacity('emerald_block', window)
        craftCount = Math.min(
          batchSize,
          Math.floor((playerEmeralds + usableChestEmeralds) / 9),
          blockCapacity
        )
        if (craftCount < 1) {
          this.bot.emit('botWarning', 'Auto emerald chest is full, but there is not enough inventory space or emeralds to craft a block')
          this.closeOwnedWindow()
          return
        }

        emeraldsToWithdraw = Math.max(0, craftCount * 9 - playerEmeralds)
        if (emeraldsToWithdraw > 0) {
          if (!chestEmerald || !window.withdraw) throw new Error('Emerald chest withdrawal is unavailable')
          const before = this.countItem('emerald', window)
          await this.withTimeout(
            window.withdraw(chestEmerald.type, chestEmerald.metadata, emeraldsToWithdraw, chestEmerald.nbt),
            this.number(this.config.clickTimeoutMs, 5000),
            'Emerald chest withdrawal timed out'
          )
          const after = this.countItem('emerald', window)
          if (after < before + emeraldsToWithdraw) {
            throw new Error(`Emerald chest withdrawal could not be verified (${after} of ${before + emeraldsToWithdraw} emeralds visible)`)
          }
        }
        this.closeOwnedWindow()

        craftingTable = await this.findCraftingTable()
        if (!craftingTable) throw new Error('No crafting table found nearby')
        await this.moveNear(craftingTable.position, 4.5)
        const emeraldBlockId = this.bot.registry?.itemsByName?.emerald_block?.id
        if (!Number.isInteger(emeraldBlockId) || typeof this.bot.recipesFor !== 'function' ||
          typeof this.bot.craft !== 'function') {
          throw new Error('Emerald block crafting is unavailable')
        }
        const recipe = this.bot.recipesFor(emeraldBlockId, 0, craftCount, craftingTable)[0]
        if (!recipe) throw new Error(`No emerald block recipe is available for ${craftCount} craft(s)`)

        this.selectSafeHotbarSlot()
        const beforeEmeralds = this.countItem('emerald')
        const beforeBlocks = this.countItem('emerald_block')
        this.phase = 'crafting emerald blocks'
        await this.withTimeout(
          this.bot.craft(recipe, craftCount, craftingTable),
          this.number(this.config.craftTimeoutMs, 45000),
          'Emerald block crafting timed out'
        )
        if (this.countItem('emerald') > beforeEmeralds - craftCount * 9 ||
          this.countItem('emerald_block') < beforeBlocks + craftCount) {
          throw new Error('Emerald block crafting did not produce the expected inventory change')
        }
        this.bot.emit('botInfo', `Auto emerald crafted ${craftCount} emerald block(s)`)
        if (this.shouldStop()) return

        const blockChest = await this.openChest(position)
        const result = await this.transferFromOpenChest(blockChest, 'emerald_block')
        if (!result.moved) throw new Error('Crafted emerald blocks could not be deposited into the emerald chest')
        if (this.chestFullWithEmeraldBlocks(blockChest)) {
          this.closeOwnedWindow()
          this.finishIfChestFullWithBlocks()
          return
        }
        this.closeOwnedWindow()
        if (!this.chestFullWithEmeralds(blockChest)) return
      } catch (error) {
        this.closeOwnedWindow()
        if (!this.shouldStop()) this.bot.emit('botWarning', `Auto emerald block conversion failed: ${error.message}`)
        return
      } finally {
        if (!this.stopRequested) this.phase = 'trading'
      }
    }
  }

  async dumpInventory() {
    const positions = this.dumpChestPositions()
    if (!positions.length) throw new Error('No dump chests are configured or found nearby')
    this.phase = 'dumping inventory'
    let moved = 0
    for (const position of positions) {
      if (this.shouldStop() || !this.dumpCandidates().length) break
      let window
      try {
        window = await this.openChest(position)
        const result = await this.transferFromOpenChest(window)
        moved += result.moved
      } catch (error) {
        if (this.shouldStop()) break
        this.bot.emit('botWarning', `Auto emerald dump chest unavailable: ${error.message}`)
      } finally {
        this.closeOwnedWindow()
      }
    }
    const remaining = this.dumpCandidates()
    if (remaining.length && this.isInventoryFull()) {
      throw new Error(`Dump chests could not clear ${remaining.length} unprotected inventory stack(s)`)
    }
    if (moved) this.bot.emit('botInfo', `Auto emerald stored ${moved} inventory stack(s)`)
    if (!this.stopRequested) this.phase = 'trading'
    return moved
  }

  inputChestPositions() {
    const positions = [
      this.config.inputChest,
      this.config.tripwireChest,
      ...(Array.isArray(this.config.inputChests) ? this.config.inputChests : []),
      ...(Array.isArray(this.config.tripwireChests) ? this.config.tripwireChests : []),
      ...(Array.isArray(this.config.dumpChests) ? this.config.dumpChests : []),
      this.config.depositChest
    ]
    if (typeof this.bot.findBlocks === 'function') {
      const found = this.bot.findBlocks({
        matching: block => ['chest', 'trapped_chest'].includes(String(block?.name || '').toLowerCase()),
        maxDistance: this.number(this.config.inputChestSearchRadius, 48),
        count: Number.MAX_SAFE_INTEGER
      })
      positions.push(...(found || []))
    }

    const validPositions = positions.filter(position => position && Number.isFinite(Number(position.x)) &&
      Number.isFinite(Number(position.y)) && Number.isFinite(Number(position.z)))
    const unique = new Map()
    for (const position of validPositions) {
      const normalized = new Vec3(
        Math.floor(Number(position.x)),
        Math.floor(Number(position.y)),
        Math.floor(Number(position.z))
      )
      unique.set(this.chestPositionKey(normalized), normalized)
    }
    return [...unique.values()]
  }

  async withdrawInputFromStorage() {
    const positions = this.inputChestPositions()
    let total = 0
    for (const position of positions) {
      if (this.shouldStop()) break
      let window
      try {
        window = await this.openChest(position)
        const chestSlots = Number.isInteger(window.inventoryStart) ? window.inventoryStart : 0
        for (let slot = 0; slot < chestSlots; slot += 1) {
          if (this.shouldStop()) break
          const item = window.slots?.[slot]
          if (item?.name !== this.inputItemName) continue
          const count = Math.min(Number(item.count) || 1, this.inputCapacity(window))
          if (count < 1) continue
          const before = this.countItem(this.inputItemName, window)
          try {
            await this.withTimeout(
              window.withdraw(item.type, item.metadata, count, item.nbt),
              this.number(this.config.clickTimeoutMs, 5000),
              `${this.inputItemName} chest withdrawal timed out`
            )
            const after = this.countItem(this.inputItemName, window)
            if (after > before) total += after - before
            await this.actionDelay('input-withdraw', 90, 150)
          } catch (error) {
            if (this.shouldStop()) break
            this.bot.emit('botWarning', `Auto emerald could not withdraw ${this.inputItemName} from a chest: ${error.message}`)
          }
        }
      } catch (error) {
        if (this.shouldStop()) break
        this.bot.emit('botWarning', `Auto emerald could not check an input chest: ${error.message}`)
      } finally {
        this.closeOwnedWindow()
      }
    }
    if (total > 0) {
      this.bot.emit('botInfo', `Auto emerald checked ${positions.length} configured chests and retrieved ${total} ${this.inputItemName} from storage`)
    } else {
      this.bot.emit('botInfo', `Auto emerald checked ${positions.length} configured chests; no ${this.inputItemName} found`)
    }
    return total
  }

  async requestInput() {
    if (this.shouldStop() || !this.config.inputCommand) return
    const command = String(this.config.inputCommand)
    this.bot.chat(command.startsWith('/') ? command : `/${command}`)
    this.inputRequests += 1
    this.nextInputAt = Date.now() + this.number(this.config.inputCooldownMs, 30000)
    this.bot.emit('botInfo', `Auto emerald requested ${this.inputItemName} with ${command}`)
  }

  async waitForNextWork() {
    const now = Date.now()
    const deadlines = [this.nextInputAt, this.nextDepositAt].filter(deadline => deadline > now)
    const delay = Math.min(1000, deadlines.length ? Math.max(100, Math.min(...deadlines) - now) : 1000)
    await this.wait(delay)
  }

  async tradingLoop(villagerWindow) {
    let failedBatches = 0
    const configuredBatchLimit = Math.min(16, Math.max(1, Math.floor(this.number(this.config.tradeBatchSize, 12))))
    let batchLimit = configuredBatchLimit
    let successfulBatches = 0
    let tradesSinceRefresh = 0
    let nextInputChestCheckAt = 0
    let nextCapacityWarningAt = 0
    const tradeSpeed = this.number(this.config.tradeSpeedMultiplier, 5)
    while (!this.shouldStop()) {
      if (Date.now() >= this.nextDepositAt) {
        if (this.countItem(this.inputItemName, villagerWindow) === 0) {
          this.closeOwnedWindow()
          villagerWindow = null
        }
        await this.scheduledDeposit()
        if (this.shouldStop()) break
      }

      if (this.isInventoryFull(villagerWindow)) {
        this.closeOwnedWindow()
        villagerWindow = null
        await this.dumpInventory()
        if (this.shouldStop()) break
      }

      const inputCount = this.countItem(this.inputItemName, villagerWindow)
      if (inputCount === 0) {
        if (Date.now() >= nextInputChestCheckAt) {
          this.closeOwnedWindow()
          villagerWindow = null
          const retrieved = await this.withdrawInputFromStorage()
          if (retrieved > 0) {
            nextInputChestCheckAt = 0
            continue
          }
          nextInputChestCheckAt = Date.now() + this.number(this.config.inputChestCheckIntervalMs, 5000)
        }
        if (this.config.inputCommand && this.countItem(this.inputItemName, villagerWindow) === 0 && Date.now() >= this.nextInputAt) {
          await this.actionDelay('input-command', 180, 400)
          if (this.shouldStop()) break
          await this.requestInput()
        }
      }

      if (this.countItem(this.inputItemName, villagerWindow) === 0) {
        await this.waitForNextWork()
        continue
      }
      nextInputChestCheckAt = 0

      const beforeInput = this.countItem(this.inputItemName, villagerWindow)
      if (!villagerWindow || this.bot.currentWindow !== villagerWindow) {
        if (!await this.actionDelay('villager-reopen', 300, 550, tradeSpeed)) break
        villagerWindow = await this.openVillager(this.fletcher)
      }
      const tradeIndex = this.findInputEmeraldTrade(villagerWindow.trades)
      if (tradeIndex < 0) {
        this.closeOwnedWindow()
        villagerWindow = null
        throw new Error(`Villager no longer offers ${this.inputItemName} for emeralds`)
      }
      const trade = villagerWindow.trades[tradeIndex]
      const realPrice = Number(trade.realPrice)
      if (!Number.isFinite(realPrice) || realPrice < 1) {
        this.closeOwnedWindow()
        villagerWindow = null
        throw new Error(`Fletcher returned an invalid live ${this.inputItemName} price`)
      }

      const maximumUses = Number(trade.maximumNbTradeUses)
      const usedTrades = Number(trade.nbTradeUses)
      const availableUses = Number.isFinite(maximumUses) && Number.isFinite(usedTrades)
        ? Math.max(0, maximumUses - usedTrades)
        : Math.floor(beforeInput / realPrice)
      const outputCount = Math.max(1, Number(trade.outputItem?.count || trade.outputs?.[0]?.count) || 1)
      if (availableUses < 1) {
        this.closeOwnedWindow()
        villagerWindow = null
        await this.wait(5000)
        continue
      }
      if (beforeInput < realPrice) {
        if (Date.now() >= nextInputChestCheckAt) {
          this.closeOwnedWindow()
          villagerWindow = null
          const retrieved = await this.withdrawInputFromStorage()
          if (retrieved > 0) {
            nextInputChestCheckAt = 0
            continue
          }
          nextInputChestCheckAt = Date.now() + this.number(this.config.inputChestCheckIntervalMs, 5000)
        }
        if (this.config.inputCommand && Date.now() >= this.nextInputAt) {
          await this.actionDelay('input-command', 180, 400)
          if (!this.shouldStop()) await this.requestInput()
        }
        await this.waitForNextWork()
        continue
      }

      const maximumTrades = Math.min(
        this.maxTradesPerBatch(realPrice, batchLimit, this.emeraldCapacity(villagerWindow)),
        Math.floor(beforeInput / realPrice),
        availableUses
      )
      const count = this.tradeCapacity(realPrice, outputCount, maximumTrades, villagerWindow)
      if (count < 1) {
        this.closeOwnedWindow()
        villagerWindow = null
        if (this.dumpCandidates().length) {
          try {
            await this.dumpInventory()
            continue
          } catch (error) {
            this.bot.emit('botWarning', `Auto emerald could not free inventory space from dump chests: ${error.message}`)
          }
        }
        try {
          await this.depositEmeralds(true)
        } catch (error) {
          if (!this.shouldStop()) this.bot.emit('botWarning', `Auto emerald could not deposit emeralds to free trade space: ${error.message}`)
        }
        if (this.shouldStop()) break
        if (Date.now() >= nextCapacityWarningAt) {
          this.bot.emit('botWarning', `Auto emerald is waiting for inventory space; ${this.inputItemName} will not be dropped`)
          nextCapacityWarningAt = Date.now() + 30000
        }
        await this.wait(5000)
        continue
      }

      const beforeEmerald = this.countItem('emerald', villagerWindow)
      let tradeError = null
      try {
        await this.withTimeout(
          this.bot.trade(villagerWindow, tradeIndex, count),
          this.number(this.config.tradeTimeoutMs, 30000),
          'Trade batch timed out'
        )
      } catch (error) {
        tradeError = error
      }

      if (tradeError) {
        const progress = await this.waitForTradeProgress(
          villagerWindow, beforeInput, beforeEmerald, realPrice, outputCount, count
        )
        this.closeOwnedWindow()
        villagerWindow = null
        if (this.shouldStop()) break
        this.bot.emit('botWarning', `Auto emerald trade batch failed: ${tradeError.message}`)
        const minimumSpaceBatch = this.emeraldCapacity() === 0
          ? Math.floor(MAX_STACK_SIZE / realPrice) + 1
          : 1
        batchLimit = Math.max(minimumSpaceBatch, Math.floor(count / 2))
        successfulBatches = 0
        const afterInput = progress.afterInput
        const afterEmerald = progress.afterEmerald
        if (progress.progressed) {
          const verifiedTrades = progress.verifiedTrades
          this.tradeCount += verifiedTrades
          this.bot.emit('botInfo', `Auto emerald recovered ${verifiedTrades} verified trade(s) after a batch error`)
          failedBatches = 0
        } else {
          failedBatches += 1
        }
        await this.actionDelay('trade-retry', 450, 750)
        if (afterInput === 0) {
          await this.depositEmeralds()
        } else if (this.isInventoryFull() || /destination full/i.test(tradeError.message)) {
          await this.dumpInventory()
        }
        if (failedBatches >= 3) {
          throw new Error('Three consecutive trade batches failed')
        }
        continue
      }

      const progress = await this.waitForTradeProgress(
        villagerWindow, beforeInput, beforeEmerald, realPrice, outputCount, count
      )
      const afterInput = progress.afterInput
      const afterEmerald = progress.afterEmerald
      if (!progress.progressed) {
        failedBatches += 1
        this.closeOwnedWindow()
        villagerWindow = null
        const minimumSpaceBatch = this.emeraldCapacity() === 0
          ? Math.floor(MAX_STACK_SIZE / realPrice) + 1
          : 1
        batchLimit = Math.max(minimumSpaceBatch, Math.floor(count / 2))
        successfulBatches = 0
        this.bot.emit('botWarning', `Auto emerald trade made no verified ${this.inputItemName}-to-emerald progress; reopening the fletcher`)
        await this.actionDelay('trade-reopen', 450, 750, tradeSpeed)
        if (failedBatches >= 3) throw new Error('Three consecutive trade batches made no verified progress')
        continue
      }

      const verifiedTrades = progress.verifiedTrades
      this.tradeCount += verifiedTrades
      this.bot.emit('botInfo', `Auto emerald traded ${verifiedTrades} time(s): ${beforeInput - afterInput} ${this.inputItemName} for ${afterEmerald - beforeEmerald} emerald(s)`)
      failedBatches = 0
      tradesSinceRefresh += verifiedTrades
      successfulBatches += 1
      if (successfulBatches >= 3 && batchLimit < configuredBatchLimit) {
        batchLimit += 1
        successfulBatches = 0
      }
      if (this.isInventoryFull(villagerWindow)) {
        this.closeOwnedWindow()
        villagerWindow = null
        await this.dumpInventory()
      } else if (Date.now() >= this.nextDepositAt && afterInput === 0) {
        this.closeOwnedWindow()
        villagerWindow = null
        await this.scheduledDeposit()
      } else if (tradesSinceRefresh >= 8) {
        this.closeOwnedWindow()
        villagerWindow = null
        tradesSinceRefresh = 0
        await this.actionDelay('villager-refresh', 500, 800, tradeSpeed)
      }
    }
  }
}

module.exports = AutoEmeraldController
