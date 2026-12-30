// Shared multi-target threat tracker for 1-10 attacking players.
// The combat controller remains the only movement/attack arbiter; this module
// only ranks threats and decides when the current focus is no longer sensible.
const { entityDistance, now } = require('./util')

class MultiTargetController {
  constructor(bot, config = {}) {
    this.bot = bot
    this.config = config
    this.threats = new Map()
    this.lastSwitchAt = 0
    this.pendingChoice = null
  }

  key(entity) {
    return entity?.id ?? entity?.username ?? entity?.name
  }

  remember(entity) {
    const key = this.key(entity)
    const current = this.threats.get(key) || { firstSeenAt: now(), lastAttackerAt: 0, lastHurtByUsAt: 0 }
    current.entity = entity
    current.lastSeenAt = now()
    this.threats.set(key, current)
    return current
  }

  recordAttack(entity) {
    if (!entity) return
    this.remember(entity).lastAttackerAt = now()
  }

  recordOutgoing(entity) {
    if (!entity || entity === this.bot.entity || entity.id === this.bot.entity?.id) return
    this.remember(entity).lastHurtByUsAt = now()
  }

  prune(candidates) {
    const allowed = new Set(candidates.map(entity => this.key(entity)))
    for (const [key, threat] of this.threats) {
      if (!allowed.has(key) && now() - threat.lastSeenAt > (this.config.forgetMs ?? 5000)) {
        this.threats.delete(key)
      }
    }
  }

  score(entity, baseScore) {
    const threat = this.threats.get(this.key(entity))
    const at = now()
    const distance = entityDistance(this.bot, entity)
    let score = baseScore
    if (threat) {
      if (at - threat.lastAttackerAt < (this.config.attackerMemoryMs ?? 2200)) {
        score -= this.config.attackerBonus ?? 450
      }
      if (at - threat.lastHurtByUsAt < (this.config.finisherMemoryMs ?? 4000)) {
        score -= this.config.finisherBonus ?? 180
      }
    }
    if (distance <= (this.config.urgentDistance ?? 2.2)) score -= this.config.urgentBonus ?? 60
    return score
  }

  selectTarget({ entities, current, targetAllowed, targetScore }) {
    const candidates = entities
      .filter(entity => targetAllowed(entity))
      .sort((a, b) => entityDistance(this.bot, a) - entityDistance(this.bot, b))
      .slice(0, this.config.maxTargets ?? 10)
    this.prune(candidates)
    if (!candidates.length) return null
    for (const entity of candidates) this.remember(entity)

    const currentAllowed = current && candidates.some(entity => entity.id === current.id)
    if (!currentAllowed) {
      this.lastSwitchAt = now()
      return candidates
        .map(entity => ({ entity, score: this.score(entity, targetScore(entity)) }))
        .sort((a, b) => a.score - b.score)[0].entity
    }

    // A short hold prevents target flicker without freezing onto one attacker.
    if (now() - this.lastSwitchAt < (this.config.holdMs ?? 4000)) return current

    const ranked = candidates
      .map(entity => ({ entity, score: this.score(entity, targetScore(entity)) }))
      .sort((a, b) => a.score - b.score)
    const currentScore = this.score(current, targetScore(current))
    const best = ranked[0]
    const currentRank = ranked.find(entry => entry.entity.id === current.id)
    const currentThreat = this.threats.get(this.key(current))
    const bestThreat = this.threats.get(this.key(best.entity))
    const margin = this.config.switchMargin ?? 600
    // Commit to a fight unless another threat is decisively better. The old
    // alternate clause allowed a worse target to win merely for attacking me,
    // which produced target thrashing in the live 4v1.
    if (best.entity.id !== current.id && best.score < currentScore - margin) {
      const at = now()
      if (!this.pendingChoice || this.pendingChoice.entity.id !== best.entity.id || this.pendingChoice.from.id !== current.id) {
        const minimum = this.config.switchReactionMinMs ?? 200
        const maximum = this.config.switchReactionMaxMs ?? 350
        this.pendingChoice = {
          entity: best.entity,
          from: current,
          readyAt: at + minimum + Math.random() * Math.max(0, maximum - minimum)
        }
      }
      // Keep fighting the current threat while a human-scale focus flick is
      // pending. Death/despawn never reaches this branch and clears immediately.
      if (at < this.pendingChoice.readyAt) return current
      const selected = this.pendingChoice.entity
      this.pendingChoice = null
      this.lastSwitchAt = at
      return selected
    }
    this.pendingChoice = null
    return currentRank ? current : best.entity
  }

  status() {
    return {
      threats: this.threats.size,
      attackers: [...this.threats.values()].filter(threat => now() - threat.lastAttackerAt < 2200).length,
      pendingSwitch: this.pendingChoice ? this.key(this.pendingChoice.entity) : null
    }
  }
}

module.exports = MultiTargetController
