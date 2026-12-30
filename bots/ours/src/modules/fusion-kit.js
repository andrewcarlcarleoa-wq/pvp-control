const { now, sleep } = require('./util')
const {
  itemSearchText,
  matchesAny,
  normalizeText,
  textOf,
  windowEntries,
  windowTitle
} = require('./fusion-lobby')

const DEFAULT_HOSTS = ['fusion-network.xyz']
const DEFAULT_KIT = 'MANHUNT KIT'

const DEFAULT_CONFIG = {
  enabled: true,
  hosts: DEFAULT_HOSTS,
  // Live Fusion ignores the first selector right-click when it lands during
  // the post-transfer configuration settle. 2.5 s avoids a wasted 12 s attempt.
  startDelayMs: 2500,
  maxAttempts: 3,
  retryCooldownMs: 3500,
  targetKit: DEFAULT_KIT,
  botKits: {},
  modeKits: {},
  kitAliases: {},
  menuDebug: false,
  handoffOnFailure: true,
  selector: {
    preferredHotbarIndex: 3,
    // Fusion moves the selector between hotbar 4 and hotbar 1 depending on the
    // lobby; live PvP Practice exposed it as recovery_compass in slot 0.
    preferredHotbarIndices: [3, 0],
    itemNames: ['book', 'paper', 'nether_star', 'compass', 'recovery_compass'],
    namePatterns: ['kit selector', 'kit_selector'],
    allowPreferredFallback: true,
    equipDelayMinMs: 200,
    equipDelayMaxMs: 400,
    openDelayMinMs: 120,
    openDelayMaxMs: 260,
    openCheckDelayMs: 250,
    windowTimeoutMs: 12000,
    windowCheckIntervalMs: 200,
    itemPollMs: 250,
    itemWaitMs: 8000
  },
  kit: {
    titlePatterns: ['kit selector', 'kit_selector', 'kits'],
    targetSlot: null,
    clickButton: 0,
    clickMode: 0,
    clickDelayMinMs: 250,
    clickDelayMaxMs: 450,
    findTimeoutMs: 5000,
    resultTimeoutMs: 4500
  },
  confirm: {
    titlePatterns: ['confirm', 'equip', 'select', 'manhunt', 'kit'],
    phrases: ['equip', 'select', 'confirm', 'claim', 'click to equip', 'click to select'],
    slot: null,
    onlyEntryFallback: true,
    clickButton: 0,
    clickMode: 0,
    clickDelayMinMs: 200,
    clickDelayMaxMs: 350,
    windowTimeoutMs: 5000,
    closeTimeoutMs: 5000,
    closeGraceMs: 900,
    maxClicks: 2
  },
  inventory: {
    verify: true,
    requireChange: true,
    allowTransfer: true,
    transferMinDistance: 8,
    settleMs: 900,
    timeoutMs: 6000,
    pollIntervalMs: 200
  }
}

function mergeConfig(config = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...config,
    hosts: Array.isArray(config.hosts) && config.hosts.length ? config.hosts : DEFAULT_HOSTS,
    botKits: { ...DEFAULT_CONFIG.botKits, ...(config.botKits || {}) },
    modeKits: { ...DEFAULT_CONFIG.modeKits, ...(config.modeKits || {}) },
    kitAliases: { ...DEFAULT_CONFIG.kitAliases, ...(config.kitAliases || {}) },
    selector: { ...DEFAULT_CONFIG.selector, ...(config.selector || {}) },
    kit: { ...DEFAULT_CONFIG.kit, ...(config.kit || {}) },
    confirm: { ...DEFAULT_CONFIG.confirm, ...(config.confirm || {}) },
    inventory: { ...DEFAULT_CONFIG.inventory, ...(config.inventory || {}) }
  }
}

function compactText(value) {
  return normalizeText(value).replace(/[^a-z0-9]/g, '')
}

function truncate(value, limit = 90) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function itemLabel(item) {
  if (!item) return 'unknown'
  const name = textOf(item.customName) || textOf(item.displayName) || item.displayName || item.name || 'unknown'
  return truncate(name)
}

function kitVariants(target, aliases = {}) {
  const wanted = normalizeText(target)
  const variants = new Set([wanted, compactText(wanted)])
  const entries = Object.entries(aliases || {})
  for (const [key, value] of entries) {
    if (normalizeText(key) !== wanted && compactText(key) !== compactText(wanted)) continue
    const values = Array.isArray(value) ? value : [value]
    for (const entry of values) {
      const normalized = normalizeText(entry)
      if (normalized) variants.add(normalized)
      const compact = compactText(entry)
      if (compact) variants.add(compact)
    }
  }
  variants.delete('')
  return [...variants]
}

