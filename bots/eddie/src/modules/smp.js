// Lightweight SMP controller placeholder. Defensive shield handling is a
// no-op here; the shared combat tick still runs mace, mending, debuff arrows
// and multi-target normally.
class SmpController {
  constructor() {
    this.busy = false
  }

  shouldUseAxe() { return false }
  async tryDefensiveShield() { return false }
  async tryTrapAndRanged() { return false }
}

module.exports = { SmpController }
