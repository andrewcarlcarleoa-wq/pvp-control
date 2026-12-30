const { itemMatches, now, sleep } = require('./util')

const EQUIPMENT_SLOTS = {
  head: 5,
  torso: 6,
  legs: 7,
  feet: 8
}

const ARMOR_TYPES = [
  { type: 'helmet', dest: 'head' },
  { type: 'chestplate', dest: 'torso' },
  { type: 'leggings', dest: 'legs' },
  { type: 'boots', dest: 'feet' }
]

const MATERIAL_SCORE = {
  leather: 1,
  golden: 2,
  chainmail: 2.4,
  iron: 3,
  turtle: 3.2,
  diamond: 5,
  netherite: 6
}

class InventoryManager {
  constructor(bot, config) {
    this.bot = bot
    this.config = config
    this.humanize = null
    this.isMending = false
    this.potionRegistryById = new Map()
    this.bot._client?.on('registry_data', packet => {
      if (!String(packet?.id || '').endsWith(':potion')) return
      for (const [id, entry] of (packet.entries || []).entries()) {
        if (entry?.key) this.potionRegistryById.set(id, entry.key)
      }
    })
    this.lastArmorCheck = 0
    this.lastHotbarRefill = 0
    this.busy = false
    this.handUseLockOwner = null
    this.handEquipTail = Promise.resolve()
    this.lastCleanAt = now()
    this.lastMendAt = now()
    this.lastTotemCheckAt = 0
    this.lastMendingWarningAt = 0
    this.totemEquipPromise = null
    this.cleanBusy = false
    this.bot._client?.on('entity_status', packet => {
      if (packet?.entityId !== this.bot.entity?.id || packet?.entityStatus !== 35) return
      this.bot.emit('botInfo', 'Totem popped; replacing the offhand totem')
      this.equipTotem(true).catch(error => this.bot.emit('botWarning', `Totem replacement failed: ${error.message}`))
    })
  }

  items() {
    return this.bot.inventory.items()
  }

  reserveHandUse(owner) {
    if (!owner || (this.handUseLockOwner && this.handUseLockOwner !== owner)) return false
    this.handUseLockOwner = owner
    return true
  }

  releaseHandUse(owner) {
    if (this.handUseLockOwner === owner) this.handUseLockOwner = null
  }

  waitForHandIdle() {
    return this.handEquipTail.catch(() => {})
  }

