'use strict'

// Dependency-free Minecraft server-list (status) probe.
//
//   node tools/status.js mazerclub.net [port]
//
// This speaks only the public status handshake that every client sends to draw
// the multiplayer screen. It does not log in and does not join the server.
// Use it to confirm reachability, version, MOTD, player counts and mod info.

const net = require('net')

const HOST = process.argv[2] || 'mazerclub.net'
const PORT = Number(process.argv[3]) || 25565
const TIMEOUT_MS = 8000

function varint (value) {
  const bytes = []
  let v = value >>> 0
  do {
    let byte = v & 0x7f
    v >>>= 7
    if (v !== 0) byte |= 0x80
    bytes.push(byte)
  } while (v !== 0)
  return Buffer.from(bytes)
}

function string (text) {
  const body = Buffer.from(text, 'utf8')
  return Buffer.concat([varint(body.length), body])
}

function packet (id, payload) {
  const body = Buffer.concat([varint(id), payload])
  return Buffer.concat([varint(body.length), body])
}

function readVarint (buffer, offset) {
  let result = 0
  let shift = 0
  let position = offset
  while (position < buffer.length) {
    const byte = buffer[position++]
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return { value: result, size: position - offset }
    shift += 7
    if (shift > 35) throw new Error('varint too long')
  }
  return null
}

// Protocol number only affects how the server formats the JSON. -1 asks for the
// most recent format the server understands, which is what launchers do.
const handshake = packet(0x00, Buffer.concat([
  varint(0xffffffff), // -1 as a varint
  string(HOST),
  Buffer.from([(PORT >> 8) & 0xff, PORT & 0xff]),
  varint(1)
]))

const socket = net.createConnection({ host: HOST, port: PORT })
let buffer = Buffer.alloc(0)
let done = false

function finish (error, result) {
  if (done) return
  done = true
  try { socket.destroy() } catch (_) {}
  if (error) {
    console.error(`probe failed for ${HOST}:${PORT}: ${error.message}`)
    process.exitCode = 1
    return
  }
  print(result)
}

socket.setTimeout(TIMEOUT_MS, () => finish(new Error(`timeout after ${TIMEOUT_MS}ms`)))
socket.on('error', error => finish(error))
socket.on('connect', () => {
  socket.write(Buffer.concat([handshake, packet(0x00, Buffer.alloc(0))]))
})
socket.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  const length = readVarint(buffer, 0)
  if (!length) return
  const total = length.size + length.value
  if (buffer.length < total) return

  const frame = buffer.subarray(length.size, total)
  const id = readVarint(frame, 0)
  if (!id || id.value !== 0x00) return finish(new Error('unexpected packet id'))

  const jsonLength = readVarint(frame, id.size)
  if (!jsonLength) return finish(new Error('bad json length'))
  const start = id.size + jsonLength.size
  const text = frame.subarray(start, start + jsonLength.value).toString('utf8')

  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    return finish(new Error(`non-JSON status: ${text.slice(0, 120)}`))
  }
  finish(null, data)
})

function print (data) {
  const version = data.version || {}
  const players = data.players || {}
  const sample = Array.isArray(players.sample) ? players.sample : []

  console.log(`host       ${HOST}:${PORT}`)
  console.log(`version    ${version.name || '?'} (protocol ${version.protocol ?? '?'})`)
  console.log(`players    ${players.online ?? '?'}/${players.max ?? '?'}`)
  const motd = typeof data.description === 'string'
    ? data.description
    : flatten(data.description)
  console.log(`motd       ${motd}`)
  if (data.enforcesSecureChat != null) console.log(`secureChat ${data.enforcesSecureChat}`)
  if (data.modinfo) {
    const mods = data.modinfo.modList || []
    console.log(`mods       ${data.modinfo.type || '?'} (${mods.length})`)
  }
  if (sample.length) {
    console.log(`sample     ${sample.slice(0, 8).map(entry => entry.name).join(', ')}${sample.length > 8 ? ', …' : ''}`)
  }
}

function flatten (component) {
  if (!component) return ''
  if (typeof component === 'string') return component
  const head = component.text || ''
  const extra = Array.isArray(component.extra) ? component.extra.map(flatten).join('') : ''
  return `${head}${extra}`.replace(/\n/g, ' / ').trim()
}
