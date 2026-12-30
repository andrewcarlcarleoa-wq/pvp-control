const fs = require('fs')
const path = require('path')
const os = require('os')
const readline = require('readline')
const { spawn: spawnChild } = require('node:child_process')
const mineflayer = require('mineflayer')
const { pathfinder, Movements } = require('mineflayer-pathfinder')

const InventoryManager = require('./modules/inventory')
const HealingController = require('./modules/healing')
const UtilityController = require('./modules/utility')
const CombatController = require('./modules/combat')
const CaptchaCapture = require('./modules/captcha')
const HumanizeController = require('./modules/humanize')
const { core } = require('./modules/shared-core')
const { humanizeConfigForStyle, resolvePlaystyle } = core('playstyles')
const DashboardController = require('./modules/dashboard')
const ViewerController = require('./modules/viewer')
const MinigameController = require('./modules/minigame')
const ServerJourney = require('./modules/server-journey').ServerJourney
const { FusionLobbyController } = require('./modules/fusion-lobby')
const { FusionKitController } = require('./modules/fusion-kit')
const BackupCoordinator = require('./modules/backup-coordinator')
const WorkController = require('./modules/work')
const OpenRouterAdvisor = require('./modules/openrouter-advisor')
const ShopController = require('./modules/shop')
const AutoEmeraldController = require('./modules/auto-emerald')
const { createReconnectPlan } = require('./modules/reconnect-policy')
const loadLocalEnv = require('./modules/local-env')
// TypeScript sources live in ts/ and are compiled by `npm run build:ts`.
const { applyPhysicsHitboxFix } = require('../dist/physics-hitbox')
const { ServerTracker } = require('../dist/server-tracker')

const projectRoot = path.resolve(__dirname, '..')
loadLocalEnv(path.join(projectRoot, '.env'))
loadLocalEnv(path.join(os.homedir(), '.config/pvp-bots/openrouter.env'))

function argValue(name, fallback = null) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}

function loadConfig() {
  const configPath = path.resolve(argValue('--config', path.join(process.cwd(), 'config', 'bot.json')))
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  config.__path = configPath
  return config
}

function log(kind, message) {
  const time = new Date().toISOString().slice(11, 19)
  console.log(`[${time}] [${kind}] ${message}`)
}

let config = loadConfig()
const connection = config.connection || {}

const bot = mineflayer.createBot({
  host: process.env.MC_HOST || connection.host || 'localhost',
  port: Number(process.env.MC_PORT || connection.port || 25565),
  username: process.env.MC_USERNAME || connection.username || 'PvPBot',
  auth: process.env.MC_AUTH || connection.auth || 'offline',
  version: process.env.MC_VERSION || connection.version || false,
  checkTimeoutInterval: Number(connection.checkTimeoutIntervalMs) || 90000
})

// Servers that ship a required resource pack hold the connection in the
// configuration phase until the client answers add_resource_pack. mineflayer
// has no handler, and a bot cannot apply a pack, so acknowledge the way a
// vanilla client does: decline an optional pack, accept a forced one.
bot._client.on('add_resource_pack', packet => {
  if (!packet?.uuid) return
  const forced = packet.forced === true
  bot._client.write('resource_pack_receive', { uuid: packet.uuid, result: forced ? 3 : 1 })
  if (forced) {
    setTimeout(() => {
      try { bot._client.write('resource_pack_receive', { uuid: packet.uuid, result: 0 }) } catch (_) {}
    }, 300)
  }
  log('info', `Resource pack ${forced ? 'accepted' : 'declined'} (${packet.uuid})`)
})

// 26.x moves form-based login/registration into the dialog system. AuthMe
// sends `show_dialog` with a custom action and expects the reply as a
// `custom_click_action` carrying a VarInt-length-prefixed anonymous NBT
// compound. minecraft-data models that NBT as option<anonymousNbt> (a bool
// prefix), which the live server rejects, so the reply is framed here.
const submittedDialogs = new Map()

function encodeVarint (value) {
  let n = Number(value) >>> 0
  const bytes = []
  do {
    let byte = n & 0x7f
    n >>>= 7
    if (n) byte |= 0x80
    bytes.push(byte)
  } while (n)
  return Buffer.from(bytes)
}

function encodeNbtString (name, value) {
  const key = Buffer.from(name, 'utf8')
  const text = Buffer.from(value, 'utf8')
  const out = Buffer.alloc(5 + key.length + text.length)
  out[0] = 0x08
  out.writeUInt16BE(key.length, 1)
  key.copy(out, 3)
  out.writeUInt16BE(text.length, 3 + key.length)
  text.copy(out, 5 + key.length)
  return out
}

function encodeDialogNbt (fields, password) {
  const parts = [Buffer.from([0x0a])]
  for (const field of fields) parts.push(encodeNbtString(field, password))
  parts.push(Buffer.from([0x00]))
  return Buffer.concat(parts)
}

function findDialogSubmit (node, found) {
  if (!node || typeof node !== 'object') return
  if (!found.action && node.type === 'string' && typeof node.value === 'string' && /^authme:.+\/submit$/i.test(node.value)) {
    found.action = node.value
  }
  for (const [key, value] of Object.entries(node)) {
    if (!value || typeof value !== 'object') continue
    if (key === 'key' && value.type === 'string' && typeof value.value === 'string') {
      found.fields.push(value.value)
    }
    findDialogSubmit(value, found)
  }
}

function customClickActionPacketId (state) {
  try {
    const mappings = bot.registry.protocol[state].toServer.types.packet[1][0].type[1].mappings
    for (const [id, name] of Object.entries(mappings)) {
      if (name === 'custom_click_action') return Number(id)
    }
  } catch (_) {}
  return state === 'play' ? 0x44 : 0x08
}

function sendCustomClickAction (id, nbt) {
  const client = bot._client
  const packetId = customClickActionPacketId(client.state)
  const idBytes = Buffer.from(id, 'utf8')
  const payload = Buffer.concat([
    encodeVarint(packetId),
    encodeVarint(idBytes.length),
    idBytes,
    encodeVarint(nbt.length),
    nbt
  ])

  // Feed the same stream the serializer writes to: the compressor when
  // compression is active, otherwise the framer. Both add their own framing,
  // so the payload stays a bare packet id + fields.
  const target = client.compressor || client.framer
  if (!target || target.destroyed) throw new Error('connection is not ready')
  target.write(payload)
}

