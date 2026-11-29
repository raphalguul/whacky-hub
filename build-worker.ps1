$ErrorActionPreference = 'Stop'

# The hub is self-contained: it embeds only its own hub.html + favicon.ico.
# Game-specific player assets are never bundled — the active game's server
# serves them through the tunnel while online; offline visitors get a generic
# hub-branded page instead.
$files = @(
  @{Path=(Join-Path $PSScriptRoot "hub.html"); Var="HUB_HTML"},
  @{Path=(Join-Path $PSScriptRoot "favicon.ico"); Var="FAVICON"}
);

$defs = @();
foreach ($f in $files) {
  if (-not (Test-Path -LiteralPath $f.Path)) { throw "Missing asset: $($f.Path)" }
  $bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $f.Path));
  $b64 = [Convert]::ToBase64String($bytes);
  $defs += "const $($f.Var)_B64 = '$b64';";
}
$b64Block = ($defs -join "`r`n");

$workerPre = @'
// - Decoder -
function b64d(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 0xFF;
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function b64bytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 0xFF;
  }
  return bytes;
}

// - Embedded static assets (base64) -

'@

$workerMid = @'

const GAMES = [
  { id: "dub", name: "Whacky Dub", emoji: "\uD83C\uDFAC" },
  { id: "pedia", name: "Whackypedia", emoji: "\uD83D\uDDE3\uFE0F" },
  { id: "pics", name: "Whacky Pics", emoji: "\uD83D\uDDBC\uFE0F" },
  { id: "tube", name: "WhackyTube", emoji: "\uD83D\uDDCF\uFE0F" },
  { id: "wilty", name: "Would I Lie To You?", emoji: "\uD83C\uDFAD" }
];

// Generic offline / reconnect shell. Served only when no tunnel is live; polls
// /status and reloads itself as soon as a game comes online (so a tab left open
// across a tunnel blip recovers on its own).
const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Whacky Hub</title><meta http-equiv="Cache-Control" content="no-store">
<link rel="icon" href="/favicon.ico">
<style>
  body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111;color:#888}
  .wd{text-align:center;padding:40px 20px}
  .wd h2{font-size:28px;color:#fff;margin:0 0 12px}
  .wd p{font-size:18px;margin:0}
  .wd .spinner{width:40px;height:40px;margin:0 auto 18px;border:4px solid #2a2a2c;border-top-color:#ff6b35;border-radius:50%;animation:spin 1s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body>
<div class="wd" id="root">
  <div class="spinner"></div>
  <h2>Whacky Hub</h2>
  <p class="wd-offline">No Whacky game is online.<br>Ask the host to start a game!</p>
  <p style="font-size:14px;margin-top:14px;color:#666">This page reloads automatically when a game comes online.</p>
</div>
<script>
  (function () {
    function check() {
      fetch('/status', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && d.online) location.reload(); })
        .catch(function () {});
    }
    setInterval(check, 5000);
  })();
