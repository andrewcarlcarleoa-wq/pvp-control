// Mace Kit tactics.
// The sword remains the ordinary grounded weapon. A mace is equipped only by
// an active wind-charge combo, and stays equipped through Wind Burst bounces
// until the bot has been firmly grounded for a short settling interval.
const { entityDistance, now, sleep } = require('../util')

class MaceController {
  constructor(bot, config, inventory, healing, utility, combat) {
    this.bot = bot
    this.config = config || {}
    this.inventory = inventory
    this.healing = healing
    this.utility = utility
    this.combat = combat
    this.lastLaunchAt = 0
    this.lastPearlLaunchAt = 0
    this.lastCutoffAt = 0
    this.lastShieldBreakAt = 0
    this.lastMaceSmashAt = 0
    this.lastWindBurstAt = 0
    this.windBurstBounces = 0
    this.launchUntil = 0
    this.aerialStartedAt = 0
    this.launchCommittedAt = 0
    this.groundedAt = 0
    this.comboPhase = 'grounded'
  }

  maceItem() {
    return this.inventory.findItemByNames(['mace'])
  }

  windCharge() {
    return this.inventory.findItemByNames(['wind_charge'])
  }

  pearl() {
    return this.inventory.findItemByNames(['ender_pearl'])
  }

  hasMace() {
    return Boolean(this.maceItem())
  }

  hasMaceLoadout() {
    // Do not infer the kit from the currently held weapon: the sword is meant
    // to be held between combos, so both required items must be searched for.
    return Boolean(this.maceItem() && this.windCharge())
  }

  isComboActive() {
    return this.comboPhase === 'launch' || this.comboPhase === 'aerial' || this.comboPhase === 'wind-burst'
  }

  shouldUseMaceNow() {
    return this.isComboActive() && this.bot.entity?.onGround === false
  }

  isDescending() {
    const velocityY = Number(this.bot.entity?.velocity?.y)
    const maximum = this.combat?.config?.maceSlam?.maxVerticalVelocity ?? -0.08
    return this.shouldUseMaceNow() && Number.isFinite(velocityY) && velocityY < maximum
  }

  beginAerialWindow() {
    this.comboPhase = 'launch'
    this.aerialStartedAt = now()
    this.launchCommittedAt = 0
    this.groundedAt = 0
    this.launchUntil = Number.MAX_SAFE_INTEGER
    this.lastWindBurstAt = 0
    this.windBurstBounces = 0
  }

  clearComboState() {
    this.comboPhase = 'grounded'
    this.aerialStartedAt = 0
    this.launchCommittedAt = 0
    this.groundedAt = 0
    this.launchUntil = 0
  }

  async update() {
    if (!this.isComboActive()) return false
    if (!this.bot.entity) {
      this.clearComboState()
      return false
    }

    if (this.bot.entity.onGround === false) {
      this.groundedAt = 0
      if (this.comboPhase === 'launch') this.comboPhase = 'aerial'
      const velocityY = Number(this.bot.entity.velocity?.y)
      // Wind Burst is detected from the actual upward bounce after a mace
      // attack. No timer is allowed to end the combo while this is happening.
      if (Number.isFinite(velocityY) && velocityY > 0.08 &&
        now() - this.lastMaceSmashAt <= 800 && now() - this.lastWindBurstAt > 450) {
        this.lastWindBurstAt = now()
        this.windBurstBounces++
        this.comboPhase = 'wind-burst'
        this.bot.emit('botInfo', 'Wind Burst bounce; keeping mace equipped for a follow-up smash')
      }
      return true
    }

    if (this.bot.entity.onGround !== true) return true
    if (!this.groundedAt) this.groundedAt = now()
    const settleMs = this.config.landingSettleMs ?? 160
    if (now() - this.groundedAt < settleMs) return true

    // A momentary ground contact during Wind Burst does not reach this branch:
    // the next airborne update clears groundedAt. Only a stable landing ends
    // the state and permits grounded sword combat/mending to resume.
    try {
      await this.inventory.equipBestWeapon('mace-landing')
      this.bot.emit('botInfo', 'Landed; restored sword after mace smash')
    } catch (error) {
      this.bot.emit('botWarning', `Could not restore sword after mace smash: ${error.message}`)
    } finally {
      this.clearComboState()
      this.combat?.clearMovement?.()
    }
    return false
  }

