const assert = require('node:assert/strict')
const test = require('node:test')

const {
  VANILLA_PLAYER_HALF_WIDTH,
  LEGACY_PLAYER_HALF_WIDTH,
  applyPhysicsHitboxFix,
  needsPhysicsHitboxFix
} = require('../dist/physics-hitbox')

test('physics hitbox uses the float-accurate vanilla player width', () => {
  // mineflayer#3911: the server derives its box from the float 0.6F.
  assert.equal(VANILLA_PLAYER_HALF_WIDTH, Math.fround(0.6) / 2)
  assert.ok(VANILLA_PLAYER_HALF_WIDTH > LEGACY_PLAYER_HALF_WIDTH)
  assert.ok(needsPhysicsHitboxFix(LEGACY_PLAYER_HALF_WIDTH))
  assert.equal(needsPhysicsHitboxFix(VANILLA_PLAYER_HALF_WIDTH), false)
})

test('physics hitbox fix mutates the live physics object after spawn', () => {
  const bot = { physics: { playerHalfWidth: LEGACY_PLAYER_HALF_WIDTH } }
  assert.equal(applyPhysicsHitboxFix(bot), VANILLA_PLAYER_HALF_WIDTH)
  assert.equal(bot.physics.playerHalfWidth, VANILLA_PLAYER_HALF_WIDTH)
  assert.equal(applyPhysicsHitboxFix({}), null)
})
