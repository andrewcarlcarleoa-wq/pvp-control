const { goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const { sleep } = require('./util')

const DEFAULT_WORKERS = ['MiaEldarth', 'Eddielpck', 'TheDashKiller2k', 'JSKMPotter3100']
const LOG_BLOCKS = new Set([
  'oak_log', 'spruce_log', 'birch_log', 'jungle_log', 'acacia_log', 'dark_oak_log',
  'mangrove_log', 'cherry_log', 'crimson_stem', 'warped_stem',
  'oak_wood', 'spruce_wood', 'birch_wood', 'jungle_wood', 'acacia_wood', 'dark_oak_wood',
  'mangrove_wood', 'cherry_wood', 'crimson_hyphae', 'warped_hyphae'
])
const PROTECTED_BLOCKS = new Set([
  'bedrock', 'spawner', 'trial_spawner', 'vault', 'end_portal', 'end_portal_frame',
  'nether_portal', 'end_gateway', 'beacon', 'command_block', 'chain_command_block',
  'repeating_command_block', 'structure_block', 'jigsaw', 'barrier', 'reinforced_deepslate',
  'ancient_debris', 'diamond_block', 'emerald_block', 'netherite_block', 'gold_block',
  'iron_block', 'copper_block', 'lapis_block', 'redstone_block', 'amethyst_block'
])
const TOOL_ORDER = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']

class WorkController {
  constructor(bot, config, inventory, combat) {
    this.bot = bot
    this.config = config
    this.inventory = inventory
    this.combat = combat
    this.active = false
    this.stopRequested = false
    this.interruptReason = ''
    this.runner = null
    this.savedCombat = null
  }

  isActive() {
    return this.active
  }

  status() {
    if (!this.active) return 'No work task is running'
    const task = this.task?.kind === 'clear'
      ? `clearing ${this.task.assigned.length} assigned blocks`
      : `gathering wood (${this.task?.quota || 0} logs assigned)`
    return `Work task active: ${task}`
  }

  handle(args, source = 'console') {
    if (!['console', 'private'].includes(source)) return 'Work commands are terminal-only'
    const action = String(args[0] || 'status').toLowerCase()
    if (action === 'status') return this.status()
    if (action === 'stop') {
      if (source === 'console') this.bot.emit('workBroadcast', { action: 'stop' })
      if (this.active) this.requestStop('stopped by terminal command')
      return this.active ? 'Stopping work and restoring combat' : 'Stop sent to the work group'
    }
    if (this.active) return 'A work task is already running; use work stop first'
    if (action === 'clear') {
      const validation = this.validateClear(args.slice(1))
      if (validation.error) return validation.error
      const result = this.startClear(args.slice(1))
      if (source === 'console' && result.startsWith('Clear task started')) {
        this.bot.emit('workBroadcast', { action: 'run', command: ['help', 'clear', 'area', ...args.slice(1)] })
        return `Private clear instructions sent to the work group (${validation.volume.toLocaleString()} blocks)`
      }
      return result
    }
    if (action === 'wood') {
      const total = Number(args[1])
      const maxWood = Math.max(1, Number(this.config.maxWoodLogs) || 512)
      if (args.length !== 2 || !/^\d+$/.test(String(args[1])) || !Number.isSafeInteger(total) || total < 1 || total > maxWood) {
        return `Wood count must be from 1 to ${maxWood}`
      }
      const result = this.startWood(args.slice(1))
      if (source === 'console' && result.startsWith('Wood task started')) {
        this.bot.emit('workBroadcast', { action: 'run', command: ['work', 'wood', String(total)] })
        return `Private wood instructions sent to the work group (${total} logs)`
      }
      return result
    }
    return 'Usage: work clear <x1> <y1> <z1> <x2> <y2> <z2> | work wood <log-count> | work status | work stop'
  }

  parseCoordinate(value) {
    if (!/^-?\d+$/.test(String(value))) return null
    const number = Number(value)
    return Number.isSafeInteger(number) ? number : null
  }

  startClear(args) {
    const validation = this.validateClear(args)
    if (validation.error) return validation.error
    const { bounds, volume } = validation
    const allPositions = []
    for (let x = bounds.minX; x <= bounds.maxX; x += 1) {
      for (let y = bounds.minY; y <= bounds.maxY; y += 1) {
        for (let z = bounds.minZ; z <= bounds.maxZ; z += 1) allPositions.push(new Vec3(x, y, z))
      }
    }
    const center = new Vec3((bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2, (bounds.minZ + bounds.maxZ) / 2)
    const maxTravel = Number(this.config.maxTravelDistance) || 128
    if (!this.bot.entity?.position || center.distanceTo(this.bot.entity.position) > maxTravel) {
      return `The clear area must be within ${maxTravel} blocks of this bot`
    }
    this.acceptClear(bounds, allPositions, center, volume)
    return `Clear task started for ${volume.toLocaleString()} blocks; ${this.task.workers.length} nearby bot(s) will split the area`
  }

  validateClear(args) {
    if (args.length !== 6) return { error: 'Usage: work clear <x1> <y1> <z1> <x2> <y2> <z2>' }
    const values = args.map(value => this.parseCoordinate(value))
    if (values.some(value => value === null)) return { error: 'Clear coordinates must be whole numbers' }

    const [ax, ay, az, bx, by, bz] = values
    const bounds = {
      minX: Math.min(ax, bx), maxX: Math.max(ax, bx),
      minY: Math.min(ay, by), maxY: Math.max(ay, by),
      minZ: Math.min(az, bz), maxZ: Math.max(az, bz)
    }
    const worldBorder = Number(this.config.worldBorder) || 29999984
    if ([bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ].some(value => Math.abs(value) > worldBorder)) {
      return { error: `Coordinates must stay inside the world border (±${worldBorder})` }
    }
    const height = Number(this.bot.game?.height) || 384
    const minY = Number.isFinite(this.bot.game?.minY) ? this.bot.game.minY : -64
    if (bounds.minY < minY || bounds.maxY >= minY + height) {
      return { error: `Y coordinates must be between ${minY} and ${minY + height - 1}` }
    }
    const volume = (bounds.maxX - bounds.minX + 1) * (bounds.maxY - bounds.minY + 1) * (bounds.maxZ - bounds.minZ + 1)
    const maxBlocks = Math.max(1, Number(this.config.maxClearBlocks) || 4096)
    if (!Number.isSafeInteger(volume) || volume > maxBlocks) {
      return { error: `That area contains ${volume.toLocaleString()} blocks; the configured limit is ${maxBlocks.toLocaleString()}` }
    }
    return { bounds, volume }
  }

  acceptClear(bounds, allPositions, center, volume) {
    const maxTravel = Number(this.config.maxTravelDistance) || 128
    if (!this.bot.entity?.position || center.distanceTo(this.bot.entity.position) > maxTravel) return false
    const workers = this.workersNear(center, maxTravel)
    const workerIndex = workers.findIndex(name => name.toLowerCase() === String(this.bot.username).toLowerCase())
    if (workerIndex < 0) return false
    const assigned = allPositions.filter((_, index) => index % workers.length === workerIndex)
    this.task = { kind: 'clear', bounds, assigned, workers, workerIndex, completed: 0, skipped: 0 }
    this.launch(this.task)
    return true
  }

  startWood(args) {
    if (args.length !== 1 || !/^\d+$/.test(String(args[0]))) return 'Usage: work wood <total-log-count>'
    const total = Number(args[0])
    const maxWood = Math.max(1, Number(this.config.maxWoodLogs) || 512)
    if (!Number.isSafeInteger(total) || total < 1 || total > maxWood) {
      return `Wood count must be from 1 to ${maxWood}`
    }
    if (!this.bot.entity?.position) return 'Cannot start wood gathering before the bot has spawned'

    const workers = this.workersNear(this.bot.entity.position, Number(this.config.woodSearchRadius) || 32)
    const workerIndex = workers.findIndex(name => name.toLowerCase() === String(this.bot.username).toLowerCase())
    if (workerIndex < 0) return 'This bot was not assigned to the wood gathering team'
    const quota = Math.floor(total / workers.length) + (workerIndex < total % workers.length ? 1 : 0)
    this.task = { kind: 'wood', total, quota, workers, workerIndex, completed: 0, skipped: 0 }
    this.launch(this.task)
    return `Wood task started for ${total} logs; ${workers.length} nearby bot(s) will share the target`
  }

  workersNear(center, maxDistance) {
    const configured = Array.isArray(this.config.workers) && this.config.workers.length
      ? this.config.workers
      : DEFAULT_WORKERS
    const self = String(this.bot.username || '').toLowerCase()
    const candidates = new Map([[self, String(this.bot.username || '')]])
    for (const name of configured) {
      const player = this.bot.players?.[name]
      if (!player?.entity?.position) continue
      if (center?.distanceTo && center.distanceTo(player.entity.position) > maxDistance) continue
      candidates.set(String(name).toLowerCase(), String(name))
    }
    return [...candidates.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
  }

  launch(task) {
    this.active = true
    this.stopRequested = false
    this.interruptReason = ''
    this.task = task
    this.runner = this.run(task)
      .catch(error => this.bot.emit('botWarning', `Work task failed: ${error.message}`))
      .finally(() => {
        this.restoreCombat()
        this.active = false
        this.runner = null
        if (this.interruptReason) {
          this.bot.emit('botInfo', `Work task ${this.interruptReason}; combat restored`)
        } else {
          this.bot.emit('botInfo', `Work task finished: ${task.completed} block(s) mined, ${task.skipped} skipped`)
        }
        if (this.pendingEvent) {
          const pending = this.pendingEvent
          this.pendingEvent = null
          this.acceptEvent(pending)
        }
      })
  }

  async pauseCombat() {
    this.savedCombat = {
      enabled: this.combat.enabled,
      behavior: this.combat.behavior,
      running: Boolean(this.combat.interval)
    }
    this.combat.setEnabled(false)
    this.combat.stop()
    const timeout = Number(this.config.combatDrainTimeoutMs) || 2500
    const started = Date.now()
    while (this.combat.tickBusy && Date.now() - started < timeout) await sleep(40)
    if (this.combat.tickBusy) throw new Error('Combat was still finishing an action; work was cancelled safely')
  }

  restoreCombat() {
    const previous = this.savedCombat
    this.savedCombat = null
    if (!previous) return
    this.combat.behavior = previous.behavior
    this.combat.enabled = previous.enabled
    if (previous.running) this.combat.start()
  }

  requestStop(reason) {
    if (!this.active) return false
    this.stopRequested = true
    this.interruptReason = reason
    try {
      this.bot.pathfinder?.setGoal(null)
      this.bot.stopDigging?.()
    } catch (_) {}
    return true
  }

  handleHurt(entity) {
    if (!this.active || !this.bot.entity || entity?.id !== this.bot.entity.id) return false
    return this.requestStop('interrupted after taking damage')
  }

  disconnect() {
    if (this.active) this.requestStop('interrupted by disconnect')
  }

  shouldStop() {
    return this.stopRequested || !this.bot.entity
  }

  async run(task) {
    await this.pauseCombat()
    this.bot.emit('botInfo', `Work started: ${task.kind}; combat is paused until this task stops`)
    if (task.kind === 'clear') await this.runClear(task)
    else await this.runWood(task)
  }

  blockIsProtected(block) {
    const name = String(block?.name || '').toLowerCase()
    if (!name || name === 'air' || name === 'cave_air' || name === 'void_air') return true
    if (PROTECTED_BLOCKS.has(name) || (this.config.protectedBlocks || []).includes(name)) return true
    if (/(?:^|_)(?:chest|barrel|shulker_box|furnace|smoker|blast_furnace|hopper|dispenser|dropper|spawner|ore)$/.test(name)) return true
    if (name.endsWith('_ore') || name.startsWith('deepslate_') && name.endsWith('_ore')) return true
    if (name === 'water' || name === 'lava' || block._properties?.waterlogged === true) return true
    return false
  }

  async runClear(task) {
    const remaining = task.assigned.slice()
    while (remaining.length && !this.shouldStop()) {
      remaining.sort((a, b) => a.distanceTo(this.bot.entity.position) - b.distanceTo(this.bot.entity.position))
      const position = remaining.shift()
      const result = await this.digPosition(position)
      if (result === 'dug') task.completed += 1
      else task.skipped += 1
      if ((task.completed + task.skipped) % 64 === 0) {
        this.bot.emit('botInfo', `Work progress: ${task.completed} blocks mined, ${remaining.length} assigned positions remain`)
      }
    }
  }

  async runWood(task) {
    const radius = Math.max(8, Number(this.config.woodSearchRadius) || 32)
    const attempts = new Set()
    let emptyScans = 0
    while (task.completed < task.quota && !this.shouldStop() && emptyScans < 4) {
      const positions = this.bot.findBlocks({
        matching: block => LOG_BLOCKS.has(String(block?.name || '').toLowerCase()),
        maxDistance: radius,
        count: 512
      })
      const assigned = positions.filter(position => {
        const key = `${position.x},${position.y},${position.z}`
        if (attempts.has(key)) return false
        const treeKey = Math.abs(Math.imul(position.x, 31) + Math.imul(position.z, 17)) % task.workers.length
        return treeKey === task.workerIndex
      })
      assigned.sort((a, b) => a.distanceTo(this.bot.entity.position) - b.distanceTo(this.bot.entity.position))
      if (!assigned.length) {
        emptyScans += 1
        if (emptyScans < 4) await sleep(1200)
        continue
      }

      emptyScans = 0
      const position = assigned[0]
      attempts.add(`${position.x},${position.y},${position.z}`)
      const result = await this.digPosition(position, true)
      if (result === 'dug') {
        task.completed += 1
        await sleep(250)
      } else {
        task.skipped += 1
      }
    }
    if (task.completed < task.quota && !this.shouldStop()) {
      this.bot.emit('botWarning', `Wood gathering stopped at ${task.completed}/${task.quota}; no assigned logs were found within ${radius} blocks`)
    }
  }

  async digPosition(position, collectDrop = false) {
    if (this.shouldStop()) return 'stopped'
    let block = this.bot.blockAt(position)
    if (!block || this.blockIsProtected(block) || !Number.isFinite(block.hardness) || block.hardness < 0) return 'skipped'

    const eye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight || 1.62, 0)
    if (eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > 4.5) {
      const timeout = Math.max(1000, Number(this.config.pathTimeoutMs) || 12000)
      let timer
      try {
        await Promise.race([
          this.bot.pathfinder.goto(new goals.GoalGetToBlock(position.x, position.y, position.z)),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              this.bot.pathfinder.setGoal(null)
              reject(new Error('path timeout'))
            }, timeout)
          })
        ])
      } catch (_) {
        return this.shouldStop() ? 'stopped' : 'skipped'
      } finally {
        clearTimeout(timer)
      }
    }

    if (this.shouldStop()) return 'stopped'
    block = this.bot.blockAt(position)
    if (!block || this.blockIsProtected(block) || !Number.isFinite(block.hardness) || block.hardness < 0) return 'skipped'
    const currentEye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight || 1.62, 0)
    if (currentEye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > 4.7) return 'skipped'

    const lockWaitStartedAt = Date.now()
    const lockWaitMs = Number(this.config.combatDrainTimeoutMs) || 2500
    while (this.inventory.handUseLockOwner && this.inventory.handUseLockOwner !== 'work' &&
      !this.shouldStop() && Date.now() - lockWaitStartedAt < lockWaitMs) await sleep(40)
    if (this.shouldStop()) return 'stopped'
    if (!this.inventory.reserveHandUse('work')) return 'skipped'
    try {
      if (!await this.equipTool(block)) return 'skipped'
      if (this.shouldStop()) return 'stopped'
      await this.bot.dig(block, true)
    } finally {
      this.inventory.releaseHandUse('work')
    }
    if (collectDrop) {
      const nearby = this.bot.entities && Object.values(this.bot.entities).some(entity =>
        entity?.name === 'item' && entity.position?.distanceTo(position) < 2.5
      )
      if (nearby) {
        await this.bot.pathfinder.goto(new goals.GoalNear(position.x, position.y, position.z, 1))
      }
    }
    return 'dug'
  }

  async equipTool(block) {
    const name = String(block?.name || '').toLowerCase()
    const type = LOG_BLOCKS.has(name) ? 'axe'
      : /(?:stone|ore|deepslate|netherrack|blackstone|obsidian|prismarine|bricks|cobble|andesite|diorite|granite|tuff|calcite|basalt)/.test(name) ? 'pickaxe'
        : /(?:dirt|sand|gravel|clay|snow|mud|soul_sand|soul_soil)/.test(name) ? 'shovel' : null
    if (!type) return
    const candidates = this.inventory.items().filter(item => String(item.name || '').includes(`_${type}`))
    candidates.sort((a, b) => this.toolRank(a.name) - this.toolRank(b.name))
    const tool = candidates[0]
    if (!tool) return true
    return this.inventory.equipHand(tool, 'work')
  }

  toolRank(name) {
    const value = String(name || '').toLowerCase()
    const index = TOOL_ORDER.findIndex(material => value.startsWith(`${material}_`))
    return index < 0 ? TOOL_ORDER.length : index
  }
}

module.exports = WorkController