  noteMaceSmash() {
    this.lastMaceSmashAt = now()
    if (this.comboPhase !== 'launch') this.comboPhase = 'aerial'
  }

  async equipMace(owner = null) {
    const mace = this.maceItem()
    if (!mace) return false
    return this.inventory.equipHand(mace, owner)
  }

  async steerAerial(target, distance) {
    if (!target?.position) {
      this.combat.clearMovement?.()
      return
    }
    const velocityY = Number(this.bot.entity?.velocity?.y) || 0
    const tooClose = distance < 1.05 && velocityY < 0.05 && !this.isDescending()
    const aimPoint = this.combat.predictedEye?.(target) || target.position
    await this.combat.humanize.lookAt(aimPoint, true, { target, action: 'mace-aerial-track' })
    this.bot.setControlState('jump', false)
    this.bot.setControlState('back', tooClose)
    this.bot.setControlState('forward', !tooClose && distance > 1.15)
    this.bot.setControlState('sprint', !tooClose && distance > 2.0)
  }

  canLaunch() {
    if (this.bot.entity?.onGround !== true) return false
    if (this.combat?.chasePearlTransit || now() < (this.combat?.postPearlGroundedUntil || 0)) return false
    if (this.utility.isInLava() || this.utility.isStandingInWater?.() || this.utility.isInCobweb()) return false
    const launchConfig = this.config?.selfLaunch || {}
    if (launchConfig.avoidSlowFalling !== false &&
      this.combat?.hasEntityEffect?.(this.bot.entity, ['slow_falling'], [28])) return false
    if (launchConfig.avoidCrystals !== false &&
      (this.combat?.cpvp?.nearbyCrystals?.(this.bot.entity) || []).length > 0) return false
    const position = this.bot.entity.position
    // Never launch into a ceiling: the charge would be wasted and the bot
    // would remain grounded without a smash opportunity.
    for (let height = 1; height <= 3; height++) {
      const block = this.bot.blockAt(position.offset(0, height, 0))
      if (block && block.boundingBox === 'block') return false
    }
    return true
  }

  launchBlocked(target, distance, cfg) {
    if (!target?.position || target.isValid === false || !this.hasMaceLoadout()) return true
    if (distance < (cfg.minDistance ?? 1) || distance > (cfg.maxDistance ?? 2)) return true
    if (now() - this.lastLaunchAt < (cfg.cooldownMs ?? 5000)) return true
    // A raised shield must be answered by the close-range axe/stun path, not by
    // launching from outside its break range and slamming straight into it.
    if (cfg.avoidShieldedLaunch !== false && this.combat?.isShieldRaised?.(target) &&
      distance > (this.config.shieldBreaker?.distance ?? 3.4)) return true
    return Boolean(this.combat.mendRetreatState || this.combat.standbyMendBusy || this.combat.inventory.isMending ||
      this.combat.emergencyBusy || this.healing.isEating || this.healing.isRetreating)
  }

