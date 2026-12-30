const { Vec3, now, sleep, isReplaceable } = require('./util')

const HORIZONTAL_OFFSETS = [
  [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
  [2, 0], [-2, 0], [0, 2], [0, -2]
]

class CpvpController {
  constructor(bot, config, inventory, utility, humanize) {
    this.bot = bot
    this.config = config || {}
    this.inventory = inventory
    this.utility = utility
    this.humanize = humanize
    this.enabled = Boolean(this.config.enabled)
    this.strategy = ['crystal', 'anchor', 'auto'].includes(this.config.strategy)
      ? this.config.strategy
      : 'auto'
    this.busy = false
    this.lastActionAt = 0
    this.pendingCrystalAt = 0
    this.lastCrystalAttackAt = 0
    this.anchorAttempts = new Map()
    this.lastAnchorPosition = null
    this.pendingAnchorPosition = null
    this.pendingAnchorUntil = 0
  }

  setEnabled(enabled, strategy = this.strategy) {
    if (!['crystal', 'anchor', 'auto'].includes(strategy)) return false
    this.enabled = Boolean(enabled)
    this.strategy = strategy
    this.bot.emit('botInfo', `CPvP ${this.enabled ? `enabled (${this.strategy})` : 'disabled'}`)
    return true
  }

  item(name) {
    return this.inventory.findItemByNames([name])
  }

  validTarget(target) {
    return target?.type === 'player' && target.isValid !== false && target.position
  }

  safeToAct(position, target, radius) {
    const selfDistance = this.bot.entity.position.distanceTo(position)
    const targetDistance = target.position.distanceTo(position)
    return selfDistance >= radius && targetDistance <= (this.config.targetRadius || 4.25)
  }

  nearbyCrystals(target) {
    const radius = this.config.crystal?.targetRadius || 4.5
    return Object.values(this.bot.entities || {})
      .filter(entity => entity?.name === 'end_crystal' && entity.isValid !== false && entity.position)
      .filter(entity => entity.position.distanceTo(target.position) <= radius)
      .sort((a, b) => this.bot.entity.position.distanceTo(a.position) - this.bot.entity.position.distanceTo(b.position))
  }

  async tryCrystal(target) {
    const cfg = this.config.crystal || {}
    const crystals = this.nearbyCrystals(target)
    const safeRadius = cfg.minimumSelfDistance || 6.5
    const safeCrystal = crystals.find(crystal =>
      this.bot.entity.position.distanceTo(crystal.position) >= safeRadius
    )
    if (safeCrystal && now() - this.lastCrystalAttackAt >= (cfg.detonateCooldownMs || 850)) {
      this.lastCrystalAttackAt = now()
      this.lastActionAt = now()
      await this.inventory.equipBestWeapon()
      await this.humanize.waitClick()
      this.bot.attack(safeCrystal)
      return true
    }

    if (!this.item('end_crystal') || now() - this.lastActionAt < (cfg.cooldownMs || 700)) return false
    const targetBlock = target.position.floored()
    const bases = HORIZONTAL_OFFSETS.map(([x, z]) => targetBlock.offset(x, -1, z))
    const base = bases.find(pos => {
      const block = this.bot.blockAt(pos)
      const above = this.bot.blockAt(pos.offset(0, 1, 0))
      return ['obsidian', 'bedrock'].includes(block?.name) &&
        isReplaceable(above) && this.safeToAct(pos.offset(0.5, 1, 0.5), target, safeRadius)
    })
    if (!base) return false

    const item = this.item('end_crystal')
    if (!item || !this.inventory.reserveHandUse('cpvp-crystal')) return false
    this.busy = true
    try {
      if (!await this.inventory.equipHand(item, 'cpvp-crystal')) return false
      await this.humanize.lookAt(base.offset(0.5, 1, 0.5), true, { target, action: 'cpvp-crystal' })
      await this.bot.activateBlock(this.bot.blockAt(base), new Vec3(0, 1, 0))
      this.lastActionAt = now()
      this.pendingCrystalAt = now()
      return true
    } catch (error) {
      this.bot.emit('botWarning', `CPvP crystal placement failed: ${error.message}`)
      return false
    } finally {
      this.busy = false
      this.inventory.releaseHandUse('cpvp-crystal')
    }
  }

  isOverworld() {
    const dimension = String(this.bot.game?.dimension || '').toLowerCase()
    if (!dimension) return false
    return dimension === 'overworld' || dimension.endsWith(':overworld')
  }

  anchorPositions(target) {
    const center = target.position.floored()
    const offsets = []
    for (const y of [-1, 0, 1]) {
      for (const [x, z] of HORIZONTAL_OFFSETS) {
        const pos = center.offset(x, y, z)
        if (pos.distanceTo(center) <= 2.75) offsets.push(pos)
      }
    }
    if (this.lastAnchorPosition) {
      const key = this.lastAnchorPosition.toString()
      offsets.sort((a, b) => Number(b.toString() === key) - Number(a.toString() === key))
    }
    return offsets
  }

  async activateAnchor(target, pos, block, handItem, action) {
    if (!this.inventory.reserveHandUse('cpvp-anchor')) return false
    this.busy = true
    try {
      if (handItem && !await this.inventory.equipHand(handItem, 'cpvp-anchor')) return false
      await this.humanize.lookAt(pos.offset(0.5, 0.5, 0.5), true, { target, action })
      await this.bot.activateBlock(block, new Vec3(0, 1, 0))
      this.lastActionAt = now()
      this.anchorAttempts.set(pos.toString(), now())
      if (action === 'anchor-detonate') this.lastAnchorPosition = pos.clone()
      return true
    } catch (error) {
      this.bot.emit('botWarning', `CPvP anchor ${action} failed: ${error.message}`)
      return false
    } finally {
      this.busy = false
      this.inventory.releaseHandUse('cpvp-anchor')
    }
  }

  async tryAnchor(target) {
    if (!this.isOverworld()) return false
    const cfg = this.config.anchor || {}
    if (this.pendingAnchorPosition) {
      const placed = this.bot.blockAt(this.pendingAnchorPosition)?.name === 'respawn_anchor'
      if (placed || now() >= this.pendingAnchorUntil) {
        this.pendingAnchorPosition = null
        this.pendingAnchorUntil = 0
      } else {
        // Let ordinary movement and sword combat continue while the server
        // confirms placement; only suppress duplicate placement packets.
        return false
      }
    }
    if (now() - this.lastActionAt < (cfg.cooldownMs || 900)) return false
    const safeRadius = cfg.minimumSelfDistance || 6.5
    const candidates = this.anchorPositions(target)
      .filter(pos => this.safeToAct(pos.offset(0.5, 0.5, 0.5), target, safeRadius))

    for (const pos of candidates) {
      const block = this.bot.blockAt(pos)
      if (block?.name !== 'respawn_anchor') continue
      const props = block.getProperties?.() || block._properties || {}
      const charges = Number(props.charges || 0)
      if (charges >= (cfg.detonateAtCharges || 1)) {
        if (now() - (this.anchorAttempts.get(pos.toString()) || 0) < (cfg.armDelayMs || 200)) continue
        return this.activateAnchor(target, pos, block, this.inventory.bestWeapon(), 'anchor-detonate')
      }
      const glowstone = this.item('glowstone')
      if (!glowstone) continue
      return this.activateAnchor(target, pos, block, glowstone, 'anchor-charge')
    }

    const anchorItem = this.item('respawn_anchor')
    const glowstone = this.item('glowstone')
    if (!anchorItem || !glowstone) return false
    const placePos = candidates.find(pos =>
      isReplaceable(this.bot.blockAt(pos)) && this.utility.referenceFor(pos)
    )
    if (!placePos) return false
    const ref = this.utility.referenceFor(placePos)
    if (!ref || !this.inventory.reserveHandUse('cpvp-anchor')) return false

    this.busy = true
    try {
      if (!await this.inventory.equipHand(anchorItem, 'cpvp-anchor')) return false
      await this.humanize.lookAt(placePos.offset(0.5, 0.5, 0.5), true, { target, action: 'cpvp-anchor-place' })
      this.lastActionAt = now()
      this.pendingAnchorPosition = placePos.clone()
      this.pendingAnchorUntil = now() + (cfg.placementPendingMs || 850)
      await this.utility.requestBlockPlacement(ref.block, ref.face, {
        expectedName: 'respawn_anchor',
        label: 'CPvP anchor'
      })
      await sleep(cfg.placeSettleMs || 200)
      const placed = this.bot.blockAt(placePos)
      if (placed?.name !== 'respawn_anchor') return false
      this.pendingAnchorPosition = null
      this.pendingAnchorUntil = 0
      return await this.activateAnchor(target, placePos, placed, glowstone, 'anchor-charge')
    } catch (error) {
      this.pendingAnchorPosition = null
      this.pendingAnchorUntil = 0
      this.bot.emit('botWarning', `CPvP anchor placement failed: ${error.message}`)
      return false
    } finally {
      this.busy = false
      this.inventory.releaseHandUse('cpvp-anchor')
    }
  }

  async tryCombat(target, actionAllowed = true) {
    if (!this.enabled || !actionAllowed || this.busy || !this.validTarget(target) ||
      !this.bot.entity?.position || !this.bot.game ||
      this.bot.health < (this.config.minimumHealth || 16)) return false
    const strategy = this.strategy
    if (strategy !== 'anchor') {
      const usedCrystal = await this.tryCrystal(target)
      if (usedCrystal || strategy === 'crystal') return usedCrystal
    }
    if (strategy !== 'crystal') return this.tryAnchor(target)
    return false
  }
}

module.exports = CpvpController
