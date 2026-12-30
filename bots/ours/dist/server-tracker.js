"use strict";
/**
 * Better-WebConsole tracking integration.
 *
 * Credentials come only from MC_WEBCONSOLE_URL / MC_WEBCONSOLE_USER /
 * MC_WEBCONSOLE_PASSWORD. They are never written to config or snapshots.
 * The tracker uses the console's authenticated JSON API (/api/csrf,
 * /api/login, /api/stats) and stores anonymous performance snapshots so duel
 * improvements can be compared against server TPS and player population.
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ServerTracker = void 0;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
class ServerTracker {
    bot;
    combat;
    config;
    baseUrl;
    username;
    password;
    cookie = '';
    timer = null;
    connected = false;
    latest = null;
    previousPlayers = new Set();
    lastErrorAt = 0;
    loginPromise = null;
    constructor(bot, config = {}, combat = null) {
        this.bot = bot;
        this.combat = combat;
        this.config = config;
        this.baseUrl = String(config.url || process.env.MC_WEBCONSOLE_URL || '').replace(/\/$/, '');
        this.username = config.user || process.env.MC_WEBCONSOLE_USER || '';
        this.password = config.password || process.env.MC_WEBCONSOLE_PASSWORD || '';
    }
    enabled() {
        return this.config.enabled !== false && Boolean(this.baseUrl && this.username && this.password);
    }
    status() {
        return {
            enabled: this.enabled(),
            connected: this.connected,
            tps: this.latest?.tps ?? null,
            players: this.latest?.players ?? null,
            maxPlayers: this.latest?.maxPlayers ?? null,
            playerNames: this.latest ? [...this.previousPlayers] : []
        };
    }
    async start() {
        if (!this.enabled() || this.timer)
            return false;
        // A console outage at startup must not permanently disable tracking.
        try {
            await this.poll();
        }
        catch (error) {
            this.reportError(error);
        }
        this.timer = setInterval(() => {
            this.poll().catch(error => this.reportError(error));
        }, this.config.intervalMs ?? 10000);
        this.timer.unref?.();
        return true;
    }
    stop() {
        if (this.timer)
            clearInterval(this.timer);
        this.timer = null;
        this.connected = false;
    }
    async request(endpoint, options = {}, retry = true) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 8000);
        try {
            const response = await fetch(`${this.baseUrl}${endpoint}`, {
                ...options,
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.cookie ? { Cookie: this.cookie } : {}),
                    ...(options.headers || {})
                },
                signal: controller.signal
            });
            const setCookie = response.headers.get('set-cookie');
            if (setCookie)
                this.cookie = setCookie.split(';')[0];
            if (response.status === 401 && retry) {
                await this.login();
                return this.request(endpoint, options, false);
            }
            if (!response.ok)
                throw new Error(`${endpoint} returned HTTP ${response.status}`);
            const text = await response.text();
            return text ? JSON.parse(text) : null;
        }
        finally {
            clearTimeout(timeout);
        }
    }
    async login() {
        if (this.loginPromise)
            return this.loginPromise;
        this.loginPromise = (async () => {
            const csrf = await this.request('/api/csrf', {}, false);
            const token = csrf?.token || csrf?.csrf || csrf?.csrfToken || '';
            const result = await this.request('/api/login', {
                method: 'POST',
                body: JSON.stringify({ username: this.username, password: this.password, csrf: token })
            }, false);
            if (result?.success === false)
                throw new Error('Web console login was rejected');
        })();
        try {
            await this.loginPromise;
        }
        finally {
            this.loginPromise = null;
        }
    }
    async poll() {
        if (!this.cookie)
            await this.login();
        const stats = await this.request('/api/stats');
        this.connected = true;
        this.latest = stats;
        const players = new Set((stats?.playerList || []).map((player) => String(player.name || player.username || player)));
        const joined = [...players].filter(name => !this.previousPlayers.has(name));
        const left = [...this.previousPlayers].filter(name => !players.has(name));
        const first = this.previousPlayers.size === 0 && !this.latestLoggedOnce;
        if (first || joined.length || left.length) {
            this.latestLoggedOnce = true;
            this.bot.emit('botInfo', `Server tracker: TPS ${stats?.tps ?? '?'}, ${players.size}/${stats?.maxPlayers ?? '?'} players` +
                (joined.length ? `, joined ${joined.join(', ')}` : '') +
                (left.length ? `, left ${left.join(', ')}` : ''));
        }
        this.previousPlayers = players;
        this.writeSnapshot(stats);
        this.bot.emit('serverStats', this.status());
        return stats;
    }
    latestLoggedOnce = false;
    writeSnapshot(stats) {
        if (this.config.snapshots === false)
            return;
        const file = this.config.snapshotFile || node_path_1.default.join('runtime', 'server-tracking.jsonl');
        node_fs_1.default.mkdirSync(node_path_1.default.dirname(file), { recursive: true });
        const combatStatus = this.combat?.status?.() || null;
        const snapshot = {
            timestamp: new Date().toISOString(),
            server: {
                tps: stats?.tps ?? null,
                players: stats?.players ?? null,
                maxPlayers: stats?.maxPlayers ?? null,
                uptimeSeconds: stats?.uptimeSeconds ?? null,
                ramUsed: stats?.ramUsed ?? null,
                playerNames: [...this.previousPlayers]
            },
            bot: combatStatus ? {
                username: this.bot.username,
                mode: combatStatus.mode,
                health: combatStatus.health,
                target: combatStatus.target,
                targetDistance: combatStatus.targetDistance,
                stats: combatStatus.stats
            } : { username: this.bot.username }
        };
        // Deliberately no URL credentials, cookies, or session data in this file.
        node_fs_1.default.appendFileSync(file, `${JSON.stringify(snapshot)}\n`);
    }
    reportError(error) {
        this.connected = false;
        const at = Date.now();
        if (at - this.lastErrorAt < 60000)
            return;
        this.lastErrorAt = at;
        this.bot.emit('botWarning', `Server tracker poll failed: ${error.message}`);
    }
}
exports.ServerTracker = ServerTracker;