</script>
</body>
</html>`;

function hubHTML() {
  return new Response(b64d(HUB_HTML_B64), {
    headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0" },
  });
}

async function getTunnelUrl(env) {
  const row = await env.DB.prepare("SELECT value FROM tunnel_config WHERE key = ?").bind("tunnel_url").first();
  return row?.value || null;
}

async function getTunnelHost(env) {
  const row = await env.DB.prepare("SELECT value FROM tunnel_config WHERE key = ?").bind("tunnel_host").first();
  return row?.value || null;
}

async function getActiveGame(env) {
  const gameRow = await env.DB.prepare("SELECT value FROM tunnel_config WHERE key = ?").bind("game").first();
  const gameId = gameRow?.value;
  const tunnelUrl = await getTunnelUrl(env);
  if (!gameId || !tunnelUrl) return null;
  const game = GAMES.find(g => g.id === gameId);
  return game ? { id: game.id, name: game.name, emoji: game.emoji } : null;
}

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0", "Permissions-Policy": "microphone=*, camera=*" },
  });
}

function faviconResponse() {
  return new Response(b64bytes(FAVICON_B64), {
    headers: { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" },
  });
}

function withPermissionsPolicy(response) {
  const headers = new Headers(response.headers);
  headers.set("Permissions-Policy", "microphone=*, camera=*");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const HUB_CHECK_RATE_LIMIT_MS = 0; // 0 = disabled; e.g., 500 = 500ms between checks per IP
const rateLimitMap = new Map();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Canonical domain redirect - send workers.dev visitors to the game domain
    const domainRow = await env.DB.prepare("SELECT value FROM tunnel_config WHERE key = ?").bind("domain").first();
    if (domainRow?.value && url.hostname !== domainRow.value) {
      return Response.redirect("https://" + domainRow.value + url.pathname + url.search, 301);
    }

    if (path.startsWith("/host")) {
      return new Response("Forbidden", { status: 403 });
    }

    if (path === "/offline") return offlineResponse();

    if (path === "/favicon.ico") return faviconResponse();

    if (path === "/api/active-game") {
      const active = await getActiveGame(env);
      return new Response(JSON.stringify(active), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0" },
      });
    }

    if (path === "/status") {
      const tunnelUrl = await getTunnelUrl(env);
      const active = await getActiveGame(env);
      return new Response(JSON.stringify({ online: !!tunnelUrl, activeGame: active }), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0" },
      });
    }

    if (path === "/" || path === "/hub") {
      return hubHTML();
    }

    if (path === "/api/public-games") {
      const active = await getActiveGame(env);
      const jsonHeaders = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0" };
      if (!active) return new Response("[]", { headers: jsonHeaders });
      const tunnelUrl = await getTunnelUrl(env);
      try {
        const res = await fetch(tunnelUrl + "/api/public-games");
        if (!res.ok) throw new Error("bad status: " + res.status);
        return new Response(res.body, { headers: jsonHeaders });
      } catch {
        // Tunnel dead -> self-heal
        await env.DB.prepare("DELETE FROM tunnel_config WHERE key IN ('tunnel_url','tunnel_host','game')").run();
        return new Response("[]", { headers: jsonHeaders });
      }
    }

    if (path === "/api/check-room") {
      const gameId = url.searchParams.get("game");
      const roomCode = url.searchParams.get("code");
      if (!gameId || !roomCode) return new Response(JSON.stringify({ valid: false, reason: "bad_request" }), { status: 400, headers: { "Content-Type": "application/json" } });

      // Optional rate-limit (in-memory, per IP)
      if (HUB_CHECK_RATE_LIMIT_MS > 0) {
        const ip = request.headers.get("cf-connecting-ip") || "unknown";
        const now = Date.now();
        const last = rateLimitMap.get(ip) || 0;
        if (now - last < HUB_CHECK_RATE_LIMIT_MS) {
          return new Response(JSON.stringify({ valid: false, reason: "rate_limited" }), { status: 429, headers: { "Content-Type": "application/json" } });
        }
        rateLimitMap.set(ip, now);
      }

      const active = await getActiveGame(env);
      if (!active || active.id !== gameId) return new Response(JSON.stringify({ valid: false, reason: "offline" }), { headers: { "Content-Type": "application/json" } });

      const tunnelUrl = await getTunnelUrl(env);
      try {
        const res = await fetch(tunnelUrl + "/api/check-room?code=" + encodeURIComponent(roomCode));
        return new Response(res.body, { headers: { "Content-Type": "application/json" } });
      } catch {
        // Tunnel dead -> self-heal
        await env.DB.prepare("DELETE FROM tunnel_config WHERE key IN ('tunnel_url','tunnel_host','game')").run();
        return new Response(JSON.stringify({ valid: false, reason: "offline" }), { headers: { "Content-Type": "application/json" } });
      }
    }

    // Drop back to the hub when a player opens a room/name URL while no game is online
    if (path === "/player" || path === "/player/" || path === "/player/index.html") {
      if (url.searchParams.get("room") && url.searchParams.get("name")) {
        const active = await getActiveGame(env);
        if (!active) return Response.redirect(new URL("/", request.url).toString(), 302);
      }
    }

    // Online: proxy to the active game's tunnel (WebSocket passthrough + self-heal).
    const tunnelUrl = await getTunnelUrl(env);
    if (tunnelUrl) {
      const tunnelHost = await getTunnelHost(env);
      const baseUrl = tunnelUrl.replace(/\/+$/, "");
      const proxyUrl = baseUrl + path + url.search;

      const proxyHeaders = new Headers(request.headers);
      proxyHeaders.delete("Cookie");
      proxyHeaders.delete("Authorization");
      proxyHeaders.delete("X-Forwarded-For");
      if (tunnelHost) proxyHeaders.set("Host", tunnelHost);

      const proxyRequest = new Request(proxyUrl, {
        method: request.method,
        headers: proxyHeaders,
        body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
        redirect: "manual",
      });

      try {
        const response = await fetch(proxyRequest);
        if ([1016, 502, 523, 530].includes(response.status)) {
          throw new Error("Origin unreachable: " + response.status);
        }
        if (response.webSocket) return response;
        return withPermissionsPolicy(response);
      } catch (err) {
        try {
          const freshUrl = await getTunnelUrl(env);
          if (freshUrl && freshUrl !== tunnelUrl) {
            const retryUrl = freshUrl.replace(/\/+$/, "") + path + url.search;
            const retryReq = new Request(retryUrl, {
              method: request.method,
              headers: proxyHeaders,
              body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
              redirect: "manual",
            });
            try {
              const retryResponse = await fetch(retryReq);
              if (![1016, 502, 523, 530].includes(retryResponse.status)) {
                if (retryResponse.webSocket) return retryResponse;
                return withPermissionsPolicy(retryResponse);
              }
            } catch {}
          }
        } catch {}
        // Tunnel dead -> self-heal + serve the offline shell
        await env.DB.prepare("DELETE FROM tunnel_config WHERE key IN ('tunnel_url','tunnel_host','game')").run();
        return offlineResponse();
      }
    }

    // Offline: serve the generic offline shell (real assets only ever come from the
    // active game's server through the tunnel above).
    return offlineResponse();
  }
};
'@

$workerContent = $workerPre + $b64Block + "`r`n`r`n" + $workerMid;
$outPath = Join-Path $PSScriptRoot "worker.js"
[System.IO.File]::WriteAllText($outPath, $workerContent, [System.Text.UTF8Encoding]::new($false));
Write-Host "worker.js written: $($workerContent.Length) chars, $( (Get-Item $outPath).Length ) bytes"
