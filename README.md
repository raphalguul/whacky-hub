# WhackyHub

WhackyHub is a launcher for hosting a few local multiplayer games online. It starts the game on your machine, opens a Cloudflare Tunnel, and gives friends a link to join through your public hub page.

Only the **host** needs WhackyHub. Players just open the hub link.

**[❓ RAQ](RAQ.md)** • **[🐛 Report a Bug](../../issues)**

## Supported games

- WhackyDub
- Whackypedia
- InstaWhack
- WhackyTube
- Would I Lie To You?

If the game has been released on github, I will link the repo here. You can pick and choose which games to install, the hub works either way.

## Install

1. Download `Whacky-Hub-Setup-<version>.exe` from the Releases page.
2. Run the installer. By default it installs to `C:\Games\WhackySuite\Whacky Hub` (administrator permission is required); you can choose a different folder. It creates Desktop/Start Menu shortcuts.
3. On first launch, open **Settings → Auto-Detect Installed Games** to find your installed WhackySuite games, then choose **Set Up Tunnel** and follow the assistant.

The installer is not code-signed, so Windows SmartScreen may warn on first run.

## First-time setup

You need a Cloudflare account with a domain added to Cloudflare. The setup assistant will:

- verify or install `cloudflared`;
- open Cloudflare login;
- create or reuse a named tunnel;
- route a tunnel hostname, e.g. `tunnel.example.com`;
- create or find the D1 database;
- deploy the hub Worker to a separate hostname, e.g. `example.com` or `play.example.com`;
- save the settings and start the tunnel service.

Create a Cloudflare API token with these permissions:

```text
Account / Workers Scripts: Edit
Account / D1: Edit
Zone / Workers Routes: Read
Zone / DNS: Edit
Zone / Zone: Read
```

The tunnel hostname and hub hostname must be different. The tunnel serves the active game; the hub serves the join page.

## Using it

- Choose a game and click **Start**.
- Games are launched from the installed build by default. If you run from source code, set the code folder under that game’s **Settings** button.
- Share the hub hostname with players. The hub switches them to whichever game is active.
- Click **Stop** when finished, or **Shutdown** (top right) to stop all games and the tunnel, free the hub ports, and quit Whacky Hub. If another program is still holding a port, you can choose to quit anyway or keep the hub open.

Game paths and Cloudflare credentials stay in `%APPDATA%\Whacky Hub`, not in the install folder.

## Updates

WhackyHub checks GitHub Releases on startup. You can install an update, skip that exact version until a newer one appears, or wait until next launch. You can also check manually under **Settings → Updates**.

## Credits

Thanks go to Abyss, Dib, Duke, Kimbo, Lazytown, Lox and many more who have helped me test this software in real-life scenarios. If you want to play WhackySuite games and maybe even want a sneak peek at new versions, join us on the [SJB discord](https://discord.com/channels/@me/1441607512024420556/1530236730920407070).

## AI Disclaimer

This project is largely based on clanker code. I am not an experienced programmer, just a guy who wanted this kind of software and got AI to make it. Apart from the code, there may also be some AI visuals included. These are intended as placeholders until I get around to draw something for real. If you object to the use of clanker assistance I suggest you do not download this software.

The use of AI is also the main reason why the Whacky project is free for anyone to use as long as that use it not being monetized (see below).

## License

WhackyHub is free to use, modify, and share for non-commercial purposes. Commercial use is not permitted: you may not sell it, include it in a paid product or service, or publish it (or a modified version) on a paid storefront such as Steam. See [`LICENSE`](https://github.com/raphalguul/whacky-hub?tab=License-1-ov-file) for the full terms.
