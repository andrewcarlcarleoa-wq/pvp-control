'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')

const Vec3 = require(path.resolve(__dirname, '../../../mineflayer-pvp-skills/bot/node_modules/vec3'))
const { HumanizeController } = require('../dist/humanize')
const { getPlaystyle, humanizeConfigForStyle } = require('../dist/playstyles')

function setup(config = {}) {
  let at = 0
  const bot = {
    entity: { position: new Vec3(0, 0, 0), yaw: 0, pitch: 0 },
    look: async (yaw, pitch) => {
      bot.entity.yaw = yaw
      bot.entity.pitch = pitch
    }
  }
  const adapters = {
    Vec3,
    now: () => at,
    sleep: async ms => { at += ms }
  }
  const humanize = new HumanizeController(bot, config, adapters)
  return { bot, humanize, advance: ms => { at += ms } }
}

test('reaction readiness waits for the configured human-scale delay', () => {
  const { humanize, advance } = setup({ reactionMinMs: 150, reactionMaxMs: 150, reactionScale: 1 })
  assert.equal(humanize.reactionReady('attack'), false)
  advance(149)
  assert.equal(humanize.reactionReady('attack'), false)
  advance(1)
  assert.equal(humanize.reactionReady('attack'), true)
  humanize.consumeReaction('attack')
  assert.equal(humanize.reactionReady('attack'), false)
})

test('aim is smoothed rather than snapping to the exact target', () => {
  const { humanize, advance } = setup({ aimJitter: 0, verticalJitter: 0, trackingLagSeconds: 0 })
  const target = new Vec3(10, 1.6, 10)
  const first = humanize.aimPosition(target, { target: { id: 1, velocity: new Vec3(0, 0, 0) } })
  advance(16)
  const second = humanize.aimPosition(new Vec3(0, 1.6, 0), { target: { id: 1, velocity: new Vec3(0, 0, 0) } })
  assert.equal(first.x, 10)
  assert.ok(second.x > 0 && second.x < 10)
  assert.ok(second.z > 0 && second.z < 10)
})

test('style-driven reaction and camera configuration is used directly', () => {
  const style = getPlaystyle('sentinel-precise')
  const config = humanizeConfigForStyle({ reactionMinMs: 150, reactionMaxMs: 150 }, style)
  const { humanize } = setup(config)
  assert.equal(humanize.config.playstyleKey, style.key)
  assert.equal(humanize.reactionDelayMs(), Math.round(150 * style.reactionScale))
  assert.equal(humanize.status().playstyleKey, style.key)
})
