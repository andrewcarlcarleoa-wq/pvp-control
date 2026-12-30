const assert = require('node:assert/strict')
const http = require('node:http')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const ViewerController = require('../src/modules/viewer')

function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) return resolve()
      if (Date.now() - started >= timeoutMs) return reject(new Error('Timed out waiting for chat panel response'))
      setTimeout(check, 5)
    }
    check()
  })
}

function get(url, onResponse) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      onResponse?.(response)
      resolve(response)
    })
    request.on('error', reject)
  })
}

test('viewer chat panel serves the 3D iframe and streams redacted player chat', async t => {
  const bot = new EventEmitter()
  bot.players = { lilylex: { username: 'lilylex', uuid: 'player-uuid' } }
  bot._playerFromUUID = uuid => uuid === 'player-uuid' ? bot.players.lilylex : null
  const viewer = new ViewerController(bot, {
    chatPanelPort: 0,
    chatPanelHost: '127.0.0.1'
  }, text => String(text).replaceAll('private-pass', '[redacted]'))
  t.after(() => viewer.stopChatPanel())

  viewer.recordChatMessage('Server', 'Welcome', 'server')
  await viewer.startChatPanel(3000)
  const address = viewer.panelServer.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  const page = await get(`${baseUrl}/`)
  let html = ''
  for await (const chunk of page) html += chunk
  assert.equal(page.statusCode, 200)
  assert.match(html, /Chat log/)
  assert.match(html, /:3000\//)
  assert.match(html, /addEventListener\('message'/)

  let streamData = ''
  const stream = await get(`${baseUrl}/events`, response => {
    response.on('data', chunk => { streamData += chunk.toString() })
  })
  t.after(() => stream.destroy())
  await waitFor(() => streamData.includes('Welcome'))
  bot.emit('messagestr', 'my private-pass', 'chat', {}, 'player-uuid')
  await waitFor(() => streamData.includes('my [redacted]'))

  assert.match(streamData, /"sender":"lilylex"/)
  assert.match(streamData, /"kind":"player"/)
  assert.doesNotMatch(streamData, /my private-pass/)
})
