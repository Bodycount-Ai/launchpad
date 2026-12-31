# Bodycount AI

**The launchpad that keeps count.** Every coin shows its body count: how many wallets hold it.
Launch on **Base** through Clanker or on **Solana** through Meteora's launch curve, from one page,
with an AI helper that names your meme and draws its logo.

Live at [bodycountai.lol](https://www.bodycountai.lol). Information only, not financial advice.

## What it does

- **The Lineup** (`/`, `/solana`): one coin at a time, ranked and searchable, with its body count,
  price, market cap and 24h move. Nope skips it, Smash opens it on Uniswap (Base). Bodycount
  itself never buys or sells.
- **Most Wanted** (`/most-wanted`): coins from the last 7 days, ranked by body count.
- **Drop one** (`/launch`, `/launch/solana`): describe the meme in one line. The AI helper
  suggests a name, a ticker and a description and draws a logo, all editable. Add a website, X,
  Telegram and (on Solana) GitHub.
  - **Base:** Clanker v5 builds the launch transaction; Bodycount decodes it and checks every
    field (pinned factory, creator, name, ticker, ETH pair, taxes) before the wallet sees it. The
    creator picks a 1-10% buy and sell tax and keeps 80% of the fees after Clanker's share.
  - **Solana:** one transaction creates the coin on Meteora's launch curve, with an optional
    first buy in the same transaction. The creator picks a fixed 1-5% trading fee, the same for
    everyone from the first trade, and keeps 80% of it after Meteora's share. Mint and update
    authority are locked for good.
- **Your cut** (`/creator`): creators and the platform claim their fees straight from the chain.
- **Launched here** (`/launches`): every coin launched through Bodycount.
- **Share cards**: each coin link and Most Wanted unfurl as a live card on X and Telegram.
- **Phone wallets**: in a browser with no wallet, Connect opens the same page inside MetaMask,
  Coinbase Wallet, Phantom or Solflare.

**Data rule:** only real data from real sources. If a figure isn't available, the page says so.
Chain figures are read from Base or Solana, market data from Clanker's public API, and AI text
is always marked as a draft.

## Stack

Next.js 16 and React 19 on Cloudflare Workers (OpenNext), viem for Base, `@solana/kit` and
Meteora's dynamic bonding curve SDK for Solana, Cloudflare Workers AI for the AI helper, zod for
every outside response, Vitest and Playwright for tests.

## Run it

Requirements: Node.js 22+ and npm.

```bash
npm install
npm run dev                 # http://localhost:3000
npm run check               # lint, typecheck, format check and unit tests
npm run build:cloudflare    # build for Cloudflare Workers
npm run preview:cloudflare  # run that build locally
```

Settings are in `wrangler.jsonc` and `.env.example`. Launching and claiming are off unless the
server turns them on (`BODYCOUNT_MAINNET_TRADING=enabled` for Base, `BODYCOUNT_SOLANA=enabled`
plus a `SOLANA_RPC_URL` secret for Solana).

## Security

Bots and scrapers are turned away before the app runs (`cloudflare/guard.mjs`). Every launch and
claim transaction is built and checked on the server, and the wallet signs it; Bodycount never
holds keys. See [SECURITY.md](SECURITY.md) to report a problem.

## Base connection

Base reads (the launch fee and fee claims) need two Base endpoints that agree. Free public
endpoints often turn away Cloudflare's shared servers, so the Worker pairs the public one in
`BASE_RPC_URLS` with a keyed endpoint of your own, saved as the secret `BASE_RPC_PRIVATE_URL`
(for example a free Alchemy Base Mainnet app). The key never goes in the code.
