'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { createD1 } = require('./d1');

const TUNNEL_DAEMON_PORT = parseInt(process.env.TUNNEL_DAEMON_PORT, 10) || 8787;
const USER_DATA_DIR = process.env.WHACKY_HUB_USER_DATA || __dirname;
const CF_CONFIG_PATH = process.env.CF_CONFIG_PATH || path.join(USER_DATA_DIR, 'cloudflare-config.json');

let cfConfig = {};
try {
  cfConfig = JSON.parse(fs.readFileSync(CF_CONFIG_PATH, 'utf-8'));
} catch {}

function resolveTunnelHostname() {
  if (cfConfig.TunnelHostname) return cfConfig.TunnelHostname;
  if (cfConfig.Domain) return 'tunnel.' + cfConfig.Domain;
  return process.env.TUNNEL_HOSTNAME || 'tunnel.example.com';
}

const TUNNEL_HOSTNAME = resolveTunnelHostname();

const d1 = createD1(cfConfig);

const registeredGames = new Map();
let cloudflaredProcess = null;
let currentActiveGame = null;
let runtimeConfigPath = null;
let credentialsPath = null;
let serverListening = false;
let lastError = null;
let switching = false;
let switchQueue = Promise.resolve();

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function expandEnv(value) {
  return String(value).replace(/%([^%]+)%/g, (_, name) => process.env[name] || '');
}

