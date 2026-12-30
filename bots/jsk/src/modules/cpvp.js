// Lightweight CPvP controller placeholder. The full crystal/anchor combat
// loop is not present in this bot; returning false keeps the shared combat
// tick safe while mace, mending, debuff arrows and multi-target run normally.
class CpvpController {
  constructor() {
    this.enabled = false
    this.busy = false
    this.strategy = 'auto'
  }

  setEnabled() {}
  async tryCombat() { return false }
}

module.exports = CpvpController
