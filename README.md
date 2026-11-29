# Whacky Hub

Whacky Hub is a Windows launcher and Cloudflare-backed join hub for a small set of
local multiplayer games. This repository contains:

- the **Electron launcher**, which starts games and publishes the active game through
  a Cloudflare Tunnel; and
- the **Cloudflare Worker** that serves the public join page and routes players to
  whichever host is currently online.

All values in this repository are examples. Use your own domain, Cloudflare account,
D1 database, and API token when deploying a private installation.

## Requirements

- Node.js 18+ for development (Node 24 recommended)
- Python + Pillow only if you want to regenerate the icon
- A Cloudflare account with a domain already added to Cloudflare

```powershell
npm install
npm start            # run in development
npm run dev          # run with --dev
```

Game paths, `cloudflare-config.json`, and tunnel runtime data live in the Electron
user-data folder (`%APPDATA%\Whacky Hub` on Windows), not in the install directory.
Do not commit them. Use `cloudflare-config.example.json` as a reference.

## Tunnel setup assistant

Open **Settings → Set Up Tunnel** (or accept the first-run prompt). The assistant:

1. verifies or installs `cloudflared`;
2. runs `cloudflared tunnel login`;
3. asks for your domain, tunnel name, tunnel hostname, hub hostname, and Worker name;
4. creates or reuses a named tunnel;
5. takes an API token with Cloudflare D1, DNS, Zone Read, Workers Routes Read,
   and Workers Scripts Edit permissions;
6. routes the tunnel hostname to the tunnel;
7. creates/finds the D1 database and the `tunnel_config` table;
8. deploys the bundled Worker and attaches the hub hostname;
9. saves `cloudflare-config.json`, restarts the tunnel daemon, and verifies it.

The tunnel hostname and hub hostname must be different. For example:

```text
Domain:          example.com
Tunnel hostname: tunnel.example.com   # points to the active local game
Hub hostname:    example.com          # or play.example.com, serves the join page
```

The API token needs these permissions:

```text
Account / Workers Scripts: Edit
Account / D1: Edit
Zone / Workers Routes: Read
Zone / DNS: Edit
Zone / Zone: Read
```

The assistant writes these keys to `cloudflare-config.json`:

| key               | meaning                                                        |
| ----------------- | -------------------------------------------------------------- |
| `AccountId`       | Cloudflare account ID                                           |
| `ApiToken`        | token used for Worker, D1, and DNS API calls                    |
| `D1DatabaseId`    | shared D1 database ID                                           |
| `Domain`          | canonical Cloudflare zone, e.g. `example.com`                   |
| `HubHostname`     | public hostname for the Worker, e.g. `example.com`              |
| `TunnelName`      | named tunnel, e.g. `whacky-hub`                                 |
| `TunnelUUID`      | tunnel UUID                                                    |
| `TunnelHostname`  | hostname routed to the tunnel, e.g. `tunnel.example.com`        |
| `CredentialsFile` | `~/.cloudflared/<uuid>.json`                                   |
| `WorkerName`      | deployed Worker script name                                    |
| `WorkerHash`      | SHA-256 of the last deployed Worker bundle                      |
| `ZoneId`          | Cloudflare zone ID for the hub hostname                         |
| `ZoneName`        | Cloudflare zone name                                            |

The daemon derives the tunnel hostname from `TunnelHostname`, falling back to
`tunnel.<Domain>` and then `TUNNEL_HOSTNAME`.

## Worker deployment

Worker deployment is a one-time step per Worker version. Use the wizard, or open
**Settings → Deploy Worker** after changing the bundled Worker. The launcher records
the deployed hash and shows “update available” when the local `worker.js` differs.

`worker.js` is generated from `build-worker.ps1`, which embeds `hub.html` and
`favicon.ico`. Do not hand-edit `worker.js`.

```powershell
npm run build-worker       # regenerate worker.js
npx wrangler deploy        # optional manual deploy using wrangler.toml
```

Replace the placeholders in `wrangler.toml` locally before using Wrangler.

## What the Worker does

- Serves the hub join page (`/`, `/hub`) and a no-game online page (`/offline`).
- Exposes `/status`, `/api/active-game`, `/api/public-games`, `/api/check-room`.
- Reads active game and tunnel details from D1 table `tunnel_config`.
- Reverse-proxies everything else to the active host's tunnel, including WebSockets.
- Serves a generic offline/reconnect page when no tunnel is live.

## Game registry

Defined inline in the Worker source (`GAMES`):

| id      | name         |
| ------- | ------------ |
| `dub`   | Whacky Dub   |
| `pedia` | Whackypedia  |
| `pics`  | Whacky Pics  |
| `tube`  | Whacky Tube  |

Only the `id` is used for routing. Names and emojis are not shown to players.

## D1

The default template uses database name `whacky-hub-tunnel`, binding `DB`, with a
single key/value table `tunnel_config` (see `migrations/`):

| key          | meaning                                      |
| ------------ | -------------------------------------------- |
| `tunnel_url` | active host's cloudflared URL                |
| `tunnel_host`| Host header to send to the tunnel            |
| `game`       | active game ID                               |
| `domain`     | canonical domain used for redirects          |

## Building the Windows installer

```powershell
npm run pack         # unpacked build -> dist/win-unpacked/
npm run dist         # NSIS installer -> dist/Whacky-Hub-Setup-<version>.exe
```

`pack` and `dist` fetch the latest `cloudflared.exe` into `vendor/` and bundle it.
The fetch script checks the published SHA-256, so stale binaries are replaced. Set
`SKIP_CLOUDFLARED=1` to build without it, or pass `--force` to redownload anyway.

The installer is per-user, allows choosing the install directory, and creates
Desktop/Start Menu shortcuts. No code-signing certificate is configured, so Windows
SmartScreen may warn on first run.

## Auto-update

The app checks GitHub Releases on startup and can also check manually from
**Settings → Updates**. This uses `electron-updater` with the public repository
`raphalguul/whacky-hub`.

When a new version is found you can:

- **Update now** — download and install it;
- **Ignore this version** — skip that exact version until a newer version exists;
- **Not now** — prompt again on the next startup.

A manual check always shows a skipped version again with an **Install now** option.

For local updater testing, set `WHACKY_HUB_TEST_UPDATES=1` before `npm start`; otherwise
update checks are skipped in development.

To publish a release:

1. bump `version` in `package.json`;
2. commit and push a tag such as `v1.3.0`;
3. `.github/workflows/release.yml` builds the Worker, fetches `cloudflared`, builds
   the NSIS installer, and uploads the installer plus `latest.yml` to the release.

`GH_TOKEN` is only used in CI. Never put a GitHub token in the repository.

## License

MIT. See `LICENSE`.