bot._client.on('show_dialog', packet => {
  const found = { action: null, fields: [] }
  findDialogSubmit(packet?.dialog, found)
  if (!found.action) return

  const password = serverPassword()
  if (!password) {
    if (!warnedMissingServerPassword) {
      warnedMissingServerPassword = true
      log('warn', `Auth dialog ${found.action} requested, but no password is set. Set MC_SERVER_PASSWORD.`)
    }
    return
  }

  const key = found.action.toLowerCase()
  const now = Date.now()
  const previous = submittedDialogs.get(key) || { count: 0, at: 0 }
  if (previous.count >= 3 || now - previous.at < 5000) return
  submittedDialogs.set(key, { count: previous.count + 1, at: now })

  const fields = [...new Set(found.fields.filter(field => /^[a-z0-9_]{1,32}$/i.test(field)))]
  const useFields = fields.length ? fields : (key.includes('register') ? ['password', 'confirm'] : ['password'])
  try {
    sendCustomClickAction(found.action, encodeDialogNbt(useFields, password))
    log('info', `Answered auth dialog ${found.action} (${useFields.join(', ')})`)
  } catch (error) {
    log('warn', `Auth dialog reply failed: ${error.message}`)
  }
})

// Mineflayer 4.39.1 sends tick_end once at the end of each supported physics
// tick and preserves onGround across server teleports. Do not add another
// packet-writer shim here: extra tick_end packets make each movement/look
// update look like a separate client tick and can leave the bot rubber-banding.
bot.loadPlugin(pathfinder)

const inventory = new InventoryManager(bot, config.inventory || {})
const humanize = new HumanizeController(bot, humanizeConfigForStyle(
  config.humanize || {},
  resolvePlaystyle(config.combat?.playstyle || {})
))
inventory.humanize = humanize
const healing = new HealingController(bot, config.healing || {}, inventory, humanize)
inventory.onTotemPop = async () => {
  if (combat.mode === 'smp' && await combat.smp.handleTotemPop()) return
  if (!await healing.handleTotemPop()) await inventory.equipTotem(true)
}
const utility = new UtilityController(bot, config.utility || {}, inventory)
utility.humanize = humanize
healing.utility = utility
const combatConfig = config.combat || {}
combatConfig.commandOwners = commandOwners()
const combat = new CombatController(bot, combatConfig, inventory, healing, utility, humanize)
const backupCoordinator = new BackupCoordinator(bot, combat, config.backup || {})
const captcha = new CaptchaCapture(bot, config.captcha || {})
const dashboard = new DashboardController(bot, config.debug || {}, combat)
const viewer = new ViewerController(bot, config.viewer || {}, text => redactServerPassword(text))
const serverTracker = new ServerTracker(bot, config.webConsole || {}, combat)
const minigame = new MinigameController(bot, config.kitpvp || {}, inventory)
const fusionLobby = new FusionLobbyController(bot, config.fusionLobby || {}, inventory, {
  host: process.env.MC_HOST || connection.host,
  humanize,
  log: (message, level = 'info') => log(level === 'warn' ? 'warn' : 'info', `Fusion lobby: ${message}`)
})
const fusionKit = new FusionKitController(bot, config.fusionKit || {}, inventory, {
  host: process.env.MC_HOST || connection.host,
  humanize,
  getMode: () => combat.mode,
  log: (message, level = 'info') => log(level === 'warn' ? 'warn' : 'info', `Fusion kit: ${message}`)
})
minigame.suppressAutoSelect = fusionKit.enabledForHost()
let premiumReconnectTimer = null
let intentionalShutdown = false
const serverJourney = new ServerJourney(bot, inventory, config.serverJourney || {}, {
  serverAuth: config.serverAuth || {},
  resumeAfterPremium: process.env.MC_SERVER_JOURNEY_RESUME_AFTER_PREMIUM === '1',
  requestPremiumRejoin: () => {
    const delay = Number(config.serverJourney?.premiumReconnectDelayMs) || 1500
    premiumReconnectTimer = setTimeout(() => {
      if (!bot._client?.ended) {
        log('journey', 'rejoining after selecting No on the premium-account prompt')
        bot.quit('rejoin after premium-account selection')
      }
    }, delay)
  },
  sendAuth: action => sendServerAuth(action, serverPassword(), { suppressAutoJoin: true }),
  onComplete: () => minigame.start(),
  log: (state, reason) => log('journey', redactServerPassword(`${state}: ${reason}`))
})
const work = new WorkController(bot, config.work || {}, inventory, combat)
const shop = new ShopController(bot, config.shopRefill || {}, inventory, combat)
const autoEmerald = new AutoEmeraldController(bot, config.autoEmerald || {}, inventory, combat)
const openRouterAdvisor = new OpenRouterAdvisor(bot, combat, config.openRouterAdvisor || {})
let lastServerAuthAt = 0
let warnedMissingServerPassword = false

bot.on('botInfo', message => log('info', message))
bot.on('botWarning', message => log('warn', message))
bot.on('backupRequested', request => {
  if (backupCoordinator.publish(request?.target, request?.reason)) {
    bot.chat(`Backup called: targeting ${request.target}`)
  }
})
bot.on('backupEngaged', request => {
  log('info', `Backup received from ${request.sourceBot}; targeting ${request.target}`)
})
bot.on('workBroadcast', payload => {
  const workers = Array.isArray(config.work?.workers) ? config.work.workers : []
  const command = payload?.action === 'stop' ? 'work stop' : payload?.command?.join(' ')
  if (!command) return
  workers.filter(name => String(name).toLowerCase() !== String(bot.username).toLowerCase())
    .forEach((name, index) => setTimeout(() => {
      bot.chat(`/minecraft:msg ${name} ${command}`)
    }, index * 350))
})

serverJourney.start()
fusionLobby.start()
fusionKit.start()

bot.once('spawn', async () => {
  // mineflayer#3911: match the server's float player width on 1.21.11.
  if (bot.physics) bot.physics.playerHalfWidth = Math.fround(0.6) / 2
  if (serverJourney.enabled) combat.setEnabled(false)
  log('info', `Spawned as ${bot.username}`)
  // mineflayer#3911: float-accurate player width, otherwise 1.21.11 rejects
  // jumps against one-block steps and the bot looks glued to the block.
  const halfWidth = applyPhysicsHitboxFix(bot)
  if (halfWidth !== null) log('info', `Physics hitbox fix applied (halfWidth=${halfWidth})`)
  captcha.start()
  const movements = new Movements(bot)
  // PvP arenas must not be mined through, and long drops are lava deaths.
  movements.canDig = false
  movements.maxDropDown = 3
  bot.pathfinder.setMovements(movements)
  // mineflayer-pathfinder defaults to a 5000 ms A* budget. That blocks the
  // Node event loop: equips, heals and water buckets all timed out while the
  // dashboard kept logging. Keep each search short and re-issue it next tick.
  bot.pathfinder.thinkTimeout = Number(config.combat?.pathfinderThinkMs) || 120
  await inventory.equipBestArmor(true)
  await inventory.equipTotem()
  await inventory.equipBestWeapon()
  combat.start()
  openRouterAdvisor.start()
  dashboard.start()
  viewer.start()
  serverTracker.start().catch(error => log('warn', `Server tracker startup failed: ${error.message}`))
  shop.start()
  backupCoordinator.start()
  if (serverJourney.enabled) {
    serverJourney.setStartupReady()
  } else {
    minigame.start()
  }
  if (!serverJourney.enabled && !fusionLobby.enabledForHost() && config.kitpvp?.autoJoin !== false) {
    const maceSpawn = combat.mode === 'mace'
    setTimeout(() => minigame.joinKitPvp('spawn', maceSpawn
      ? { claimCommand: config.kitpvp?.maceClaimCommand || '/kit claim mace', selectorAfterJoin: false }
      : {}).catch(error => log('warn', `KitPvP join failed: ${error.message}`)), config.kitpvp?.joinDelayMs || 8000)
  }
  log('info', `Combat ${combat.enabled ? 'enabled' : 'disabled'} in ${combat.mode} mode`)
})

