// Lightweight UHC controller placeholder so shared combat tick branches can
// call it safely. Mace, mending, debuff arrows and multi-target are handled
// by the main combat controller.
class UhcController {
  constructor() {
    this.busy = false
  }

  priorityAllowed() { return false }
  async trySelfExtinguish() { return false }
  async tryCounterWater() { return false }
  async tryTrapCombo() { return false }
}

module.exports = UhcController
