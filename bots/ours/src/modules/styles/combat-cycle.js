const { now } = require('../util')

class CombatCycle {
  constructor(config = {}) {
    this.config = config
    this.reset()
  }

  reset() {
    this.startedAt = 0
  }

  selectedMode(targetKey = null) {
    if (this.config.enabled === false) return 'crit_combo'
    const at = now()
    const key = targetKey ?? 'active'
    if (this.targetKey !== key) {
      this.targetKey = key
      this.startedAt = at
    }
    if (!this.startedAt) this.startedAt = at
    const elapsed = at - this.startedAt
    const strafeMs = this.config.strafeMs ?? 10000
    const openingCritMs = this.config.openingCritMs ?? 5000
    const spacingMs = this.config.spacingMs ?? 5000
    const critMs = this.config.critMs ?? 20000
    const cycleMs = strafeMs + openingCritMs + spacingMs + critMs
    const phase = elapsed % cycleMs
    if (phase < strafeMs) return 'strafe_combo'
    if (phase < strafeMs + openingCritMs) return 'crit_combo'
    if (phase < strafeMs + openingCritMs + spacingMs) return 'ws_combo'
    return 'crit_combo'
  }
}

module.exports = CombatCycle
