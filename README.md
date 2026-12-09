# Cabal Check — Check a Solana Token Before You Buy

A static web app (pure HTML/CSS/JS, no build step) for **Long Tail: a CoinGecko API Hackathon on Solana** — Consumer Apps track, Superteam Earn. Build window 1–15 Dec 2026, submit before **15 Dec 2026 23:59 UTC**.

Paste a token CA (contract address) → get a verdict **SAFE (≥70) / CAUTION (40–69) / AVOID (<40)** + a 0–100 score breakdown in plain English, plus a **Cabal Card**: which wallets trade the most in the last 300 trades.

## What makes it different from a regular rug checker

A regular rug checker stops at mint authority + liquidity. Cabal Check adds **wallet-frequency signals from pool trades** (C1–C3): one wallet making >10–20% of the last 300 trades, or the top-3 wallets combined making >25%, is a suspicious pattern — and that is what pulled BONK down from 76 (SAFE) to 66 (CAUTION) in our live test. The disclaimer is always shown: this is a trade-frequency signal, **not proof of a cabal** — CoinGecko provides no funding graph.

## How to run

```bash
cd cabal-check
python3 -m http.server 8000
# open http://localhost:8000
```

Or open `index.html` directly in a browser (fetching GeckoTerminal needs internet; some browsers restrict `fetch` from `file://`, so `http.server` is safer).

## How to use

1. Paste a token CA, press **Check Token** — or tap **📋 Paste** to paste the CA from your clipboard in one tap (it auto-runs when the clipboard holds a valid Solana address).
2. Or click an example: **BONK**, **Pippin**, **USDC (Solana)**, **Spider-Man** (a new meme from `new_pools`), or the 🎲 button to grab a random new meme.
3. **No CA? Use the Fresh from Pump.fun feed** below the checker: the newest Pump.fun launches, each already scored live with the same pipeline. Tap a row to run the full check — no pasting at all.
4. (Optional) Open **Data settings** to switch the provider to CoinGecko Pro and enter the Analyst key.

## No CA? Three faster ways (Pump.fun flow)

Copying a CA out of Pump.fun and pasting it here is friction. Three shortcuts:

1. **Fresh from Pump.fun feed** (on the homepage) — the newest Pump.fun tokens from `new_pools`, filtered to mints ending in `pump`, each scored live with the same scoring pipeline. Rows are scored **sequentially with an 8-second gap** (GeckoTerminal keyless rate-limits after ~10 rapid calls) and revealed progressively; a row that hits 429 shows **"Tap to check →"** instead of failing the feed. Tapping any row fills the CA and runs the full check (results are cached 60s, so a tap right after scoring reuses the feed's calls).
2. **Deep link** — `https://andrs0x-hue.github.io/cabal-check/?ca=<mint>` auto-fills the CA and runs the check on page load. Shareable anywhere (X, Telegram, Discord).
3. **Bookmarklet** — drag **"🕵️ Cabal Check this token"** (in the "Check straight from Pump.fun" card) to your bookmarks bar. On any `pump.fun/coin/<mint>` page, one click opens Cabal Check with that token already checked; on any other page it alerts "Open a Pump.fun coin page first". The bookmarklet is short, plain JS with no external requests:
   `javascript:(function(){var m=location.pathname.match(/\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})/);if(m){location.href='https://andrs0x-hue.github.io/cabal-check/?ca='+m[1];}else{alert('Open a Pump.fun coin page first — this bookmark works on pump.fun/coin/<CA>.');}})();`
   Install: drag the link to the bookmarks bar → open any Pump.fun coin page → click the bookmark. A **Copy bookmarklet** button copies the same code (paste it as a new bookmark's URL if drag-and-drop is awkward).

## Data architecture

One fetch layer in `app.js` (`apiFetch()`): the logical path is always `/networks/solana/...`, and each provider adds its own prefix + header.

| Mode (pick in the UI) | Base URL | Header | Key |
|---|---|---|---|
| GeckoTerminal — default, demo mode | `https://api.geckoterminal.com/api/v2` | — | not needed |
| CoinGecko Pro | `https://pro-api.coingecko.com/api/v3` | `x-cg-pro-api-key` | Hackathon Analyst key |
| CoinGecko Demo | `https://api.coingecko.com/api/v3` | `x-cg-demo-api-key` | Free Demo key |

Endpoints used (same on both hosts, only the `/onchain` prefix differs):

| # | Endpoint | Used for |
|---|---|---|
| 1 | `GET /networks/solana/tokens/{address}?include=top_pools` | Price, FDV, top pools + `pool_created_at`, `reserve_in_usd`, h24 buy/sell txns |
| 2 | `GET /networks/solana/tokens/{address}/info` | `mint_authority`, `freeze_authority`, GT Score, holder count + top_10/11_20/21_40/rest distribution, `developer_address`, `launchpad_details` |
| 3 | `GET /networks/solana/pools/{pool}/trades` | Last 300 trades of the largest pool: `kind`, `volume_in_usd`, `tx_from_address` |
| 4 | `GET /networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=24` | 24h drawdown |
| 5 | `GET /networks/solana/new_pools?include=base_token,dex` | 🎲 button for a new meme |
| 6 | `GET /networks/solana/tokens/{address}/top_holders` | **CoinGecko Pro/Demo only (Analyst+):** individual holders ranked 1–40 + %. Used for the real top-10 (summed % of ranks 1–10) in the concentration component, replacing the /info distribution bucket. GeckoTerminal mode: 401 — never called. |
| 7 | `GET /networks/solana/tokens/{address}/trades` | **CoinGecko:** sell pressure + cabal signals from trades across all pools (content equals pool trades). On failure → falls back to pool trades (#3). GeckoTerminal mode: 401 — uses pool trades directly. |

One token check = 4 calls (demo mode) or 5–6 calls (CoinGecko mode: +top_holders; token trades replace pool trades when they succeed). Results are cached for 60 seconds per token (in-memory). An API key is **never** sent to any server of ours (there is no server), never committed — the key field in the UI is only stored in `localStorage` if you tick "remember", otherwise the key only lives in memory while the page is open.

## Scoring 0–100 (a Cabal Check score, not a CoinGecko score)

Full detail + live evidence: [`../api-research.md`](../api-research.md) §9.

| # | Component | Weight | Short rules |
|---|---|---|---|
| 1 | Liquidity (summed reserve of top pools) | 20 | ≥$1M: 20 · $250k–1M: 16 · $100–250k: 12 · $25–100k: 8 · $5–25k: 4 · <$5k: 0 |
| 2 | Pool age (oldest top pool) | 15 | ≥90 d: 15 · 30–90 d: 12 · 7–30 d: 8 · 1–7 d: 4 · <24 h: 0 |
| 3 | Mint / freeze authority | 20 | Both `no`: 20 · either null: 8 · mint still live: hard cap 29 · only freeze live: hard cap 49 |
| 4 | Top-10 concentration | 20 | ≤20%: 20 … >70%: 0 · null: 0 · blue-chip adjustment (verified + holders >500k, penalty halved) · top-10 >60%: hard cap 59 · **CoinGecko mode: real top-10 from /top_holders (summed % of ranks 1–10), top-3 shown with Solscan links; on failure → fallback to the /info bucket** |
| 5 | Sell pressure (sell USD share, last 300 trades) | 15 | ≤45%: 15 · 45–55%: 11 · 55–65%: 7 · 65–75%: 3 · >75%: 0 · thin data: max 5 · **CoinGecko mode: from token /trades; demo mode: from pool trades** |
| 6 | Trust (GT Score + holders + verification) | 10 | GT ≥70: 5 · 50–70: 3 · <50: 1 · holders ≥100k: 3 · 10–100k: 2 · 1–10k: 1 · verified: 2 |

Cabal deductions (from pool trades): **C1** top-1 wallet >10% of trades: −10 (>20%: −15) · **C2** top-3 combined >25%: −10 · **C3** dev wallet among the top-3 traders: −10 · **C4** graduated but destination pool <$1,000: hard cap 29.

**Whitelist:** USDC, USDT, WSOL — their mint/freeze `"yes"` is by design (issuer), so it is not an automatic AVOID; liquidity/age/sell pressure are not scored and each gets full points, with an explanatory label in the UI.

**Deliberately NOT claimed:** "not a honeypot" (`is_honeypot` is always `unknown` on Solana), "dev still holds x%" (`developer_holding_percentage` was always 0.0 in testing). Top individual holders are **already available in CoinGecko Pro/Demo mode** via `/top_holders` (top-3 + Solscan links); in demo mode only the distribution bucket is shown.

## Live test results (9 Dec 2026, ~01:15 UTC, via keyless GeckoTerminal)

| Token | Score | Verdict | Notes |
|---|---|---|---|
| BONK `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | **66** | CAUTION | Subtotal 76, C1 −10 (wallet `MfDu…GVWa` 38/300 trades = 12.7%). Research expected ~56 — the gap is because C2 did not trigger (top-3 now 20.3% < 25%); verdict matches (CAUTION) |
| Pippin `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump` | **58** | CAUTION | Subtotal 83, C1 −15 + C2 −10 (the same wallet `MfDu…GVWa` with 118/300 = 39.3% of Pippin trades!), cap 59 not binding. Research expected 59 ✓ |
| USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | **94** | SAFE | Whitelist — every by-design component is explained in the UI. Higher than the research range (69–84) because the whitelist sell-pressure component counts as 15, not 0–15 |
| Spider-Man `HfSsLrJerYknhTVRjNMXo2gdtC8ofSgEAYJ6yaVhpzJQ` | **44** | CAUTION | New meme from `new_pools` (created 01:09:30Z, tested ~13 minutes later): liquidity $28.5k, age <1 day, no holder data. The Python reference score in the first minute was 39 (AVOID) — it rose to 44 as the sell share fell to ≤45% (15 points, was 11) and a GT Score appeared (1 point). New-meme data moves fast; a ~2-minute-old token like DCKY in the research still scores AVOID (~25). The 🎲 button in the app grabs a genuinely new meme at demo time |

Interesting find: wallet `MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa` is the top trader in **two** different pools (BONK and Pippin) — exactly the pattern the Cabal Card was designed to catch. Not proof of a cabal, but worth showing.

**CoinGecko Pro endpoint verification, 9 Dec 2026 08:40 WIB** (tested with the Analyst key by the team — no key is written or stored in this repo): `/top_holders` 200 — BONK rank 1 10.6207%, rank 2 9.4858%, rank 3 6.099% (`data.attributes.holders[]` contains rank/address/label/amount/percentage/value); token `/trades` 200 (content equals pool trades); `/holders_chart` 200. Megafilter 404 and token-level top_traders 404 on the paths tried — both are **not used** by this app. CoinGecko mode in the UI has not been tested end-to-end with a key (no key was used during development); the regression below uses keyless demo mode. Detail: [`../api-research.md`](../api-research.md) §13.

## How CoinGecko API is used

The CoinGecko API is the core of the product: every number (price, FDV, liquidity, pool age, mint/freeze, holder distribution, latest trades) comes from the Onchain endpoints above. Without CoinGecko data there is no score at all. The "Data by CoinGecko API" attribution appears in the footer and on every data view.

## How Solana is used

This product reads **Solana onchain data only**: token mints, Solana DEX pools (Orca, Raydium, Pump.fun), trades in Solana pools, and Solana wallet addresses (Solscan link on every wallet). No other chain is supported.

## Files

- `index.html` — UI structure (English)
- `app.js` — fetch layer + scoring §9 + rendering (no dependencies)
- `styles.css` — styling (dark, mobile-first)
- `.env.example` — empty env template (no real key)
- `../api-research.md` — endpoint research + live evidence + scoring
- Repo: https://github.com/andrs0x-hue/cabal-check (public)

## Not done yet

- Not yet submitted to Superteam (deadline 15 Dec 2026 23:59 UTC). Analyst key: claim form submitted 9 Dec 08:39 WIB; the email with the key is awaited at andrs0x@gmail.com (access ends 31 Dec 2026).
- `/top_holders` is implemented + its response shape verified live 9 Dec 08:40 WIB (see §13 in api-research.md). `/holders_chart` verified 200 but not yet used in the UI (enhancement C5). Token-level `/top_traders` and megafilter returned 404 on the paths tried — not used.