bot.on('health', () => {
  log('health', `hp=${bot.health.toFixed(1)} food=${bot.food}`)
  combat.handleHealthAlert().catch(error => log('warn', `Health alert failed: ${error.message}`))
})

bot.on('entityHurt', (entity, source) => {
  combat.recordHurt(entity, source)
  work.handleHurt(entity)
  autoEmerald.handleHurt(entity)
})
bot.on('end', () => {
  viewer.stop()
  openRouterAdvisor.stop()
  work.disconnect()
  autoEmerald.disconnect()
})

function runFusionJoinHandoff(reason = 'kit') {
  const afterJoin = config.fusionLobby?.afterJoin || {}
  log('info', `Fusion handoff (${reason})`)
  if (afterJoin.emitKitpvpReady !== false) bot.emit('kitpvpReady')
  const commands = Array.isArray(afterJoin.commands) ? afterJoin.commands.filter(Boolean) : []
  const delay = Number(afterJoin.commandDelayMs) || 800
  commands.forEach((command, index) => {
    setTimeout(() => {
      if (!bot.entity) return
      const value = String(command)
      bot.chat(value.startsWith('/') ? value : `/${value}`)
      log('info', `Fusion after-join command sent: ${value}`)
    }, delay + index * delay)
  })
}

bot.on('fusionLobbyReady', status => {
  log('info', `Fusion PvP Practice ready (spawn ${status?.spawnCount ?? '?'}, attempts ${status?.attempts ?? '?'})`)
  if (fusionKit.enabledForHost()) {
    if (fusionKit.begin('fusion lobby ready')) return
    log('warn', 'Fusion kit selection could not start; handing off without a kit')
  }
  runFusionJoinHandoff('lobby')
})

bot.on('fusionKitReady', status => {
  log('info', `Fusion kit ready: ${status?.targetKit || 'unknown'}`
    + `${status?.kit?.slot != null ? ` (slot ${status.kit.slot})` : ''}`)
  runFusionJoinHandoff('kit')
})

bot.on('fusionKitFailed', status => {
  log('warn', `Fusion kit selection failed after ${status?.attempts ?? '?'} attempts: ${status?.lastError || 'unknown error'}`)
  if (config.fusionKit?.handoffOnFailure !== false) runFusionJoinHandoff('kit-failed')
})

bot.on('kitpvpReady', () => {
  if (config.combat?.enabled !== false) combat.setEnabled(true)
  const randomTeleport = config.kitpvp?.randomTeleport || {}
  if (randomTeleport.autoAfterKit) {
    setTimeout(() => minigame.useRandomTeleport('after-kit').catch(error => log('warn', `Random Teleport failed: ${error.message}`)), randomTeleport.afterKitDelayMs || 1200)
    return
  }

  const behavior = config.kitpvp?.behaviorAfterKit || 'standby'
  // setBehavior() enables the combat loop. Respect an explicit combat.enabled
  // false so a disabled bot cannot be switched into guard by kit handoff.
  if (behavior !== 'none' && config.combat?.enabled !== false) {
    combat.setBehavior(behavior)
  }
})

bot.on('randomTeleportUsed', () => {
  const behavior = config.kitpvp?.randomTeleport?.behaviorAfterUse || 'standby'
  if (behavior !== 'none' && config.combat?.enabled !== false) combat.setBehavior(behavior)
})

bot.on('message', message => {
  const text = message.toString()
  log('chat', redactServerPassword(text))
  dispatchPrivateWorkMessage(text)
  if (serverJourney.enabled) serverJourney.handleMessage(message, text)
  else maybeServerAuth(text)
})

bot.on('chat', (username, message) => {
  dispatchMinecraftCommand(username, message)
})

// Mineflayer's legacy `chat` event depends on parsing a text-formatted sender
// prefix. Modern 1.19+ signed chat keeps the sender in the playerChat packet,
// so dispatch directly from that packet as well.
bot._client.on('playerChat', data => {
  const sender = data?.sender || data?.senderUuid
  const normalizedSender = String(sender || '').replace(/[^a-f0-9]/gi, '').toLowerCase()
  const player = sender ? (bot._playerFromUUID?.(sender) || Object.values(bot.players || {}).find(entry =>
    String(entry.uuid || '').replace(/[^a-f0-9]/gi, '').toLowerCase() === normalizedSender
  )) : null
  const username = player?.username || bot.uuidToUsername?.[sender]
  if (username && typeof data?.plainMessage === 'string') {
    dispatchMinecraftCommand(username, data.plainMessage)
  }
})

bot.on('death', () => {
  log('warn', 'Bot died; clearing movement controls and combat state')
  autoEmerald.handleDeath()
  combat.clearMovement()
  healing.resetCombatState()
  inventory.recoveringFromTotem = false
  // A kitpvp player re-claims after dying. Without this the bot respawned
  // empty, could never heal, and stayed in permanent retreat until it died again.
  const respawnKit = config.combat?.respawnKit
  if (respawnKit) {
    setTimeout(() => {
      if (bot.entity) bot.chat(`/kit claim ${respawnKit}`)
    }, config.combat?.respawnKitDelayMs ?? 1200)
  }
})

bot.on('kicked', reason => log('kicked', redactServerPassword(JSON.stringify(reason))))
bot.on('error', error => {
  log('error', redactServerPassword(error.message))
  if (/client timed out after \d+ milliseconds/i.test(error.message)) {
    log('reconnect', 'forcing the timed-out connection closed')
    bot._client.socket?.destroy()
  }
})
bot.once('spawn', () => {
  process.env.BOT_RECONNECT_ATTEMPT = '0'
})
bot.on('end', reason => {
  serverTracker.stop()
  fusionLobby.stop('connection closed')
  fusionKit.stop('connection closed')
  log('end', reason || 'connection closed')
  if (premiumReconnectTimer) {
    clearTimeout(premiumReconnectTimer)
    premiumReconnectTimer = null
  }
  backupCoordinator.stop()
  dashboard.stop()
  viewer.stop()
  minigame.stop()
  shop.stop()
  autoEmerald.disconnect()
  if (serverJourney.premiumRejoinRequested && process.env.MC_SERVER_JOURNEY_RESUME_AFTER_PREMIUM !== '1') {
    const child = spawnChild(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      env: { ...process.env, MC_SERVER_JOURNEY_RESUME_AFTER_PREMIUM: '1' },
      stdio: 'inherit'
    })
    child.once('error', error => {
      log('error', `could not restart after premium-account selection: ${error.message}`)
      process.exit(1)
    })
    child.once('spawn', () => {
      log('journey', 'restarted once after premium-account selection; continuing auth flow')
      process.exit(0)
    })
    return
  }
  const reconnect = createReconnectPlan(
    connection,
    process.env.BOT_RECONNECT_ATTEMPT,
    intentionalShutdown
  )
  if (reconnect) {
    log('reconnect', `connection ended; retry ${reconnect.attempt} in ${reconnect.delayMs}ms`)
    setTimeout(() => {
      const child = spawnChild(process.execPath, process.argv.slice(1), {
        cwd: process.cwd(),
        env: {
          ...process.env,
          BOT_RECONNECT_ATTEMPT: String(reconnect.attempt)
        },
        stdio: 'inherit'
      })
      child.once('error', error => {
        log('error', `could not restart after connection loss: ${error.message}`)
        process.exit(1)
      })
      child.once('spawn', () => {
        log('reconnect', 'replacement bot process started')
        process.exit(0)
      })
    }, reconnect.delayMs)
    return
  }
  process.exit(0)
})

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
})

