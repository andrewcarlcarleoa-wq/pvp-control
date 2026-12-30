const { Vec3, entityDistance, now, sleep } = require('../util')

class RangedController {
  constructor(bot, config, inventory, combat) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.combat = combat
    this.busy = false
    this.loadedByUs = false
    this.lastShotAt = 0
    this.lastLoadCheckAt = 0
    this.lastBackgroundLoadAt = 0
  }

  item(name) {
    return this.inventory.findItemByNames([name])
  }

  arrows() {
    return this.inventory.items().filter(item => ['arrow', 'tipped_arrow'].includes(item.name))
  }

  projectiles(item) {
    const components = Array.isArray(item?.components)
      ? item.components
      : item?.componentMap instanceof Map
        ? [...item.componentMap.values()]
        : []
    const data = components.find(component => component?.type === 'charged_projectiles')?.data
    if (Array.isArray(data)) return data
    if (Array.isArray(data?.projectiles)) return data.projectiles
    return []
  }

  isLoaded(item) {
    return this.projectiles(item).length > 0 || (this.loadedByUs && item?.name === 'crossbow')
  }

  quickChargeLevel(item) {
    const quickCharge = (item?.enchants || []).find(enchant =>
      String(enchant?.name || '').toLowerCase().replace(/^minecraft:/, '') === 'quick_charge')
    if (quickCharge) return Number(quickCharge.level || quickCharge.lvl) || 0
    const match = this.inventory.itemFullText(item).match(/quick_charge.{0,120}?(?:lvl|level).{0,24}?(\d+)/)
    return match ? Number(match[1]) : 0
  }

  interceptPoint(target, speed, gravity) {
    const distance = entityDistance(this.bot, target)
    const flightSeconds = distance / speed
    const velocity = this.combat.predictedVelocity(target)
    const ticks = flightSeconds * 20
    return target.position.offset(
      velocity.x * flightSeconds,
      1.35 + velocity.y * flightSeconds + 0.5 * gravity * ticks * ticks,
      velocity.z * flightSeconds
    )
  }

  movementFor(distance) {
    const min = this.config.preferredMinDistance ?? 7
    const max = this.config.preferredMaxDistance ?? 18
    this.bot.setControlState('back', distance < min)
    this.bot.setControlState('forward', distance > max)
    this.bot.setControlState('sprint', distance < min || distance > max)
  }

  async maybeBackgroundReload(target, distance) {
    const cfg = this.config
    if (cfg.enabled === false || cfg.backgroundReload === false || this.busy) return false
    if (now() - this.lastBackgroundLoadAt < (cfg.backgroundReloadMinGapMs ?? 3000)) return false
    if (Math.random() > (cfg.backgroundReloadChance ?? 0.05)) return false
    // Reloading takes >1 s of hand time. Never start it at sword range: a
    // point-blank reload cost whole seconds of melee in the live duels.
    const minBgDistance = Math.max(6, Number(cfg.backgroundReloadMinDistance ?? cfg.minDistance ?? 5))
    if (!target?.isValid || distance < minBgDistance) return false
    const crossbow = this.item('crossbow')
    if (!crossbow || this.isLoaded(crossbow) || this.arrows().length === 0) return false
    this.lastBackgroundLoadAt = now()
    return this.ensureCrossbowLoaded(crossbow)
  }

  async ensureCrossbowLoaded(crossbow) {
    if (!crossbow || this.isLoaded(crossbow)) return false
    if (this.busy || this.arrows().length === 0 || !this.inventory.reserveHandUse('uhc-ranged')) return false
    this.busy = true
    let activated = false
    try {
      this.step = 'waitHandIdle'
      await this.inventory.waitForHandIdle()
      this.step = 'equip'
      if (!await this.inventory.equipHand(crossbow, 'uhc-ranged')) return false
      const closeTarget = () => {
        const target = this.combat.target
        return target?.isValid ? entityDistance(this.bot, target) : Infinity
      }
      if (closeTarget() < 4) return false
      this.combat.stopPathfinder()
      this.combat.clearMovement()
      this.step = 'charge'
      this.bot.activateItem()
      activated = true
      const chargeMs = Math.max(250, 1250 - this.quickChargeLevel(this.bot.heldItem) * 250)
      const chargeStartedAt = now()
      while (now() - chargeStartedAt < chargeMs) {
        // If the opponent rushes in, drop the charge and fight with the sword.
        if (closeTarget() < 3.5) {
          this.bot.emit('botInfo', 'UHC crossbow reload cancelled: opponent closed in')
          return false
        }
        await sleep(100)
      }
      this.bot.deactivateItem()
      activated = false
      this.loadedByUs = true
      this.step = 'loaded'
      this.bot.emit('botInfo', 'UHC crossbow preloaded')
      return true
    } catch (error) {
      this.bot.emit('botWarning', `UHC crossbow reload failed: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      this.step = 'restoreWeapon'
      try {
        await this.inventory.equipBestWeapon('uhc-ranged')
      } finally {
        this.inventory.releaseHandUse('uhc-ranged')
        this.busy = false
      }
    }
  }

  async tryCombat(target, distance) {
    if (this.config.enabled === false || !target?.isValid || this.busy) return false
    if (distance < (this.config.minDistance ?? 5) || distance > (this.config.maxDistance ?? 40)) return false
    const reactionKey = `uhc-ranged:${target.id ?? target.username ?? 'target'}`
    const crossbow = this.item('crossbow')
    if (crossbow && this.arrows().length > 0 && this.isLoaded(crossbow) &&
      now() - this.lastShotAt >= (this.config.cooldownMs ?? 900)) {
      if (!(this.combat?.reactionReady?.(reactionKey, true) ?? true)) return false
      return this.fireCrossbow(target, crossbow, distance)
    }

    // Never charge a crossbow in the middle of a fight: preloading is the 5%
    // background task's job. An unloaded crossbow used to cost a 1.25 s charge
    // per shot while the bow sat unused, so ranged DPS collapsed.
    const bow = this.item('bow')
    if (bow && this.arrows().length > 0 && now() - this.lastShotAt >= (this.config.cooldownMs ?? 900)) {
      if (!(this.combat?.reactionReady?.(reactionKey, true) ?? true)) return false
      return this.fireBow(target, bow, distance)
    }
    return false
  }

  async fireCrossbow(target, crossbow, distance) {
    if (!this.inventory.reserveHandUse('uhc-ranged')) return false
    this.busy = true
    try {
      this.step = 'fire-waitHand'
      await this.inventory.waitForHandIdle()
      this.step = 'fire-equip'
      if (!await this.inventory.equipHand(crossbow, 'uhc-ranged')) return false
      this.step = 'fire-aim'
      await this.combat.humanize.lookAt(this.interceptPoint(target, this.config.crossbowSpeed ?? 45, this.config.gravity ?? 0.05), true,
        { target, action: 'uhc-crossbow' })
      this.movementFor(distance)
      this.bot.activateItem()
      this.bot.deactivateItem()
      this.loadedByUs = false
      this.lastShotAt = now()
      this.combat?.consumeReaction?.(`uhc-ranged:${target.id ?? target.username ?? 'target'}`)
      this.bot.emit('botInfo', `Fired UHC crossbow at ${target.username || target.name}`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `UHC crossbow shot failed: ${error.message}`)
      return false
    } finally {
      try {
        await this.inventory.equipBestWeapon('uhc-ranged')
      } finally {
        this.inventory.releaseHandUse('uhc-ranged')
        this.busy = false
      }
    }
  }

  async fireBow(target, bow, distance) {
    if (!this.inventory.reserveHandUse('uhc-ranged')) return false
    this.busy = true
    let activated = false
    try {
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(bow, 'uhc-ranged')) return false
      this.bot.activateItem()
      activated = true
      const until = now() + (this.config.drawMs ?? 1000)
      while (now() < until) {
        if (!target?.isValid || entityDistance(this.bot, target) < 3) return false
        await this.combat.humanize.lookAt(this.interceptPoint(target, this.config.bowSpeed ?? 55, this.config.gravity ?? 0.05), true,
          { target, action: 'uhc-bow' })
        this.movementFor(entityDistance(this.bot, target))
        await sleep(60)
      }
      this.bot.deactivateItem()
      activated = false
      this.lastShotAt = now()
      this.combat?.consumeReaction?.(`uhc-ranged:${target.id ?? target.username ?? 'target'}`)
      this.bot.emit('botInfo', `Fired UHC bow at ${target.username || target.name}`)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `UHC bow shot failed: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      try {
        await this.inventory.equipBestWeapon('uhc-ranged')
      } finally {
        this.inventory.releaseHandUse('uhc-ranged')
        this.busy = false
      }
    }
  }
}

module.exports = RangedController