function scoreKitEntry(item, target, aliases) {
  const search = itemSearchText(item)
  const display = normalizeText([
    textOf(item.customName),
    textOf(item.displayName),
    item.displayName,
    item.name
  ].filter(Boolean).join(' '))
  const searchCompact = compactText(search)
  const displayCompact = compactText(display)
  const variants = kitVariants(target, aliases)
  const wantedCompact = compactText(target)
  const tokens = normalizeText(target).split(/\s+/).filter(token => token.length > 1)

  let score = 0
  for (const variant of variants) {
    const variantCompact = compactText(variant)
    if (!variant) continue
    if (display.includes(variant) || displayCompact.includes(variantCompact)) {
      score = Math.max(score, 100)
    } else if (search.includes(variant) || searchCompact.includes(variantCompact)) {
      score = Math.max(score, 80)
    }
  }
  if (!score && wantedCompact && searchCompact.includes(wantedCompact)) score = 90
  if (!score && tokens.length && tokens.every(token => search.includes(token))) score = 60
  if (!score && tokens.length === 1 && search.includes(tokens[0])) score = 40
  return score
}

function findKitEntry(window, target, options = {}) {
  const preferredSlot = Number.isInteger(options.targetSlot) ? options.targetSlot : null
  const aliases = options.aliases || {}
  const entries = windowEntries(window)
    .map(entry => ({
      ...entry,
      score: scoreKitEntry(entry.item, target, aliases)
    }))
    .filter(entry => entry.score > 0)

  if (entries.length) {
    entries.sort((a, b) => b.score - a.score ||
      Number(a.slot === preferredSlot ? 0 : 1) - Number(b.slot === preferredSlot ? 0 : 1) ||
      a.slot - b.slot)
    return {
      item: entries[0].item,
      slot: entries[0].slot,
      matched: true,
      fallback: false,
      score: entries[0].score
    }
  }

  if (preferredSlot != null) {
    const slots = Array.isArray(window?.slots) ? window.slots : []
    const item = slots[preferredSlot]
    if (item) {
      return { item, slot: preferredSlot, matched: false, fallback: true, score: 0 }
    }
  }
  return null
}

function findConfirmEntry(window, target, config = {}) {
  const entries = windowEntries(window)
  if (!entries.length) return null

  const phrases = [
    ...(Array.isArray(config.phrases) ? config.phrases : []),
    target
  ].filter(Boolean)
  const aliases = config.aliases || {}
  const matched = []
  for (const entry of entries) {
    const text = itemSearchText(entry.item)
    // Explicit equip/confirm wording outranks the kit icon's own label. The
    // confirmation screen often shows both, and the icon is not the button.
    let score = 0
    for (const phrase of phrases) {
      if (matchesAny(text, [phrase])) score = Math.max(score, 120)
    }
    if (!score) score = scoreKitEntry(entry.item, target, aliases)
    if (score > 0) matched.push({ ...entry, score })
  }

  if (matched.length) {
    const slot = Number.isInteger(config.slot) ? config.slot : null
    matched.sort((a, b) => b.score - a.score ||
      Number(a.slot === slot ? 0 : 1) - Number(b.slot === slot ? 0 : 1) ||
      a.slot - b.slot)
    return { item: matched[0].item, slot: matched[0].slot, matched: true, fallback: false }
  }

  if (Number.isInteger(config.slot)) {
    const slots = Array.isArray(window?.slots) ? window.slots : []
    if (slots[config.slot]) {
      return { item: slots[config.slot], slot: config.slot, matched: false, fallback: true }
    }
  }

  if (config.onlyEntryFallback !== false && entries.length === 1) {
    return { item: entries[0].item, slot: entries[0].slot, matched: false, fallback: true }
  }
  return null
}

function menuSummary(window, limit = 30) {
  return windowEntries(window)
    .slice(0, limit)
    .map(entry => `${entry.slot}:${itemLabel(entry.item)}`)
    .join(' | ')
}

class FusionKitController {
  constructor(bot, config = {}, inventory, options = {}) {
    this.bot = bot
    this.inventory = inventory
    this.config = mergeConfig(config)
    this.host = String(options.host || '').toLowerCase().split(':')[0]
    this.humanize = options.humanize || null
    this.getMode = typeof options.getMode === 'function' ? options.getMode : () => ''
    this.logFn = options.log || ((message, level = 'info') => bot.emit(level === 'warn' ? 'botWarning' : 'botInfo', message))
    this.onComplete = options.onComplete || (() => {})
    this.onFailed = options.onFailed || (() => {})

    this.active = false
    this.state = 'IDLE'
    this.startedAt = 0
    this.completedAt = 0
    this.attempts = 0
    this.lastError = ''
    this.retryAt = 0
    this.targetKit = ''
    this.inventoryBefore = ''
    this.inventoryChanged = false
    this.verifiedBy = ''
    this.kitOriginPosition = null
    this.kitOriginDimension = null
    this.movedDistance = 0
    this.dimensionChanged = false
    this.selectorItem = null
    this.selectorWindow = null
    this.confirmWindow = null
    this.kitEntry = null
    this.confirmEntry = null
    this.confirmClicks = 0
    this.deadline = 0
    this.openedAt = 0
    this.kitClickedAt = 0
    this.confirmClickedAt = 0
    this.resultDeadline = 0
    this.confirmDeadline = 0
    this.closeDeadline = 0
    this.verifyStartedAt = 0
    this.verifyDeadline = 0
    this.windowBusy = false
    this.openBusy = false
    this.handReserved = false
    this.timers = new Set()
    this.boundWindowOpen = window => this.handleWindowOpen(window)
    this.boundWindowClose = window => this.handleWindowClose(window)
    this.boundEnd = () => this.stop('connection closed')
  }

