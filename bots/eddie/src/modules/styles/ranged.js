// Lightweight ranged controller placeholder. The full bow/crossbow combat
// loop lives in the newest bot; these bots keep the debuff-arrow controller
// in combat.js and only need this object to keep the shared tick loop safe.
class RangedController {
  constructor() {
    this.busy = false
    this.step = 'none'
  }

  async maybeBackgroundReload() { return false }
  async tryCombat() { return false }
}

module.exports = RangedController
