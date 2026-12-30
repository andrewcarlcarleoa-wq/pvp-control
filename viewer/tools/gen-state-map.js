const fs = require('fs')
const path = require('path')

const botModules = '/media/yui/E67C15877C1553A1/lpk/mineflayer-pvp-skills/bot/node_modules'
const md = require(path.join(botModules, 'minecraft-data'))
const src = md('26.2')
const dst = md('1.21.4')

const dstByName = dst.blocksByName

// 26.2 blocks that do not exist in 1.21.4 get the closest visual equivalent.
const FALLBACKS = {
  bush: 'short_grass',
  short_dry_grass: 'short_grass',
  tall_dry_grass: 'tall_grass',
  golden_dandelion: 'dandelion',
  cactus_flower: 'pink_petals',
  copper_torch: 'torch',
  copper_wall_torch: 'wall_torch',
  potted_golden_dandelion: 'potted_dandelion',
  dried_ghast: 'bone_block',
  test_block: 'stone',
  test_instance_block: 'stone',
  sulfur: 'sand',
  potent_sulfur: 'sand',
  sulfur_slab: 'sandstone_slab',
  sulfur_stairs: 'sandstone_stairs',
  sulfur_wall: 'sandstone_wall',
  polished_sulfur: 'smooth_sandstone',
  polished_sulfur_slab: 'smooth_sandstone_slab',
  polished_sulfur_stairs: 'smooth_sandstone_stairs',
  polished_sulfur_wall: 'sandstone_wall',
  sulfur_bricks: 'cut_sandstone',
  sulfur_brick_slab: 'cut_sandstone_slab',
  sulfur_brick_stairs: 'sandstone_stairs',
  sulfur_brick_wall: 'sandstone_wall',
  chiseled_sulfur: 'chiseled_sandstone',
  cinnabar: 'red_terracotta',
  cinnabar_slab: 'nether_brick_slab',
  cinnabar_stairs: 'nether_brick_stairs',
  cinnabar_wall: 'nether_brick_wall',
  polished_cinnabar: 'red_nether_bricks',
  polished_cinnabar_slab: 'nether_brick_slab',
  polished_cinnabar_stairs: 'nether_brick_stairs',
  polished_cinnabar_wall: 'nether_brick_wall',
  cinnabar_bricks: 'nether_bricks',
  cinnabar_brick_slab: 'nether_brick_slab',
  cinnabar_brick_stairs: 'nether_brick_stairs',
  cinnabar_brick_wall: 'nether_brick_wall',
  chiseled_cinnabar: 'chiseled_nether_bricks',
  sulfur_spike: 'pointed_dripstone',
  wildflowers: 'oxeye_daisy',
  leaf_litter: 'oak_leaves',
  firefly_bush: 'short_grass',
  iron_chain: 'chain'
}
for (const wood of ['acacia', 'bamboo', 'birch', 'cherry', 'crimson', 'dark_oak', 'jungle', 'mangrove', 'oak', 'pale_oak', 'spruce', 'warped']) {
  FALLBACKS[wood + '_shelf'] = wood + '_planks'
}
for (const prefix of ['copper', 'exposed_copper', 'weathered_copper', 'oxidized_copper', 'waxed_copper', 'waxed_exposed_copper', 'waxed_weathered_copper', 'waxed_oxidized_copper']) {
  FALLBACKS[prefix + '_bars'] = 'copper_block'
  FALLBACKS[prefix + '_chain'] = 'chain'
  FALLBACKS[prefix + '_lantern'] = 'lantern'
  FALLBACKS[prefix + '_chest'] = 'chest'
  FALLBACKS[prefix + '_golem_statue'] = 'copper_block'
}
for (const prefix of ['exposed', 'weathered', 'oxidized', 'waxed', 'waxed_exposed', 'waxed_weathered', 'waxed_oxidized']) {
  FALLBACKS[prefix + '_lightning_rod'] = 'lightning_rod'
}