  async trySelfLaunch(target, distance) {
    const cfg = this.config.selfLaunch || {}
    const reactionKey = `mace-floor-launch:${target?.id ?? target?.username ?? 'target'}`
    if (cfg.enabled === false || this.isComboActive() || this.launchBlocked(target, distance, cfg) || !this.canLaunch()) {
      this.combat?.reactionReady?.(reactionKey, false)
      return false
    }
    if (!(this.combat.reactionReady?.(reactionKey, true) ?? true)) return false
    const charge = this.windCharge()
    if (!charge || !this.inventory.reserveHandUse('mace-launch')) return false

    // Set the state before the first await. Every pearl/ground-combat path can
    // now see the pending launch, even while the wind charge is being equipped.
    this.beginAerialWindow()
    let activated = false
    let thrown = false
    try {
      await this.inventory.waitForHandIdle()
      if (this.launchBlocked(target, entityDistance(this.bot, target), cfg) || !this.canLaunch()) return false
      if (!await this.inventory.equipHand(charge, 'mace-launch')) return false
      this.combat.stopPathfinder()
      this.combat?.clearMovement?.()
      await this.combat.humanize.lookAt(this.bot.entity.position.offset(0, -1.2, 0), true, {
        target,
        action: 'mace-launch'
      })

      // Aim/equip waits can let the opponent leave the exact 1-2 block window.
      if (this.launchBlocked(target, entityDistance(this.bot, target), cfg) || !this.canLaunch()) return false
      this.bot.activateItem()
      activated = true
      thrown = true
      this.combat.consumeReaction?.(reactionKey)
      this.lastLaunchAt = now()
      this.launchCommittedAt = this.lastLaunchAt
      this.bot.emit('botInfo', `Wind-charge mace launch toward ${target.username || target.name || 'target'} at ${distance.toFixed(1)} blocks`)
      await sleep(cfg.useDelayMs ?? 80)
      this.bot.deactivateItem()
      activated = false

      const airborneWaitMs = cfg.airborneWaitMs ?? 750
      const airborneDeadline = now() + airborneWaitMs
      while (this.bot.entity?.onGround !== false && now() < airborneDeadline) await sleep(25)
      if (this.bot.entity?.onGround !== false) return false
      this.comboPhase = 'aerial'
      if (!await this.equipMace('mace-launch')) return false
      this.bot.setControlState('forward', true)
      this.bot.setControlState('sprint', true)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Mace wind-charge launch failed: ${error.message}`)
      return false
    } finally {
      if (activated) this.bot.deactivateItem()
      try {
        if (thrown && this.bot.entity?.onGround === false) {
          // Never replace the mace with a sword while airborne, including when
          // an inventory operation reports a failure during the launch.
          await this.equipMace('mace-launch')
        } else {
          this.clearComboState()
          await this.inventory.equipBestWeapon('mace-launch')
        }
      } catch (error) {
        this.bot.emit('botWarning', `Could not restore weapon after mace launch: ${error.message}`)
      } finally {
        this.inventory.releaseHandUse('mace-launch')
      }
    }
  }

  // Aerial pearl catching was deliberately retired. Keeping this compatibility
  // method prevents older callers from reviving a pearl-interrupted mace path.
  async tryPearlLaunch() {
    return false
  }

  async tryShieldBreaker(target, distance) {
    const cfg = this.config.shieldBreaker || {}
    if (cfg.enabled === false || !target?.position || target.isValid === false ||
      distance > (cfg.distance ?? 3.4) || !this.combat.isShieldRaised(target)) return false
    if (now() - this.lastShieldBreakAt < (cfg.cooldownMs ?? 1200)) return false
    const reactionKey = `mace-shield:${target.id ?? target.username ?? 'target'}`
    if (!(this.combat.reactionReady?.(reactionKey, true) ?? true)) return false

    const aerialCombo = this.isComboActive()
    if (aerialCombo && !this.isDescending()) return false
    if (!aerialCombo && this.bot.entity?.onGround !== true) return false
    const axe = this.inventory.bestAxe()
    if (!axe || !this.inventory.reserveHandUse('mace-shield-break')) return false

    try {
      await this.inventory.waitForHandIdle()
      if (aerialCombo && !this.isDescending()) return false
      if (!await this.inventory.equipHand(axe, 'mace-shield-break')) return false
      await this.combat.humanize.lookAt(this.combat.predictedEye(target, 0.04), true, {
        target,
        action: 'mace-axe-break'
      })
      if (!target?.isValid || entityDistance(this.bot, target) > (this.combat.config.attackRange || 3) + 0.4) return false
      this.combat.consumeReaction?.(reactionKey)
      this.bot.attack(target)
      this.combat.recordSwing?.(false)
      this.combat.recordBlissGemHit()
      this.combat.lastAttackAt = now()
      this.combat.lastShieldDisableAt = now()
      this.lastShieldBreakAt = now()

      if (this.combat.humanize.waitAction) await this.combat.humanize.waitAction('weapon')
      else await sleep(cfg.maceDelayMs ?? 60)
      if (!target?.isValid || entityDistance(this.bot, target) > (this.combat.config.attackRange || 3) + 0.4) return true
      if (aerialCombo) {
        if (!this.isDescending() || !await this.equipMace('mace-shield-break')) return true
        this.bot.attack(target)
        this.noteMaceSmash()
        this.combat.recordSwing?.(true)
        this.combat.recordBlissGemHit()
        this.combat.lastAttackAt = now()
        this.bot.emit('botInfo', 'Mace kit: axe shield-break into aerial mace hit')
      } else {
        await this.combat.inventory.equipBestWeapon('mace-shield-break')
        this.bot.attack(target)
        this.combat.recordSwing?.(false)
        this.combat.recordBlissGemHit()
        this.combat.lastAttackAt = now()
        this.bot.emit('botInfo', 'Mace kit: axe shield-break into grounded sword hit')
      }
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Mace shield breaker failed: ${error.message}`)
      return false
    } finally {
      try {
        if (this.isComboActive()) {
          // This includes momentary Wind Burst ground contact. Only update()
          // may end the combo after a stable landing.
          if (this.bot.entity?.onGround === false) await this.equipMace('mace-shield-break')
        } else {
          await this.combat.inventory.equipBestWeapon('mace-shield-break')
        }
      } finally {
        this.inventory.releaseHandUse('mace-shield-break')
      }
    }
  }

  findOpponentPearlLanding(target) {
    const pearls = Object.values(this.bot.entities).filter(entity => {
      let name = ''
      try {
        name = String(entity?.name || entity?.mobType || entity?.objectType || '').toLowerCase()
      } catch (_) {
        name = String(entity?.name || '').toLowerCase()
      }
      return name.includes('ender_pearl') && entity?.position && entity?.velocity
    })
    for (const pearl of pearls) {
      // The owner is not exposed reliably by Mineflayer. A pearl near the
      // opponent and travelling away is sufficient cutoff evidence.
      if (pearl.position.distanceTo(target.position) > 6) continue
      const landing = this.combat.projectileLanding(pearl)
      if (!landing) continue
      if (landing.distanceTo(target.position) > (this.config.escapeCutoff?.maxTargetTravel ?? 30)) continue
      return landing
    }
    return null
  }

  async tryCutoffPearl(target, distance) {
    const cfg = this.config.escapeCutoff || {}
    if (cfg.enabled === false || this.isComboActive() || this.bot.entity?.onGround !== true || !target?.position) return false
    if (now() - this.lastCutoffAt < (cfg.cooldownMs ?? 9000)) return false
    const landing = this.findOpponentPearlLanding(target)
    if (!landing) return false
    const landingDistance = landing.distanceTo(this.bot.entity.position)
    if (landingDistance < 3 || landingDistance > (cfg.maxDistance ?? 30)) return false
    const reactionKey = `opponent-pearl:${target.id ?? target.username ?? 'target'}`
    if (!(this.combat.reactionReady?.(reactionKey, true) ?? true)) return false

    const used = await this.combat.tryChasePearl(target, distance, {
      reason: 'escape-cutoff',
      opponentPearl: true,
      aimPoint: landing
    })
    if (used) {
      this.combat.consumeReaction?.(reactionKey)
      this.lastCutoffAt = now()
      this.bot.emit('botInfo', `Pearled to cut off ${target.username || target.name || 'target'}'s pearl escape`)
    }
    return used
  }

  status() {
    return {
      hasMace: this.hasMace(),
      hasMaceLoadout: this.hasMaceLoadout(),
      lastLaunchAt: this.lastLaunchAt,
      launchActive: this.isComboActive(),
      comboPhase: this.comboPhase,
      windBurstBounces: this.windBurstBounces
    }
  }
}

module.exports = MaceController
