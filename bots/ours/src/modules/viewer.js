const http = require('node:http')

// Optional prismarine-viewer web server. Loaded lazily so bots that do not
// enable the viewer never pay for three.js or the viewer's chunk mesher.
class ViewerController {
  constructor(bot, config = {}, redactMessage = text => text) {
    this.bot = bot
    this.config = config
    this.redactMessage = redactMessage
    this.started = false
    this.panelServer = null
    this.panelClients = new Set()
    this.chatHistory = []
    this.panelHeartbeat = null
    this.boundMessage = (message, position, _jsonMessage, sender) => {
      const senderName = this.playerName(sender)
      const playerChat = position === 'chat' && Boolean(sender)
      this.recordChatMessage(
        playerChat ? senderName : 'Server',
        message,
        playerChat ? 'player' : 'server'
      )
    }
  }

  enabled() {
    return this.config.enabled === true
  }

  start() {
    if (this.started || !this.enabled()) return
    if (!this.bot.entity) {
      this.bot.emit('botWarning', '3D viewer skipped: bot has no entity yet')
      return
    }

    let mineflayer
    try {
      ({ mineflayer } = require(this.config.module || 'prismarine-viewer'))
    } catch (error) {
      this.bot.emit('botWarning', `3D viewer unavailable: ${error.message}`)
      return
    }

    const port = Number(this.config.port) || 3000
    const viewDistance = Number(this.config.viewDistance) || 6
    mineflayer(this.bot, {
      port,
      viewDistance,
      firstPerson: this.config.firstPerson === true,
      viewerVersion: this.config.viewerVersion || '1.21.4'
    })
    this.started = true
    this.bot.emit('botInfo', `3D viewer on http://localhost:${port} (HD, view distance ${viewDistance})`)
    if (this.config.chatPanelEnabled !== false) {
      this.startChatPanel(port).catch(error => {
        this.bot.emit('botWarning', `3D viewer chat panel unavailable: ${error.message}`)
      })
    }
  }

  playerName(sender) {
    if (!sender) return 'Server'
    const player = this.bot._playerFromUUID?.(sender) ||
      Object.entries(this.bot.players || {}).find(([name, entry]) =>
        name.toLowerCase() === String(sender).toLowerCase() ||
        String(entry?.uuid || '').replace(/-/g, '').toLowerCase() === String(sender).replace(/-/g, '').toLowerCase()
      )?.[1]
    return player?.username || Object.keys(this.bot.players || {}).find(name => this.bot.players[name] === player) || String(sender)
  }

  recordChatMessage(sender, text, kind = 'server') {
    const cleaned = this.redactMessage(String(text || '')).trim()
    if (!cleaned) return
    const entry = {
      time: Date.now(),
      sender: String(sender || 'Server').slice(0, 64),
      text: cleaned.slice(0, 2000),
      kind: kind === 'player' ? 'player' : 'server'
    }
    this.chatHistory.push(entry)
    if (this.chatHistory.length > 200) this.chatHistory.shift()
    const event = `event: message\ndata: ${JSON.stringify(entry)}\n\n`
    for (const client of this.panelClients) client.write(event)
  }

