# Rarely Asked Questions

## How can I play WhackySuite games with this app?

You need to download the games separately (once they're made available). This app only allows you to set up a tunnel via Cloudflare and launch the games you have already installed.

## Do I need this app to play WhackySuite games?

No. You can launch WhackySuite games standalone just fine. However, if you don't use the WhackyHub, you will have to provide your own way of forwarding localhost:3000 to the website where you want players to connect remotely.

## Do I need a Cloudflare account to use this app?

If you want to host games on a Cloudflare domain, you will need an account and a domain. The app can help you set it up so that your local server can tunnel to that domain. The app does not provide an account nor a domain.

## What is Build Launch Mode?

If you have downloaded and installed a release build of a WhackySuite game, you can point WhackyHub to the executable file thereof. The hub will launch the game from there. This is the recommended way of launching the games.

## What is Code Launch Mode?

If you have downloaded the source code of a WhackySuite game, you can point WhackyHub to the directory that contains the code. If all the requirements are met, the hub can launch the game from there. This is primarily intended for users who are actively making changes to the code before launching.

## I am on Linux, MacOS, Android, Windows XP etc. - who can help me with my problem?

Probably not me. The WhackySuite is developed and tested under Windows 10. I lack the expertise and the testing equipment to solve platform-specific problems. You can open an issue, but I'd be very pessimistic.