  // Every inventory/window transaction goes through one serialized, bounded
  // queue. Concurrent moveSlotItem/equip calls made the server acknowledgement
  // of one click get attributed to another, so both promises hung forever.
  queueWindow(work, label = 'Inventory action') {
    let startedAt = 0
    let timer = null
    const run = this.handEquipTail.catch(() => {}).then(async () => {
      startedAt = now()
      this.activeWindowOp = label
      this.activeWindowOpAt = startedAt
      try {
        const result = await work()
        const elapsed = now() - startedAt
        if (elapsed > 400) this.bot.emit('botInfo', `Window op ${label} took ${elapsed}ms`)
        return result
      } finally {
        // Promise.race does not cancel the losing branch. Without clearing the
        // timer every successful action logged a phantom "timed out" warning.
        if (timer) clearTimeout(timer)
        this.activeWindowOp = null
      }
    })
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => {
        this.bot.emit('botWarning',
          `${label} timed out (work ${startedAt ? `running ${now() - startedAt}ms` : 'never started'})`)
        resolve(false)
      }, this.config.windowOpTimeoutMs ?? 1500)
    })
    const timed = Promise.race([run, timeout])
    this.handEquipTail = timed
    return timed
  }

  swapSlots(from, to) {
    if (from == null || to == null || from === to) return Promise.resolve(true)
    return this.queueWindow(() => this.bot.moveSlotItem(from, to), 'Ammo selection swap')
  }

  isCombatWeapon(item) {
    const name = String(item?.name || '')
    return name === 'mace' || name.endsWith('_sword') || name.endsWith('_axe') || name.endsWith('_spear')
  }

  equipHand(item, owner = null) {
    if (this.isMending && this.isCombatWeapon(item)) return Promise.resolve(false)
    const equip = this.handEquipTail.catch(() => {}).then(async () => {
      if (this.handUseLockOwner && this.handUseLockOwner !== owner) return false
      await this.humanize?.waitAction?.('hotbar')
      await this.bot.equip(item, 'hand')
      return true
    })
    this.handEquipTail = equip
    return equip
  }

  findItemByNames(names) {
    const hotbarFirst = this.items().slice().sort((a, b) => {
      const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
      const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
      return aHotbar - bHotbar
    })
    return hotbarFirst.find(item => itemMatches(item, names))
  }

  findBestByNames(names) {
    for (const name of names || []) {
      const item = this.findItemByNames([name])
      if (item) return item
    }
    return null
  }

  isExperienceBottle(item) {
    const name = String(item?.name || '').toLowerCase().replace(/^minecraft:/, '')
    const displayName = String(item?.displayName || '').toLowerCase().replace(/[’]/g, "'")
    return name === 'experience_bottle' || displayName.includes("bottle o' enchanting")
  }

  hasExperienceBottles() {
    return this.items().some(item => this.isExperienceBottle(item) && (item.count ?? 1) > 0)
  }

  experienceBottle() {
    return this.items().filter(item => this.isExperienceBottle(item) && (item.count ?? 1) > 0).sort((a, b) => {
      const count = (b.count || 1) - (a.count || 1)
      if (count) return count
      const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
      const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
      return aHotbar - bHotbar
    })[0] || null
  }

  itemText(item) {
    return `${item?.name || ''} ${item?.displayName || ''}`.toLowerCase()
  }

  itemFullText(item) {
    if (!item) return ''
    let text = this.itemText(item)
    try {
      text += ` ${JSON.stringify(item.nbt || {})}`
    } catch (_) {}
    try {
      const components = Array.isArray(item.components)
        ? item.components
        : item.componentMap instanceof Map
          ? [...item.componentMap.values()]
          : []
      text += ` ${JSON.stringify(components)}`
    } catch (_) {}
    return text.toLowerCase()
  }

  itemComponentData(item, name) {
    const components = Array.isArray(item?.components)
      ? item.components
      : item?.componentMap instanceof Map
        ? [...item.componentMap.values()]
        : []
    return components.find(component => component?.type === name)?.data ?? null
  }

  findItemByKeywords(keywords) {
    const normalized = (keywords || []).map(keyword => String(keyword).toLowerCase()).filter(Boolean)
    if (normalized.length === 0) return null
    return this.items()
      .slice()
      .sort((a, b) => {
        const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
        const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
        return aHotbar - bHotbar
      })
      .find(item => normalized.some(keyword => this.itemFullText(item).includes(keyword))) || null
  }

  isSlowFallingArrow(item) {
    const itemName = String(item?.name || '').toLowerCase().replace(/^minecraft:/, '')
    if (!['arrow', 'tipped_arrow'].includes(itemName)) return false
    const potionContents = this.itemComponentData(item, 'potion_contents')
    const potionName = Number.isInteger(potionContents?.potionId)
      ? this.potionRegistryById.get(potionContents.potionId) || ''
      : String(potionContents?.potionId || '')
    const customEffects = (potionContents?.customEffects || []).map(effect => {
      const id = effect?.id ?? effect?.effectId
      return this.bot.registry?.effects?.[id]?.name || ''
    })
    const text = this.itemFullText(item)
    const normalizedPotionName = String(potionName).toLowerCase().replace(/^minecraft:/, '').replace(/[^a-z]/g, '')
    return normalizedPotionName.includes('slowfalling') ||
      customEffects.some(name => String(name).toLowerCase().replace(/^minecraft:/, '').replace(/[^a-z]/g, '').includes('slowfalling')) ||
      text.includes('slow_falling') || text.includes('slow falling') ||
      text.includes('arrow of slow falling')
  }

  itemMatchesCategory(item, type) {
    if (!item) return false
    const text = this.itemText(item)

    if (type === 'weapon') return (this.config.weapons || []).includes(item.name)
    if (type === 'crossbow') return item.name === 'crossbow'
    if (type === 'slowFallingArrow') return this.isSlowFallingArrow(item)
    if (type === 'axe') return item.name.endsWith('_axe')
    if (type === 'goldenApple') return item.name === 'golden_apple' || item.name === 'enchanted_golden_apple'
    if (type === 'lavaBucket') return item.name === 'lava_bucket'
    if (type === 'waterBucket') return item.name === 'water_bucket'
    if (type === 'emptyBucket') return item.name === 'bucket'
    if (type === 'shield') return item.name === 'shield'
    if (type === 'totem') return item.name === 'totem_of_undying'
    if (type === 'enderPearl') return item.name === 'ender_pearl'
    if (type === 'experienceBottle') return this.isExperienceBottle(item)
    if (type === 'cobweb') return item.name === 'cobweb'
    if (type === 'food') return this.isFood(item)
    if (type === 'blocks') {
      return ['cobblestone', 'stone', 'oak_planks', 'spruce_planks', 'dirt', 'obsidian'].includes(item.name) ||
        item.name.endsWith('_planks') ||
        item.name.endsWith('_stone') ||
        item.name.endsWith('_bricks')
    }
    if (type === 'healingPotion') return this.isHealingPotion(item)
    if (type === 'strengthPotion') {
      return this.isPotionWithKeywords(item, ['strength'])
    }
    if (type === 'speedPotion') {
      return this.isPotionWithKeywords(item, ['swiftness', 'speed'])
    }
    if (type === 'buffPotion') {
      return this.isPotionWithKeywords(item, ['strength', 'swiftness', 'speed', 'fire_resistance', 'fire resistance'])
    }
    return false
  }

  findItemByCategory(type, lockedSlots = new Set()) {
    if (type === 'weapon') return this.bestWeapon()

    return this.items()
      .filter(item => !lockedSlots.has(item.slot))
      .filter(item => this.itemMatchesCategory(item, type))
      .sort((a, b) => {
        const aHotbar = a.slot >= 36 && a.slot <= 44 ? 0 : 1
        const bHotbar = b.slot >= 36 && b.slot <= 44 ? 0 : 1
        return aHotbar - bHotbar
      })[0] || null
  }

  bestWeapon() {
    // Maces are equipped only by the dedicated aerial controller.
    const weapons = (this.config.weapons || []).filter(name => name !== 'mace')
    for (const name of weapons) {
      const item = this.findItemByNames([name])
      if (item) return item
    }
    return null
  }

  bestAxe() {
    const axes = [
      'netherite_axe',
      'diamond_axe',
      'iron_axe',
      'stone_axe',
      'golden_axe',
      'wooden_axe'
    ]
    for (const name of axes) {
      const item = this.findItemByNames([name])
      if (item) return item
    }
    return null
  }

  shield() {
    return this.findItemByNames(['shield'])
  }

  totem() {
    return this.findItemByNames(['totem_of_undying'])
  }

  async equipTotem(immediate = false) {
    if (this.bot.inventory.slots[45]?.name === 'totem_of_undying') return true
    if (this.totemEquipPromise) return this.totemEquipPromise

    const item = this.totem()
    if (!item) {
      if (!immediate && now() - this.lastTotemCheckAt < 2000) return false
      this.lastTotemCheckAt = now()
      return false
    }
    // Main-hand use locks do not protect the offhand slot. Keep retrying while
    // another inventory transaction is active; combat ticks run every 75 ms.
    if (this.busy) return false
    this.lastTotemCheckAt = now()
    const equipPromise = (async () => {
      await this.humanize?.waitAction?.('totem')
      return this.bot.equip(item, 'off-hand')
    })()
      .then(() => true)
      .finally(() => {
        if (this.totemEquipPromise === equipPromise) this.totemEquipPromise = null
      })
    this.totemEquipPromise = equipPromise
    return equipPromise
  }

  keepItem(item) {
    if (!item?.name) return true
    const name = item.name.toLowerCase()
    const text = this.itemFullText(item)
    const configuredKeeps = this.config.keepItems || ['shield', 'bow', 'arrow', 'tipped_arrow', 'firework_rocket', 'elytra', 'fishing_rod']
    if (configuredKeeps.includes(name)) return true
    // Never clean ranged ammo. SMP kits mix normal, tipped and spectral arrows;
    // matching only "arrow" and "tipped_arrow" let cleanup drop live bow ammo.
    if (name === 'bow' || name === 'crossbow' || name === 'arrow' || name.endsWith('_arrow')) return true
    if (this.isSlowFallingArrow(item)) return true
    if (['end_crystal', 'respawn_anchor', 'glowstone', 'obsidian', 'crying_obsidian'].includes(name)) return true
    if (name === 'wind_charge') return true
    if (name === 'totem_of_undying' || name === 'ender_pearl' || name === 'golden_apple' || name === 'enchanted_golden_apple' || name === 'experience_bottle') return true
    if (name.endsWith('_sword') || name.endsWith('_axe') || name === 'mace' || name.endsWith('_spear')) return true
    if (name.endsWith('_helmet') || name.endsWith('_chestplate') || name.endsWith('_leggings') || name.endsWith('_boots')) return true
    if (name.includes('potion') || this.isFood(item) || this.itemMatchesCategory(item, 'blocks')) return true
    if (['water_bucket', 'lava_bucket', 'bucket', 'cobweb', 'flint_and_steel'].includes(name)) return true
    const gemKeywords = this.config.keepKeywords || ['bliss gem', 'bliss_gem', 'bliss', 'gem', 'sculk shard', 'sculk_shard', 'echo shard', 'echo_shard']
    return gemKeywords.some(keyword => text.includes(String(keyword).toLowerCase()))
  }

  async cleanJunk() {
    const cfg = this.config.autoClean || {}
    if (cfg.enabled === false || this.cleanBusy || this.busy || this.handUseLockOwner) return false
    if (now() - this.lastCleanAt < (cfg.intervalMs || 30000)) return false
    if (typeof this.bot.tossStack !== 'function') return false
    this.lastCleanAt = now()
    this.cleanBusy = true
    let dropped = 0
    try {
      // Skip armor/offhand slots; keepItem protects combat consumables and gear.
      const candidates = this.items().filter(item => !this.keepItem(item))
      for (const item of candidates) {
        if (this.handUseLockOwner || this.busy || this.bot.currentWindow) break
        const current = this.bot.inventory?.slots?.[item.slot]
        // An equip/refill can move the same slot while cleanup is running.
        // Re-read the live slot and never toss the held/offhand stack, so a
        // stale reference cannot drop the SMP bow or its arrows.
        if (!current || current.name !== item.name) continue
        if (this.bot.heldItem?.slot === item.slot || item.slot === 45) continue
        await this.bot.tossStack(current)
        dropped += 1
        await sleep(cfg.dropDelayMs || 100)
      }
      if (dropped) this.bot.emit('botInfo', `Dropped ${dropped} stack(s) of non-combat inventory clutter`)
      return dropped > 0
    } catch (error) {
      this.bot.emit('botWarning', `Inventory cleanup failed: ${error.message}`)
      return false
    } finally {
      this.cleanBusy = false
    }
  }

  hasMending(item) {
    if (!item) return false
    try {
      const isMending = enchant => {
        for (const value of [enchant?.name, enchant?.id, enchant?.enchantment, enchant?.key]) {
          if (value == null) continue
          const key = String(value).toLowerCase().replace(/^minecraft:/, '')
          if (key === 'mending') return true
          if (/^\d+$/.test(key)) {
            const definition = this.bot.registry?.enchantments?.[Number(key)]
            if (String(definition?.name || '').toLowerCase().replace(/^minecraft:/, '') === 'mending') return true
          }
        }
        return false
      }
      const componentEnchants = (item.components || [])
        .filter(component => /enchantments/i.test(component?.type || component?.name || ''))
        .flatMap(component => component?.data?.enchantments || [])
      const enchantLists = [
        Array.isArray(item.enchants) ? item.enchants : [],
        Array.isArray(item.enchants?.enchantments) ? item.enchants.enchantments : [],
        componentEnchants
      ]
      if (enchantLists.some(list => list.some(isMending))) return true
    } catch (_) {}
    return this.itemFullText(item).includes('mending')
  }

  async replaceCriticalArmorWithoutMending(threshold = 0.1) {
    if (this.busy || this.handUseLockOwner) return false
    this.busy = true
    let replaced = 0
    try {
      for (const armor of ARMOR_TYPES) {
        const current = this.currentArmor(armor.dest)
        if (!current || this.hasMending(current) || current.maxDurability <= 0) continue
        const remaining = Math.max(0, 1 - (Number(current.durabilityUsed) || 0) / current.maxDurability)
        if (remaining > threshold) continue
        const candidate = this.items()
          .filter(item => item.name.endsWith(`_${armor.type}`) && this.hasMending(item))
          .sort((a, b) => this.armorScore(b) - this.armorScore(a))[0]
        if (!candidate) continue
        await this.bot.equip(candidate, armor.dest)
        replaced += 1
      }
      if (replaced) this.bot.emit('botInfo', `Equipped ${replaced} Mending armor piece(s) before emergency repair`)
      return replaced > 0
    } catch (error) {
      this.bot.emit('botWarning', `Could not equip Mending armor: ${error.message}`)
      return false
    } finally {
      this.busy = false
    }
  }

  armorStatus(threshold = 0.1) {
    const worn = Object.values(EQUIPMENT_SLOTS).map(slot => this.bot.inventory.slots[slot]).filter(Boolean)
    const entries = worn.filter(item => item.maxDurability > 0).map(item => ({
      item,
      dest: Object.entries(EQUIPMENT_SLOTS).find(([, slot]) => this.bot.inventory.slots[slot] === item)?.[0],
      remaining: Math.max(0, 1 - (Number(item.durabilityUsed) || 0) / item.maxDurability),
      remainingDurability: Math.max(0, item.maxDurability - (Number(item.durabilityUsed) || 0)),
      mending: this.hasMending(item)
    }))
    return {
      entries,
      critical: entries.filter(entry => entry.remaining <= threshold),
      damagedMending: entries.filter(entry => entry.remaining <= (this.config.autoMend?.durabilityThreshold || 0.35) && entry.mending)
    }
  }

  async waitForExperienceBottle(timeoutMs = 900) {
    const deadline = now() + timeoutMs
    do {
      if (this.isExperienceBottle(this.bot.heldItem)) return true
      await sleep(25)
    } while (now() < deadline)
    return this.isExperienceBottle(this.bot.heldItem)
  }

  async autoMendArmor(options = {}) {
    const cfg = this.config.autoMend || {}
    if (!this.hasExperienceBottles()) {
      this.isMending = false
      this.busy = false
      this.releaseHandUse('armor-mend')
      if (options.force && now() - this.lastMendingWarningAt >= 60000) {
        this.lastMendingWarningAt = now()
        this.bot.emit('botWarning', 'Damaged Mending armor found, but there are no XP bottles to repair it')
      }
      return false
    }
    if (cfg.enabled === false || this.busy || this.cleanBusy || this.handUseLockOwner) return false
    if (options.safe === false && !options.force) return false
    if (!options.force && now() - this.lastMendAt < (cfg.checkMs || 8000)) return false
    this.lastMendAt = now()
    const threshold = Number.isFinite(options.minimumRemainingRatio)
      ? options.minimumRemainingRatio
      : cfg.durabilityThreshold || 0.35
    const status = this.armorStatus(threshold)
    const repairCandidates = Number.isFinite(options.minimumRemainingRatio)
      ? status.entries.filter(entry => entry.mending && entry.remaining < options.minimumRemainingRatio)
      : Number.isFinite(options.minimumRemainingDurability)
        ? status.entries.filter(entry => entry.mending && entry.remainingDurability < options.minimumRemainingDurability)
        : status.damagedMending
    if (!repairCandidates.length) {
      const critical = options.force ? this.armorStatus(cfg.emergencyDurabilityThreshold || 0.1).critical : []
      if (critical.length && now() - this.lastMendingWarningAt >= 60000) {
        this.lastMendingWarningAt = now()
        this.bot.emit('botWarning', 'Armor is nearly broken but has no Mending enchantment; XP bottles cannot repair it')
      }
      return false
    }
    const bottles = this.items().filter(item => this.isExperienceBottle(item))
    const bottle = this.experienceBottle()
    if (!bottle || typeof this.bot.activateItem !== 'function') {
      this.isMending = false
      this.busy = false
      this.releaseHandUse('armor-mend')
      if (options.force && now() - this.lastMendingWarningAt >= 60000) {
        this.lastMendingWarningAt = now()
        this.bot.emit('botWarning', 'Damaged Mending armor found, but there are no XP bottles to repair it')
      }
      return false
    }
    if (!this.reserveHandUse('armor-mend')) return false
    this.isMending = true
    this.busy = true
    let used = 0
    const stashed = []
    let target = null
    try {
      await this.waitForHandIdle()
      // In a safe, non-combat repair, isolate the most damaged Mending piece so
      // XP only goes to that piece. Emergency repairs keep all armor equipped.
      if (options.safe) {
        target = repairCandidates
          .filter(entry => entry.dest)
          .sort((a, b) => a.remainingDurability - b.remainingDurability)[0]
        const otherMending = this.armorStatus(1).entries
          .filter(entry => entry.mending && entry.dest && entry.dest !== target?.dest)
        if (!target) return false
        if (this.bot.inventory.emptySlotCount() < otherMending.length) {
          // Full kit: repair in place instead of failing to stash armor.
          target = null
        } else {
          for (const entry of otherMending) {
          const current = this.currentArmor(entry.dest)
          if (!current) continue
          await this.bot.unequip(entry.dest)
          stashed.push({ dest: entry.dest, name: current.name })
          }
        }
      }

      let heldBottle = this.bot.heldItem
      if (!this.isExperienceBottle(heldBottle)) {
        heldBottle = this.experienceBottle()
        if (!heldBottle || !await this.equipHand(heldBottle, 'armor-mend')) return false
      }
      if (!await this.waitForExperienceBottle(900)) {
        this.bot.emit('botWarning', 'Mending equip did not settle on an XP bottle')
        return false
      }
      heldBottle = this.bot.heldItem
      // While chased, throw into the forward path at a 30-40 degree downward
      // pitch so XP orbs spawn ahead of the sprint instead of behind the bot.
      // mineflayer's bot.look() uses NEGATIVE pitch to look down
      // (toNotchianPitch negates), so a positive value aimed at the sky.
      const downDegrees = Math.abs(Number(options.throwPitchDegrees ?? cfg.throwPitchDegrees ?? 35) || 35)
      const throwPitch = options.stationary ? -Math.PI / 2 : -downDegrees * Math.PI / 180
      // The retreat controller supplies the escape yaw. Never derive it from
      // the chaser's direction: looking back makes "forward" run into them.
      const aimForward = async (flick = false) => {
        let yaw = Number(options.throwYaw)
        if (!Number.isFinite(yaw)) {
          const velocity = this.bot.entity?.velocity || { x: 0, z: 0 }
          const speed = Math.hypot(velocity.x || 0, velocity.z || 0)
          yaw = speed > 0.02 ? Math.atan2(-velocity.x, velocity.z) : (this.bot.entity?.yaw || 0)
        }
        if (this.humanize?.look) {
          await this.humanize.look(yaw, throwPitch, true, { action: 'mend-throw', flick }).catch(() => {})
        } else if (typeof this.bot.look === 'function') {
          await this.bot.look(yaw, throwPitch, true).catch(() => {})
        } else {
          await this.bot.lookAt(this.bot.entity.position.offset(0, -1, 0), true).catch(() => {})
        }
      }
      await aimForward(true)
      const totalBottleCount = bottles.reduce((total, item) => total + (item.count || 1), 0)
      const requestedReserve = options.force ? 0 : Math.max(0, Number(cfg.reserveBottles ?? 4) || 0)
      const reserve = Math.min(requestedReserve, Math.max(0, totalBottleCount - 1))
      const available = Math.min(heldBottle.count || 1, Math.max(0, totalBottleCount - reserve))
      const maxBottles = Math.min(Number(cfg.maxBottlesPerVisit) || 6, available)
      const requestedGoal = Number(options.repairGoalDurability ?? cfg.targetRemainingDurability ?? 400)
      const goal = target ? Math.min(requestedGoal || 400, target.item.maxDurability) : null
      for (; used < maxBottles;) {
        if (options.shouldAbort?.() || (this.handUseLockOwner && this.handUseLockOwner !== 'armor-mend') || this.bot.currentWindow) break
        if (target) {
          const current = this.currentArmor(target.dest)
          if (!current || current.maxDurability - (Number(current.durabilityUsed) || 0) >= goal) break
        } else {
          const needsRepair = Number.isFinite(options.minimumRemainingRatio)
            ? this.armorStatus(1).entries.some(entry => entry.mending && entry.remaining < options.minimumRemainingRatio)
            : Number.isFinite(options.minimumRemainingDurability)
              ? this.armorStatus(1).entries.some(entry => entry.mending && entry.remainingDurability < options.minimumRemainingDurability)
              : this.armorStatus(threshold).damagedMending.length > 0
          if (!needsRepair) break
        }
        if (!this.isExperienceBottle(this.bot.heldItem)) {
          if (now() - (this.lastMendHoldWarningAt || 0) >= 2000) {
            this.lastMendHoldWarningAt = now()
            this.bot.emit('botWarning', 'Mending batch paused: held item changed away from XP bottles')
          }
          break
        }
        await aimForward()
        await this.humanize?.waitAction?.('xp')
        this.bot.activateItem()
        used += 1
        if (options.onThrow) {
          try { options.onThrow(used) } catch (_) {}
        }
        await sleep(cfg.throwIntervalMs || 140)
        this.bot.deactivateItem()
        if (options.shouldAbort?.()) break
      }
      if (used) this.bot.emit('botInfo', `Used ${used} XP bottle(s) to mend low-durability armor`)
      return used > 0
    } catch (error) {
      this.bot.emit('botWarning', `Armor mending failed: ${error.message}`)
      return false
    } finally {
      this.bot.deactivateItem()
      for (const item of stashed.reverse()) {
        try {
          const moved = this.items().find(candidate => candidate.name === item.name && this.hasMending(candidate))
          if (moved) await this.bot.equip(moved, item.dest)
          else this.bot.emit('botWarning', `Could not restore stashed Mending armor (${item.name})`)
        } catch (error) {
          this.bot.emit('botWarning', `Could not restore armor to ${item.dest}: ${error.message}`)
        }
      }
      this.busy = false
      if (!options.keepMendingActive) {
        this.isMending = false
        await this.equipBestWeapon('armor-mend').catch(() => {})
      }
      this.releaseHandUse('armor-mend')
    }
  }

  isHealingPotion(item) {
    if (!item || !item.name.includes('potion')) return false
    const text = this.itemFullText(item)
    return text.includes('healing') || text.includes('health')
  }

  healingPotion() {
    return this.potionItem(['healing', 'health'], { preferSplash: true })
  }

  isPotionWithKeywords(item, keywords) {
    if (!item || !item.name.includes('potion')) return false
    const text = this.itemFullText(item)
    // Every kit potion is only named "Splash Potion". Identify it from the
    // component potionId and custom effect IDs instead of its display text.
    const contents = this.itemComponentData(item, 'potion_contents')
    const configuredIds = this.config?.potionIds || {}
    const potionName = Number.isInteger(contents?.potionId)
      ? this.potionRegistryById.get(contents.potionId) || configuredIds[contents.potionId] || ''
      : ''
    const customEffects = (contents?.customEffects || []).map(effect => {
      const id = effect?.id ?? effect?.effectId
      return this.bot.registry?.effects?.[id]?.name || ''
    }).join(' ')
    const search = `${text} ${potionName} ${customEffects}`.toLowerCase()
    return keywords.some(keyword => search.includes(String(keyword).toLowerCase()))
  }

  potionItem(keywords, options = {}) {
    const potions = this.items()
      .filter(item => this.isPotionWithKeywords(item, keywords))
      .sort((a, b) => {
        const aSplash = a.name === 'splash_potion' ? 0 : 1
        const bSplash = b.name === 'splash_potion' ? 0 : 1
        return options.preferSplash ? aSplash - bSplash : bSplash - aSplash
      })
    return potions[0] || null
  }

  isFood(item) {
    const foods = this.config.foodNames || [
      'golden_carrot',
      'cooked_beef',
      'cooked_porkchop',
      'cooked_mutton',
      'cooked_chicken',
      'cooked_rabbit',
      'cooked_cod',
      'cooked_salmon',
      'bread',
      'pumpkin_pie',
      'apple',
      'beef',
      'porkchop',
      'rabbit',
      'chicken',
      'cod',
      'salmon',
      'mutton',
      'cookie'
    ]
    return itemMatches(item, foods)
  }

  foodItem(foodNames = null) {
    return this.findBestByNames(foodNames || this.config.foodNames || [])
  }

  async equipBestWeapon(owner = null) {
    if (this.isMending) return false
    if (this.handUseLockOwner && this.handUseLockOwner !== owner) return false
    const weapon = this.bestWeapon()
    if (!weapon) return false
    if (this.bot.heldItem && this.bot.heldItem.name === weapon.name) return true
    return this.equipHand(weapon, owner)
  }

  async equipBestAxe() {
    if (this.isMending) return false
    if (this.handUseLockOwner) return false
    const axe = this.bestAxe()
    if (!axe) return false
    if (this.bot.heldItem && this.bot.heldItem.name === axe.name) return true
    return this.equipHand(axe)
  }

  async equipShield() {
    const shield = this.shield()
    if (!shield) return false
    const offhand = this.bot.inventory.slots[45]
    if (offhand?.name === 'shield') return true
    await this.bot.equip(shield, 'off-hand')
    return true
  }

  armorScore(item) {
    if (!item) return 0
    const material = item.name.split('_')[0]
    let score = MATERIAL_SCORE[material] || 0
    if (item.nbt) score += 0.25
    return score
  }

  bestArmor(type) {
    return this.items()
      .filter(item => item.name.endsWith(`_${type}`))
      .sort((a, b) => this.armorScore(b) - this.armorScore(a))[0] || null
  }

  currentArmor(dest) {
    return this.bot.inventory.slots[EQUIPMENT_SLOTS[dest]] || null
  }

  async equipBestArmor(force = false) {
    if (!this.config.autoEquipArmor || this.busy) return
    if (!force && now() - this.lastArmorCheck < (this.config.armorCheckMs || 1200)) return

    this.lastArmorCheck = now()
    this.busy = true
    try {
      for (const armor of ARMOR_TYPES) {
        const best = this.bestArmor(armor.type)
        if (!best) continue
        const current = this.currentArmor(armor.dest)
        if (!current || this.armorScore(best) > this.armorScore(current)) {
          await this.bot.equip(best, armor.dest)
        }
      }
    } finally {
      this.busy = false
    }
  }

  async refillHotbar(force = false) {
    if (!this.config.autoRefillHotbar || this.busy || this.handUseLockOwner) return
    if (!force && now() - this.lastHotbarRefill < (this.config.hotbarRefillMs || 1800)) return
    if (typeof this.bot.moveSlotItem !== 'function') return

    const hotbar = this.config.hotbar || []
    if (hotbar.length === 0) return

    this.lastHotbarRefill = now()
    this.busy = true
    try {
      const lockedDestinationSlots = new Set()
      for (const rule of hotbar) {
        const dest = 36 + Number(rule.slot)
        if (dest < 36 || dest > 44 || !rule.type) continue
        lockedDestinationSlots.add(dest)
      }

      for (const rule of hotbar) {
        const dest = 36 + Number(rule.slot)
        if (dest < 36 || dest > 44 || !rule.type) continue

        const current = this.bot.inventory.slots[dest]
        if (this.itemMatchesCategory(current, rule.type)) continue

        const source = this.findItemByCategory(rule.type, new Set([dest]))
        if (!source || source.slot === dest) continue

        await this.bot.moveSlotItem(source.slot, dest)
      }
    } catch (error) {
      this.bot.emit('botWarning', `Hotbar refill failed: ${error.message}`)
    } finally {
      this.busy = false
    }
  }
}

module.exports = InventoryManager
