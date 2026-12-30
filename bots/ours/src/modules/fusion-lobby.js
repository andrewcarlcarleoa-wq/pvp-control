const { now, sleep } = require('./util')

const DEFAULT_HOSTS = ['fusion-network.xyz']

const DEFAULT_CONFIG = {
  enabled: true,
  hosts: DEFAULT_HOSTS,
  initialDelayMs: 1500,
  pollIntervalMs: 2000,
  retryCooldownMs: 8000,
  maxAttempts: 3,
  scoreboardPatterns: ['server: lobby', 'server lobby'],
  chatPatterns: ['welcome, ', 'welcome to fusion network', 'server: lobby'],
  compass: {
    preferredHotbarIndex: 4,
    itemNames: ['compass'],
    namePatterns: ['gamemode selector', 'game mode selector', 'server selector'],
    allowPlainCompass: true,
    equipDelayMinMs: 200,
    equipDelayMaxMs: 400,
    openDelayMinMs: 120,
    openDelayMaxMs: 260
  },
  selector: {
    titlePatterns: ['server selector', 'server', 'selector', 'gamemode'],
    targetPhrase: 'pvp practice',
    targetSlot: 11,
    clickDelayMinMs: 250,
    clickDelayMaxMs: 450,
    windowTimeoutMs: 12000,
    windowCheckIntervalMs: 200,
    transferTimeoutMs: 20000,
    transferSettleMs: 1200,
    transferMinMs: 800
  },
  afterJoin: {
    emitKitpvpReady: true,
    commands: [],
    commandDelayMs: 800
  }
}

function mergeConfig(config = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...config,
    hosts: Array.isArray(config.hosts) && config.hosts.length ? config.hosts : DEFAULT_HOSTS,
    compass: { ...DEFAULT_CONFIG.compass, ...(config.compass || {}) },
    selector: { ...DEFAULT_CONFIG.selector, ...(config.selector || {}) },
    afterJoin: { ...DEFAULT_CONFIG.afterJoin, ...(config.afterJoin || {}) }
  }
}

// DeluxeMenus/server plugins often style menu labels with Unicode small
// capitals (ᴘᴠᴘ ᴘʀᴀᴄᴛɪᴄᴇ). Normalize those glyphs before matching so the
// selector does not depend on a particular resourcepack font.
const SMALL_CAPITALS = {
  'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g',
  'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n',
  'ᴏ': 'o', 'ᴘ': 'p', 'ǫ': 'q', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u',
  'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z'
}

function normalizeText(value) {
  return String(value || '')
    .replace(/§[0-9a-fk-or]/gi, ' ')
    .replace(/\\u00a7[0-9a-fk-or]/gi, ' ')
    .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡʏᴢ]/g, character => SMALL_CAPITALS[character] || character)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function collectText(value, output = [], depth = 0) {
  if (value == null || depth > 10) return output
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    output.push(String(value))
    return output
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, output, depth + 1)
    return output
  }
  if (typeof value !== 'object') return output

  for (const key of ['text', 'translate', 'value', 'name', 'displayName']) {
    if (typeof value[key] === 'string') output.push(value[key])
  }
  for (const key of ['extra', 'with', 'contents', 'data', 'lore', 'Name']) {
    if (value[key] !== undefined) collectText(value[key], output, depth + 1)
  }
  // "text" is usually a plain string (handled above), but raw NBT wraps even
  // that as { type: 'string', value: '...' }; descend only when it is an
  // object so the character is not pushed twice.
  if (value.text && typeof value.text === 'object') {
    collectText(value.text, output, depth + 1)
  }
  // prismarine-nbt represents compounds/lists as { type, value }. Window
  // titles are sometimes passed through in that raw form instead of a chat
  // component, so descend into the wrapper as well.
  if (value.type !== undefined && value.value !== undefined &&
    typeof value.value === 'object') {
    collectText(value.value, output, depth + 1)
  }
  if (typeof value.toJSON === 'function') {
    try { collectText(value.toJSON(), output, depth + 1) } catch (_) {}
  } else if (typeof value.toString === 'function' && value.toString !== Object.prototype.toString) {
    try { output.push(value.toString()) } catch (_) {}
  }
  return output
}

