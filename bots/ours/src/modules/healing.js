const { entityDistance, eyePosition, now, sleep } = require('./util')

class HealingController {
  constructor(bot, config, inventory, humanize = null) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.humanize = humanize || {
      lookAt: (position, force) => this.bot.lookAt(position, force)
    }
    this.isEating = false
    this.isRetreating = false
    this.lastGapAt = 0
    this.lastFallbackHealAt = 0
    this.lastBuffAt = 0
    this.buffAppliedAt = new Map()
    this.totemRecoveryBusy = false
    this.stats = { potions: 0, gapples: 0, buffs: 0 }
  }

  effectOf(name, id) {
    const effects = Object.values(this.bot.entity?.effects || {})
    const expected = String(name).toLowerCase()
    return effects.find(effect => {
      const effectName = String(effect?.name || '').toLowerCase().replace(/^minecraft:/, '')
      return effectName === expected || Number(effect?.id) === id
    }) || null
  }

  hasEffect(name, id) {
    return Boolean(this.effectOf(name, id))
  }

  resetCombatState() {
    this.buffAppliedAt.clear()
    this.totemRecoveryBusy = false
    this.isEating = false
    this.isRetreating = false
    this.lastGapAt = 0
    this.lastFallbackHealAt = 0
    this.lastBuffAt = 0
    this.fireResMissing = false
  }

  gapItem() {
    const names = this.config.goldenAppleNames || ['golden_apple']
    const carried = this.inventory.findItemByNames(names)
    if (carried) return carried
    // The NethPot kit ships its golden apples in the offhand, and mineflayer's
    // inventory.items() excludes slot 45. Without this fallback the bot never
    // sees the stack and cannot eat at all.
    const offhand = this.bot.inventory?.slots?.[45]
    return offhand && names.includes(offhand.name) ? offhand : null
  }

  gapCount() {
    const names = this.config.goldenAppleNames || ['golden_apple']
    const carried = this.inventory.items()
      .filter(item => names.includes(item.name))
      .reduce((total, item) => total + (item.count || 1), 0)
    const offhand = this.bot.inventory?.slots?.[45]
    return carried + (offhand && names.includes(offhand.name) ? (offhand.count || 1) : 0)
  }

  healingPotionItem() {
    return this.inventory.healingPotion()
  }

  buffPotionItem() {
    const cfg = this.config.buffPotions || {}
    const buffs = [
      { effect: 'strength', id: 5, keywords: cfg.strengthKeywords || ['strength'] },
      { effect: 'speed', id: 1, keywords: cfg.speedKeywords || ['swiftness', 'speed'] },
      { effect: 'fire_resistance', id: 12, keywords: cfg.fireResKeywords || ['fire_resistance', 'fire resistance'] }
    ]

    // Fire resistance is effect-driven: the kit potion is 8:00, so the server
    // remaining duration is the only reliable timer. A wall-clock 90s estimate
    // made the bot drink another fire potion every 90 seconds.
    const fireRes = buffs.find(buff => buff.effect === 'fire_resistance')
    const fireResActive = this.effectOf(fireRes.effect, fireRes.id)
    const fireResPotion = this.inventory.potionItem(fireRes.keywords, { preferSplash: true })
    this.fireResMissing = !fireResActive && !fireResPotion
    if (this.fireResMissing && now() - (this.lastFireResWarningAt || 0) >= 30000) {
      this.lastFireResWarningAt = now()
      this.bot.emit?.('botWarning', 'Fire Resistance is unavailable; playing defensively and avoiding fire/lava')
    }

    for (const buff of buffs) {
      const active = this.effectOf(buff.effect, buff.id)
      const duration = cfg.durationByEffectMs?.[buff.effect] ?? cfg.durationMs ?? 90000
      const refreshLeadTicks = cfg.refreshLeadTicksByEffect?.[buff.effect] ?? cfg.refreshLeadTicks ?? 40
      if (active) {
        const remainingTicks = Number(active.duration)
        if (!this.buffAppliedAt.has(buff.effect)) {
          const elapsedMs = Number.isFinite(remainingTicks)
            ? Math.max(0, duration - remainingTicks * 50)
            : 0
          this.buffAppliedAt.set(buff.effect, now() - elapsedMs)
        }
        // Refresh only just before the server effect lapses.
        if (!Number.isFinite(remainingTicks) || remainingTicks > refreshLeadTicks) continue
      } else {
        const lastUse = this.buffAppliedAt.get(buff.effect) || 0
        if (buff.effect === 'fire_resistance') {
          // The effect is gone, so the 8-minute timer has expired. Allow one
          // re-application after a short grace for the use packet to arrive.
          if (now() - lastUse < (cfg.applyGraceMs ?? 5000)) continue
        } else if (now() - lastUse < duration) continue
      }
      const potion = this.inventory.potionItem(buff.keywords, { preferSplash: true })
      if (potion) return { potion, effect: buff.effect }
    }
    return null
  }

  foodItem() {
    return this.inventory.foodItem(this.config.foodNames)
  }

  hasHealingSource() {
    return Boolean(this.gapItem() || this.healingPotionItem() || this.foodItem())
  }

  updateRetreatState() {
    const health = this.bot.health || 20
    const hasAbsorption = this.hasEffect('absorption', 22)
    // Without fire resistance, fire/lava trades are much more lethal. Stay
    // defensive instead of continuing a close-range fight at ordinary health.
    const fireResDefensive = this.fireResMissing &&
      health <= (this.config.fireResMissingRetreatHealth ?? this.config.normalHealth ?? 14)
    if (health <= (this.config.retreatHealth || 8) || fireResDefensive) {
      this.isRetreating = true
    } else if (health >= (this.config.reengageHealth ?? this.config.emergencyHealth ?? 10) ||
      (this.config.clearRetreatOnAbsorption !== false && hasAbsorption)) {
      this.isRetreating = false
    }
    return this.isRetreating
  }

  shouldHeal(target, options = {}) {
    if (!this.config.enabled || this.isEating) return false
    if (!this.hasHealingSource()) return false

    const health = this.bot.health || 20
    const distance = target ? entityDistance(this.bot, target) : Infinity
    const hasAbsorption = this.hasEffect('absorption', 22)
    const emergency = options.emergency || health <= (this.config.panicHealth || 6)
    const minInterval = emergency
      ? (this.config.minEmergencyGapIntervalMs || 900)
      : (this.config.minGapIntervalMs || 3000)

    if (health <= (this.config.criticalPotionHealth ?? 5) && this.healingPotionItem()) return true
    if (now() - Math.max(this.lastGapAt, this.lastFallbackHealAt) < minInterval) return false

    if (emergency) return true
    if (health <= (this.config.emergencyHealth || 10)) return true
    if (health <= (this.config.normalHealth || 14) && !hasAbsorption) return true
    if (this.config.eatMidFight && health <= 16 && distance <= (this.config.safeGapDistance || 4.8) && !hasAbsorption) {
      return true
    }
    return false
  }

  shouldEmergencyHeal(target) {
    const health = this.bot.health || 20
    const emergencyLine = Math.max(
      this.config.panicHealth || 6,
      this.config.retreatHealth || 8,
      this.config.emergencyHealth || 10
    )
    if (!this.isRetreating && health > emergencyLine) return false
    return this.shouldHeal(target, { emergency: true })
  }

  async useBestHeal(target, options = {}) {
    const health = this.bot.health || 20
    const emergency = options.emergency || health <= (this.config.panicHealth || 6)
    const potion = this.healingPotionItem()

    if (health <= (this.config.criticalPotionHealth ?? 5) && potion) {
      return this.useHealingPotion(target, potion, { ...options, emergency: true, force: true })
    }
    if (health <= (this.config.gappleRecoveryHealth ?? 7) && this.gapItem()) {
      return this.eatGapple(target, { ...options, emergency: true })
    }

    if ((emergency || options.retreat || this.config.preferPotions) && potion) {
      return this.useHealingPotion(target, potion, options)
    }

    if (this.gapItem()) {
      return this.eatGapple(target, options)
    }

    if (potion) {
      return this.useHealingPotion(target, potion, options)
    }

    return this.eatFood(target, options)
  }

  async restoreWeapon() {
    try {
      await this.inventory.equipBestWeapon('healing')
    } catch (error) {
      this.bot.emit('botWarning', `Could not re-equip weapon after healing: ${error.message}`)
    }
  }

  beginEating() {
    if (this.isEating || !this.inventory.reserveHandUse('healing')) return false
    this.isEating = true
    return true
  }

  async finishEating() {
    try {
      await this.restoreWeapon()
    } finally {
      this.isEating = false
      this.inventory.releaseHandUse('healing')
    }
  }

  abortEating() {
    if (!this.isEating) return
    // Used when lava/fire outranks the heal. Release the hand immediately so
    // a water bucket can be equipped; the in-flight consume will unwind.
    this.eatingAborted = true
    this.isEating = false
    try {
      this.bot.deactivateItem()
    } catch (_) {}
    this.inventory.releaseHandUse('healing')
  }

  async eatGapple(target, options = {}) {
    const gap = this.gapItem()
    if (!gap) return false
    // Absorption from a recent golden apple means another one would mostly
    // overwrite shields instead of adding real health.
    const health = this.bot.health ?? 20
    if (!options.forceGap && health > (this.config.criticalPotionHealth ?? 5) &&
      this.hasEffect('absorption', 22) && now() - this.lastGapAt < (this.config.gapAbsorptionGuardMs ?? 6000)) {
      return false
    }
    if (!this.beginEating()) return false
    this.eatingAborted = false

    this.lastGapAt = now()

    const aimTimer = setInterval(() => {
      if (!target?.isValid) return
      this.humanize.lookAt(eyePosition(target, 1.45, 0.08), true, { target, action: 'heal-track' }).catch(() => {})
      const distance = entityDistance(this.bot, target)
      const shouldRetreat = options.retreat || options.emergency || !this.config.fightWhileGapping
      if (shouldRetreat && distance < 4.2) {
        // Backing up blindly walked off arena ledges into lava.
        const canBack = !this.utility?.safeBackStep || this.utility.safeBackStep()
        this.bot.setControlState('sprint', canBack)
        this.bot.setControlState('back', canBack)
        this.bot.setControlState('forward', false)
      } else if (this.config.fightWhileGapping) {
        this.bot.setControlState('sprint', true)
        this.bot.setControlState('back', false)
        this.bot.setControlState('forward', distance > 2.8)
      }
      if (options.emergency && distance < 2.7 && this.bot.entity.onGround) {
        this.bot.setControlState('jump', true)
        setTimeout(() => this.bot.setControlState('jump', false), 90)
      }
    }, 75)

    try {
      await this.inventory.waitForHandIdle()
      if (options.retreat || options.emergency) {
        this.bot.setControlState('forward', false)
        this.bot.setControlState('left', false)
        this.bot.setControlState('right', false)
      }
      if (!await this.inventory.equipHand(gap, 'healing')) throw new Error('Golden apple equip was blocked')
      const consumeStartedAt = now()
      const gapBefore = this.gapCount()
      this.bot.emit('botInfo', `Eating ${gap.displayName || gap.name}`)
      try {
        await this.humanize?.waitAction?.(options.emergency ? 'critical-recovery' : 'recovery')
        await this.bot.consume()
      } catch (error) {
        if (!/timed out/i.test(String(error.message))) throw error
        // Mineflayer waits only 2.5 s for the server's use-finished packet.
        // A lagging tick can miss that window even though the apple was eaten,
        // so check the stack before spending another one.
        await sleep(400)
        if (this.gapCount() >= gapBefore) throw error
        this.bot.emit('botInfo', 'Golden apple finished after a slow consume')
      }
      if (this.eatingAborted) return false
      const minimumUseMs = Number(this.config.goldenAppleMinUseMs) || 1800
      const remainingUseMs = minimumUseMs - (now() - consumeStartedAt)
      if (remainingUseMs > 0) await sleep(remainingUseMs)
      this.bot.emit('botInfo', 'Golden apple use completed')
      this.stats.gapples++
      return true
    } catch (error) {
      if (!this.eatingAborted) {
        this.bot.emit('botWarning', `Could not eat golden apple: ${error.message}`)
      }
      return false
    } finally {
      clearInterval(aimTimer)
      this.bot.setControlState('back', false)
      if (this.eatingAborted) {
        this.eatingAborted = false
        this.isEating = false
        this.inventory.releaseHandUse('healing')
      } else {
        await this.finishEating()
      }
    }
  }

  async useHealingPotion(target, potion, options = {}) {
    if (!potion || this.isEating) return false
    if (!options.force && now() - this.lastFallbackHealAt < 900) return false
    if (!this.beginEating()) return false

    this.lastFallbackHealAt = now()
    try {
      await this.usePotionItem(potion, target)
      this.bot.emit('botInfo', `Used ${potion.name === 'splash_potion' ? 'healing splash' : 'healing'} potion`)
      this.stats.potions++
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not use healing potion: ${error.message}`)
      return false
    } finally {
      await this.finishEating()
    }
  }

  async tryPreFightGapple(target) {
    const cfg = this.config.preFightGapple || {}
    if (cfg.enabled === false || this.isEating || !this.gapItem()) return false
    if (this.hasEffect('absorption', 22)) return false
    if ((this.bot.health ?? 20) < (cfg.health ?? 19)) return false
    const distance = target ? entityDistance(this.bot, target) : Infinity
    if (distance < (cfg.minDistance ?? 5)) return false
    if (now() - this.lastGapAt < (cfg.cooldownMs ?? 6000)) return false
    return this.eatGapple(target, { fightWhileGapping: false })
  }

  criticalPotionReady() {
    const health = this.bot.health ?? 20
    return health <= (this.config.criticalPotionHealth ?? 5) ? this.healingPotionItem() : null
  }

  async tryUseBuffPotions(target) {
    const cfg = this.config.buffPotions || {}
    if (!cfg.enabled || this.isEating) return false
    // Never spend hand time on a buff while a lethal-range heal is pending.
    if ((this.bot.health ?? 20) <= (this.config.gappleRecoveryHealth ?? 7)) return false
    if (now() - this.lastBuffAt < (cfg.checkMs || 2500)) return false
    // 0 is a valid "apply even in melee range" setting, so don't coerce it.
    if (target && entityDistance(this.bot, target) < (cfg.minTargetDistance ?? 5)) return false

    const buff = this.buffPotionItem()
    if (!buff) return false
    if (!this.beginEating()) return false

    this.lastBuffAt = now()
    try {
      await this.usePotionItem(buff.potion, target)
      this.buffAppliedAt.set(buff.effect, now())
      this.bot.emit('botInfo', `Used ${buff.effect} potion`)
      this.stats.buffs++
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not use buff potion: ${error.message}`)
      return false
    } finally {
      await this.finishEating()
    }
  }

  async usePotionItem(potion, target) {
    await this.inventory.waitForHandIdle()
    if (!await this.inventory.equipHand(potion, 'healing')) throw new Error('Potion equip was blocked')
    if (potion.name === 'splash_potion') {
      await this.humanize.lookAt(this.bot.entity.position.offset(0, -1, 0), true, { action: 'potion-down', flick: true })
      await this.humanize?.waitAction?.('potion')
      this.bot.activateItem()
      await sleep(350)
      this.bot.deactivateItem()
    } else {
      await this.humanize?.waitAction?.('potion')
      await this.bot.consume()
    }
  }

  async useBuffForRecovery(effect, keywords) {
    const potion = this.inventory.potionItem(keywords, { preferSplash: true })
    if (!potion || !this.beginEating()) return false
    try {
      await this.usePotionItem(potion, null)
      this.buffAppliedAt.set(effect, now())
      this.bot.emit('botInfo', `Totem recovery: used ${effect} potion`)
      return true
    } finally {
      await this.finishEating()
    }
  }

  async handleTotemPop() {
    const cfg = this.config.totemRecovery || {}
    if (!cfg.enabled || this.totemRecoveryBusy) return false
    this.totemRecoveryBusy = true
    this.inventory.recoveringFromTotem = true
    try {
      await this.humanize?.waitAction?.('critical-recovery')
      const gap = this.gapItem()
      if (gap) await this.bot.equip(gap, 'off-hand')
      this.bot.emit('botInfo', 'Totem popped; starting NethPot recovery sequence')
      const potion = this.healingPotionItem()
      if (potion) await this.useHealingPotion(null, potion, { emergency: true, force: true })
      await this.useBuffForRecovery('strength', ['strength'])
      await this.useBuffForRecovery('speed', ['swiftness', 'speed'])
      if (gap) await this.eatGapple(null, { emergency: true })
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Totem recovery failed: ${error.message}`)
      return false
    } finally {
      this.totemRecoveryBusy = false
      this.inventory.recoveringFromTotem = false
      // Leave the recovery gapple in place; equipTotem returns the totem to
      // the offhand only when health drops back to 1-2 HP.
      if (this.inventory.bot?.health > 2) await this.inventory.equipTotem()
    }
  }

  async eatFood(target, options = {}) {
    const food = this.foodItem()
    if (!food || this.isEating || (this.bot.food ?? 20) >= 20) return false
    if (now() - this.lastFallbackHealAt < 1200) return false
    if (!this.beginEating()) return false

    this.lastFallbackHealAt = now()

    const aimTimer = setInterval(() => {
      if (!target?.isValid) return
      this.humanize.lookAt(eyePosition(target, 1.45, 0.08), true, { target, action: 'food-track' }).catch(() => {})
      if (options.retreat || options.emergency) {
        this.bot.setControlState('sprint', true)
        this.bot.setControlState('back', true)
        this.bot.setControlState('forward', false)
      }
    }, 75)

    try {
      await this.inventory.waitForHandIdle()
      if (!await this.inventory.equipHand(food, 'healing')) throw new Error('Food equip was blocked')
      await this.humanize?.waitAction?.('recovery')
      await this.bot.consume()
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not eat food ${food.name}: ${error.message}`)
      return false
    } finally {
      clearInterval(aimTimer)
      this.bot.setControlState('back', false)
      await this.finishEating()
    }
  }
}

module.exports = HealingController