function decode (block, stateId) {
  const offset = stateId - block.minStateId
  const defs = block.states || []
  const out = {}
  let stride = 1
  for (let k = defs.length - 1; k >= 0; k--) {
    const d = defs[k]
    const idx = Math.floor(offset / stride) % d.num_values
    out[d.name] = d.type === 'bool' ? (idx === 0 ? 'true' : 'false') : d.values[idx]
    stride *= d.num_values
  }
  return out
}

function defaults (block) {
  return decode(block, block.defaultState)
}

function encode (block, props) {
  const defs = block.states || []
  if (defs.length === 0) return block.defaultState
  const def = defaults(block)
  let stride = 1
  let offset = 0
  for (let k = defs.length - 1; k >= 0; k--) {
    const d = defs[k]
    let value = props[d.name]
    if (value === undefined) value = def[d.name]
    let idx
    if (d.type === 'bool') {
      idx = String(value) === 'true' ? 0 : 1
    } else {
      idx = (d.values || []).findIndex(v => String(v) === String(value))
      if (idx < 0) idx = (d.values || []).findIndex(v => String(v) === String(def[d.name]))
      if (idx < 0) idx = 0
    }
    offset += idx * stride
    stride *= d.num_values
  }
  return block.minStateId + offset
}

const maxSrc = Math.max(...Object.values(src.blocks).map(b => b.maxStateId))
const map = new Int32Array(maxSrc + 1).fill(-1)
const stats = { mapped: 0, fallback: 0, missing: 0 }
const missingNames = []
const fallbackUsed = new Map()

for (const block of Object.values(src.blocks)) {
  let target = dstByName[block.name]
  let usedFallback = false
  if (!target) {
    const fb = FALLBACKS[block.name]
    if (fb) {
      target = dstByName[fb]
      usedFallback = !!target
      fallbackUsed.set(block.name, fb)
    }
  }
  if (!target) {
    missingNames.push(block.name)
    continue
  }
  for (let id = block.minStateId; id <= block.maxStateId; id++) {
    const props = decode(block, id)
    map[id] = encode(target, props)
    stats.mapped++
    if (usedFallback) stats.fallback++
  }
}

for (let i = 0; i < map.length; i++) {
  if (map[i] < 0) {
    map[i] = 0
    stats.missing++
  }
}

const dstMax = Math.max(...Object.values(dst.blocks).map(b => b.maxStateId))
const bad = []
for (let i = 0; i < map.length; i++) {
  if (map[i] < 0 || map[i] > dstMax) bad.push([i, map[i]])
}

// Round-trip sanity checks on common blocks.
const samples = ['stone', 'oak_stairs', 'oak_log', 'water', 'lava', 'grass_block', 'chest', 'oak_slab', 'torch', 'sand']
const checks = []
for (const name of samples) {
  const b = src.blocksByName[name]
  if (!b) continue
  for (const id of [b.defaultState, b.minStateId, Math.min(b.maxStateId, b.minStateId + 1)]) {
    const m = map[id]
    const t = dst.blocksByStateId[m]
    checks.push({ name, srcId: id, dstId: m, dstName: t && t.name, srcProps: decode(b, id) })
  }
}

const targetDefaults = new Int32Array(dstMax + 1)
for (const block of Object.values(dst.blocks)) {
  for (let id = block.minStateId; id <= block.maxStateId; id++) targetDefaults[id] = block.defaultState
}
fs.writeFileSync('/media/yui/E67C15877C1553A1/lpk/pvp-control/viewer/node_modules/prismarine-viewer/viewer/lib/stateDefaults.json', JSON.stringify(Array.from(targetDefaults)))

const outPath = '/media/yui/E67C15877C1553A1/lpk/pvp-control/viewer/node_modules/prismarine-viewer/viewer/lib/stateMap.json'
fs.writeFileSync(outPath, JSON.stringify(Array.from(map)))
console.log(JSON.stringify({ srcStates: map.length, dstMax, stats, missingNames, fallbackCount: fallbackUsed.size, bad: bad.slice(0, 5), badCount: bad.length, outPath, bytes: fs.statSync(outPath).size }, null, 2))
console.log(JSON.stringify(checks, null, 2))