  log(message, level = 'info') {
    try { this.logFn(message, level) } catch (_) {}
  }

  enabledForHost() {
    if (this.config.enabled === false) return false
    const hosts = this.config.hosts || DEFAULT_HOSTS
    if (!this.host) return false
    return hosts.some(entry => {
      const host = String(entry || '').toLowerCase().split(':')[0]
      return host && (this.host === host || this.host.endsWith(`.${host}`))
    })
  }

  resolveTargetKit(mode = this.getMode()) {
    const username = String(this.bot.username || '').toLowerCase()
    const botKits = this.config.botKits || {}
    const botKey = Object.keys(botKits)
      .find(key => String(key).toLowerCase() === username)
    if (botKey && botKits[botKey]) return String(botKits[botKey])

    const modeKey = String(mode || '').toLowerCase()
    const modeKits = this.config.modeKits || {}
    if (modeKey && modeKits[modeKey]) return String(modeKits[modeKey])

    return String(this.config.targetKit || DEFAULT_KIT)
  }

  start() {
    if (this.active) return this.enabledForHost()
    if (!this.enabledForHost()) {
      this.active = false
      this.state = 'DISABLED'
      return false
    }
    this.active = true

    this.bot.on('windowOpen', this.boundWindowOpen)
    this.bot.on('windowClose', this.boundWindowClose)
    this.bot.on('end', this.boundEnd)
    this.state = 'ARMED'
    this.log(`Fusion kit selection armed for ${this.host}; target ${this.resolveTargetKit()}`)
    return true
  }

  claimHandReservation() {
    if (this.handReserved) return true
    if (typeof this.inventory?.reserveHandUse !== 'function') return true
    if (!this.inventory.reserveHandUse('fusion-kit')) return false
    this.handReserved = true
    return true
  }

  releaseHandReservation() {
    if (!this.handReserved) return
    try { this.inventory?.releaseHandUse?.('fusion-kit') } catch (_) {}
    this.handReserved = false
  }

  stop(reason = 'stopped') {
    if (!this.active && this.state === 'STOPPED') return
    this.active = false
    this.releaseHandReservation()
    this.clearTimers()
    this.bot.removeListener('windowOpen', this.boundWindowOpen)
    this.bot.removeListener('windowClose', this.boundWindowClose)
    this.bot.removeListener('end', this.boundEnd)
    this.selectorWindow = null
    this.confirmWindow = null
    this.state = 'STOPPED'
    this.lastError = reason
  }

  refreshConfig(config = {}) {
    this.config = mergeConfig(config)
    if (!this.enabledForHost()) {
      this.stop('disabled by configuration or host')
      return
    }
    if (!this.active) {
      this.start()
      return
    }
    if (['COMPLETE', 'FAILED', 'ARMED', 'STOPPED'].includes(this.state)) {
      this.state = 'ARMED'
      this.selectorWindow = null
      this.confirmWindow = null
      this.clearTimers()
    }
  }

  begin(reason = 'manual', options = {}) {
    if (!this.active) this.start()
    if (!this.active || !this.enabledForHost()) return false
    if (this.openBusy) return false

    this.releaseHandReservation()
    this.clearTimers()
    this.attempts = 0
    this.startedAt = now()
    this.completedAt = 0
    this.lastError = ''
    this.retryAt = 0
    this.inventoryChanged = false
    this.verifiedBy = ''
    this.kitOriginPosition = null
    this.kitOriginDimension = null
    this.movedDistance = 0
    this.dimensionChanged = false
    this.targetKit = normalizeText(options.targetKit || this.resolveTargetKit())
    this.selectorItem = null
    this.selectorWindow = null
    this.confirmWindow = null
    this.kitEntry = null
    this.confirmEntry = null
    this.confirmClicks = 0
    this.openedAt = 0
    this.kitClickedAt = 0
    this.confirmClickedAt = 0
    this.log(`Fusion kit selection started (${reason}); target ${this.targetKit}`)
    this.startDelay()
    return true
  }

  retry(reason = 'manual retry', options = {}) {
    if (!this.enabledForHost()) return false
    if (!this.active) this.start()
    if (!this.active) return false
    this.begin(reason, options)
    return true
  }