function printStatus() {
  log('status', JSON.stringify(combat.status()))
}

function reloadRuntimeConfig() {
  const next = loadConfig()
  config = next

  inventory.config = config.inventory || {}
  humanize.config = humanizeConfigForStyle(
    config.humanize || {},
    resolvePlaystyle(config.combat?.playstyle || {})
  )
  healing.config = config.healing || {}
  utility.config = config.utility || {}
  combat.config = config.combat || {}
  combat.config.commandOwners = commandOwners()
  combat.cpvp.config = combat.config.cpvp || {}
  combat.cpvp.enabled = Boolean(combat.cpvp.config.enabled)
  combat.cpvp.strategy = ['crystal', 'anchor', 'auto'].includes(combat.cpvp.config.strategy)
    ? combat.cpvp.config.strategy
    : 'auto'
  captcha.config = config.captcha || {}
  dashboard.config = config.debug || {}
  minigame.config = config.kitpvp || {}
  serverJourney.config = config.serverJourney || {}
  serverJourney.serverAuth = config.serverAuth || {}
  fusionLobby.refreshConfig(config.fusionLobby || {})
  fusionKit.refreshConfig(config.fusionKit || {})
  minigame.suppressAutoSelect = fusionKit.enabledForHost()
  shop.config = config.shopRefill || {}
  autoEmerald.config = config.autoEmerald || {}

  if (typeof combat.config.enabled === 'boolean') combat.setEnabled(combat.config.enabled)
  if (combat.config.mode) combat.mode = combat.config.mode

  dashboard.stop()
  dashboard.start()
  log('info', 'Config reloaded; connection changes require restart')
}

function commandOwners() {
  const owners = config.commands?.owners || []
  const combatOwner = config.combat?.owner?.name
  return [combatOwner, ...owners].filter(Boolean).map(name => String(name).toLowerCase())
}

function isRootOwner(username) {
  const rootOwner = String(config.commands?.primaryOwner || config.combat?.owner?.name || '').toLowerCase()
  return Boolean(rootOwner && String(username || '').toLowerCase() === rootOwner)
}

function saveOwnerList() {
  const configPath = path.resolve(config.__persistPath || config.__path)
  const tempPath = `${configPath}.tmp`
  const savedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  savedConfig.commands ||= {}
  savedConfig.commands.owners = config.commands.owners
  savedConfig.commands.primaryOwner = config.commands.primaryOwner
  savedConfig.combat ||= {}
  savedConfig.combat.owner ||= {}
  savedConfig.combat.owner.name = config.combat.owner.name
  const mode = fs.statSync(configPath).mode
  fs.writeFileSync(tempPath, `${JSON.stringify(savedConfig, null, 2)}\n`, { encoding: 'utf8', mode })
  fs.renameSync(tempPath, configPath)
  const runtimePath = path.resolve(config.__path)
  if (runtimePath !== configPath) {
    try {
      const runtimeConfig = JSON.parse(fs.readFileSync(runtimePath, 'utf8'))
      runtimeConfig.commands ||= {}
      runtimeConfig.commands.owners = config.commands.owners
      runtimeConfig.commands.primaryOwner = config.commands.primaryOwner
      runtimeConfig.combat ||= {}
      runtimeConfig.combat.owner ||= {}
      runtimeConfig.combat.owner.name = config.combat.owner.name
      const runtimeTempPath = `${runtimePath}.tmp`
      const runtimeMode = fs.statSync(runtimePath).mode
      fs.writeFileSync(runtimeTempPath, `${JSON.stringify(runtimeConfig, null, 2)}\n`, { encoding: 'utf8', mode: runtimeMode })
      fs.renameSync(runtimeTempPath, runtimePath)
    } catch (error) {
      log('warn', `Owner change saved to the bot config, but runtime config sync failed: ${error.message}`)
    }
  }
}

function isAuthorizedMinecraftCommander(username) {
  if (!username || username === bot.username) return false
  if (config.commands?.allowAllMinecraftChat) return true
  return commandOwners().includes(String(username).toLowerCase())
}

let pendingHelpRequest = null

