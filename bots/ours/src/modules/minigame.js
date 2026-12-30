const { goals } = require('mineflayer-pathfinder')
const { entityDistance, now, sleep } = require('./util')

class MinigameController {
  constructor(bot, config = {}, inventory) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.lastJoinAt = 0
    this.lastRandomTeleportAt = 0
    // Fusion's kit controller owns the KIT SELECTOR window there; the legacy
    // PvP kit watcher must not click the same container.
    this.suppressAutoSelect = false
    this.boundWindowOpen = window => {
      this.handleWindowOpen(window).catch(error => {
        this.bot.emit('botWarning', `Kit selector failed: ${error.message}`)
      })
    }
  }

  start() {
    this.bot.on('windowOpen', this.boundWindowOpen)
  }

  stop() {
    this.bot.removeListener('windowOpen', this.boundWindowOpen)
  }

  itemText(item) {
    if (!item) return ''
    const parts = [item.name, item.displayName]
    try {
      parts.push(JSON.stringify(item.nbt || {}))
    } catch (_) {}
    try {
      parts.push(JSON.stringify(item.components || {}))
    } catch (_) {}
    return parts.filter(Boolean).join(' ').toLowerCase()
  }

  matchesAny(text, names) {
    const lower = String(text || '').toLowerCase()
    return (names || []).some(name => lower.includes(String(name).toLowerCase()))
  }

  entityText(entity) {
    const parts = [
      entity?.username,
      entity?.name,
      entity?.displayName?.toString?.(),
      entity?.mobType,
      entity?.objectType
    ]
    try {
      parts.push(JSON.stringify(entity?.metadata || {}))
    } catch (_) {}
    return parts.filter(Boolean).join(' ').replace(/\u00a7./g, '').toLowerCase()
  }

  randomTeleportNames() {
    return this.config.randomTeleport?.names || [
      'random teleport',
      'random_teleport',
      'teleporter',
      'teleport'
    ]
  }

  randomTeleportEntity() {
    const cfg = this.config.randomTeleport || {}
    const maxDistance = cfg.entitySearchRadius || 18
    const names = this.randomTeleportNames()

    return Object.values(this.bot.entities)
      .filter(entity => entity?.position && entity !== this.bot.entity)
      .filter(entity => entityDistance(this.bot, entity) <= maxDistance)
      .filter(entity => this.matchesAny(this.entityText(entity), names))
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))[0] || null
  }

  randomTeleportItem() {
    const cfg = this.config.randomTeleport || {}
    const names = cfg.itemNames || this.randomTeleportNames()
    return this.inventory.items()
      .filter(item => this.matchesAny(this.itemText(item), names))
      .sort((a, b) => {
        const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
        const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
        return aHotbar - bHotbar
      })[0] || null
  }

  async moveNearEntity(entity) {
    const cfg = this.config.randomTeleport || {}
    const reach = cfg.reachDistance || 3.1
    if (entityDistance(this.bot, entity) <= reach) return true
    if (!this.bot.pathfinder) return false

    this.bot.pathfinder.setGoal(new goals.GoalFollow(entity, reach - 0.4), true)
    const started = now()
    while (now() - started < (cfg.moveTimeoutMs || 4500)) {
      if (!entity?.isValid || !entity.position) break
      if (entityDistance(this.bot, entity) <= reach) {
        this.bot.pathfinder.setGoal(null)
        return true
      }
      await sleep(100)
    }
    this.bot.pathfinder.setGoal(null)
    return entityDistance(this.bot, entity) <= reach
  }

  async useRandomTeleport(reason = 'manual') {
    const cfg = this.config.randomTeleport || {}
    if (cfg.enabled === false) return false
    if (now() - this.lastRandomTeleportAt < (cfg.cooldownMs || 5000)) return false

    const entity = this.randomTeleportEntity()
    if (entity) {
      if (await this.moveNearEntity(entity)) {
        await this.bot.lookAt(entity.position.offset(0, cfg.lookHeight || 1.6, 0), true)
        try {
          this.bot.activateEntity(entity)
          this.lastRandomTeleportAt = now()
          this.bot.emit('botInfo', `Random Teleport right-clicked (${reason})`)
          this.bot.emit('randomTeleportUsed')
          return true
        } catch (activateError) {
          if (cfg.attackFallback !== false) {
            this.bot.attack(entity)
            this.lastRandomTeleportAt = now()
            this.bot.emit('botInfo', `Random Teleport attacked as fallback (${reason})`)
            this.bot.emit('randomTeleportUsed')
            return true
          }
          this.bot.emit('botWarning', `Could not use Random Teleport entity: ${activateError.message}`)
        }
      }
    }

    const item = this.randomTeleportItem()
    if (!item) {
      this.bot.emit('botWarning', 'Random Teleport entity/item not found')
      return false
    }

    if (!await this.inventory.equipHand(item)) return false
    await sleep(cfg.rightClickDelayMs || 150)
    this.bot.activateItem()
    this.lastRandomTeleportAt = now()
    this.bot.emit('botInfo', `Random Teleport item used (${item.name}, ${reason})`)
    this.bot.emit('randomTeleportUsed')
    return true
  }

  selectorItem() {
    const cfg = this.config.kitSelector || {}
    const names = cfg.names || ['kit selector', 'kit_selector', 'leather', 'leather_chestplate']
    return this.inventory.items()
      .filter(item => this.matchesAny(this.itemText(item), names))
      .sort((a, b) => {
        const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
        const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
        return aHotbar - bHotbar
      })[0] || null
  }

  async joinKitPvp(reason = 'manual', options = {}) {
    const cfg = this.config || {}
    if (cfg.enabled === false) return false
    if (now() - this.lastJoinAt < (cfg.joinCooldownMs || 5000)) return false

    this.lastJoinAt = now()
    const command = options.claimCommand || cfg.claimCommand || cfg.joinCommand || '/kitpvp'
    this.bot.chat(command)
    this.bot.emit('botInfo', `KitPvP join command sent (${reason}): ${command}`)

    // /kit claim gives the kit directly; no selector GUI follows it.
    const skipSelector = options.selectorAfterJoin === false || cfg.selectorAfterJoin === false ||
      Boolean(options.claimCommand || cfg.claimCommand)
    if (!skipSelector) {
      await sleep(cfg.selectorUseDelayMs || 1500)
      await this.useKitSelector()
    }
    return true
  }

  async useKitSelector() {
    const cfg = this.config.kitSelector || {}
    if (cfg.enabled === false) return false

    const selector = this.selectorItem()
    if (!selector) {
      this.bot.emit('botWarning', 'Kit selector item not found yet')
      return false
    }

    if (!await this.inventory.equipHand(selector)) return false
    await sleep(cfg.rightClickDelayMs || 150)
    this.bot.activateItem()
    this.bot.emit('botInfo', `Used kit selector item (${selector.name})`)
    return true
  }

  async openAndSelectKit() {
    const opened = await this.useKitSelector()
    if (!opened) return false

    await sleep(this.config.kit?.manualSelectDelayMs || 700)
    if (!this.bot.currentWindow) return true
    return this.selectKit(this.bot.currentWindow)
  }

  windowTitle(window) {
    const title = window?.title
    if (!title) return ''
    if (typeof title === 'string') return title.toLowerCase()
    try {
      return JSON.stringify(title).toLowerCase()
    } catch (_) {
      return String(title).toLowerCase()
    }
  }

  spawnWindow() {
    const window = this.bot.currentWindow
    if (!window) return null
    const title = this.windowTitle(window)
    const patterns = this.config.spawnMenu?.titlePatterns || ['spawn']
    if (title && !this.matchesAny(title, patterns)) return null
    return window
  }

  spawnSlot(window) {
    const patterns = this.config.spawnMenu?.itemPatterns || ['random spawn', 'random_spawn', 'ender_pearl']
    return (window?.slots || [])
      .map((item, slot) => ({ item, slot }))
      .filter(entry => entry.item)
      .find(entry => this.matchesAny(this.itemText(entry.item), patterns)) || null
  }

  async teleportSpawn() {
    const cfg = this.config.spawnMenu || {}
    let window = this.spawnWindow()
    if (!window) {
      this.bot.chat('/spawn')
      const started = now()
      while (now() - started < (cfg.windowTimeoutMs || 5000)) {
        await sleep(100)
        window = this.spawnWindow()
        if (window) break
      }
    }
    if (!window) {
      this.bot.emit('botWarning', 'Spawn menu did not open')
      return false
    }

    await sleep(cfg.clickDelayMs || 350)
    const entry = this.spawnSlot(window)
    if (!entry) {
      this.bot.emit('botWarning', 'RANDOM SPAWN item not found in spawn menu')
      return false
    }

    const before = this.bot.entity?.position?.clone?.() || null
    await this.bot.clickWindow(entry.slot, 0, 0)
    this.bot.emit('botInfo', `Clicked spawn menu slot ${entry.slot} (${entry.item.name})`)

    const started = now()
    while (now() - started < (cfg.teleportWaitMs || 6000)) {
      const position = this.bot.entity?.position
      if (before && position && before.distanceTo(position) > 1) break
      await sleep(100)
    }
    const after = this.bot.entity?.position
    if (before && after) {
      this.bot.emit('botInfo', `Spawn teleport moved ${before.distanceTo(after).toFixed(1)} blocks`)
    }
    return true
  }

  kitSlot(window) {
    const cfg = this.config.kit || {}
    const names = cfg.names || ['pvp', 'pvp_kit', 'iron_chestplate']
    const slots = window?.slots || []

    return slots
      .map((item, slot) => ({ item, slot }))
      .filter(entry => entry.item)
      .find(entry => this.matchesAny(this.itemText(entry.item), names)) || null
  }

  async handleWindowOpen(window) {
    const cfg = this.config.kit || {}
    if (this.suppressAutoSelect) return false
    if (cfg.autoSelect === false) return false

    const title = this.windowTitle(window)
    const titlePatterns = cfg.windowTitlePatterns || ['kits', 'kit']
    if (title && !this.matchesAny(title, titlePatterns)) return false

    await sleep(cfg.selectDelayMs || 350)
    return this.selectKit(window)
  }

  async selectKit(window = this.bot.currentWindow) {
    const entry = this.kitSlot(window)
    if (!entry) {
      this.bot.emit('botWarning', 'PvP kit slot not found in current window')
      return false
    }

    await this.bot.clickWindow(entry.slot, 0, 0)
    this.bot.emit('botInfo', `Selected kit from slot ${entry.slot} (${entry.item.name})`)
    this.bot.emit('kitpvpReady')
    return true
  }

  status() {
    return {
      enabled: this.config.enabled !== false,
      joinCommand: this.config.joinCommand || '/kitpvp',
      lastJoinAt: this.lastJoinAt || null,
      lastRandomTeleportAt: this.lastRandomTeleportAt || null
    }
  }
}

module.exports = MinigameController