  addTimer(fn, delayMs) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      try { fn() } catch (error) { this.failAttempt(`timer failed: ${error.message}`) }
    }, Math.max(0, delayMs))
    this.timers.add(timer)
    return timer
  }

  clearTimers() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }

  startDelay() {
    if (!this.active) return
    this.state = 'WAIT_START'
    this.addTimer(() => {
      this.startAttempt().catch(error => this.failAttempt(`start failed: ${error.message}`))
    }, Number(this.config.startDelayMs) || 900)
  }

  async startAttempt() {
    if (!this.active) return
    if (this.attempts >= (Number(this.config.maxAttempts) || 3)) {
      this.failAttempt(`maximum kit attempts reached (${this.attempts})`)
      return
    }
    this.attempts += 1
    this.state = 'WAIT_ITEM'
    this.selectorWindow = null
    this.confirmWindow = null
    this.kitEntry = null
    this.confirmEntry = null
    this.confirmClicks = 0

    if (this.inventory?.isMending) {
      this.failAttempt('mending owns the hand; delaying Fusion kit selection')
      return
    }
    if (!this.claimHandReservation()) {
      this.failAttempt('another module owns the hand; delaying Fusion kit selection')
      return
    }
    if (this.bot.currentWindow) {
      // The selector can arrive after the previous attempt's window timeout.
      // Adopt it instead of treating our own delayed menu as a blocker.
      const openWindow = this.bot.currentWindow
      const title = windowTitle(openWindow)
      const entry = findKitEntry(openWindow, this.targetKit, {
        targetSlot: Number.isInteger(this.config.kit.targetSlot) ? this.config.kit.targetSlot : null,
        aliases: this.config.kitAliases
      })
      if (matchesAny(title, this.config.kit.titlePatterns || []) || entry) {
        this.adoptSelector(openWindow, title, entry)
        return
      }
      this.failAttempt('another container is already open; not clicking the kit selector')
      return
    }

    const cfg = this.config.selector
    const waitUntil = now() + (Number(cfg.itemWaitMs) || 8000)
    let item = this.findSelectorItem()
    while (!item && this.active && now() < waitUntil) {
      await sleep(Number(cfg.itemPollMs) || 250)
      item = this.findSelectorItem()
    }
    if (!this.active) return
    if (!item) {
      this.failAttempt('KIT SELECTOR item was not found in the hotbar or inventory')
      return
    }

    this.selectorItem = item
    this.inventoryBefore = this.inventorySnapshot()
    await this.openSelector(item)
  }

  findSelectorItem() {
    let items = []
    try {
      items = this.inventory?.items?.() || this.bot.inventory?.items?.() || []
    } catch (_) {
      return null
    }

    const cfg = this.config.selector || {}
    const names = cfg.itemNames || []
    const indices = Array.isArray(cfg.preferredHotbarIndices) && cfg.preferredHotbarIndices.length
      ? cfg.preferredHotbarIndices
      : [cfg.preferredHotbarIndex ?? 3]
    const preferredSlots = new Set(indices
      .map(index => Number(index))
      .filter(index => Number.isFinite(index) && index >= 0)
      .map(index => 36 + Math.max(0, Math.min(8, index))))
    const candidates = []
    for (const item of items) {
      const name = normalizeText(item?.name).replace(/^minecraft:/, '')
      const typeMatch = names.some(entry => {
        const wanted = normalizeText(entry).replace(/^minecraft:/, '')
        return name === wanted || name.endsWith(`:${wanted}`)
      })
      const text = itemSearchText(item)
      const named = matchesAny(text, cfg.namePatterns || [])
      const preferred = preferredSlots.has(item.slot)
      if (!named && !(preferred && (typeMatch || cfg.allowPreferredFallback !== false))) continue
      const rank = named && preferred ? 0 : named ? 1 : 2
      candidates.push({ item, named, preferred, rank })
    }
    candidates.sort((a, b) => a.rank - b.rank || Number(a.item.slot) - Number(b.item.slot))
    return candidates[0]?.item || null
  }

  heldMatches(item) {
    const held = this.bot.heldItem
    if (!held) return false
    if (held.slot === item?.slot) return true
    // bot.equip() from a non-hotbar slot swaps the stack into the selected
    // hotbar slot, so the original slot number is stale after the equip.
    const sameType = String(held.name || '') === String(item?.name || '')
    const sameName = textOf(held.customName) === textOf(item?.customName)
    return sameType && (sameName || !textOf(item?.customName))
  }

  async openSelector(item) {
    const cfg = this.config.selector || {}
    this.state = 'OPENING'
    this.openBusy = true
    try {
      const equipDelay = this.randomBetween(cfg.equipDelayMinMs ?? 200, cfg.equipDelayMaxMs ?? 400)
      this.log(`Waiting ${Math.round(equipDelay)}ms before equipping the KIT SELECTOR (${itemLabel(item)}, slot ${item.slot})`)
      await sleep(equipDelay)
      if (!this.active || this.state !== 'OPENING') return

      let equipped = false
      if (this.inventory?.equipHand) {
        equipped = await this.inventory.equipHand(item, 'fusion-kit')
      } else if (item.slot >= 36 && item.slot <= 44) {
        this.bot.setQuickBarSlot(item.slot - 36)
        equipped = true
      } else {
        await this.bot.equip(item, 'hand')
        equipped = true
      }
      if (!equipped) throw new Error('the KIT SELECTOR could not be equipped')

      const heldDeadline = now() + 700
      while (!this.heldMatches(item) && now() < heldDeadline && this.active && this.state === 'OPENING') {
        await sleep(50)
      }
      if (!this.heldMatches(item)) {
        throw new Error(`the KIT SELECTOR is not in hand (holding ${this.bot.heldItem?.name || 'nothing'})`)
      }

      const openDelay = this.randomBetween(cfg.openDelayMinMs ?? 120, cfg.openDelayMaxMs ?? 260)
      await sleep(openDelay)
      if (!this.active || this.state !== 'OPENING') return
      if (!this.heldMatches(item)) {
        throw new Error(`the KIT SELECTOR left the hand before opening (holding ${this.bot.heldItem?.name || 'nothing'})`)
      }

      this.state = 'WAIT_OPEN'
      this.openedAt = now()
      this.deadline = now() + (Number(cfg.windowTimeoutMs) || 12000)
      this.log('Right-clicking the KIT SELECTOR; waiting for the container')
      this.bot.activateItem()
      this.scheduleWindowCheck(Number(cfg.openCheckDelayMs) || 250)
    } catch (error) {
      this.failAttempt(`could not open the KIT SELECTOR: ${error.message}`)
    } finally {
      this.openBusy = false
    }
  }

  scheduleWindowCheck(delayMs = 0) {
    if (!this.active || ['ARMED', 'COMPLETE', 'FAILED', 'STOPPED', 'DISABLED', 'IDLE'].includes(this.state)) return
    this.addTimer(() => {
      this.checkWindow().catch(error => this.failAttempt(`window check failed: ${error.message}`))
    }, Math.max(0, delayMs))
  }

  async checkWindow() {
    if (!this.active || this.windowBusy) return
    if (this.state === 'WAIT_OPEN') {
      if (now() > this.deadline) {
        this.failAttempt('timed out waiting for the KIT SELECTOR container')
        return
      }
      const window = this.bot.currentWindow
      if (window) {
        this.handleWindowOpen(window)
        return
      }
      this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      return
    }

    if (this.state === 'SELECTING') {
      if (now() > this.deadline) {
        this.failAttempt(`timed out finding "${this.targetKit}" in the KIT SELECTOR`)
        return
      }
      const window = this.selectorWindow || this.bot.currentWindow
      if (!window) {
        this.failAttempt('the KIT SELECTOR closed before a kit was selected')
        return
      }
      const entry = findKitEntry(window, this.targetKit, {
        targetSlot: Number.isInteger(this.config.kit.targetSlot) ? this.config.kit.targetSlot : null,
        aliases: this.config.kitAliases
      })
      if (!entry) {
        this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
        return
      }
      await this.clickKit(window, entry)
      return
    }

    if (this.state === 'WAIT_RESULT') {
      if (now() > this.resultDeadline) {
        this.failAttempt('timed out waiting for the kit confirmation or menu close')
        return
      }
      const window = this.bot.currentWindow
      if (!window) {
        this.verifyInventory('the KIT SELECTOR closed after selecting the kit')
        return
      }
      if (window !== this.selectorWindow) {
        this.handleWindowOpen(window)
        return
      }
      const settleMs = Number(this.config.inventory.settleMs) || 900
      if (this.kitClickedAt && now() - this.kitClickedAt >= settleMs &&
        this.inventorySnapshot() !== this.inventoryBefore) {
        this.log('The kit was applied but the selector stayed open; closing it')
        this.closeWindow(window)
        this.verifyInventory('the KIT SELECTOR was closed after the kit was applied')
        return
      }
      this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      return
    }

    if (this.state === 'WAIT_CONFIRM') {
      if (now() > this.confirmDeadline) {
        this.failAttempt(`timed out finding the confirmation control for "${this.targetKit}"`)
        return
      }
      const window = this.confirmWindow || this.bot.currentWindow
      if (!window) {
        this.verifyInventory('the confirmation menu closed before it was clicked')
        return
      }
      const entry = this.findConfirmation(window)
      if (!entry) {
        this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
        return
      }
      await this.clickConfirmation(window, entry)
      return
    }

    if (this.state === 'WAIT_CLOSE') {
      const window = this.bot.currentWindow
      if (!window) {
        this.verifyInventory('the kit confirmation menu closed')
        return
      }
      if (window !== this.confirmWindow) {
        this.handleWindowOpen(window)
        return
      }
      const graceMs = Number(this.config.confirm.closeGraceMs) || 900
      if (this.confirmClickedAt && now() - this.confirmClickedAt >= graceMs &&
        this.inventorySnapshot() !== this.inventoryBefore) {
        this.log('The kit was applied but the confirmation menu stayed open; closing it')
        this.closeWindow(window)
        this.verifyInventory('the confirmation menu was closed after the kit was applied')
        return
      }
      if (now() > this.closeDeadline) {
        if (this.confirmClicks < (Number(this.config.confirm.maxClicks) || 2)) {
          const entry = this.findConfirmation(window)
          if (entry) {
            this.log('Confirmation menu remained open; clicking the equip control again')
            this.state = 'WAIT_CONFIRM'
            this.confirmDeadline = now() + (Number(this.config.confirm.windowTimeoutMs) || 5000)
            await this.clickConfirmation(window, entry)
            return
          }
        }
        this.failAttempt('the confirmation menu stayed open after clicking equip')
        return
      }
      this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      return
    }

    if (this.state === 'VERIFY_INVENTORY') {
      const elapsed = now() - this.verifyStartedAt
      const changed = this.inventorySnapshot() !== this.inventoryBefore
      const openWindow = this.bot.currentWindow
      // A kit can close the selector and open its variant/equip screen a
      // moment later. Adopt that window instead of closing it as leftover.
      if (openWindow && openWindow !== this.selectorWindow) {
        this.handleWindowOpen(openWindow)
        return
      }
      if (openWindow) this.closeWindow(openWindow)
      const transfer = this.transferSinceKit()
      // Manhunt-style queued game modes close the selector and move the bot
      // to an arena without giving the loadout until the match starts.
      const transferred = this.config.inventory.allowTransfer !== false &&
        (transfer.moved || transfer.dimensionChanged)
      if (elapsed >= (Number(this.config.inventory.settleMs) || 900) && !openWindow &&
        (changed || transferred || this.config.inventory.requireChange === false)) {
        this.inventoryChanged = changed
        this.verifiedBy = changed ? 'inventory' : transferred ? 'transfer' : 'configured'
        this.movedDistance = Math.round(transfer.distance * 10) / 10
        this.dimensionChanged = transfer.dimensionChanged
        this.complete()
        return
      }
      if (now() > this.verifyDeadline) {
        if (!this.config.inventory.verify) {
          this.verifiedBy = 'disabled'
          this.complete()
          return
        }
        this.failAttempt(openWindow
          ? 'the GUI stayed open after kit selection'
          : changed
            ? 'kit inventory did not settle in time'
            : 'the GUI closed but the inventory did not receive kit items and no transfer was observed')
        return
      }
      this.scheduleWindowCheck(this.config.inventory.pollIntervalMs || 200)
    }
  }

  handleWindowOpen(window) {
    if (!this.active || !window || window !== this.bot.currentWindow) return
    if (this.state === 'WAIT_OPEN') {
      // We just right-clicked the selector, so this container is ours even if
      // the title is raw NBT or the kit labels use an unusual font.
      const title = windowTitle(window)
      const entry = findKitEntry(window, this.targetKit, {
        targetSlot: Number.isInteger(this.config.kit.targetSlot) ? this.config.kit.targetSlot : null,
        aliases: this.config.kitAliases
      })
      this.adoptSelector(window, title, entry)
      return
    }
    if (this.state === 'OPENING') return

    if (this.state === 'WAIT_RESULT') {
      if (window !== this.selectorWindow) {
        this.adoptConfirmation(window)
      }
      return
    }

    if (this.state === 'WAIT_CONFIRM') {
      if (window !== this.confirmWindow) {
        // Some servers show one more variant screen after the first confirm.
        // Adopt it only when it still looks related to the target kit.
        const entry = findConfirmEntry(window, this.targetKit, {
          ...this.config.confirm,
          aliases: this.config.kitAliases
        })
        const title = windowTitle(window)
        if (entry || matchesAny(title, this.config.confirm.titlePatterns || [])) {
          this.adoptConfirmation(window)
        }
      }
      return
    }

    if (this.state === 'WAIT_CLOSE' && window !== this.confirmWindow) {
      const entry = findConfirmEntry(window, this.targetKit, {
        ...this.config.confirm,
        aliases: this.config.kitAliases
      })
      if (entry) this.adoptConfirmation(window)
      return
    }

    if (this.state === 'VERIFY_INVENTORY' && window !== this.selectorWindow) {
      // The selector already closed, and no other module owns a GUI while the
      // hand is reserved, so this late window belongs to the kit flow.
      const title = windowTitle(window)
      this.log(`Late kit window during verification${title ? ` (${title})` : ''}; handling it`, 'info')
      this.adoptConfirmation(window)
    }
  }

  adoptSelector(window, title = windowTitle(window), entry = null) {
    this.selectorWindow = window
    this.state = 'SELECTING'
    this.deadline = now() + (Number(this.config.kit.findTimeoutMs) || 5000)
    this.log(`KIT SELECTOR opened${title ? ` (${title})` : ''}; looking for "${this.targetKit}"`)
    if (this.config.menuDebug) {
      const summary = menuSummary(window)
      if (summary) this.log(`KIT SELECTOR grid: ${summary}`)
      const target = entry || findKitEntry(window, this.targetKit, {
        targetSlot: Number.isInteger(this.config.kit.targetSlot) ? this.config.kit.targetSlot : null,
        aliases: this.config.kitAliases
      })
      if (target) {
        this.log(`KIT SELECTOR target text [slot ${target.slot}]: `
          + `${truncate(itemSearchText(target.item), 320)}`)
      }
    }
    if (!entry) this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
    else this.scheduleWindowCheck(this.randomBetween(50, 120))
  }

  recordKitOrigin() {
    const position = this.bot.entity?.position
    this.kitOriginPosition = position
      ? { x: position.x, y: position.y, z: position.z }
      : null
    this.kitOriginDimension = this.bot.game?.dimension || null
  }

  transferSinceKit() {
    const position = this.bot.entity?.position
    const origin = this.kitOriginPosition
    if (!origin || !position) return { distance: 0, moved: false, dimensionChanged: false }
    const distance = Math.hypot(
      position.x - origin.x,
      position.y - origin.y,
      position.z - origin.z
    )
    const dimensionChanged = Boolean(this.kitOriginDimension &&
      this.bot.game?.dimension && this.bot.game.dimension !== this.kitOriginDimension)
    const threshold = Number(this.config.inventory.transferMinDistance) || 8
    return {
      distance,
      moved: distance >= threshold,
      dimensionChanged
    }
  }

  async clickKit(window, entry) {
    if (this.windowBusy) return
    this.windowBusy = true
    try {
      const cfg = this.config.kit
      const delay = this.randomBetween(cfg.clickDelayMinMs ?? 250, cfg.clickDelayMaxMs ?? 450)
      await sleep(delay)
      if (!this.active || this.state !== 'SELECTING') return
      if (this.bot.currentWindow !== window) {
        this.failAttempt('the KIT SELECTOR closed before the kit click')
        return
      }

      const currentEntry = findKitEntry(window, this.targetKit, {
        targetSlot: Number.isInteger(cfg.targetSlot) ? cfg.targetSlot : null,
        aliases: this.config.kitAliases
      })
      if (!currentEntry) {
        this.failAttempt(`"${this.targetKit}" disappeared from the KIT SELECTOR before the click`)
        return
      }

      this.kitEntry = currentEntry
      this.recordKitOrigin()
      this.state = 'WAIT_RESULT'
      this.kitClickedAt = now()
      this.resultDeadline = now() + (Number(cfg.resultTimeoutMs) || 4500)
      this.log(`Clicking ${currentEntry.matched ? `"${itemLabel(currentEntry.item)}"` : 'grid fallback'}`
        + ` in KIT SELECTOR slot ${currentEntry.slot} for target "${this.targetKit}"`
        + `${currentEntry.fallback ? ' (name match unavailable)' : ''}`)
      try {
        await this.bot.clickWindow(currentEntry.slot,
          Number(cfg.clickButton) || 0, Number(cfg.clickMode) || 0)
      } catch (error) {
        // Proxy/menu plugins can close the window while the click is in flight.
        this.log(`Kit click returned ${error.message}; checking the result`, 'info')
      }
      this.scheduleWindowCheck(250)
    } finally {
      this.windowBusy = false
    }
  }

  adoptConfirmation(window) {
    if (!this.active) return
    this.confirmWindow = window
    this.state = 'WAIT_CONFIRM'
    this.confirmClicks = 0
    this.confirmDeadline = now() + (Number(this.config.confirm.windowTimeoutMs) || 5000)
    const title = windowTitle(window)
    this.log(`Kit confirmation window opened${title ? ` (${title})` : ''}; waiting to equip`)
    if (this.config.menuDebug) {
      const summary = menuSummary(window)
      if (summary) this.log(`Confirmation grid: ${summary}`)
      const target = this.findConfirmation(window)
      if (target) {
        this.log(`Confirmation target text [slot ${target.slot}]: `
          + `${truncate(itemSearchText(target.item), 320)}`)
      }
    }
    this.scheduleWindowCheck(150)
  }

  findConfirmation(window) {
    return findConfirmEntry(window, this.targetKit, {
      ...this.config.confirm,
      aliases: this.config.kitAliases
    })
  }

  async clickConfirmation(window, entry) {
    if (this.windowBusy) return
    this.windowBusy = true
    try {
      const cfg = this.config.confirm
      const delay = this.randomBetween(cfg.clickDelayMinMs ?? 200, cfg.clickDelayMaxMs ?? 350)
      await sleep(delay)
      if (!this.active || !['WAIT_CONFIRM'].includes(this.state)) return
      if (this.bot.currentWindow !== window) {
        this.verifyInventory('the confirmation window closed before the equip click')
        return
      }
      const currentEntry = this.findConfirmation(window)
      if (!currentEntry) {
        this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
        return
      }

      this.confirmEntry = currentEntry
      this.confirmClicks += 1
      if (!this.kitOriginPosition) this.recordKitOrigin()
      this.state = 'WAIT_CLOSE'
      this.confirmClickedAt = now()
      this.closeDeadline = now() + (Number(cfg.closeTimeoutMs) || 5000)
      this.log(`Clicking equip in confirmation slot ${currentEntry.slot}`
        + ` (${itemLabel(currentEntry.item)}${currentEntry.fallback ? ', fallback' : ''})`)
      try {
        await this.bot.clickWindow(currentEntry.slot,
          Number(cfg.clickButton) || 0, Number(cfg.clickMode) || 0)
      } catch (error) {
        this.log(`Confirmation click returned ${error.message}; checking the result`, 'info')
      }
      this.scheduleWindowCheck(250)
    } finally {
      this.windowBusy = false
    }
  }

  handleWindowClose(window) {
    if (!this.active) return
    if (this.state === 'WAIT_OPEN') {
      this.failAttempt('the KIT SELECTOR closed before a kit was selected')
      return
    }
    if (this.state === 'SELECTING' && window === this.selectorWindow) {
      this.failAttempt('the KIT SELECTOR closed before a kit was selected')
      return
    }
    if (this.state === 'WAIT_CONFIRM' && window === this.confirmWindow) {
      this.verifyInventory('the confirmation window closed before the equip click')
      return
    }
    if (this.state === 'WAIT_RESULT' && window === this.selectorWindow) {
      this.verifyInventory('the KIT SELECTOR closed after selecting the kit')
      return
    }
    if (this.state === 'WAIT_CLOSE' && window === this.confirmWindow) {
      this.verifyInventory('the kit confirmation window closed')
    }
  }

  inventorySnapshot() {
    let items = []
    try {
      items = this.inventory?.items?.() || this.bot.inventory?.items?.() || []
    } catch (_) {
      return ''
    }
    return items
      .map(item => `${item.name || 'unknown'}x${item.count ?? 1}`)
      .sort()
      .join('|')
  }

  verifyInventory(reason) {
    if (!this.active) return
    this.state = 'VERIFY_INVENTORY'
    this.verifyStartedAt = now()
    this.verifyDeadline = now() + (Number(this.config.inventory.timeoutMs) || 6000)
    this.log(`${reason}; verifying kit items in the inventory`)
    this.scheduleWindowCheck(Number(this.config.inventory.pollIntervalMs) || 200)
  }

  complete() {
    if (!this.active || this.state === 'COMPLETE') return
    const elapsed = this.startedAt ? now() - this.startedAt : 0
    this.clearTimers()
    this.selectorWindow = null
    this.confirmWindow = null
    this.windowBusy = false
    this.openBusy = false
    this.state = 'COMPLETE'
    this.completedAt = now()
    this.retryAt = 0
    this.releaseHandReservation()
    const status = this.status()
    this.log(`Fusion kit selection complete: ${this.targetKit}`
      + ` (${status.kit?.slot != null ? `slot ${status.kit.slot}` : 'selected'},`
      + ` verified=${this.verifiedBy || 'unknown'}, inventory changed=${this.inventoryChanged},`
      + `${this.movedDistance ? ` moved=${this.movedDistance},` : ''}`
      + ` ${Math.max(0, Math.round(elapsed))}ms)`)
    try { this.bot.emit('fusionKitReady', status) } catch (_) {}
    try { this.onComplete(status) } catch (_) {}
  }

  failAttempt(reason) {
    if (!this.active) return
    const window = this.bot.currentWindow
    const owned = window && (window === this.selectorWindow || window === this.confirmWindow ||
      ['WAIT_OPEN', 'SELECTING', 'WAIT_RESULT', 'WAIT_CONFIRM', 'WAIT_CLOSE'].includes(this.state))
    this.clearTimers()
    this.selectorWindow = null
    this.confirmWindow = null
    this.windowBusy = false
    this.openBusy = false
    this.lastError = reason
    if (owned) this.closeWindow(window)
    this.log(`Fusion kit attempt ${this.attempts}/${Number(this.config.maxAttempts) || 3} failed: ${reason}`, 'warn')

    if (this.attempts >= (Number(this.config.maxAttempts) || 3)) {
      this.releaseHandReservation()
      this.state = 'FAILED'
      this.retryAt = 0
      const status = this.status()
      try { this.bot.emit('fusionKitFailed', status) } catch (_) {}
      try { this.onFailed(status) } catch (_) {}
      return
    }

    this.state = 'RETRY_WAIT'
    this.retryAt = now() + (Number(this.config.retryCooldownMs) || 3500)
    this.addTimer(() => {
      this.startAttempt().catch(error => this.failAttempt(`retry failed: ${error.message}`))
    }, this.config.retryCooldownMs || 3500)
  }

  closeWindow(window = this.bot.currentWindow) {
    if (!window) return
    try {
      const result = this.bot.closeWindow?.(window)
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch (_) {}
  }

  randomBetween(min, max) {
    const low = Math.max(0, Number(min) || 0)
    const high = Math.max(low, Number(max) || low)
    return low + Math.random() * (high - low)
  }

  status() {
    return {
      enabled: this.enabledForHost(),
      active: this.active,
      host: this.host,
      state: this.state,
      targetKit: this.targetKit || this.resolveTargetKit(),
      attempts: this.attempts,
      maxAttempts: Number(this.config.maxAttempts) || 3,
      lastError: this.lastError || null,
      startedAt: this.startedAt || null,
      completedAt: this.completedAt || null,
      retryAt: this.retryAt || null,
      inventoryChanged: this.inventoryChanged,
      verifiedBy: this.verifiedBy || null,
      movedDistance: this.movedDistance || 0,
      dimensionChanged: this.dimensionChanged,
      selector: this.selectorItem ? {
        slot: this.selectorItem.slot,
        name: itemLabel(this.selectorItem)
      } : null,
      kit: this.kitEntry ? {
        slot: this.kitEntry.slot,
        name: itemLabel(this.kitEntry.item),
        matched: this.kitEntry.matched,
        fallback: this.kitEntry.fallback
      } : null,
      confirm: this.confirmEntry ? {
        slot: this.confirmEntry.slot,
        name: itemLabel(this.confirmEntry.item),
        matched: this.confirmEntry.matched,
        fallback: this.confirmEntry.fallback
      } : null
    }
  }
}

module.exports = {
  DEFAULT_CONFIG,
  DEFAULT_KIT,
  FusionKitController,
  compactText,
  findConfirmEntry,
  findKitEntry,
  kitVariants,
  mergeConfig,
  scoreKitEntry
}