  panelPage(viewerPort) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mineflayer 3D Viewer</title>
<style>
*{box-sizing:border-box}html,body{height:100%;margin:0;background:#101318;color:#e8edf2;font:14px system-ui,sans-serif}
.layout{height:100%;display:flex;min-width:0}.world{flex:1;min-width:0;border:0;background:#20242a}
.chat{width:350px;max-width:42vw;display:flex;flex-direction:column;border-left:1px solid #303843;background:#15191f}
.heading{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #303843;font-weight:650}
.live{font-size:11px;color:#75e0a1;letter-spacing:.08em}.log{flex:1;overflow:auto;padding:10px 12px}
.row{padding:8px 4px;border-bottom:1px solid #252b33;overflow-wrap:anywhere;line-height:1.4}
.meta{display:flex;gap:8px;align-items:center;margin-bottom:3px;color:#aab5c2;font-size:11px}
.player .name{color:#8ecbff;font-weight:650}.server .name{color:#c2cad4;font-weight:600}.text{white-space:pre-wrap}
.empty{color:#9aa5b1;padding:12px 4px}.foot{padding:9px 14px;border-top:1px solid #303843;color:#8f9ba8;font-size:11px}
@media(max-width:760px){.layout{flex-direction:column}.world{flex:none;width:100%;height:58%;min-height:260px}.chat{width:100%;max-width:none;flex:1;min-height:0;border-left:0;border-top:1px solid #303843}.heading{padding:9px 12px}.log{padding:6px 10px}.row{padding:6px 4px}}
</style>
</head>
<body>
<main class="layout">
<iframe class="world" title="Minecraft world" src="http://\${location.hostname}:${viewerPort}/"></iframe>
<aside class="chat">
  <header class="heading"><span>Chat log</span><span class="live">LIVE</span></header>
  <section id="log" class="log" aria-live="polite"><div id="empty" class="empty">Waiting for chat…</div></section>
  <footer class="foot">Shows messages received by the bot. Unsent drafts are not visible.</footer>
</aside>
</main>
<script>
const log = document.getElementById('log')
const empty = document.getElementById('empty')
function add(entry) {
  empty?.remove()
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80
  const row = document.createElement('article')
  row.className = 'row ' + (entry.kind === 'player' ? 'player' : 'server')
  const meta = document.createElement('div')
  meta.className = 'meta'
  const time = document.createElement('time')
  time.textContent = new Date(entry.time).toLocaleTimeString()
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = entry.sender
  meta.append(time, name)
  const text = document.createElement('div')
  text.className = 'text'
  text.textContent = entry.text
  row.append(meta, text)
  log.append(row)
  while (log.children.length > 200) log.firstElementChild.remove()
  if (nearBottom) log.scrollTop = log.scrollHeight
}
const stream = new EventSource('/events')
stream.addEventListener('history', event => JSON.parse(event.data).forEach(add))
stream.addEventListener('message', event => add(JSON.parse(event.data)))
</script>
</body>
</html>`
  }

  startChatPanel(viewerPort) {
    if (this.panelServer || this.config.chatPanelEnabled === false) return Promise.resolve()
    this.bot.on('messagestr', this.boundMessage)
    const configuredPort = this.config.chatPanelPort
    const port = configuredPort == null ? viewerPort + 1 : Number(configuredPort)
    const host = this.config.chatPanelHost || '0.0.0.0'
    const server = http.createServer((request, response) => {
      if (request.method !== 'GET') {
        response.writeHead(405).end()
        return
      }
      if (request.url === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(this.panelPage(viewerPort))
        return
      }
      if (request.url === '/events') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        })
        response.write(`event: history\ndata: ${JSON.stringify(this.chatHistory)}\n\n`)
        this.panelClients.add(response)
        request.on('close', () => this.panelClients.delete(response))
        return
      }
      response.writeHead(404).end()
    })
    this.panelServer = server
    return new Promise((resolve, reject) => {
      const onError = error => {
        server.removeListener('listening', onListening)
        this.panelServer = null
        this.bot.removeListener('messagestr', this.boundMessage)
        reject(error)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        this.panelHeartbeat = setInterval(() => {
          for (const client of this.panelClients) client.write(': keepalive\n\n')
        }, 20000)
        this.panelHeartbeat.unref?.()
        const address = server.address()
        this.bot.emit('botInfo', `3D viewer chat panel on http://localhost:${address.port}`)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, host)
    })
  }

  stopChatPanel() {
    this.bot.removeListener('messagestr', this.boundMessage)
    if (this.panelHeartbeat) clearInterval(this.panelHeartbeat)
    this.panelHeartbeat = null
    for (const client of this.panelClients) client.end()
    this.panelClients.clear()
    if (this.panelServer) {
      this.panelServer.close()
      this.panelServer = null
    }
  }

  stop() {
    this.stopChatPanel()
    if (!this.started) return
    try {
      this.bot.viewer?.close?.()
    } catch (error) {
      this.bot.emit('botWarning', `3D viewer stop failed: ${error.message}`)
    }
    this.started = false
  }
}

module.exports = ViewerController