function textOf(value) {
  // Per-character chat components are extremely common in menu titles. Joining
  // their fragments without a separator is what makes "ᴘ"+"ᴠ"+"ᴘ" match
  // "pvp"; a space-joined string would only ever contain "p v p".
  return normalizeText(collectText(value).join(''))
}

function matchesAny(text, patterns) {
  const lower = normalizeText(text)
  return (patterns || []).some(pattern => lower.includes(normalizeText(pattern)))
}

function itemSearchText(item) {
  if (!item) return ''
  const values = [item.name, item.displayName]
  try { values.push(JSON.stringify(item.customName || '')) } catch (_) {}
  try { values.push(JSON.stringify(item.nbt || {})) } catch (_) {}
  try {
    const components = Array.isArray(item.components)
      ? item.components
      : item.componentMap instanceof Map
        ? [...item.componentMap.values()]
        : []
    for (const component of components) {
      values.push(component?.type, component?.data)
    }
  } catch (_) {}
  return textOf(values)
}

function windowTitle(window) {
  return textOf(window?.title)
}

function windowEntries(window) {
  const slots = Array.isArray(window?.slots) ? window.slots : []
  const inventoryStart = Number.isInteger(window?.inventoryStart)
    ? window.inventoryStart
    : Math.max(0, slots.length - 36)
  return slots.slice(0, inventoryStart)
    .map((item, slot) => ({ item, slot }))
    .filter(entry => entry.item)
}

function findMenuEntry(window, phrase, preferredSlot = 11) {
  const entries = windowEntries(window)
    .filter(entry => itemSearchText(entry.item).includes(normalizeText(phrase)))
  return entries.find(entry => entry.slot === preferredSlot) || entries[0] || null
}

