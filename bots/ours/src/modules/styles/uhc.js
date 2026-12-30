const { now } = require('../util')

class UhcController {
  constructor(bot, config, inventory, healing, utility) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.healing = healing
    this.utility = utility
    this.lastSelfExtinguishAt = 0
  }

  priorityAllowed(kind) {
    const chance = this.config.priorities?.[kind]
    if (chance == null) return true
    // Per-tick offensive utility weights. Survival actions (self-extinguish)
    // deliberately never pass through this gate.
    return Math.random() < chance
  }

  isBurning() {
    if (this.utility.isInLava?.() || this.utility.isInFireBlock?.()) return true
    // Water douses the bot before the client fire metadata stops counting.
    // Without this, standing in our own extinguish water retriggered the
    // bucket every cooldown and stole melee ticks.
    if (this.utility.isStandingInWater?.()) return false
    if (now() - (this.utility.lastWaterAt || 0) < 2500) return false
    if (this.bot.entity?.isOnFire) return true
    const fire = Number(this.bot.entity?.fire)
    return Number.isFinite(fire) && fire > 0
  }

  async trySelfExtinguish() {
    if (this.config.selfExtinguish === false || !this.isBurning()) return false
    if (now() - this.lastSelfExtinguishAt < (this.config.selfExtinguishCooldownMs ?? 1200)) return false
    this.lastSelfExtinguishAt = now()
    const used = await this.utility.tryWaterBucket('UHC self-extinguish')
    if (used) this.bot.emit('botInfo', 'UHC: extinguished self with a water bucket')
    return used
  }

  async tryCounterWater(target) {
    if (this.config.counterWater === false || !target?.position) return false
    // Do not instantly pick up the water we just placed to survive; that made
    // self-extinguish and counter-water fight each other in a loop.
    if (now() - (this.utility.lastWaterAt || 0) < (this.config.counterWaterOwnGraceMs ?? 3000)) return false
    if (!this.priorityAllowed('water')) return false
    const water = this.utility.liquidBlocksNear('water', this.config.waterCounterRadius ?? 4, target.position)
    if (!water.length) return false

    // An empty bucket is silent and refunds itself; a block plug is the
    // fallback when the kit has no bucket left.
    let removed = await this.utility.tryPickupLiquid('water', target.position)
    if (!removed) removed = await this.utility.tryPlugLiquid('water', target.position)
    if (removed) this.bot.emit('botInfo', 'Removed opponent water source to restore the trap')
    return removed
  }

  async tryTrapCombo(target, distance) {
    if (this.config.trapCombo === false || !target?.position) return false
    if (distance > (this.config.trapDistance ?? 4.2)) return false
    if (!this.utility.isTargetWebbed(target)) {
      if (!this.priorityAllowed('webCombo')) return false
      return this.utility.tryCobweb(target)
    }
    if (!this.priorityAllowed('lavaCombo')) return false
    return this.utility.tryLava(target)
  }
}

module.exports = UhcController