function resolveCloudflaredBinary() {
  const candidates = [
    process.env.CLOUDFLARED_BIN,
    path.join(USER_DATA_DIR, 'cloudflared.exe'),
    process.execPath ? path.join(path.dirname(process.execPath), 'resources', 'cloudflared.exe') : null,
    path.join(__dirname, 'vendor', 'cloudflared.exe'),
    path.join(USER_DATA_DIR, 'vendor', 'cloudflared.exe'),
    path.join(__dirname, 'cloudflared.exe'),
    path.join(__dirname, 'cloudflared'),
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\ProgramData\\chocolatey\\bin\\cloudflared.exe',
    'cloudflared',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return 'cloudflared';
}

function resolveCredentialsPath() {
  if (cfConfig.CredentialsFile) {
    const configured = path.resolve(USER_DATA_DIR, expandEnv(cfConfig.CredentialsFile));
    if (fs.existsSync(configured)) return configured;
  }
  if (cfConfig.TunnelUUID) {
    const candidate = path.join(os.homedir(), '.cloudflared', cfConfig.TunnelUUID + '.json');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function buildRuntimeConfig(port) {
  const content = [
    'tunnel: ' + cfConfig.TunnelUUID,
    'credentials-file: ' + JSON.stringify(credentialsPath),
    '',
    'ingress:',
    '  - hostname: ' + TUNNEL_HOSTNAME,
    '    service: http://localhost:' + port,
    '  - service: http_status:404',
    '',
  ].join('\n');

  const dataDir = path.join(USER_DATA_DIR, 'tunnel-data');
  fs.mkdirSync(dataDir, { recursive: true });
  runtimeConfigPath = path.join(dataDir, 'cloudflared.runtime.yml');
  fs.writeFileSync(runtimeConfigPath, content, 'utf-8');
  return runtimeConfigPath;
}

async function ensureTunnelTable() {
  const result = await d1.query('CREATE TABLE IF NOT EXISTS tunnel_config (key TEXT PRIMARY KEY, value TEXT)');
  if (!result.ok) throw new Error('D1 setup failed: ' + result.error);
}

async function publishActiveGame(gameId, tunnelUrl) {
  await ensureTunnelTable();
  const hostname = new URL(tunnelUrl).hostname;
  const writes = [
    { key: 'tunnel_url', value: tunnelUrl },
    { key: 'tunnel_host', value: hostname },
    { key: 'game', value: gameId },
  ];
  if (cfConfig.Domain) writes.push({ key: 'domain', value: cfConfig.Domain });

  const placeholders = writes.map(() => '(?, ?)').join(', ');
  const params = writes.flatMap(e => [e.key, e.value]);
  const sql = `INSERT INTO tunnel_config (key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
  const result = await d1.query(sql, params);
  if (!result.ok) throw new Error('D1 publish failed: ' + result.error);
  console.log('[TUNNEL-DAEMON] Published active game to D1:', gameId);
}

async function clearActiveGame() {
  if (!d1.configured) return;
  const result = await d1.query("DELETE FROM tunnel_config WHERE key IN ('tunnel_url','tunnel_host','game')");
  if (!result.ok) throw new Error('D1 clear failed: ' + result.error);
}

function startCloudflared(configPath) {
  const binary = resolveCloudflaredBinary();
  console.log('[TUNNEL-DAEMON] Starting cloudflared with config:', configPath);

  const child = spawn(binary, ['tunnel', '--config', configPath, 'run', cfConfig.TunnelUUID], {
    windowsHide: true,
    env: { ...process.env },
  });

  child.stdout.on('data', (data) => {
    const str = data.toString();
    process.stdout.write(str);
  });
  child.stderr.on('data', (data) => {
    const str = data.toString();
    process.stderr.write(str);
  });
  child.on('error', (err) => {
    console.error('[TUNNEL-DAEMON] cloudflared spawn error:', err.message);
    lastError = err.message;
  });
  child.on('exit', (code) => {
    console.log('[TUNNEL-DAEMON] cloudflared exited with code:', code);
    if (cloudflaredProcess !== child) return;
    cloudflaredProcess = null;
    if (switching) return;
    const wasActive = currentActiveGame;
    currentActiveGame = null;
    if (wasActive) {
      if (code !== 0) lastError = `cloudflared exited with code ${code}`;
      clearActiveGame().catch(e => {
        console.error('[TUNNEL-DAEMON] Failed to clear D1 after cloudflared exit:', e.message);
      });
    }
  });

  return child;
}

async function checkHealth(url) {
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForGameHealth(game) {
  const healthUrl = game.healthUrl || `http://localhost:${game.port}/health`;
  for (let i = 0; i < 30; i++) {
    if (await checkHealth(healthUrl)) return true;
    await delay(1000);
  }
  return false;
}

async function waitForPublicTunnel() {
  for (let i = 0; i < 30; i++) {
    const url = `https://${TUNNEL_HOSTNAME}/health?t=${Date.now()}`;
    if (await checkHealth(url)) return true;
    await delay(1000);
  }
  return false;
}

async function doSwitchToGame(gameId) {
  const game = registeredGames.get(gameId);
  if (!game) {
    throw new Error(`Game ${gameId} not registered`);
  }

  const tunnelUrl = `https://${TUNNEL_HOSTNAME}`;
  if (currentActiveGame === gameId && cloudflaredProcess) {
    const healthy = await checkHealth(game.healthUrl || `http://localhost:${game.port}/health`);
    if (healthy) {
      console.log('[TUNNEL-DAEMON] Game already active:', gameId);
      return { ok: true, tunnelUrl, gameId, alreadyActive: true };
    }
  }

  switching = true;
  lastError = null;

  try {
    console.log('[TUNNEL-DAEMON] Switching to game:', gameId, 'on port', game.port);

    const healthy = await waitForGameHealth(game);
    if (!healthy) {
      throw new Error(`Game ${gameId} health check failed on port ${game.port}`);
    }

    await clearActiveGame();
    currentActiveGame = null;

    if (cloudflaredProcess) {
      console.log('[TUNNEL-DAEMON] Stopping previous cloudflared...');
      const previous = cloudflaredProcess;
      cloudflaredProcess = null;
      previous.kill('SIGTERM');
      await delay(1000);
    }

    const configPath = buildRuntimeConfig(game.port);
    cloudflaredProcess = startCloudflared(configPath);

    console.log('[TUNNEL-DAEMON] Waiting for tunnel to become reachable...');
    const reachable = await waitForPublicTunnel();
    if (!reachable) {
      throw new Error(`Tunnel ${TUNNEL_HOSTNAME} did not become reachable`);
    }

    await publishActiveGame(gameId, tunnelUrl);
    currentActiveGame = gameId;

    console.log('[TUNNEL-DAEMON] Switched to', gameId, '- tunnel:', tunnelUrl);
    return { ok: true, tunnelUrl, gameId };
  } catch (e) {
    lastError = e.message;
    throw e;
  } finally {
    switching = false;
  }
}

function switchToGame(gameId) {
  const run = switchQueue.then(() => doSwitchToGame(gameId));
  switchQueue = run.catch(() => {});
  return run;
}

function registerGame({ gameId, port, healthUrl }) {
  if (registeredGames.has(gameId)) {
    console.log('[TUNNEL-DAEMON] Game re-registered:', gameId);
  }
  registeredGames.set(gameId, { gameId, port, healthUrl, registeredAt: Date.now() });
  console.log('[TUNNEL-DAEMON] Registered game:', gameId, 'on port', port);
  return { ok: true };
}

function getStatus() {
  return {
    daemonRunning: !!serverListening,
    activeGame: currentActiveGame,
    registeredGames: Array.from(registeredGames.values()).map(g => ({
      gameId: g.gameId,
      port: g.port,
      healthUrl: g.healthUrl,
    })),
    cloudflaredRunning: !!cloudflaredProcess,
    tunnelHostname: TUNNEL_HOSTNAME,
    tunnelUrl: `https://${TUNNEL_HOSTNAME}`,
    lastError,
  };
}

function createServer() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');

    const url = new URL(req.url, `http://localhost:${TUNNEL_DAEMON_PORT}`);

    if (req.method === 'POST' && url.pathname === '/register-game') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        try {
          const data = JSON.parse(body);
          const result = registerGame(data);
          let activation = null;
          let activationError = null;
          try {
            activation = await switchToGame(data.gameId);
          } catch (e) {
            activationError = e.message;
            lastError = e.message;
            console.error('[TUNNEL-DAEMON] Auto-activation failed:', e.message);
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ...result, activation, activationError }));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/set-active-game') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        try {
          const data = JSON.parse(body);
          const result = await switchToGame(data.gameId);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/clear-active-game') {
      try {
        switching = true;
        const previous = cloudflaredProcess;
        cloudflaredProcess = null;
        currentActiveGame = null;
        registeredGames.clear();
        if (previous) {
          previous.kill('SIGTERM');
          await delay(500);
        }
        await clearActiveGame();
        lastError = null;
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        lastError = e.message;
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: e.message }));
      } finally {
        switching = false;
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      res.writeHead(200);
      res.end(JSON.stringify(getStatus()));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  return server;
}

