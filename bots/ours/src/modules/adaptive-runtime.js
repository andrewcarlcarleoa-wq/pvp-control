const { core } = require('./shared-core')
const { entityDistance, now } = require('./util')

const { OpponentTracker } = core('opponent-model')
const { AdaptiveTacticsEngine } = core('adaptive-tactics')

function vector(entity) {
  return entity ? { x: Number(entity.x) || 0, y: Number(entity.y) || 0, z: Number(entity.z) || 0 } : null
}

class AdaptiveRuntime {
  constructor(bot, playstyle, config = {}) {
    this.bot = bot
    this.playstyle = playstyle
    this.config = config
    this.enabled = config.enabled !== false
    this.tracker = new OpponentTracker(Number(config.windowMs) || 8000)
    this.engine = new AdaptiveTacticsEngine()
    this.allyNames = new Set((config.allyNames || []).map(name => String(name).toLowerCase()))
    this.targetKey = null
    this.decision = null
    this.opponent = null
    this.observed = new Map()
    this.lastLogAt = 0
    this.lastReason = ''
  }

  key(entity) {
    return entity?.id ?? entity?.username ?? entity?.name ?? null
  }

  recordAttack(entity, critical = false) {
    const key = this.key(entity)
    if (key == null) return
    this.tracker.recordAction(key, critical ? 'crit' : 'attack', now())
  }

  nearbyAllies() {
    if (!this.allyNames.size) return 0
    return Object.values(this.bot.entities || {}).filter(entity => {
      if (entity?.type !== 'player' || entity.isValid === false || !entity.position) return false
      if (!this.allyNames.has(String(entity.username || '').toLowerCase())) return false
      return entityDistance(this.bot, entity) <= 12
    }).length
  }

  observeActions(target, key, at, shieldRaised = false) {
    const previous = this.observed.get(key) || {}
    const heldName = String(target.heldItem?.name || '').toLowerCase()
    const useState = Number(target.metadata?.[8]?.value ?? target.metadata?.[8])
    const usingItem = target.usingHeldItem === true || (Number.isFinite(useState) && (useState & 3) !== 0)
    const airborne = target.onGround === false

    if (usingItem && !previous.usingItem) {
      if (heldName.includes('potion') || heldName.includes('golden_apple')) {
        this.tracker.recordAction(key, 'heal', at)
      } else if (heldName === 'experience_bottle') {
        this.tracker.recordAction(key, 'mend', at)
      } else if (heldName === 'bow' || heldName === 'crossbow') {
        this.tracker.recordAction(key, 'bow', at)
      }
    }
    if (airborne && !previous.airborne && heldName === 'wind_charge') {
      this.tracker.recordAction(key, 'wind-charge', at)
    }
    if (shieldRaised && !previous.shieldRaised) {
      this.tracker.recordAction(key, 'shield', at)
    }
    this.observed.set(key, { usingItem, airborne, heldName, shieldRaised })
  }

  recordShield(entity) {
    const key = this.key(entity)
    if (key != null) this.tracker.recordAction(key, 'shield', now())
  }

  update({ target, health = 20, targetHealth = null, armorRatio = null, distance = Infinity, enemiesNearby = 1, shieldRaised = false } = {}) {
    if (!this.enabled || !target?.isValid && target?.isValid !== undefined || !target?.position) {
      this.decision = null
      this.opponent = null
      return null
    }
    const key = this.key(target)
    if (key == null) return null
    const at = now()
    if (key !== this.targetKey) {
      this.targetKey = key
      this.engine.reset()
      this.decision = null
      this.lastReason = ''
    }

    this.tracker.observe(key, {
      at,
      position: vector(target.position),
      observerPosition: vector(this.bot.entity?.position),
      velocity: vector(target.velocity),
      onGround: target.onGround,
      health: targetHealth,
      heldItem: String(target.heldItem?.name || '').toLowerCase()
    })
    this.observeActions(target, key, at, shieldRaised)
    const opponent = this.tracker.summary(key, at)
    this.opponent = opponent
    this.decision = this.engine.evaluate({
      at,
      style: this.playstyle.style,
      self: {
        health,
        armorRatio,
        distance,
        alliesNearby: this.nearbyAllies(),
        enemiesNearby,
        onGround: this.bot.entity?.onGround
      },
      opponent
    })

    if (this.decision.reason !== this.lastReason && at - this.lastLogAt >= 4000 && this.decision.confidence >= 0.35) {
      this.lastReason = this.decision.reason
      this.lastLogAt = at
      this.bot.emit('botInfo', `Adaptive ${this.playstyle.style.key}: ${this.decision.mode} (${this.decision.reason})`)
    }
    return this.decision
  }

  status() {
    return {
      enabled: this.enabled,
      styleKey: this.playstyle.style.key,
      decision: this.decision,
      opponent: this.opponent ? {
        pattern: this.opponent.pattern,
        comboPattern: this.opponent.comboPattern,
        confidence: this.opponent.confidence,
        closingSpeed: Math.round(this.opponent.closingSpeed * 100) / 100,
        attacksRecent: this.opponent.attacksRecent
      } : null
    }
  }
}

module.exports = AdaptiveRuntime
