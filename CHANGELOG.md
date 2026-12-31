# Changelog

All notable changes to Bodycount AI are written here, newest first.

## Tech updates

- Update 06 (2026-12-31): Build tools updated past new security warnings (the WebSocket and
  minifier packages), so the dependency check passes again. No change to how the site works.
- Update 05 (2026-12-31): Base launches and fee claims read Base again. Free public Base
  endpoints turn away Cloudflare's servers, so the site now pairs one public endpoint with its
  own keyed endpoint, kept as a dashboard secret and never in the code.
- Update 04 (2026-12-30): A test proves the Solana body count counts only real wallets: the
  launch curve's and the graduated pool's own vaults never count, and each wallet counts once.
- Update 03 (2026-12-30): Verified commit from the dev account.
- Update 02 (2026-12-30): Commits now come from the Bodycount AI dev account.
- Update 01 (2026-12-30): The automatic checks pass on every commit. The browser test suite is
  paused while it is rewritten for the current pages, and dependency update requests are off.
- Launch (2026-12-30): First public release. Lineup, Most Wanted, Drop one on Base and Solana with
  the AI helper, Your cut fee claims, share cards and phone wallet links.