function handleBackupChat(username, message) {
  const normalized = String(message || '').trim()
  const helpMatch = normalized.match(/^help\s+([A-Za-z0-9_]{1,16})(?:\s+.*)?$/i)
  if (helpMatch) {
    if (String(helpMatch[1]).toLowerCase() !== String(bot.username || '').toLowerCase()) return true
    pendingHelpRequest = { username, expiresAt: Date.now() + 30000 }
    bot.chat(`Okay, I can help you. What is the username of the player attacking you? Reply: attacker <username>`)
    return true
  }

  const attackerMatch = normalized.match(/^(?:attacker|target)(?:\s+is)?\s+([A-Za-z0-9_]{1,16})$/i) ||
    normalized.match(/^(?:the\s+)?(?:player|person)(?:\s+who(?:'s|\s+is))?\s+(?:attacking|killing)(?:\s+me)?\s+(?:is\s+)?([A-Za-z0-9_]{1,16})$/i)
  const isBackupReply = Boolean(attackerMatch) || /^[A-Za-z0-9_]{1,16}$/.test(normalized)
  if (!isBackupReply) return false
  if (!pendingHelpRequest || pendingHelpRequest.expiresAt < Date.now() ||
    String(pendingHelpRequest.username).toLowerCase() !== String(username).toLowerCase()) return Boolean(attackerMatch)

  const attacker = attackerMatch?.[1] || normalized
  if (String(attacker).toLowerCase() === String(bot.username).toLowerCase() || combat.isFriendlyName(attacker)) {
    bot.chat(`${attacker} is on my friendly list; I won't target them. Reply with attacker <username>.`)
    return true
  }

  if (!combat.setGroupKillTarget(attacker)) {
    bot.chat(`I can't target ${attacker}. Check the name and try attacker <username> again.`)
    return true
  }

  pendingHelpRequest = null
  backupCoordinator.publish(attacker, 'help-request')
  bot.chat(`Okay, targeting ${attacker} and calling the other bots for backup.`)
  return true
}

const recentMinecraftCommands = new Map()

function dispatchMinecraftCommand(username, message) {
  if (!isAuthorizedMinecraftCommander(username)) return
  const normalized = String(message || '').trim()
  if (!normalized) return
  const key = `${String(username).toLowerCase()}:${normalized.toLowerCase()}`
  const timestamp = Date.now()
  if (timestamp - (recentMinecraftCommands.get(key) || 0) < 750) return
  recentMinecraftCommands.set(key, timestamp)
  for (const [oldKey, oldTimestamp] of recentMinecraftCommands) {
    if (timestamp - oldTimestamp > 5000) recentMinecraftCommands.delete(oldKey)
  }
  if (handleBackupChat(username, normalized)) return
  handleCommand(normalized, { source: 'minecraft', username })
    .catch(error => log('error', `Chat command from ${username} failed: ${error.message}`))
}

function dispatchPrivateWorkMessage(text) {
  const workers = Array.isArray(config.work?.workers) ? config.work.workers : []
  const self = String(bot.username || config.connection?.username || '').toLowerCase()
  const sourceText = String(text || '').replace(/§[0-9a-fk-or]/gi, '')
  for (const name of workers) {
    if (String(name).toLowerCase() === self) continue
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(?:^|\\b)(?:From\\s+)?${escaped}\\s*(?:(?:whispers?(?:\\s+to\\s+you)?|->\\s*(?:you|${self})|:)\\s*:?)\\s*(.*)$`, 'i')
    const matched = sourceText.match(pattern)
    if (!matched) continue
    const content = matched[1].trim()
    const parts = content.split(/\s+/).filter(Boolean)
    if (parts[0]?.toLowerCase() === 'work') parts.shift()
    else if (parts[0]?.toLowerCase() === 'help' && parts[1]?.toLowerCase() === 'clear') {
      parts.splice(0, 2)
      if (parts[0]?.toLowerCase() === 'area') parts.shift()
      parts.unshift('clear')
    } else continue
    const result = work.handle(parts, 'private')
    log('info', `Private work request from ${name}: ${result}`)
    return
  }
}

function replyControl(context, message) {
  log('info', message)
  if (context?.source === 'minecraft' && config.commands?.ackInChat !== false) {
    bot.chat(message.slice(0, 240))
  }
}

function isRandomTeleportRequest(text) {
  const lower = String(text || '').toLowerCase().replace(/[_-]/g, ' ')
  return lower.includes('random') && lower.includes('teleport')
}

function lockRequestedTarget(targetRequest, mode) {
  const normalized = String(targetRequest || '').trim().toLowerCase()
  if (normalized === 'nearest' || normalized === 'nearest player') {
    return combat.lockNearestTarget(mode)
  }
  if (normalized === 'random' || normalized === 'random player') {
    return combat.lockRandomTarget(mode)
  }
  return combat.setForcedTarget(targetRequest, mode)
}

function serverPassword() {
  return process.env.MC_SERVER_PASSWORD || config.serverAuth?.password || ''
}

function redactServerPassword(text) {
  const password = serverPassword()
  if (!password) return String(text)
  const escapedPassword = password.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return String(text).replace(new RegExp(escapedPassword, 'gi'), '[redacted]')
}

function formatAuthCommand(template, password) {
  return String(template || '').replaceAll('{password}', password)
}

function authActionFromMessage(text) {
  const cfg = config.serverAuth || {}
  const lower = String(text || '').toLowerCase()
  const registerPatterns = cfg.registerPatterns || ['/register', 'register password', 'please register', 'use /register']
  const loginPatterns = cfg.loginPatterns || ['/login', 'login password', 'please login', 'use /login']

  if (loginPatterns.some(pattern => lower.includes(String(pattern).toLowerCase()))) return 'login'
  if (registerPatterns.some(pattern => lower.includes(String(pattern).toLowerCase()))) return 'register'
  return null
}

function sendServerAuth(action, password = serverPassword(), options = {}) {
  const cfg = config.serverAuth || {}
  if (cfg.enabled === false) return false

  const pass = String(password || '')
  if (!pass) {
    if (!warnedMissingServerPassword) {
      warnedMissingServerPassword = true
      log('warn', 'Server requested auth, but no password is set. Use: auth register <password> or set MC_SERVER_PASSWORD.')
    }
    return false
  }

  const template = action === 'register'
    ? (cfg.registerCommand || '/register {password} {password}')
    : (cfg.loginCommand || '/login {password}')

  bot.chat(formatAuthCommand(template, pass))
  log('info', `Sent server ${action} command`)
  if (!options.suppressAutoJoin && !fusionLobby.enabledForHost() && config.kitpvp?.autoJoinAfterAuth !== false) {
    setTimeout(() => minigame.joinKitPvp(`after-${action}`).catch(error => log('warn', `KitPvP join failed: ${error.message}`)), config.kitpvp?.afterAuthJoinDelayMs || 3500)
  }
  return true
}

function maybeServerAuth(text) {
  const cfg = config.serverAuth || {}
  if (cfg.enabled === false) return

  const action = authActionFromMessage(text)
  if (!action) return

  const cooldown = cfg.cooldownMs || 4000
  const at = Date.now()
  if (at - lastServerAuthAt < cooldown) return

  lastServerAuthAt = at
  sendServerAuth(action)
}

async function handleCommand(line, context = { source: 'console' }) {
  const parts = line.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return

  const command = parts[0].toLowerCase()
  const subcommand = parts[1]?.toLowerCase()
  const isAutoEmeraldCommand = (command === 'auto' && subcommand === 'emerald') || command === 'autoemerald'
  const autoEmeraldAction = command === 'auto' ? parts[2]?.toLowerCase() : parts[1]?.toLowerCase()
  const autoEmeraldControl = isAutoEmeraldCommand && ['stop', 'status'].includes(autoEmeraldAction)

  if (work.isActive() && !['work', 'status', 'quit', 'exit'].includes(command) && !autoEmeraldControl) {
    replyControl(context, 'A work task is active; use work stop before issuing other bot commands')
    return
  }

  if (isAutoEmeraldCommand && ['minecraft', 'console'].includes(context.source)) {
    const args = command === 'auto'
      ? ['emerald', ...parts.slice(2)]
      : ['emerald', ...parts.slice(1)]
    const message = await autoEmerald.handle(args, context)
    replyControl(context, message)
  } else if (command === 'work' && ['minecraft', 'console'].includes(context.source)) {
    if (context.source === 'minecraft') return
    const message = work.handle(parts.slice(1), context.source)
    replyControl(context, message)
  } else if (command === 'test' && ['minecraft', 'console'].includes(context.source)) {
    if (subcommand === 'on') {
      const sparringPairs = {
        miaeldarth: 'TheDashKiller2k',
        thedashkiller2k: 'MiaEldarth',
        eddielpck: 'JSKMPotter3100',
        jskmpotter3100: 'Eddielpck'
      }
      const targetName = sparringPairs[String(bot.username || config.connection?.username || '').toLowerCase()]
      const accepted = targetName && combat.startTestMode(targetName)
      replyControl(context, accepted
        ? `Test mode on: sparring with ${targetName}`
        : 'Test mode could not start; this bot has no configured sparring partner')
    } else if (subcommand === 'off') {
      const stopped = combat.stopTestMode()
      replyControl(context, stopped ? 'Test mode off' : 'Test mode was not active')
    } else {
      replyControl(context, 'Usage: test on | test off')
    }
  } else if (((command === 'ownership' && subcommand === 'transfer') || (command === 'owner' && (subcommand === 'transfer' || subcommand === 'remove'))) && ['minecraft', 'console'].includes(context.source)) {
    if (context.source === 'minecraft' && !isRootOwner(context.username)) {
      replyControl(context, 'Only the configured primary owner can change bot ownership')
      return
    }
    const username = String(parts[2] || '').trim()
    if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) {
      replyControl(context, 'Usage: ownership transfer <username> or owner remove <username>')
      return
    }
    config.commands ||= {}
    const owners = Array.isArray(config.commands.owners) ? config.commands.owners : []
    const rootOwner = String(config.commands.primaryOwner || config.combat?.owner?.name || '').toLowerCase()
    const wanted = username.toLowerCase()
    if (subcommand === 'transfer') {
      const previousPrimaryOwner = config.commands.primaryOwner
      const previousFollowOwner = config.combat?.owner?.name
      config.commands.primaryOwner ||= config.combat?.owner?.name || username
      config.commands.owners = owners.some(owner => String(owner).toLowerCase() === wanted)
        ? owners
        : [...owners, username]
      config.combat.owner ||= {}
      config.combat.owner.name = username
      combat.config.commandOwners = commandOwners()
      try {
        saveOwnerList()
        combat.clearFollowTarget()
        replyControl(context, `Bot follow owner transferred to ${username}; ${rootOwner || context.username} remains the primary owner`)
      } catch (error) {
        config.commands.owners = owners
        if (previousPrimaryOwner === undefined) delete config.commands.primaryOwner
        else config.commands.primaryOwner = previousPrimaryOwner
        config.combat.owner.name = previousFollowOwner
        combat.config.commandOwners = commandOwners()
        replyControl(context, `Could not save owner list: ${error.message}`)
      }
    } else {
      if (rootOwner === wanted) {
        replyControl(context, 'The configured primary owner cannot be removed with this command')
        return
      }
      const updatedOwners = owners.filter(owner => String(owner).toLowerCase() !== wanted)
      if (updatedOwners.length === owners.length) {
        replyControl(context, `${username} was not a delegated owner`)
        return
      }
      const previousFollowOwner = config.combat?.owner?.name
      const currentFollowTarget = String(combat.followTargetName || '').toLowerCase()
      const followTargetRemoved = currentFollowTarget === wanted
      const configuredFollowOwnerRemoved = String(previousFollowOwner || '').toLowerCase() === wanted
      config.commands.owners = updatedOwners
      if (configuredFollowOwnerRemoved) {
        config.combat.owner.name = config.commands.primaryOwner || rootOwner
      }
      combat.config.commandOwners = commandOwners()
      try {
        saveOwnerList()
        if (followTargetRemoved || configuredFollowOwnerRemoved) combat.clearFollowTarget()
        replyControl(context, `Removed bot ownership for ${username}`)
      } catch (error) {
        config.commands.owners = owners
        config.combat.owner.name = previousFollowOwner
        combat.config.commandOwners = commandOwners()
        replyControl(context, `Could not save owner list: ${error.message}`)
      }
    }
  } else if ((command === 'group1' || command === 'group2') && ['minecraft', 'console'].includes(context.source)) {
    const memberGroup = String(config.commands?.group || '').toLowerCase()
    if (context.source !== 'console' && memberGroup !== command) return

    if ((subcommand === 'kill' || subcommand === 'attack') && parts[2]) {
      const targets = parts.slice(2).join(' ').split(/[.,\s]+/).map(name => name.trim()).filter(Boolean)
      const accepted = combat.setGroupKillTargets(targets)
      const message = accepted ? `${command} attacking ${targets.join(', ')} in order` : `${command} cannot target ${targets.join(', ')}`
      if (config.commands?.groupLeader) replyControl(context, message)
      else log(accepted ? 'info' : 'warn', message)
    } else if (subcommand === 'regroup') {
      combat.regroupWithOwner()
      if (config.commands?.groupLeader) replyControl(context, `${command} regrouping with owner`)
    }
  } else if (command === 'bot' && subcommand === 'attack' && parts[2] && ['minecraft', 'console'].includes(context.source)) {
    const targets = parts.slice(2).join(' ').split(/[.,\s]+/).map(name => name.trim()).filter(Boolean)
    const accepted = combat.setGroupKillTargets(targets)
    const message = accepted ? `Bot attacking ${targets.join(', ')} in order` : `Bot cannot target ${targets.join(', ')}`
    if (config.commands?.groupLeader) replyControl(context, message)
    else log(accepted ? 'info' : 'warn', message)
  } else if (command === 'backup' && context.source === 'console') {
    const target = String(parts[1] || '').trim()
    if (!/^[A-Za-z0-9_]{1,16}$/.test(target) || combat.isFriendlyName(target)) {
      replyControl(context, 'Usage: backup <attacker-username> (target must not be a bot, owner, or teammate)')
    } else if (!combat.setGroupKillTarget(target)) {
      replyControl(context, `Cannot target ${target}`)
    } else if (!backupCoordinator.publish(target, 'terminal')) {
      replyControl(context, `Targeting ${target}, but the backup request could not be sent`)
    } else {
      replyControl(context, `Targeting ${target}; backup request sent`)
    }
  } else if (command === 'ai') {
    const action = String(subcommand || 'status').toLowerCase()
    if (action === 'on') {
      const result = openRouterAdvisor.enable()
      replyControl(context, result.message)
    } else if (action === 'off') {
      replyControl(context, openRouterAdvisor.disable().message)
    } else if (action === 'status') {
      replyControl(context, openRouterAdvisor.status())
    } else if (action === 'think' || action === 'advise') {
      const applied = await openRouterAdvisor.requestOnce()
      replyControl(context, applied ? 'AI recommendation applied' : 'No AI mode change (no active target, low confidence, or API unavailable)')
    } else {
      replyControl(context, 'Usage: ai on|off|status|think')
    }
  } else if (command === 'cpvp') {
    const setting = String(subcommand || 'status').toLowerCase()
    if (setting === 'on' || setting === 'auto' || setting === 'crystal' || setting === 'anchor') {
      const strategy = setting === 'on' ? 'auto' : setting
      combat.cpvp.setEnabled(true, strategy)
      combat.setMode('cpvp')
      replyControl(context, `CPvP enabled (${strategy})`)
    } else if (setting === 'off') {
      combat.cpvp.setEnabled(false)
      if (combat.mode === 'cpvp') combat.setMode('mixed')
      replyControl(context, 'CPvP disabled')
    } else if (setting === 'status') {
      replyControl(context, `CPvP ${combat.cpvp.enabled ? 'enabled' : 'disabled'} (${combat.cpvp.strategy})`)
    } else {
      replyControl(context, 'Usage: cpvp on|off|crystal|anchor|auto|status')
    }
  } else if (command === 'windcharge') {
    const setting = String(subcommand || 'status').toLowerCase()
    const cfg = combat.config.airborneWindCharge ||= {}
    if (setting === 'on' || setting === 'off') {
      cfg.enabled = setting === 'on'
      replyControl(context, `Airborne wind charge ${setting === 'on' ? 'enabled' : 'disabled'}`)
    } else if (setting === 'status') {
      replyControl(context, `Airborne wind charge is ${cfg.enabled === false ? 'disabled' : 'enabled'}`)
    } else {
      replyControl(context, 'Usage: windcharge on|off|status')
    }
  } else if (command === 'maceslam') {
    const setting = String(subcommand || 'status').toLowerCase()
    const cfg = combat.config.maceSlam ||= {}
    if (setting === 'on' || setting === 'off') {
      cfg.enabled = setting === 'on'
      replyControl(context, `Falling mace attacks ${setting === 'on' ? 'enabled' : 'disabled'}`)
    } else if (setting === 'status') {
      replyControl(context, `Falling mace attacks are ${cfg.enabled === false ? 'disabled' : 'enabled'}`)
    } else {
      replyControl(context, 'Usage: maceslam on|off|status')
    }
  } else if (command === 'stunslam') {
    const setting = String(subcommand || 'status').toLowerCase()
    const cfg = combat.config.stunSlam ||= {}
    if (setting === 'on' || setting === 'off') {
      cfg.enabled = setting === 'on'
      replyControl(context, `Falling axe-to-mace stun slam ${setting === 'on' ? 'enabled' : 'disabled'}`)
    } else if (setting === 'status') {
      replyControl(context, `Falling axe-to-mace stun slam is ${cfg.enabled === false ? 'disabled' : 'enabled'}`)
    } else {
      replyControl(context, 'Usage: stunslam on|off|status')
    }
  } else if (command === 'follow') {
    combat.setBehavior('follow')
    replyControl(context, 'OK: follow')
  } else if (command === 'standby') {
    combat.setBehavior('standby')
    replyControl(context, 'OK: standby')
  } else if (command === 'guard') {
    combat.setBehavior('guard')
    replyControl(context, 'OK: guard')
  } else if (command === 'attack' && parts[1]) {
    const target = parts.slice(1).join(' ')
    if (isRandomTeleportRequest(target)) {
      await minigame.useRandomTeleport(context.source || 'manual')
      replyControl(context, 'OK: Random Teleport')
    } else {
      replyControl(context, lockRequestedTarget(target, 'attack') ? `OK: attacking ${target}` : `Cannot attack ${target}`)
    }
  } else if (command === 'kill' && parts[1]) {
    const target = parts.slice(1).join(' ')
    replyControl(context, lockRequestedTarget(target, 'kill') ? `OK: killing ${target}` : `Cannot kill ${target}`)
  } else if (command === 'stop' && (subcommand === 'attack' || subcommand === 'kill')) {
    combat.clearForcedTarget(subcommand)
    replyControl(context, `OK: stopped ${subcommand}`)
  } else if (command === 'rtp' || command === 'randomtp' || command === 'randomteleport') {
    await minigame.useRandomTeleport(context.source || 'manual')
    replyControl(context, 'OK: Random Teleport')
  } else if (command === 'spawn') {
    const ok = await minigame.teleportSpawn()
    replyControl(context, ok ? 'OK: clicked RANDOM SPAWN' : 'Spawn menu not found')
  } else if (command === 'kitpvp' || command === 'kit') {
    const maceKit = String(parts[1] || '').toLowerCase() === 'mace'
    if (maceKit) combat.setMode('mace')
    if (fusionKit.enabledForHost()) {
      const kitName = parts.slice(1).join(' ').trim()
      const ok = fusionKit.retry(context.source || 'manual', kitName ? { targetKit: kitName } : {})
      replyControl(context, ok
        ? `OK: Fusion kit selection (${kitName || fusionKit.resolveTargetKit()})`
        : 'Fusion kit selection is not enabled for this host')
      return
    }
    await minigame.joinKitPvp(context.source || 'manual', maceKit
      ? { claimCommand: config.kitpvp?.maceClaimCommand || '/kit claim mace', selectorAfterJoin: false }
      : {})
    replyControl(context, maceKit ? 'OK: /kit claim mace' : 'OK: /kitpvp')
  } else if (command === 'selectkit' || command === 'pvpkit') {
    await minigame.openAndSelectKit()
    replyControl(context, 'OK: selected PvP kit')
  } else if (command === 'fusion' || command === 'lobby') {
    if (subcommand === 'kit') {
      const kitName = parts.slice(2).join(' ').trim()
      const ok = fusionKit.retry('manual command', kitName ? { targetKit: kitName } : {})
      replyControl(context, ok
        ? `OK: Fusion kit selection (${kitName || fusionKit.resolveTargetKit()})`
        : 'Fusion kit selection is not enabled for this host')
    } else if (subcommand === 'kitstatus') {
      log('status', JSON.stringify(fusionKit.status()))
    } else if (subcommand === 'retry') {
      const ok = fusionLobby.retry('manual command')
      replyControl(context, ok ? 'OK: Fusion lobby navigation retry' : 'Fusion lobby navigation is not enabled for this host')
    } else if (subcommand === 'stop') {
      fusionLobby.stop('manual command')
      fusionKit.stop('manual command')
      replyControl(context, 'OK: Fusion lobby navigation and kit selection stopped')
    } else if (subcommand === 'start') {
      const ok = fusionLobby.start()
      const kitOk = fusionKit.start()
      replyControl(context, ok
        ? `OK: Fusion lobby navigation started${kitOk ? ' and kit selection armed' : ''}`
        : 'Fusion lobby navigation is not enabled for this host')
    } else {
      log('status', JSON.stringify(fusionLobby.status()))
      log('status', JSON.stringify(fusionKit.status()))
    }
  } else if (command === 'start') {
    combat.setEnabled(true)
    log('info', 'Combat enabled')
  } else if (command === 'stop') {
    combat.setEnabled(false)
    log('info', 'Combat disabled')
  } else if (command === 'mode') {
    const mode = String(parts[1] || 'mixed').toLowerCase()
    if (combat.setMode(mode) && mode === 'cpvp') combat.cpvp.setEnabled(true)
  } else if (command === 'status') {
    printStatus()
    log('status', JSON.stringify(minigame.status()))
    log('status', JSON.stringify(fusionLobby.status()))
    log('status', JSON.stringify(fusionKit.status()))
  } else if (command === 'reload' && subcommand === 'config') {
    reloadRuntimeConfig()
    replyControl(context, 'OK: config reloaded')
  } else if (command === 'reload' && (context.source === 'minecraft' || context.source === 'console' || subcommand === 'crossbow')) {
    const result = await combat.reloadCrossbow({ manual: true })
    const message = result === 'reloaded'
      ? 'OK: crossbow reloaded with a Slow Falling arrow'
      : result === 'loaded'
        ? 'Crossbow is already loaded with a Slow Falling arrow'
        : result === 'loaded-with-other-arrow'
          ? 'Crossbow is loaded with another arrow; fire it before reloading'
          : result === 'missing-crossbow'
            ? 'Could not reload: no crossbow found in inventory'
            : result === 'missing-arrow'
              ? 'Could not reload: no Slow Falling arrow found in inventory'
              : result === 'busy'
                ? 'Could not reload yet: bot is busy with another action; try again shortly'
                : 'Could not reload: unexpected reload failure; check bot logs'
    replyControl(context, message)
  } else if (command === 'reload') {
    reloadRuntimeConfig()
  } else if (command === 'auth') {
    const action = ['register', 'login'].includes(parts[1]?.toLowerCase()) ? parts[1].toLowerCase() : 'login'
    const password = action === parts[1]?.toLowerCase() ? parts.slice(2).join(' ') : parts.slice(1).join(' ')
    sendServerAuth(action, password)
  } else if (command === 'inv' || command === 'inventory') {
    const describe = item => item ? `${item.slot}:${item.name}x${item.count || 1}` : null
    const main = inventory.items().map(describe).filter(Boolean).join(' ')
    const offhand = describe(bot.inventory?.slots?.[45])
    log('info', `Inventory: ${main || 'empty'}${offhand ? ` | offhand ${offhand}` : ''}`)
    replyControl(context, 'OK: inventory logged')
  } else if (command === 'dropall' || (command === 'drop' && subcommand === 'all')) {
    combat.setBehavior('standby')
    combat.clearMovement()
    const dropped = await inventory.dropAll()
    if (dropped) {
      // Walk away from the pile before the pickup delay expires, otherwise the
      // bot stands on its own drops and collects them again.
      setTimeout(() => combat.setBehavior('follow'), 300)
      replyControl(context, `Dropped ${dropped} stack(s); resuming follow`)
    } else {
      replyControl(context, 'Inventory is already empty')
    }
  } else if (command === 'where' || command === 'pos') {
    const position = bot.entity?.position
    const lines = bot.scoreboard?.sidebar?.items?.map(item => {
      try { return JSON.stringify(item.displayName) } catch (_) { return String(item.displayName || item.name || '') }
    }).filter(Boolean).join(' | ')
    log('info', `Position: ${position ? `${position.x.toFixed(1)},${position.y.toFixed(1)},${position.z.toFixed(1)}` : 'unknown'}`
      + ` dimension=${bot.game?.dimension || 'unknown'}`)
    if (lines) log('info', `Scoreboard: ${lines}`)
    replyControl(context, 'OK: position and scoreboard logged')
  } else if (command === 'armor') {
    await inventory.equipBestArmor(true)
    log('info', 'Armor check complete')
  } else if (command === 'refill') {
    await inventory.refillHotbar(true)
    log('info', 'Hotbar refill complete')
  } else if (command === 'gap' || command === 'eat') {
    const gap = healing.gapItem()
    if (!gap) {
      replyControl(context, 'Cannot eat: no golden apple is available')
    } else {
      const ateGap = await healing.eatGapple(combat.target, { emergency: true, retreat: false })
      replyControl(context, ateGap ? `Eating ${gap.displayName || gap.name}` : 'Could not start eating a golden apple')
    }
    await inventory.equipBestWeapon()
  } else if (command === 'buff') {
    await healing.tryUseBuffPotions(combat.target)
    await inventory.equipBestWeapon()
  } else if (command === 'web') {
    if (combat.target) await utility.tryCobweb(combat.target)
    await inventory.equipBestWeapon()
  } else if (command === 'cst') {
    await utility.trySelfTrap()
    await inventory.equipBestWeapon()
  } else if (command === 'wb') {
    await utility.tryWaterBucket('manual')
    await inventory.equipBestWeapon()
  } else if (command === 'pwater') {
    await utility.tryPickupLiquid('water')
    await inventory.equipBestWeapon()
  } else if (command === 'lava') {
    if (combat.target) await utility.tryLava(combat.target)
    await inventory.equipBestWeapon()
  } else if (command === 'plava') {
    await utility.tryPickupLiquid('lava')
    await inventory.equipBestWeapon()
  } else if (command === 'block') {
    if (combat.target) await utility.tryBlock(combat.target, true)
    await inventory.equipBestWeapon()
  } else if (command === 'captcha') {
    log('info', captcha.latestPath ? `Latest captcha/map image: ${captcha.latestPath}` : 'No captcha/map image saved yet')
  } else if (command === 'chat' || command === 'say') {
    const message = line.trim().slice(command.length).trim()
    if (message) bot.chat(message)
  } else if (command === 'cmd') {
    const message = line.trim().slice(command.length).trim()
    if (message) bot.chat(message.startsWith('/') ? message : `/${message}`)
  } else if (command === 'quit' || command === 'exit') {
    log('info', 'Quitting')
    intentionalShutdown = true
    autoEmerald.disconnect()
    combat.stop()
    dashboard.stop()
    minigame.stop()
    shop.stop()
    bot.quit()
  } else {
    log('info', 'Commands: work clear <x1> <y1> <z1> <x2> <y2> <z2>|wood <total-log-count>|status|stop, auto emerald [stop|status] (alias autoemerald), test on|off, ownership transfer <username>, owner remove <username>, follow, standby, guard, attack <player|nearest|random>, attack random teleport, stop attack, kill <player|nearest|random>, bot attack <players>, group1/group2 attack <players>, group1/group2 kill <players>, group1/group2 regroup, backup <attacker-username> (terminal), cpvp on|off|crystal|anchor|auto|status, windcharge on|off|status, maceslam on|off|status, stunslam on|off|status, ai on|off|status|think, stop kill, rtp, spawn, kitpvp, selectkit, fusion start|stop|retry|status|kit [name]|kitstatus, start, stop, mode mixed|crit_only|crit_combo|strafe_combo|ws_combo|cpvp, status, inv, dropall, where, reload, auth [register|login] <password>, armor, refill, eat (or gap), buff, web, cst, wb, pwater, lava, plava, block, captcha, chat|say <msg>, cmd <command>, quit')
  }
}

rl.on('line', line => {
  handleCommand(line).catch(error => log('error', error.message))
})
