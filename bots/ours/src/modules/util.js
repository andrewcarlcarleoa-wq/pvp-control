const { Vec3 } = require('vec3')

function sleep(ms, signal) {
  return new Promise(resolve => {
    let timer
    const finish = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    if (signal?.aborted) return finish()
    timer = setTimeout(finish, ms)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

function now() {
  return Date.now()
}

function itemMatches(item, names) {
  if (!item || !Array.isArray(names)) return false
  return names.includes(item.name)
}

function entityDistance(bot, entity) {
  if (!bot?.entity?.position || !entity?.position) return Infinity
  return bot.entity.position.distanceTo(entity.position)
}

function isReplaceable(block) {
  if (!block) return false
  return block.name === 'air' ||
    block.name === 'cave_air' ||
    block.name === 'void_air' ||
    block.name === 'short_grass' ||
    block.name === 'tall_grass' ||
    block.name === 'fern' ||
    block.name === 'dead_bush' ||
    block.name === 'snow'
}

function isSolid(block) {
  return Boolean(block && block.boundingBox === 'block' && block.name !== 'air')
}

function eyePosition(entity, headOffset = 1.45, lead = 0) {
  const velocity = entity.velocity || new Vec3(0, 0, 0)
  return entity.position.offset(velocity.x * lead, headOffset + velocity.y * lead, velocity.z * lead)
}

function usernameOf(entity) {
  return entity?.username || entity?.name || entity?.displayName || 'unknown'
}

module.exports = {
  Vec3,
  sleep,
  now,
  itemMatches,
  entityDistance,
  isReplaceable,
  isSolid,
  eyePosition,
  usernameOf
}