async function start() {
  credentialsPath = resolveCredentialsPath();
  if (!credentialsPath) {
    console.error('[TUNNEL-DAEMON] Tunnel credentials not found. Run cloudflared tunnel login first.');
    process.exit(1);
  }
  if (!cfConfig.TunnelUUID) {
    console.error('[TUNNEL-DAEMON] TunnelUUID not configured in cloudflare-config.json');
    process.exit(1);
  }

  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(TUNNEL_DAEMON_PORT, '127.0.0.1', () => {
      server.off('error', reject);
      serverListening = true;
      console.log(`[TUNNEL-DAEMON] HTTP API listening on http://127.0.0.1:${TUNNEL_DAEMON_PORT}`);
      resolve();
    });
  });
}

async function stop() {
  switching = true;
  const previous = cloudflaredProcess;
  cloudflaredProcess = null;
  currentActiveGame = null;
  if (previous) {
    previous.kill('SIGTERM');
    await delay(1000);
  }
  try {
    await clearActiveGame();
  } catch (e) {
    console.error('[TUNNEL-DAEMON] Failed to clear active game on stop:', e.message);
  }
  switching = false;
}

if (require.main === module) {
  process.on('SIGINT', async () => { await stop(); process.exit(0); });
  process.on('SIGTERM', async () => { await stop(); process.exit(0); });
  start().catch(e => { console.error('[TUNNEL-DAEMON] Fatal:', e); process.exit(1); });
}

module.exports = { start, stop, registerGame, switchToGame, getStatus, clearActiveGame };
