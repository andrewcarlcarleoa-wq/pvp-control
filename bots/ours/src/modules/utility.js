const { Vec3, entityDistance, isReplaceable, isSolid, now, sleep } = require('./util')

const NEIGHBORS = [
  new Vec3(0, -1, 0),
  new Vec3(0, 1, 0),
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1)
]

class UtilityController {
  constructor(bot, config, inventory) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.humanize = null
    this.lastWebAt = 0
    this.lastBlockAt = 0
    this.lastSelfTrapAt = 0
    this.lastWaterAt = 0
    this.lastLavaAt = 0
    this.lastPlugAt = 0
    this.placementBlockedUntil = 0
    this.busy = false
  }

  async aimAt(position, action = 'utility-placement') {
    if (this.humanize?.lookAt) return this.humanize.lookAt(position, true, { action })
    return this.bot.lookAt(position, true)
  }

  async requestBlockPlacement(referenceBlock, face, options = {}) {
    if (!referenceBlock || !face) return false
    await this.humanize?.waitAction?.('block-place')
    const destination = referenceBlock.position.plus(face)
    const previous = this.bot.blockAt(destination)

    if (typeof this.bot._genericPlace === 'function') {
      // Mineflayer's public placeBlock waits up to five seconds for a block
      // update. The generic placement primitive sends the same placement
      // packet and returns as soon as it has been sent.
      await this.bot._genericPlace(referenceBlock, face, { swingArm: 'right' })
    } else if (typeof this.bot.placeBlock === 'function') {
      // Compatibility fallback for Mineflayer versions without _genericPlace.
      // Keep its update wait out of the combat tick and consume any late error.
      const pending = this.bot.placeBlock(referenceBlock, face)
      pending.catch(error => this.bot.emit('botWarning', `Block placement failed: ${error.message}`))
      const placed = await Promise.race([
        pending.then(() => true, () => false),
        sleep(options.requestWaitMs || 160)
      ])
      if (placed === false) return false
    } else {
      return false
    }

    const confirmMs = options.confirmMs ?? 500
    setTimeout(() => {
      try {
        const current = this.bot.blockAt(destination)
        const changed = current && previous && current.type !== previous.type
        const matches = options.expectedName ? current?.name === options.expectedName : changed
        this.notePlacementResult(Boolean(matches))
        if (!matches) {
          this.bot.emit('botWarning', `${options.label || 'Block'} placement was sent but not confirmed`)
        }
      } catch (_) {}
    }, confirmMs)
    return true
  }

  notePlacementResult(confirmed) {
    if (confirmed) {
      this.placementFailures = 0
      this.placementBlockedUntil = 0
      return
    }
    // A spawn-protected arena rejects every placement. Two failures in a row
    // mean "stop probing for a while" so traps cannot starve melee pressure.
    this.placementFailures = (this.placementFailures || 0) + 1
    const backoff = this.placementFailures >= 2
      ? (this.config.placementSuppressionMs ?? 30000)
      : (this.config.placementBackoffMs ?? 4000)
    this.placementBlockedUntil = now() + backoff
  }

  referenceFor(placePos) {
    const refs = this.referencesFor(placePos)
    if (!this.bot.entity?.position) return refs[0] || null
    const eye = this.bot.entity.position.offset(0, 1.62, 0)
    const maxReach = Number(this.config.placementReach) || 4.5
    return refs
      .map(ref => ({
        ...ref,
        distance: eye.distanceTo(ref.block.position.offset(
          0.5 + ref.face.x * 0.5,
          0.5 + ref.face.y * 0.5,
          0.5 + ref.face.z * 0.5
        ))
      }))
      .filter(ref => ref.distance <= maxReach)
      .sort((a, b) => a.distance - b.distance)[0] || null
  }

  referencesFor(placePos) {
    const refs = []
    for (const offset of NEIGHBORS) {
      const refPos = placePos.plus(offset)
      const refBlock = this.bot.blockAt(refPos)
      if (!isSolid(refBlock)) continue
      refs.push({
        block: refBlock,
        face: placePos.minus(refPos)
      })
    }
    return refs
  }

  faceCursor(face) {
    return new Vec3(
      face.x > 0 ? 1 : face.x < 0 ? 0 : 0.5,
      face.y > 0 ? 1 : face.y < 0 ? 0 : 0.5,
      face.z > 0 ? 1 : face.z < 0 ? 0 : 0.5
    )
  }

  blockHasLiquid(block, type) {
    if (!block) return false
    if (block.name === type) return true
    if (type === 'water' && block._properties?.waterlogged === true) return true
    return false
  }

  async waitForLiquidAt(pos, type, timeoutMs = 650) {
    const started = now()
    while (now() - started < timeoutMs) {
      const block = this.bot.blockAt(pos)
      if (this.blockHasLiquid(block, type)) return true
      await new Promise(resolve => setTimeout(resolve, 75))
    }
    return false
  }

  canPlaceAt(pos, options = {}) {
    const block = this.bot.blockAt(pos)
    const allowCobweb = options.allowCobweb && block?.name === 'cobweb'
    const allowLiquid = options.allowLiquid && Boolean(
      block && (this.blockHasLiquid(block, 'water') || this.blockHasLiquid(block, 'lava'))
    )
    if (allowLiquid) return true
    if (!allowCobweb && !isReplaceable(block)) return false
    if (!this.referenceFor(pos)) return false
    const botFeet = this.bot.entity.position.floored()
    return options.allowBotSpace || pos.distanceTo(botFeet) > 0.8
  }

  async placeItemAt(itemNames, pos, options = {}) {
    if (this.busy) return false
    if (!options.ignorePlacementBackoff && now() < this.placementBlockedUntil) return false
    const item = this.inventory.findItemByNames(itemNames)
    if (!item || !this.canPlaceAt(pos, options)) return false

    const ref = this.referenceFor(pos)
    if (!ref) return false

    this.busy = true
    try {
      if (!await this.inventory.equipHand(item)) return false
      // Equipment updates can let the bot walk into its own planned web/block.
      // Revalidate immediately before sending the placement packet.
      const currentRef = this.referenceFor(pos)
      if (!currentRef || !this.canPlaceAt(pos, options)) return false
      return await this.requestBlockPlacement(currentRef.block, currentRef.face, {
        expectedName: item.name,
        label: item.name
      })
    } catch (error) {
      this.bot.emit('botWarning', `Could not place ${item.name}: ${error.message}`)
      return false
    } finally {
      this.busy = false
    }
  }

  blockAtBot(offsetY = 0) {
    return this.bot.blockAt(this.bot.entity.position.floored().offset(0, offsetY, 0))
  }

  isInCobweb() {
    const feet = this.blockAtBot(0)
    const head = this.blockAtBot(1)
    return feet?.name === 'cobweb' || head?.name === 'cobweb'
  }

  async tryClearCobweb() {
    if (this.busy || typeof this.bot.dig !== 'function') return false
    const feet = this.blockAtBot(0)
    const head = this.blockAtBot(1)
    const block = [feet, head].find(candidate => candidate?.name === 'cobweb')
    if (!block) return false

    this.busy = true
    try {
      const weapon = this.inventory.bestWeapon?.()
      if (weapon && this.bot.heldItem?.name !== weapon.name) {
        if (!await this.inventory.equipHand(weapon)) return false
      }
      await this.aimAt(block.position.offset(0.5, 0.5, 0.5))
      await this.bot.dig(block, true)
      return true
    } catch (error) {
      this.bot.emit('botWarning', `Could not break cobweb: ${error.message}`)
      return false
    } finally {
      this.busy = false
    }
  }

  cobwebAheadDirection(lookAhead = 1.5, preferredSide = 'left') {
    if (!this.bot.entity?.position) return null
    const position = this.bot.entity.position
    const yaw = Number(this.bot.entity.yaw) || 0
    const forwardX = -Math.sin(yaw)
    const forwardZ = -Math.cos(yaw)
    const webAt = point => {
      const feet = point.floored()
      return [0, 1].some(y => this.bot.blockAt(feet.offset(0, y, 0))?.name === 'cobweb')
    }

    let ahead = false
    for (let step = 0.55; step <= lookAhead; step += 0.35) {
      if (webAt(position.offset(forwardX * step, 0, forwardZ * step))) {
        ahead = true
        break
      }
    }
    if (!ahead) return null

    const left = { name: 'left', x: forwardZ, z: -forwardX }
    const right = { name: 'right', x: -forwardZ, z: forwardX }
    const sideIsClear = side => {
      const candidate = position.offset(side.x * 0.9, 0, side.z * 0.9).floored()
      const feet = this.bot.blockAt(candidate)
      const head = this.bot.blockAt(candidate.offset(0, 1, 0))
      return [feet, head].every(block => block && !this.isHazardBlock(block) && block.boundingBox !== 'block')
    }
    const clearLeft = sideIsClear(left)
    const clearRight = sideIsClear(right)
    if (clearLeft && clearRight) return preferredSide === 'right' ? 'right' : 'left'
    if (clearLeft) return 'left'
    if (clearRight) return 'right'
    return 'back'
  }

  solidBlockAhead(lookAhead = 1.15) {
    if (!this.bot.entity?.position) return false
    const position = this.bot.entity.position
    const yaw = Number(this.bot.entity.yaw) || 0
    const forwardX = -Math.sin(yaw)
    const forwardZ = -Math.cos(yaw)
    for (let step = 0.45; step <= lookAhead; step += 0.3) {
      const feet = position.offset(forwardX * step, 0, forwardZ * step).floored()
      for (const y of [0, 1]) {
        const block = this.bot.blockAt(feet.offset(0, y, 0))
        if (block?.boundingBox === 'block' && !this.isHazardBlock(block)) return true
      }
    }
    return false
  }

  isInLava() {
    // A swimming or sinking bot's feet are often inside the block below the
    // floored feet position, so check below as well as feet/head.
    return [-1, 0, 1].some(offsetY => this.blockAtBot(offsetY)?.name === 'lava')
  }

  isInFireBlock() {
    return [0, 1].some(offsetY => {
      const name = this.blockAtBot(offsetY)?.name
      return name === 'fire' || name === 'soul_fire'
    })
  }

  isStandingInWater() {
    return [-1, 0].some(offsetY => this.blockAtBot(offsetY)?.name === 'water')
  }

  unsafeForwardStep(distance = 1.3) {
    const entity = this.bot.entity
    if (!entity?.position) return false
    const yaw = Number(entity.yaw) || 0
    const forward = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw))
    const feet = entity.position.offset(forward.x * distance, 0, forward.z * distance).floored()
    const feetBlock = this.bot.blockAt(feet)
    const headBlock = this.bot.blockAt(feet.offset(0, 1, 0))
    if ([feetBlock, headBlock].some(block => this.isHazardBlock(block))) return true
    if (feetBlock?.boundingBox === 'block') return false // step up onto a block
    // Walking off an arena edge is the main lava death source in kit PvP.
    for (let drop = 1; drop <= 3; drop++) {
      const floor = this.bot.blockAt(feet.offset(0, -drop, 0))
      if (floor?.boundingBox === 'block') return false
    }
    return true
  }

  floorWithin(feet, depth = 3) {
    for (let drop = 1; drop <= depth; drop++) {
      const block = this.bot.blockAt(feet.offset(0, -drop, 0))
      if (!block) return null
      if (block.boundingBox === 'block' || this.blockHasLiquid(block, 'water')) return block
    }
    return null
  }

  landingBelow(feet, maxDrop = 64) {
    for (let drop = 1; drop <= maxDrop; drop++) {
      const pos = feet.offset(0, -drop, 0)
      const block = this.bot.blockAt(pos)
      if (!block) return null
      // Lava/fire/cobweb under the lip is never a valid dive.
      if (this.isHazardBlock(block)) return null
      if (block.name === 'water') {
        return { position: pos, drop: drop - 1, water: true, block }
      }
      if (block.boundingBox !== 'block') continue
      const landing = pos.offset(0, 1, 0)
      const feetBlock = this.bot.blockAt(landing)
      const headBlock = this.bot.blockAt(landing.offset(0, 1, 0))
      if (!feetBlock || !headBlock) return null
      if (feetBlock.boundingBox === 'block' || headBlock.boundingBox === 'block') return null
      if (this.isHazardBlock(feetBlock) || this.isHazardBlock(headBlock)) return null
      return { position: landing, drop: drop - 1, water: false, block }
    }
    return null
  }

  /**
   * Find the first safe drop off the current ledge, walking straight toward
   * the target. Returns the lip (last supported step), the edge column, and a
   * predicted landing. Null means "stay on this ledge".
   */
  planLedgeDescent(targetPosition, options = {}) {
    const entity = this.bot.entity
    if (!entity?.position || !targetPosition) return null
    const maxScan = Math.max(2, Number(options.maxScan) || 8)
    const maxDrop = Math.max(4, Number(options.maxDrop) || 64)
    const horizontal = {
      x: targetPosition.x - entity.position.x,
      z: targetPosition.z - entity.position.z
    }
    const length = Math.hypot(horizontal.x, horizontal.z)
    if (length < 0.75) return null
    horizontal.x /= length
    horizontal.z /= length

    let lip = entity.position.floored()
    let edge = null
    for (let step = 0.5; step <= maxScan; step += 0.5) {
      const feet = entity.position.offset(horizontal.x * step, 0, horizontal.z * step).floored()
      if (feet.equals(lip)) continue
      const feetBlock = this.bot.blockAt(feet)
      const headBlock = this.bot.blockAt(feet.offset(0, 1, 0))
      if (!feetBlock || !headBlock) return null
      if (this.isHazardBlock(feetBlock) || this.isHazardBlock(headBlock)) return null
      // Walls and step-ups are the pathfinder's job, not a straight dive.
      if (feetBlock.boundingBox === 'block' || headBlock.boundingBox === 'block') return null
      if (this.floorWithin(feet, 3)) {
        lip = feet
        continue
      }
      edge = feet
      break
    }
    if (!edge) return null

    const landing = this.landingBelow(edge, maxDrop)
    if (!landing || landing.drop < 2) return null
    if (landing.position.distanceTo(targetPosition) > entity.position.distanceTo(targetPosition) + 1) {
      // Refuse drops that move us away from the chase (wrong side of a wall).
      return null
    }

    // Water has to be placed on the lip: the first air column over the drop
    // has no supporting block of its own.
    const pour = lip
    if (!this.referenceFor(pour)) return null

    return {
      lip,
      pour,
      edge,
      landing: landing.position,
      drop: landing.drop,
      water: landing.water,
      direction: horizontal
    }
  }

  safeStandAt(feet) {
    const below = this.bot.blockAt(feet.offset(0, -1, 0))
    const feetBlock = this.bot.blockAt(feet)
    const head = this.bot.blockAt(feet.offset(0, 1, 0))
    if (!below || below.boundingBox !== 'block') return false
    if ([below, feetBlock, head].some(block => this.isHazardBlock(block))) return false
    return feetBlock?.boundingBox !== 'block' && head?.boundingBox !== 'block'
  }

  clearPearlTrajectory(position, direction, distance) {
    // A pearl arcs, so a full nine-block air tunnel is not required. Check the
    // launch obstruction and the landing approach instead of rejecting every
    // usable escape in a real arena.
    const samples = []
    for (let step = 0.4; step <= Math.min(1.4, distance); step += 0.35) samples.push(step)
    for (let step = Math.max(1.4, distance - 1.2); step <= distance; step += 0.35) samples.push(step)
    for (const step of samples) {
      const feet = position.offset(direction.x * step, 0, direction.z * step).floored()
      for (const y of [0, 1]) {
        const block = this.bot.blockAt(feet.offset(0, y, 0))
        if (!block || block.boundingBox === 'block' || this.isHazardBlock(block)) return false
      }
    }
    return true
  }

  pearlRouteOpenness(feet) {
    let score = 0
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) {
        if (x === 0 && z === 0) continue
        if (this.safeStandAt(feet.offset(x, 0, z))) score++
      }
    }
    return score
  }

  findPearlRoute(target = null, options = {}) {
    const entity = this.bot.entity
    if (!entity?.position) return null
    const position = entity.position
    const forward = target?.position
      ? { x: target.position.x - position.x, z: target.position.z - position.z }
      : { x: -Math.sin(entity.yaw || 0), z: -Math.cos(entity.yaw || 0) }
    const length = Math.hypot(forward.x, forward.z) || 1
    forward.x /= length
    forward.z /= length
    const away = { x: -forward.x, z: -forward.z }
    const left = { x: forward.z, z: -forward.x }
    const right = { x: -forward.z, z: forward.x }
    const diagonal = (a, b) => {
      const value = { x: a.x + b.x, z: a.z + b.z }
      const size = Math.hypot(value.x, value.z) || 1
      value.x /= size
      value.z /= size
      return value
    }
    const directions = (options.prefer === 'chase'
      ? [forward, left, right, diagonal(forward, left), diagonal(forward, right), away, diagonal(away, left), diagonal(away, right)]
      : [away, forward, left, right, diagonal(away, left), diagonal(away, right), diagonal(forward, left), diagonal(forward, right)])
      .filter(direction => {
        if (options.includeForward === false && direction === forward) return false
        if (options.awayOnly) return direction.x * forward.x + direction.z * forward.z <= 0.0001
        return true
      })
    const aimDistance = Number(options.aimDistance) || 9
    const distances = [aimDistance, Math.max(4, Math.round(aimDistance * 0.66)), 4]

    const candidates = []
    const maxLandingDrop = Math.max(0, Number(options.maxLandingDrop) || 3)
    for (const direction of directions) {
      for (const distance of distances) {
        const horizontalLanding = position.offset(direction.x * distance, 0, direction.z * distance)
        let landing = null
        for (let drop = 0; drop <= maxLandingDrop; drop++) {
          const candidate = horizontalLanding.offset(0, -drop, 0).floored()
          if (this.safeStandAt(candidate)) {
            landing = candidate
            break
          }
        }
        if (!landing) continue
        if (!this.clearPearlTrajectory(position, direction, distance)) continue
        const route = {
          direction,
          distance,
          landing,
          aimPoint: new Vec3(
            position.x + direction.x * distance,
            landing.y + (options.aimHeight || 3),
            position.z + direction.z * distance
          ),
          emergency: false
        }
        if (!options.preferOpen) return route
        candidates.push({ ...route, openness: this.pearlRouteOpenness(landing) })
      }
    }
    if (candidates.length) {
      candidates.sort((a, b) => b.openness - a.openness || b.distance - a.distance)
      return candidates[0]
    }

    if (options.allowUp === false) return null
    // Last resort: a straight-up pearl always beats remaining motionless in a
    // cobweb when every horizontal landing is blocked.
    return {
      direction: { x: 0, z: 0 },
      distance: 0,
      landing: null,
      aimPoint: position.offset(0, options.upAimHeight || 6, 0),
      emergency: true
    }
  }

  safeBackStep(distance = 1.3) {
    const entity = this.bot.entity
    if (!entity?.position) return false
    const yaw = Number(entity.yaw) || 0
    // Minecraft forward is (-sin(yaw), -cos(yaw)); backing up is the opposite.
    const back = new Vec3(Math.sin(yaw), 0, Math.cos(yaw))
    return this.safeStandAt(entity.position.offset(back.x * distance, 0, back.z * distance).floored())
  }

  nearestSafeStandPosition(radius = 3) {
    const base = this.bot.entity.position.floored()
    let best = null
    for (let x = -radius; x <= radius; x++) {
      for (let z = -radius; z <= radius; z++) {
        const feet = base.offset(x, 0, z)
        if (!this.safeStandAt(feet)) continue
        const distance = feet.distanceTo(base)
        if (!best || distance < best.distance) best = { position: feet, distance }
      }
    }
    return best?.position || null
  }

  isHazardBlock(block) {
    return block?.name === 'cobweb' || block?.name === 'lava' || block?.name === 'fire' || block?.name === 'soul_fire'
  }

  hazardNearBot(radius = 1) {
    const origin = this.bot.entity.position.floored()
    for (let x = -radius; x <= radius; x++) {
      for (let y = 0; y <= 1; y++) {
        for (let z = -radius; z <= radius; z++) {
          const block = this.bot.blockAt(origin.offset(x, y, z))
          if (this.isHazardBlock(block)) return block
        }
      }
    }
    return null
  }

  uniquePositions(positions) {
    const seen = new Set()
    return positions.filter(pos => {
      const key = `${pos.x},${pos.y},${pos.z}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  horizontalStep(vector) {
    if (Math.abs(vector.x) > Math.abs(vector.z)) {
      return new Vec3(Math.sign(vector.x || 1), 0, 0)
    }
    return new Vec3(0, 0, Math.sign(vector.z || 1))
  }

  targetMotionStep(target) {
    const velocity = target.velocity || new Vec3(0, 0, 0)
    if (Math.abs(velocity.x) + Math.abs(velocity.z) > 0.04) {
      return this.horizontalStep(velocity)
    }
    return this.horizontalStep(this.bot.entity.position.floored().minus(target.position.floored()))
  }

  isTargetWebbed(target) {
    if (!target?.position) return false
    const feet = this.bot.blockAt(target.position.floored())
    const head = this.bot.blockAt(target.position.floored().offset(0, 1, 0))
    return feet?.name === 'cobweb' || head?.name === 'cobweb'
  }

  cobwebPositions(target) {
    const cfg = this.config.cobweb || {}
    const targetFeet = target.position.floored()
    const botFeet = this.bot.entity.position.floored()
    const between = target.position.plus(this.bot.entity.position).scaled(0.5).floored()
    const towardBot = botFeet.minus(targetFeet)
    const step = new Vec3(Math.sign(towardBot.x), 0, Math.sign(towardBot.z))
    const motionStep = this.targetMotionStep(target)

    const positions = []
    if (cfg.headWeb !== false) {
      positions.push(targetFeet.offset(0, 1, 0))
      positions.push(targetFeet.plus(step).offset(0, 1, 0))
    }
    if (cfg.frontWeb !== false) {
      positions.push(targetFeet.plus(step))
      positions.push(targetFeet.plus(motionStep))
    }
    positions.push(targetFeet, between, between.offset(0, 1, 0))

    const minSelfDistance = cfg.minSelfDistance || 1.9
    const botFeetDistance = pos => pos.distanceTo(this.bot.entity.position.floored())
    return this.uniquePositions(positions).filter(pos => botFeetDistance(pos) >= minSelfDistance)
  }

  blockPositions(target) {
    const botPos = this.bot.entity.position
    const targetPos = target.position
    const between = botPos.plus(targetPos).scaled(0.5).floored()
    const botFeet = botPos.floored()
    const away = botFeet.minus(targetPos.floored())
    const side = Math.abs(away.x) > Math.abs(away.z)
      ? new Vec3(0, 0, Math.sign(away.x || 1))
      : new Vec3(Math.sign(away.z || 1), 0, 0)

    return [
      between,
      between.offset(0, 1, 0),
      botFeet.plus(side),
      botFeet.plus(side).offset(0, 1, 0)
    ]
  }

  async tryCobweb(target) {
    const cfg = this.config.cobweb || {}
    if (!cfg.enabled || this.busy || !target?.position || !this.bot.entity?.position) return false
    if (now() - this.lastWebAt < (cfg.cooldownMs || 1400)) return false
    if (entityDistance(this.bot, target) > (cfg.triggerDistance || 3.25)) return false

    for (const pos of this.cobwebPositions(target)) {
      if (await this.placeItemAt(cfg.names || ['cobweb'], pos)) {
        this.lastWebAt = now()
        return true
      }
    }
    return false
  }

  async trySelfTrap() {
    const cfg = this.config.selfTrap || {}
    const webCfg = this.config.cobweb || {}
    if (!cfg.enabled || this.busy) return false
    if (now() - this.lastSelfTrapAt < (cfg.cooldownMs || 4500)) return false

    const botFeet = this.bot.entity.position.floored()
    const positions = [
      botFeet,
      botFeet.offset(0, 1, 0),
      botFeet.offset(1, 0, 0),
      botFeet.offset(-1, 0, 0),
      botFeet.offset(0, 0, 1),
      botFeet.offset(0, 0, -1)
    ]

    for (const pos of positions) {
      if (await this.placeItemAt(webCfg.names || ['cobweb'], pos, { allowBotSpace: true })) {
        this.lastSelfTrapAt = now()
        this.bot.emit('botInfo', 'CST: self cobweb trap placed')
        return true
      }
    }
    return false
  }

  async tryWaterBucket(reason = 'manual') {
    const cfg = this.config.waterBucket || {}
    if (!cfg.enabled || this.busy) return false
    if (now() - this.lastWaterAt < (cfg.cooldownMs || 800)) return false

    const botFeet = this.bot.entity.position.floored()
    const target = this.bot.blockAt(botFeet)
    const positions = [
      botFeet,
      botFeet.offset(0, 1, 0),
      botFeet.offset(0, -1, 0),
      botFeet.offset(1, 0, 0),
      botFeet.offset(-1, 0, 0),
      botFeet.offset(0, 0, 1),
      botFeet.offset(0, 0, -1)
    ]

    if (target?.name === 'water') {
      return true
    }

    for (const pos of positions) {
      if (await this.placeLiquidAt(cfg.names || ['water_bucket'], pos, {
        allowBotSpace: true,
        allowCobweb: true
      })) {
        this.lastWaterAt = now()
        this.lastWaterPosition = pos
        this.bot.emit('botInfo', `WB: water bucket used (${reason})`)
        setTimeout(() => this.tryPickupLiquid('water').catch(() => {}), cfg.pickupDelayMs || 1200)
        return true
      }
    }
    return false
  }

  async placeLiquidAt(itemNames, pos, options = {}) {
    if (this.busy) return false
    // Trap lava respects a confirmed placement block, but emergency water
    // (self-extinguish) must always be attempted.
    if (options.respectPlacementBackoff && now() < this.placementBlockedUntil) return false
    const item = this.inventory.findItemByNames(itemNames)
    if (!item) return false

    const targetBlock = this.bot.blockAt(pos)
    const canTargetDirectly = targetBlock && (
      targetBlock.name === 'cobweb' ||
      targetBlock.name === 'water' ||
      targetBlock.name === 'lava' ||
      isReplaceable(targetBlock)
    )
    const refs = this.referencesFor(pos)
    if (!canTargetDirectly && refs.length === 0) return false

    const liquidType = itemNames.includes('lava_bucket') ? 'lava' : 'water'

    this.busy = true
    try {
      if (!await this.inventory.equipHand(item)) return false
      for (const ref of refs) {
        await this.aimAt(pos.offset(0.5, 0.5, 0.5))
        await this.bot.activateBlock(ref.block, ref.face, this.faceCursor(ref.face))
        if (await this.waitForLiquidAt(pos, liquidType)) return true
      }

      if (targetBlock) {
        await this.aimAt(pos.offset(0.5, 0.5, 0.5))
        await this.bot.activateBlock(targetBlock, new Vec3(0, 1, 0))
        if (await this.waitForLiquidAt(pos, liquidType)) return true
      }

      await this.aimAt(pos.offset(0.5, 0.5, 0.5))
      this.bot.activateItem()
      return this.waitForLiquidAt(pos, liquidType)
    } catch (placeError) {
      try {
        await this.aimAt(pos.offset(0.5, 0.5, 0.5))
        this.bot.activateItem()
        return this.waitForLiquidAt(pos, itemNames.includes('lava_bucket') ? 'lava' : 'water')
      } catch (activateError) {
        this.bot.emit('botWarning', `Could not use ${item.name}: ${placeError.message}; ${activateError.message}`)
        return false
      }
    } finally {
      this.busy = false
    }
  }

  liquidBlocksNear(type, radius = 5, originPosition = null) {
    const origin = originPosition ? originPosition.floored() : this.bot.entity.position.floored()
    const blocks = []
    for (let x = -radius; x <= radius; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -radius; z <= radius; z++) {
          const block = this.bot.blockAt(origin.offset(x, y, z))
          if (this.blockHasLiquid(block, type)) blocks.push(block)
        }
      }
    }
    return blocks.sort((a, b) => {
      const aLevel = Number(a._properties?.level ?? a.metadata ?? 0)
      const bLevel = Number(b._properties?.level ?? b.metadata ?? 0)
      if (aLevel !== bLevel) return aLevel - bLevel
      return a.position.distanceTo(origin) - b.position.distanceTo(origin)
    })
  }

  async waitForLiquidRemoval(position, type, timeoutMs = 350) {
    const deadline = now() + timeoutMs
    while (now() < deadline) {
      const block = this.bot.blockAt(position)
      if (!this.blockHasLiquid(block, type)) return true
      await sleep(40)
    }
    return false
  }

  async tryPickupLiquid(type = 'water', originPosition = null) {
    const bucketCfg = type === 'water' ? (this.config.waterBucket || {}) : (this.config.lava || {})
    if (this.busy) return false

    const bucket = this.inventory.findItemByNames(bucketCfg.emptyBucketNames || ['bucket'])
    if (!bucket) return false

    const radius = bucketCfg.pickupRadius || 5
    const liquids = this.liquidBlocksNear(type, radius, originPosition)
    if (liquids.length === 0) return false

    this.busy = true
    try {
      if (!await this.inventory.equipHand(bucket)) return false
      for (const liquid of liquids) {
        try {
          await this.aimAt(liquid.position.offset(0.5, 0.5, 0.5))
          await this.bot.activateBlock(liquid)
          // Buckets only pick up source blocks. Flowing blocks reject the
          // action, so confirm removal instead of reporting a false success.
          if (await this.waitForLiquidRemoval(liquid.position, type)) {
            this.bot.emit('botInfo', `Picked up ${type}`)
            return true
          }
        } catch (_) {
          // Try the next nearby source-like liquid block.
        }
      }
      return false
    } catch (error) {
      this.bot.emit('botWarning', `Could not pick up ${type}: ${error.message}`)
      return false
    } finally {
      this.busy = false
    }
  }

  async tryPlugLiquid(type = 'water', originPosition = null) {
    const cfg = type === 'water' ? (this.config.waterBucket || {}) : (this.config.lava || {})
    const blockNames = cfg.plugBlockNames || this.config.blocks?.names || ['cobblestone']
    if (this.busy) return false
    // Failed placements used to retry every combat tick and spam the server.
    if (now() - this.lastPlugAt < (cfg.plugCooldownMs ?? 700)) return false

    const radius = cfg.pickupRadius || 5
    const liquids = this.liquidBlocksNear(type, radius, originPosition)
    const botFeet = this.bot.entity.position
    // Flowing water disappears once its source is gone; plugging a flow block
    // is wasted effort, so only source blocks are candidates.
    const source = liquids.find(liquid => {
      if (liquid.name !== type) return false
      const level = Number(liquid._properties?.level ?? liquid.metadata ?? 0)
      if (level !== 0) return false
      // Never plug the pocket the bot is standing in.
      return liquid.position.offset(0.5, 0, 0.5).distanceTo(botFeet) >= 1.2
    })
    if (!source) return false

    this.lastPlugAt = now()
    if (!await this.placeItemAt(blockNames, source.position, { allowLiquid: true })) return false
    // placeItemAt resolves when the packet is sent, not when the server acts.
    // Confirm the source is actually gone before reporting or retrying.
    if (!await this.waitForLiquidRemoval(source.position, type, 450)) return false
    this.bot.emit('botInfo', `Plugged ${type} source with a block`)
    return true
  }

  lavaPositions(target) {
    const targetFeet = target.position.floored()
    const between = target.position.plus(this.bot.entity.position).scaled(0.5).floored()
    const motionStep = this.targetMotionStep(target)
    const awayFromBot = this.horizontalStep(targetFeet.minus(this.bot.entity.position.floored()))
    const positions = [
      targetFeet,
      targetFeet.plus(motionStep),
      targetFeet.plus(awayFromBot),
      between,
      targetFeet.offset(1, 0, 0),
      targetFeet.offset(-1, 0, 0),
      targetFeet.offset(0, 0, 1),
      targetFeet.offset(0, 0, -1)
    ]
    return this.uniquePositions(positions)
  }

  async tryLava(target) {
    const cfg = this.config.lava || {}
    if (!cfg.enabled || this.busy || !target?.position || !this.bot.entity?.position) return false
    if (now() - this.lastLavaAt < (cfg.cooldownMs || 3200)) return false
    if (entityDistance(this.bot, target) > (cfg.triggerDistance || 3.8)) return false

    const minSelfDistance = cfg.minSelfDistance || 2.2
    const targetWebbed = this.isTargetWebbed(target)
    if (cfg.preferWebbedTargets && !targetWebbed && this.bot.health <= 10) return false

    for (const pos of this.lavaPositions(target)) {
      if (pos.distanceTo(this.bot.entity.position.floored()) < minSelfDistance) continue
      if (this.bot.blockAt(pos)?.name === 'lava') continue
      if (await this.placeLiquidAt(cfg.names || ['lava_bucket'], pos, { respectPlacementBackoff: true })) {
        this.lastLavaAt = now()
        this.lastLavaPosition = pos
        this.bot.emit('botInfo', 'Lava placed as weapon')
        setTimeout(() => this.tryPickupLiquid('lava').catch(() => {}), cfg.pickupDelayMs || 1800)
        return true
      }
    }
    return false
  }

  async tryBlock(target, urgent = false) {
    const cfg = this.config.blocks || {}
    if (!cfg.enabled || this.busy || !target?.position || !this.bot.entity?.position) return false
    if (now() - this.lastBlockAt < (cfg.cooldownMs || 850)) return false
    if (!urgent && entityDistance(this.bot, target) > (cfg.triggerDistance || 4.7)) return false

    for (const pos of this.blockPositions(target)) {
      if (await this.placeItemAt(cfg.names || ['cobblestone'], pos)) {
        this.lastBlockAt = now()
        return true
      }
    }
    return false
  }
}

module.exports = UtilityController
