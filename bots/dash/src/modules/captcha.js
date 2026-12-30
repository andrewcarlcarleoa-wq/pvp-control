const fs = require('fs')
const path = require('path')
const { PNG } = require('pngjs')

const BASE_COLORS = [
  [0, 0, 0], [127, 178, 56], [247, 233, 163], [199, 199, 199],
  [255, 0, 0], [160, 160, 255], [167, 167, 167], [0, 124, 0],
  [255, 255, 255], [164, 168, 184], [151, 109, 77], [112, 112, 112],
  [64, 64, 255], [143, 119, 72], [255, 252, 245], [216, 127, 51],
  [178, 76, 216], [102, 153, 216], [229, 229, 51], [127, 204, 25],
  [242, 127, 165], [76, 76, 76], [153, 153, 153], [76, 127, 153],
  [127, 63, 178], [51, 76, 178], [102, 76, 51], [102, 127, 51],
  [153, 51, 51], [25, 25, 25], [250, 238, 77], [92, 219, 213],
  [74, 128, 255], [0, 217, 58], [129, 86, 49], [112, 2, 0],
  [209, 177, 161], [159, 82, 36], [149, 87, 108], [112, 108, 138],
  [186, 133, 36], [103, 117, 53], [160, 77, 78], [57, 41, 35],
  [135, 107, 98], [87, 92, 92], [122, 73, 88], [76, 62, 92],
  [76, 50, 35], [76, 82, 42], [142, 60, 46], [37, 22, 16],
  [189, 48, 49], [148, 63, 97], [92, 25, 29], [22, 126, 134],
  [58, 142, 140], [86, 44, 62], [20, 180, 133], [100, 100, 100],
  [216, 175, 147], [127, 167, 150]
]

const SHADES = [180, 220, 255, 135]

function mapColor(id) {
  if (!id) return [0, 0, 0, 0]
  const base = BASE_COLORS[Math.floor(id / 4)] || [255, 255, 255]
  const shade = SHADES[id % 4] || 255
  return [
    Math.floor(base[0] * shade / 255),
    Math.floor(base[1] * shade / 255),
    Math.floor(base[2] * shade / 255),
    255
  ]
}

class CaptchaCapture {
  constructor(bot, options = {}) {
    this.bot = bot
    this.outputDir = options.outputDir || path.join(process.cwd(), 'runtime', 'captcha')
    this.maps = new Map()
    this.latestPath = null
  }

  start() {
    fs.mkdirSync(this.outputDir, { recursive: true })
    this.bot._client.on('map', packet => this.handleMap(packet))
  }

  handleMap(packet) {
    const id = packet.itemDamage ?? packet.itemId ?? packet.mapId ?? packet.id ?? 'unknown'
    const columns = packet.columns ?? packet.width ?? 0
    const rows = packet.rows ?? packet.height ?? 0
    const data = packet.data || packet.colors
    if (!columns || !rows || !data || data.length === 0) return

    const map = this.maps.get(id) || Buffer.alloc(128 * 128)
    const xOffset = packet.x ?? packet.xOffset ?? 0
    const zOffset = packet.z ?? packet.y ?? packet.zOffset ?? 0

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const src = row * columns + col
        const destX = xOffset + col
        const destY = zOffset + row
        if (destX < 0 || destX >= 128 || destY < 0 || destY >= 128) continue
        map[destY * 128 + destX] = data[src]
      }
    }

    this.maps.set(id, map)
    this.saveMap(id, map)
  }

  saveMap(id, map) {
    const png = new PNG({ width: 128, height: 128 })
    for (let i = 0; i < map.length; i++) {
      const color = mapColor(map[i])
      const offset = i * 4
      png.data[offset] = color[0]
      png.data[offset + 1] = color[1]
      png.data[offset + 2] = color[2]
      png.data[offset + 3] = color[3]
    }

    const file = path.join(this.outputDir, `map_${id}_${Date.now()}.png`)
    fs.writeFileSync(file, PNG.sync.write(png))
    this.latestPath = file
    this.bot.emit('botInfo', `Captcha/map image saved: ${file}`)
  }
}

module.exports = CaptchaCapture