class FusionLobbyController {
  constructor(bot, config = {}, inventory, options = {}) {
    this.bot = bot
    this.inventory = inventory
    this.config = mergeConfig(config)
    this.host = String(options.host || '').toLowerCase().split(':')[0]
    this.humanize = options.humanize || null
    this.logFn = options.log || ((message, level = 'info') => bot.emit(level === 'warn' ? 'botWarning' : 'botInfo', message))
    this.onComplete = options.onComplete || (() => {})
    this.active = false
    this.state = 'IDLE'
    this.scanBusy = false
    this.windowBusy = false
    this.spawnCount = 0
    this.completedSpawnCount = 0
    this.completedAt = 0
    this.attempts = 0
    this.retryAt = 0
    this.lastActionAt = 0
    this.lastError = ''
    this.sawLobbyMessage = false
    this.sawConfiguration = false
    this.lastWaitLogAt = 0
    this.selectorWindow = null
    this.selectorDeadline = 0
    this.originSpawnCount = 0
    this.originPosition = null
    this.originDimension = null
    this.selectedAt = 0
    this.scanTimer = null
    this.scanLoop = null
    this.windowTimer = null
    this.transferTimer = null

    this.boundSpawn = () => this.handleSpawn()
    this.boundWindowOpen = window => this.handleWindowOpen(window)
    this.boundWindowClose = window => this.handleWindowClose(window)
    this.boundMessage = message => this.handleMessage(message)
    this.boundEnd = () => this.stop('connection closed')
    this.boundConfiguration = () => {
      if (this.state === 'WAIT_TRANSFER' || this.state === 'WAIT_SELECTION') {
        this.sawConfiguration = true
        this.log('Fusion transfer entered the configuration phase; waiting for the new server')
      }
    }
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

  start() {
    if (this.active) return this.enabledForHost()
    this.active = true
    if (!this.enabledForHost()) {
      this.state = 'DISABLED'
      return false
    }

    this.bot.on('spawn', this.boundSpawn)
    this.bot.on('windowOpen', this.boundWindowOpen)
    this.bot.on('windowClose', this.boundWindowClose)
    this.bot.on('message', this.boundMessage)
    this.bot.on('end', this.boundEnd)
    this.bot._client?.on?.('start_configuration', this.boundConfiguration)

    this.attempts = 0
    this.retryAt = 0
    this.completedSpawnCount = 0
    this.completedAt = 0
    this.lastError = ''
    this.state = 'ARMED'
    this.log(`Fusion lobby navigation armed for ${this.host}; waiting for the lobby`)
    this.scheduleScan(this.config.initialDelayMs)
    this.scanLoop = setInterval(() => {
      if (!this.active || this.state !== 'ARMED') return
      this.scanLobby().catch(error => this.fail(`scan failed: ${error.message}`))
    }, Math.max(250, Number(this.config.pollIntervalMs) || 2000))
    return true
  }

  stop(reason = 'stopped') {
    if (!this.active && this.state === 'STOPPED') return
    this.active = false
    this.clearTimers()
    this.bot.removeListener('spawn', this.boundSpawn)
    this.bot.removeListener('windowOpen', this.boundWindowOpen)
    this.bot.removeListener('windowClose', this.boundWindowClose)
    this.bot.removeListener('message', this.boundMessage)
    this.bot.removeListener('end', this.boundEnd)
    this.bot._client?.removeListener?.('start_configuration', this.boundConfiguration)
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
    this.attempts = 0
    this.retryAt = 0
    this.state = 'ARMED'
    this.scheduleScan(250)
  }

  retry(reason = 'manual retry') {
    if (!this.enabledForHost()) return false
    if (!this.active) this.start()
    if (!this.active) return false
    this.clearActionTimers()
    this.attempts = 0
    this.retryAt = 0
    this.completedSpawnCount = 0
    this.completedAt = 0
    this.lastError = ''
    this.state = 'ARMED'
    this.log(`Fusion lobby navigation retry requested (${reason})`)
    this.scheduleScan(250)
    return true
  }

  clearActionTimers() {
    if (this.scanTimer) clearTimeout(this.scanTimer)
    if (this.windowTimer) clearTimeout(this.windowTimer)
    if (this.transferTimer) clearInterval(this.transferTimer)
    this.scanTimer = null
    this.windowTimer = null
    this.transferTimer = null
  }

  clearTimers() {
    this.clearActionTimers()
    if (this.scanLoop) clearInterval(this.scanLoop)
    this.scanLoop = null
  }

  scheduleScan(delayMs = 0) {
    if (!this.active) return
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null
      if (!this.active || this.state !== 'ARMED') return
      this.scanLobby().catch(error => this.fail(`scan failed: ${error.message}`))
    }, Math.max(0, delayMs))
  }

  handleSpawn() {
    this.spawnCount += 1
    this.sawConfiguration = false
    this.sawLobbyMessage = false

    if (this.state === 'WAIT_TRANSFER') {
      this.log(`Fusion transfer produced a new spawn (${this.spawnCount}); confirming the destination`)
      return
    }

    if (this.state === 'COMPLETE' && this.spawnCount > this.completedSpawnCount) {
      this.state = 'ARMED'
      this.attempts = 0
      this.retryAt = 0
      this.log(`New Fusion spawn ${this.spawnCount}; checking whether this is the main lobby again`)
      this.scheduleScan(this.config.initialDelayMs)
    }
  }

  handleMessage(message) {
    if (!this.active) return
    let text = ''
    try {
      text = normalizeText(message?.toString?.() || message?.json || '')
    } catch (_) {
      return
    }
    if (!text) return
    if (!matchesAny(text, this.config.chatPatterns)) return
    if (this.state === 'COMPLETE' && this.completedSpawnCount === this.spawnCount) return
    this.sawLobbyMessage = true
    if (this.state === 'ARMED') this.scheduleScan(250)
  }

  scoreboardText() {
    const boards = []
    const sidebar = this.bot.scoreboard?.sidebar
    if (sidebar) boards.push(sidebar)
    for (const board of Object.values(this.bot.scoreboards || {})) {
      if (board && !boards.includes(board)) boards.push(board)
    }

    return boards.map(board => {
      let items = []
      try {
        items = Array.isArray(board.items) ? board.items : Object.values(board.itemsMap || {})
      } catch (_) {}
      const entries = items.map(item => {
        try {
          return textOf(item?.displayName) || normalizeText(item?.name)
        } catch (_) {
          return normalizeText(item?.name)
        }
      })
      return [textOf(board?.title), ...entries].filter(Boolean).join('\n')
    }).join('\n')
  }

  findCompass() {
    let items = []
    try {
      items = this.inventory?.items?.() || this.bot.inventory?.items?.() || []
    } catch (_) {
      return null
    }

    const compass = this.config.compass || {}
    const names = compass.itemNames || ['compass']
    const namePatterns = compass.namePatterns || []
    const preferredSlot = 36 + Math.max(0, Math.min(8, Number(compass.preferredHotbarIndex) || 0))

    const candidates = items.map(item => {
      const name = normalizeText(item?.name).replace(/^minecraft:/, '')
      const isCompass = names.some(entry => {
        const wanted = normalizeText(entry).replace(/^minecraft:/, '')
        return name === wanted || name.endsWith(`:${wanted}`)
      })
      if (!isCompass) return null

      const text = itemSearchText(item)
      const named = matchesAny(text, namePatterns)
      const preferred = item.slot === preferredSlot
      const hotbar = item.slot >= 36 && item.slot <= 44
      if (!named && !preferred && compass.allowPlainCompass === false) return null
      const rank = named && preferred ? 0 : named ? 1 : preferred ? 2 : hotbar ? 3 : 4
      return { item, named, preferred, hotbar, rank }
    }).filter(Boolean)

    candidates.sort((a, b) => a.rank - b.rank || Number(a.item.slot) - Number(b.item.slot))
    return candidates[0] || null
  }

  lobbySignals() {
    const board = this.scoreboardText()
    const scoreboardLobby = matchesAny(board, this.config.scoreboardPatterns)
    const compass = this.findCompass()
    const compassLobby = Boolean(compass && (
      compass.named ||
      compass.preferred ||
      this.config.compass?.allowPlainCompass !== false
    ))
    return {
      board,
      scoreboardLobby,
      chatLobby: this.sawLobbyMessage,
      compass,
      compassLobby,
      lobby: scoreboardLobby || this.sawLobbyMessage || compassLobby
    }
  }

  async scanLobby() {
    if (!this.active || this.state !== 'ARMED' || this.scanBusy || !this.bot.entity) return
    if (!this.enabledForHost()) return
    if (this.completedSpawnCount && this.completedSpawnCount === this.spawnCount) return

    this.scanBusy = true
    try {
      if (this.bot.currentWindow) {
        // A selector that opened after the previous timeout should be used,
        // not ignored because the module is back in ARMED.
        this.handleWindowOpen(this.bot.currentWindow)
        return
      }
      if (now() < this.retryAt) return

      const signals = this.lobbySignals()
      if (!signals.lobby) return

      if (!signals.compass) {
        if (now() - this.lastWaitLogAt > 10000) {
          this.lastWaitLogAt = now()
          this.log('Fusion lobby detected, but the GAMEMODE SELECTOR compass is not in the inventory yet')
        }
        return
      }

      if (this.attempts >= (Number(this.config.maxAttempts) || 3)) {
        this.state = 'PAUSED'
        this.lastError = 'maximum selector attempts reached'
        this.log('Fusion lobby navigation paused after repeated selector failures; use "fusion retry" to try again', 'warn')
        return
      }

      this.attempts += 1
      this.lastActionAt = now()
      const reason = signals.scoreboardLobby ? 'SERVER: LOBBY' : signals.chatLobby ? 'lobby welcome' : 'GAMEMODE SELECTOR'
      this.log(`Fusion lobby detected (${reason}); opening the GAMEMODE SELECTOR compass`
        + ` (attempt ${this.attempts}/${Number(this.config.maxAttempts) || 3})`)
      await this.openSelector(signals.compass)
    } finally {
      this.scanBusy = false
    }
  }

  async openSelector(compass) {
    this.state = 'OPENING'
    this.selectorWindow = null
    this.selectorDeadline = 0

    try {
      const cfg = this.config.compass || {}
      const equipDelay = this.randomBetween(cfg.equipDelayMinMs ?? 200, cfg.equipDelayMaxMs ?? 400)
      await sleep(equipDelay)
      if (!this.active || this.state !== 'OPENING') return

      let equipped = false
      if (this.inventory?.equipHand) {
        equipped = await this.inventory.equipHand(compass.item, 'fusion-lobby')
      } else if (compass.item.slot >= 36 && compass.item.slot <= 44) {
        this.bot.setQuickBarSlot(compass.item.slot - 36)
        equipped = true
      } else {
        await this.bot.equip(compass.item, 'hand')
        equipped = true
      }

      if (!equipped) throw new Error('the compass could not be equipped')

      // setQuickBarSlot() updates the client inventory immediately, but a
      // server sync can still be one tick away. Never right-click with a
      // different stack (the selector simply would not open).
      const heldMatches = item => Boolean(item) && (compass.item.slot != null
        ? item.slot === compass.item.slot
        : item.name === compass.item.name)
      let held = this.bot.heldItem
      const heldDeadline = now() + 700
      while (!heldMatches(held) && now() < heldDeadline && this.active && this.state === 'OPENING') {
        await sleep(50)
        held = this.bot.heldItem
      }
      if (!heldMatches(held)) {
        throw new Error(`the compass is not in hand (holding ${held?.name || 'nothing'} at slot ${held?.slot ?? '?'})`)
      }

      const openDelay = this.randomBetween(cfg.openDelayMinMs ?? 120, cfg.openDelayMaxMs ?? 260)
      await sleep(openDelay)
      if (!this.active || this.state !== 'OPENING') return

      this.state = 'WAIT_SELECTOR'
      this.selectorDeadline = now() + (Number(this.config.selector.windowTimeoutMs) || 12000)
      this.log(`Equipped ${compass.item.displayName || compass.item.name}; right-clicking the selector`)
      this.bot.activateItem()
      this.scheduleWindowCheck(250)
    } catch (error) {
      this.failAttempt(`could not open the server selector: ${error.message}`)
    }
  }

  handleWindowOpen(window) {
    if (!this.active) return
    if (this.state === 'WAIT_TRANSFER' || this.state === 'COMPLETE') return
    const accepting = ['OPENING', 'WAIT_SELECTOR', 'WAIT_SELECTION', 'ARMED', 'PAUSED'].includes(this.state)
    if (!accepting) return
    if (!window || window !== this.bot.currentWindow) return

    const title = windowTitle(window)
    const target = findMenuEntry(window, this.config.selector.targetPhrase, Number(this.config.selector.targetSlot))
    const titleMatch = matchesAny(title, this.config.selector.titlePatterns)
    // The window packet can arrive before the item packets. Keep waiting when
    // the title is a selector; ignore unrelated windows entirely.
    if (!titleMatch && !target) {
      if (this.state === 'WAIT_SELECTOR') {
        this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      }
      return
    }

    // The lobby menu can arrive several seconds after the compass use. Adopt
    // it instead of ignoring it because a previous attempt already timed out.
    if (this.state === 'ARMED' || this.state === 'PAUSED') {
      this.log('Late SERVER SELECTOR window arrived; adopting it without another compass use')
    }
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = null
    this.retryAt = 0
    this.selectorWindow = window
    this.state = 'WAIT_SELECTION'
    this.selectorDeadline = now() + (Number(this.config.selector.windowTimeoutMs) || 12000)
    this.log(`Server selector window opened${title ? ` (${title})` : ''}; waiting for PVP PRACTICE`)
    this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
  }

  handleWindowClose(window) {
    if (!this.active) return
    if (this.state === 'WAIT_TRANSFER') return
    if (this.selectorWindow && window !== this.selectorWindow) return
    if (this.state === 'WAIT_SELECTION') {
      this.selectorWindow = null
      this.failAttempt('the server selector closed before PVP PRACTICE was clicked')
    }
  }

  scheduleWindowCheck(delayMs = 0) {
    if (!this.active) return
    if (this.windowTimer) clearTimeout(this.windowTimer)
    this.windowTimer = setTimeout(() => {
      this.windowTimer = null
      this.checkSelectorWindow().catch(error => this.failAttempt(`window check failed: ${error.message}`))
    }, Math.max(0, delayMs))
  }

  async checkSelectorWindow() {
    if (!this.active || this.windowBusy) return

    if (this.state === 'WAIT_SELECTOR') {
      if (now() > this.selectorDeadline) {
        this.failAttempt('timed out waiting for the server selector window')
        return
      }
      const pending = this.bot.currentWindow
      if (pending) {
        this.handleWindowOpen(pending)
        return
      }
      this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      return
    }

    if (this.state !== 'WAIT_SELECTION') return
    if (now() > this.selectorDeadline) {
      this.failAttempt('timed out waiting for PVP PRACTICE in the server selector')
      return
    }

    const window = this.bot.currentWindow
    if (!window) {
      this.selectorWindow = null
      this.failAttempt('the server selector closed before PVP PRACTICE was clicked')
      return
    }

    const target = findMenuEntry(window, this.config.selector.targetPhrase, Number(this.config.selector.targetSlot))
    if (!target) {
      this.scheduleWindowCheck(this.config.selector.windowCheckIntervalMs || 200)
      return
    }

    this.windowBusy = true
    try {
      const cfg = this.config.selector
      const clickDelay = this.randomBetween(cfg.clickDelayMinMs ?? 250, cfg.clickDelayMaxMs ?? 450)
      await sleep(clickDelay)
      if (!this.active || this.state !== 'WAIT_SELECTION') return
      if (this.bot.currentWindow !== window) {
        this.selectorWindow = null
        this.failAttempt('the server selector closed before PVP PRACTICE was clicked')
        return
      }

      this.lastActionAt = now()
      this.originSpawnCount = this.spawnCount
      this.originPosition = this.bot.entity?.position ? {
        x: this.bot.entity.position.x,
        y: this.bot.entity.position.y,
        z: this.bot.entity.position.z
      } : null
      this.originDimension = this.bot.game?.dimension || null
      this.sawConfiguration = false
      this.selectedAt = now()
      this.state = 'WAIT_TRANSFER'

      this.log(`Clicking PVP PRACTICE in slot ${target.slot} (${target.item.displayName || target.item.name})`)
      try {
        await this.bot.clickWindow(target.slot, 0, 0)
      } catch (error) {
        // A proxy transfer commonly closes the window while the click is still
        // in flight. The transfer poll decides whether it actually succeeded.
        this.log(`PVP PRACTICE click returned ${error.message}; checking for the transfer`, 'info')
      }
      this.startTransferPoll()
    } finally {
      this.windowBusy = false
    }
  }

  startTransferPoll() {
    if (this.transferTimer) clearInterval(this.transferTimer)
    this.transferTimer = setInterval(() => {
      this.checkTransfer().catch(error => this.failAttempt(`transfer check failed: ${error.message}`))
    }, 400)
    this.checkTransfer().catch(error => this.failAttempt(`transfer check failed: ${error.message}`))
  }

  transferEvidence(elapsedMs) {
    const signals = this.lobbySignals()
    const position = this.bot.entity?.position
    const moved = this.originPosition && position
      ? Math.hypot(
        position.x - this.originPosition.x,
        position.y - this.originPosition.y,
        position.z - this.originPosition.z
      ) > 16
      : false
    const dimensionChanged = Boolean(this.originDimension &&
      this.bot.game?.dimension && this.bot.game.dimension !== this.originDimension)
    const newSpawn = this.spawnCount > this.originSpawnCount
    const scoreboardChanged = Boolean(signals.board) && !signals.scoreboardLobby
    const compassGone = !signals.compass

    if (newSpawn && (moved || dimensionChanged || scoreboardChanged || compassGone)) return true
    if (elapsedMs >= (Number(this.config.selector.transferMinMs) || 800) &&
      (moved || dimensionChanged || scoreboardChanged)) return true
    if (newSpawn && elapsedMs >= (Number(this.config.selector.transferSettleMs) || 1200)) return true
    return false
  }

  async checkTransfer() {
    if (!this.active || this.state !== 'WAIT_TRANSFER') return
    const elapsed = now() - this.selectedAt
    const settleMs = Number(this.config.selector.transferSettleMs) || 1200
    if (elapsed < Math.min(settleMs, 500)) return

    if (this.transferEvidence(elapsed)) {
      this.complete()
      return
    }

    if (elapsed > (Number(this.config.selector.transferTimeoutMs) || 20000)) {
      this.failAttempt('timed out waiting for the PvP Practice transfer')
    }
  }

  complete() {
    if (!this.active || this.state === 'COMPLETE') return
    const elapsed = this.selectedAt ? now() - this.selectedAt : 0
    this.clearActionTimers()
    this.state = 'COMPLETE'
    this.completedAt = now()
    this.completedSpawnCount = this.spawnCount
    this.selectorWindow = null
    this.selectorDeadline = 0
    this.selectedAt = 0
    this.attempts = 0
    this.retryAt = 0
    this.lastError = ''
    this.sawLobbyMessage = false

    this.log(`Fusion lobby navigation complete; PvP Practice transfer confirmed in ${Math.max(0, Math.round(elapsed))}ms`)
    const status = this.status()
    try { this.bot.emit('fusionLobbyReady', status) } catch (_) {}
    try { this.onComplete(status) } catch (_) {}
  }

  failAttempt(reason) {
    if (!this.active) return
    const openWindow = this.bot.currentWindow
    const ownedWindow = openWindow && (this.selectorWindow === openWindow ||
      ['WAIT_SELECTOR', 'WAIT_SELECTION'].includes(this.state))
    this.clearActionTimers()
    this.selectorWindow = null
    this.selectorDeadline = 0
    this.lastError = reason
    if (ownedWindow) {
      try { this.bot.closeWindow?.(openWindow) } catch (_) {}
    }
    this.log(`Fusion lobby navigation attempt failed: ${reason}`, 'warn')

    if (this.attempts >= (Number(this.config.maxAttempts) || 3)) {
      this.state = 'PAUSED'
      this.log('Fusion lobby navigation paused; use "fusion retry" after checking the server', 'warn')
      return
    }

    this.state = 'ARMED'
    this.retryAt = now() + (Number(this.config.retryCooldownMs) || 8000)
    this.scheduleScan(this.config.retryCooldownMs || 8000)
  }

  fail(reason) {
    this.lastError = reason
    this.log(reason, 'warn')
    if (this.state === 'WAIT_TRANSFER' || this.state === 'WAIT_SELECTION' || this.state === 'WAIT_SELECTOR') {
      this.failAttempt(reason)
    }
  }

  randomBetween(min, max) {
    const low = Math.max(0, Number(min) || 0)
    const high = Math.max(low, Number(max) || low)
    return low + Math.random() * (high - low)
  }

  status() {
    let signals = null
    try {
      signals = this.lobbySignals()
    } catch (_) {}
    return {
      enabled: this.enabledForHost(),
      active: this.active,
      host: this.host,
      state: this.state,
      attempts: this.attempts,
      maxAttempts: Number(this.config.maxAttempts) || 3,
      spawnCount: this.spawnCount,
      completedSpawnCount: this.completedSpawnCount,
      completedAt: this.completedAt || null,
      retryAt: this.retryAt || null,
      lastError: this.lastError || null,
      lobby: signals ? {
        scoreboard: signals.scoreboardLobby,
        chat: signals.chatLobby,
        compass: signals.compass ? {
          slot: signals.compass.item?.slot ?? null,
          name: signals.compass.item?.displayName || signals.compass.item?.name || null,
          preferred: signals.compass.preferred,
          named: signals.compass.named
        } : null
      } : null
    }
  }
}

module.exports = {
  DEFAULT_CONFIG,
  FusionLobbyController,
  collectText,
  findMenuEntry,
  itemSearchText,
  matchesAny,
  mergeConfig,
  normalizeText,
  textOf,
  windowEntries,
  windowTitle
}
