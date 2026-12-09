/* ============================================================================
   Cabal Check — pre-swap token check for Solana (Long Tail Hackathon)
   Static app, no build step. Primary data source: keyless GeckoTerminal
   (api.geckoterminal.com/api/v2). The fetch layer is ready to switch to
   CoinGecko Pro (pro-api.coingecko.com/api/v3/onchain + header
   x-cg-pro-api-key) once the Analyst key is available — just change the
   provider in the UI. In CoinGecko mode (+key), the app also calls
   /top_holders (real top-10 from individual holders ranked 1–10) and token
   /trades for sell pressure; both fall back silently to the /info
   distribution and pool trades on failure — so GeckoTerminal mode keeps
   working with no regressions.
   Scoring: see scoreToken() — implementation of §9 in api-research.md.
   ========================================================================== */
'use strict';

/* ---------------- Whitelist: tokens whose mint/freeze is by design ----------- */
const WHITELIST = {
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { label: 'USDC', issuer: 'Circle' },
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb': { label: 'USDT', issuer: 'Tether' },
  'So11111111111111111111111111111111111111112': { label: 'WSOL', issuer: 'Wrapped SOL' },
};

/* ---------------- Provider / fetch layer ---------------------------------- */
/* One fetch layer: the logical path is always "/networks/solana/..." — each provider
   adds its own prefix + header. */
const PROVIDERS = {
  geckoterminal: {
    label: 'GeckoTerminal (no key)',
    base: 'https://api.geckoterminal.com/api/v2',
    prefix: '',
    headerName: null,
  },
  'coingecko-pro': {
    label: 'CoinGecko Pro (Analyst key)',
    base: 'https://pro-api.coingecko.com/api/v3',
    prefix: '/onchain',
    headerName: 'x-cg-pro-api-key',
  },
  'coingecko-demo': {
    label: 'CoinGecko Demo key',
    base: 'https://api.coingecko.com/api/v3',
    prefix: '/onchain',
    headerName: 'x-cg-demo-api-key',
  },
};

const CACHE_TTL_MS = 60 * 1000; // CoinGecko itself caches info ~60 seconds
const cache = new Map(); // key -> { at, data }
let memoryKey = ''; // key lives only in memory unless the user ticks "remember"

const $ = (id) => document.getElementById(id);

function getApiKey() {
  const input = $('apikey').value.trim();
  if (input) return input;
  if (memoryKey) return memoryKey;
  try { return localStorage.getItem('cabalcheck.cgkey') || ''; } catch (e) { return ''; }
}

function persistKeyIfWanted() {
  const input = $('apikey').value.trim();
  try {
    if ($('remember-key').checked && input) localStorage.setItem('cabalcheck.cgkey', input);
    else localStorage.removeItem('cabalcheck.cgkey');
  } catch (e) { /* localStorage unavailable — key stays in memory */ }
  memoryKey = input;
}

async function apiFetch(logicalPath, params) {
  const providerKey = $('provider').value;
  const provider = PROVIDERS[providerKey];
  const url = new URL(provider.base + provider.prefix + logicalPath);
  if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const cacheKey = providerKey + '|' + url.toString();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  const headers = { Accept: 'application/json' };
  if (provider.headerName) {
    const key = getApiKey();
    if (key) headers[provider.headerName] = key;
  }
  const res = await fetch(url.toString(), { headers });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

/* ---------------- Helpers -------------------------------------------------- */
const usd = (n, digits) => n == null || isNaN(n) ? '—' : '$' + Number(n).toLocaleString('en-US', {
  minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 0,
});
const usdCompact = (n) => n == null || isNaN(n) ? '—' : '$' + Intl.NumberFormat('en-US', {
  notation: 'compact', maximumFractionDigits: 2,
}).format(Number(n));
const pct = (n, digits) => n == null || isNaN(n) ? '—' : Number(n).toFixed(digits ?? 1) + '%';
const shortAddr = (a) => !a ? '—' : a.length <= 12 ? a : a.slice(0, 6) + '…' + a.slice(-4);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const solscanToken = (a) => 'https://solscan.io/token/' + a;
const solscanAccount = (a) => 'https://solscan.io/account/' + a;
const fmtInt = (n) => n == null ? '—' : Number(n).toLocaleString('en-US');

function ageLabel(iso) {
  if (!iso) return 'unknown';
  const mins = (Date.now() - new Date(iso).getTime()) / 60000;
  if (mins < 1) return 'just now';
  if (mins < 60) return Math.floor(mins) + ' min';
  if (mins < 1440) return (mins / 60).toFixed(1) + ' h';
  return (mins / 1440).toFixed(1) + ' days';
}
function ageDays(iso) {
  if (!iso) return 0;
  return (Date.now() - new Date(iso).getTime()) / 86400000;
}
function fmtScore(n) { return Number.isInteger(n) ? String(n) : n.toFixed(1); }

/* ---------------- Data fetching -------------------------------------------- */
async function fetchTokenData(address) {
  // 2 parallel calls: token (+top pools) and info. Then pool trades + OHLCV.
  const [tokenRes, infoRes] = await Promise.all([
    apiFetch('/networks/solana/tokens/' + address, { include: 'top_pools' }),
    apiFetch('/networks/solana/tokens/' + address + '/info'),
  ]);
  const token = tokenRes.data.attributes;
  const info = infoRes.data.attributes;
  const pools = (tokenRes.included || [])
    .filter((p) => p.type === 'pool')
    .map((p) => p.attributes)
    .sort((a, b) => (parseFloat(b.reserve_in_usd) || 0) - (parseFloat(a.reserve_in_usd) || 0));
  // Pool id (address) is in included[].id? In GT, pool id = "solana_<address>".
  const poolIds = (tokenRes.included || [])
    .filter((p) => p.type === 'pool')
    .map((p) => ({ id: p.id, address: p.attributes.address, reserve: parseFloat(p.attributes.reserve_in_usd) || 0 }))
    .sort((a, b) => b.reserve - a.reserve);

  const isWl = !!WHITELIST[address];
  let trades = null, tradesSource = 'none';
  let ohlcv = null;
  let topHolders = null; // { top10, top3[], count } — CoinGecko mode only
  const providerKey = $('provider').value;
  const isCoinGecko = providerKey !== 'geckoterminal';
  if (!isWl) {
    // CoinGecko-exclusive endpoints (Analyst+): /top_holders + token /trades.
    // Both are called in parallel; failure (401/404) = silent fallback to
    // the /info distribution and pool trades — demo mode never calls them.
    if (isCoinGecko) {
      await Promise.all([
        (async () => {
          try {
            const th = await apiFetch('/networks/solana/tokens/' + address + '/top_holders');
            const holders = (th.data && th.data.attributes && th.data.attributes.holders) || [];
            const sorted = holders.slice().sort((a, b) => (a.rank || 0) - (b.rank || 0));
            if (sorted.length) {
              topHolders = {
                top10: sorted.slice(0, 10).reduce((s, h) => s + (parseFloat(h.percentage) || 0), 0),
                top3: sorted.slice(0, 3).map((h) => ({ address: h.address, percentage: parseFloat(h.percentage) || 0, rank: h.rank, label: h.label || null })),
                count: sorted.length,
              };
            }
          } catch (e) { topHolders = null; /* fallback to the /info distribution */ }
        })(),
        (async () => {
          try {
            const tr = await apiFetch('/networks/solana/tokens/' + address + '/trades');
            trades = (tr.data || []).map((t) => t.attributes);
            tradesSource = 'token trades';
          } catch (e) { trades = null; /* fallback to pool trades below */ }
        })(),
      ]);
    }
    if (!trades && poolIds.length) {
      const topPool = poolIds[0].address;
      try {
        const tr = await apiFetch('/networks/solana/pools/' + topPool + '/trades');
        trades = (tr.data || []).map((t) => t.attributes);
        tradesSource = 'pool trades';
      } catch (e) { trades = null; tradesSource = 'failed (' + (e.status || 'network') + ') — h24 fallback'; }
    }
    if (poolIds.length) {
      try {
        const oh = await apiFetch('/networks/solana/pools/' + poolIds[0].address + '/ohlcv/hour', { aggregate: 1, limit: 24 });
        ohlcv = oh.data && oh.data.attributes ? oh.data.attributes.ohlcv_list : null;
      } catch (e) { ohlcv = null; }
    }
  }
  return { token, info, pools, poolIds, trades, tradesSource, ohlcv, isWl, topHolders };
}

/* ---------------- Scoring — §9 api-research.md ---------------------------- */
/* All components can be computed from 4 base calls. Empty data = 0 points. */
function scoreToken(ctx) {
  const { token, info, pools, trades, isWl } = ctx;
  const caps = [];       // { cap, why }
  const deductions = []; // { code, pts, why }
  const comp = {};       // key -> { pts, max, why }

  /* 1. Liquidity (20) — summed reserve_in_usd of top pools */
  const liq = pools.reduce((s, p) => s + (parseFloat(p.reserve_in_usd) || 0), 0);
  if (isWl) {
    comp.liq = { pts: 20, max: 20, why: 'Whitelist stablecoin/wrapped — liquidity is not scored (it is always there).' };
  } else {
    const pts = liq >= 1e6 ? 20 : liq >= 250e3 ? 16 : liq >= 100e3 ? 12 : liq >= 25e3 ? 8 : liq >= 5e3 ? 4 : 0;
    comp.liq = { pts, max: 20, why: 'Total top-pool reserve ' + usd(liq) + '. Under $5k = 0 — a pool that small can be drained by a single trade.' };
  }

  /* 2. Pool age (15) — oldest top pool */
  const createdDates = pools.map((p) => p.pool_created_at).filter(Boolean);
  const age = createdDates.length ? Math.max(...createdDates.map(ageDays)) : 0;
  if (isWl) {
    comp.age = { pts: 15, max: 15, why: 'Whitelist — pool age is not scored.' };
  } else {
    const pts = age >= 90 ? 15 : age >= 30 ? 12 : age >= 7 ? 8 : age >= 1 ? 4 : 0;
    comp.age = { pts, max: 15, why: 'Oldest pool is ' + ageLabel(createdDates.sort()[0]) + ' old. Under 24 hours = 0 — a newborn token has proven nothing yet.' };
  }

  /* 3. Mint / freeze authority (20) */
  const mint = info.mint_authority, freeze = info.freeze_authority;
  if (isWl) {
    comp.auth = { pts: 20, max: 20, why: 'Mint/freeze are controlled by the issuer (' + WHITELIST[ctx.address].issuer + ') — by design, not a backdoor. Not an automatic AVOID.' };
  } else if (mint !== 'no' && mint != null) {
    comp.auth = { pts: 0, max: 20, why: 'Mint authority is STILL LIVE (' + shortAddr(mint) + ') — the owner can mint new tokens at any time.' };
    caps.push({ cap: 29, why: 'mint authority still live' });
  } else if (freeze !== 'no' && freeze != null) {
    comp.auth = { pts: 8, max: 20, why: 'Freeze authority is still live (' + shortAddr(freeze) + ') — the owner can freeze tokens in your wallet.' };
    caps.push({ cap: 49, why: 'freeze authority still live' });
  } else if (mint == null || freeze == null) {
    comp.auth = { pts: 8, max: 20, why: 'Mint/freeze unknown (null data) — not treated as safe, only 8 points.' };
  } else {
    comp.auth = { pts: 20, max: 20, why: 'Mint & freeze authority are both disabled — nobody can mint or freeze tokens.' };
  }

  /* 4. Top-10 concentration (20) — best source: CoinGecko /top_holders
     (summed % of individual holders ranked 1–10). Fallback: /info distribution bucket. */
  const dist = (info.holders && info.holders.distribution_percentage) || {};
  let top10 = null, top10Source = null;
  if (ctx.topHolders && ctx.topHolders.top10 != null) {
    top10 = ctx.topHolders.top10;
    top10Source = 'CoinGecko top_holders (summed % of holders ranked 1–10)';
  } else if (dist.top_10 != null) {
    top10 = parseFloat(dist.top_10);
    top10Source = '/info distribution bucket (top_10)';
  }
  const holdersN = info.holders ? info.holders.count : null;
  let top10pts = 0, top10why;
  if (top10 == null) {
    top10why = 'No holder distribution data — empty data = 0, not "not scored".';
  } else {
    const base = top10 <= 20 ? 20 : top10 <= 30 ? 16 : top10 <= 40 ? 12 : top10 <= 50 ? 8 : top10 <= 70 ? 4 : 0;
    top10pts = base;
    top10why = 'Top-10 holders own ' + pct(top10) + ' of supply. Source: ' + top10Source + '.';
    if (info.gt_verified && holdersN && holdersN > 500000) {
      top10pts = 20 - (20 - base) / 2;
      top10why += ' Blue-chip adjustment: over 500k holders and verified — most top holders are exchange hot wallets, not a cabal.';
    }
  }
  comp.top10 = { pts: top10pts, max: 20, why: top10why };
  if (top10 != null && top10 > 60) caps.push({ cap: 59, why: 'top-10 own > 60% (max CAUTION)' });

  /* 5. Sell pressure (15) — sell USD share of the last 300 pool trades */
  let sellInfo = { buyUsd: 0, sellUsd: 0, buys: 0, sells: 0, n: 0, share: null, thin: false, fallback: false, source: ctx.tradesSource || null };
  if (isWl) {
    comp.sell = { pts: 15, max: 15, why: 'Stablecoin/wrapped — sell pressure is not scored (price is pegged).' };
  } else {
    const txns = (pools[0] && pools[0].transactions && pools[0].transactions.h24) || {};
    const h24n = (txns.buys || 0) + (txns.sells || 0);
    if (trades && trades.length) {
      for (const t of trades) {
        const v = parseFloat(t.volume_in_usd) || 0;
        if (t.kind === 'buy') { sellInfo.buyUsd += v; sellInfo.buys++; }
        else if (t.kind === 'sell') { sellInfo.sellUsd += v; sellInfo.sells++; }
      }
      sellInfo.n = trades.length;
      const tot = sellInfo.buyUsd + sellInfo.sellUsd;
      sellInfo.share = tot > 0 ? (sellInfo.sellUsd / tot) * 100 : 0;
    } else {
      sellInfo.fallback = true;
      sellInfo.buys = txns.buys || 0; sellInfo.sells = txns.sells || 0;
      const tot = sellInfo.buys + sellInfo.sells;
      sellInfo.share = tot > 0 ? (sellInfo.sells / tot) * 100 : null;
    }
    let pts;
    if (sellInfo.share == null) pts = 0;
    else pts = sellInfo.share <= 45 ? 15 : sellInfo.share <= 55 ? 11 : sellInfo.share <= 65 ? 7 : sellInfo.share <= 75 ? 3 : 0;
    sellInfo.thin = h24n < 50 || (trades && trades.length < 30);
    if (sellInfo.thin) pts = Math.min(pts, 5);
    if (!trades && !h24n) pts = 0;
    comp.sell = {
      pts, max: 15,
      why: sellInfo.share == null ? 'No trades at all — 0 points.'
        : 'Sell share ' + pct(sellInfo.share) + (sellInfo.fallback ? ' (fallback: h24 buy/sell count ratio, because trades could not be fetched).' : ' from the last ' + sellInfo.n + ' trades (' + (sellInfo.source || 'pool trades') + ', measured in USD, not trade count).')
        + (sellInfo.thin ? ' Thin data (h24 transactions < 50 or trades < 30) — this component is capped at 5.' : ''),
    };
  }

  /* 6. Kepercayaan / kematangan (10) — GT Score + holder + verifikasi */
  const gt = info.gt_score;
  const gtPts = gt == null ? 0 : gt >= 70 ? 5 : gt >= 50 ? 3 : 1;
  const hPts = !holdersN ? 0 : holdersN >= 100000 ? 3 : holdersN >= 10000 ? 2 : holdersN >= 1000 ? 1 : 0;
  const vPts = info.gt_verified ? 2 : 0;
  comp.trust = {
    pts: gtPts + hPts + vPts, max: 10,
    why: 'GT Score ' + (gt == null ? 'none' : gt.toFixed(1)) + ' (' + gtPts + ' pts) + ' + fmtInt(holdersN) + ' holders (' + hPts + ') + ' + (info.gt_verified ? 'verified on GeckoTerminal (2).' : 'not verified (0).'),
  };

  /* Cabal signals C1–C3 from pool trades */
  let walletStats = null;
  if (trades && trades.length) {
    const counts = {};
    for (const t of trades) {
      const w = t.tx_from_address;
      if (w) counts[w] = (counts[w] || 0) + 1;
    }
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const n = trades.length;
    const top1share = ranked.length ? (ranked[0][1] / n) * 100 : 0;
    const top3share = ranked.slice(0, 3).reduce((s, r) => s + r[1], 0) / n * 100;
    walletStats = { ranked: ranked.slice(0, 3), n, top1share, top3share };
    if (top1share > 20) deductions.push({ code: 'C1', pts: -15, why: 'Wallet ' + shortAddr(ranked[0][0]) + ' made ' + pct(top1share) + ' of the last ' + n + ' trades (> 20%).' });
    else if (top1share > 10) deductions.push({ code: 'C1', pts: -10, why: 'Wallet ' + shortAddr(ranked[0][0]) + ' made ' + pct(top1share) + ' of the last ' + n + ' trades (> 10%).' });
    if (top3share > 25) deductions.push({ code: 'C2', pts: -10, why: 'Top-3 wallets combined made ' + pct(top3share) + ' of the last ' + n + ' trades (> 25%).' });
    const dev = info.developer_address;
    if (dev && n >= 30 && ranked.slice(0, 3).some((r) => r[0] === dev)) {
      deductions.push({ code: 'C3', pts: -10, why: 'This token\'s developer wallet is among the top-3 most active traders — the dev is trading it themselves.' });
    }
  }

  /* C4: graduated but dead */
  const lp = info.launchpad_details || {};
  if (lp.completed && pools.length && (parseFloat(pools[0].reserve_in_usd) || 0) < 1000) {
    caps.push({ cap: 29, why: 'graduated but the destination pool is < $1,000 (graduated-but-dead)' });
    deductions.push({ code: 'C4', pts: 0, why: 'Graduated 100% but the destination pool is only ' + usd(parseFloat(pools[0].reserve_in_usd) || 0) + ' — it migrated and then died on arrival.' });
  }

  const subtotal = Object.values(comp).reduce((s, c) => s + c.pts, 0);
  let total = Math.max(0, subtotal + deductions.reduce((s, d) => s + d.pts, 0));
  const appliedCaps = [];
  for (const c of caps) {
    if (total > c.cap) { total = c.cap; appliedCaps.push(c); }
  }
  const verdict = total >= 70 ? 'SAFE' : total >= 40 ? 'CAUTION' : 'AVOID';
  return { total, verdict, comp, deductions, caps: appliedCaps, sellInfo, walletStats, liq, age, top10, holdersN, topHolders: ctx.topHolders || null };
}

/* ---------------- Render --------------------------------------------------- */
function verdictSentence(r, ctx) {
  const { token, info } = ctx;
  if (r.verdict === 'SAFE') return 'The data looks healthy so far: ' + (ctx.isWl ? 'whitelisted token (stablecoin/wrapped) with deep liquidity and many holders.' : 'enough liquidity, authorities disabled, and no suspicious trading pattern.');
  if (r.verdict === 'CAUTION') {
    const reasons = [];
    if (r.deductions.length) reasons.push(r.deductions.map((d) => d.code).join(' + ') + ' — a wallet dominates trading');
    if (r.top10 != null && r.top10 > 50) reasons.push('top-10 holders own ' + pct(r.top10));
    if (r.sellInfo.share != null && r.sellInfo.share > 55) reasons.push('sell pressure ' + pct(r.sellInfo.share));
    if (r.age < 7) reasons.push('pool is still very young');
    return 'Tradable, but don\'t go big: ' + (reasons.join('; ') || 'several factors below standard') + '.';
  }
  const reasons = [];
  if (r.liq < 5000) reasons.push('liquidity is only ' + usd(r.liq));
  if (r.age < 1) reasons.push('pool is under 24 hours old');
  if (r.top10 == null) reasons.push('no holder data at all');
  else if (r.top10 > 60) reasons.push('top-10 own ' + pct(r.top10));
  if (r.caps.some((c) => c.why.includes('graduated'))) reasons.push('graduated but the pool is dead');
  return 'Don\'t buy yet: ' + (reasons.join('; ') || 'score below 40 from the available data') + '.';
}

function render(ctx, r) {
  const { token, info, pools, trades, ohlcv, isWl, address } = ctx;
  const card = $('verdict-card');
  card.className = 'card verdict-card ' + r.verdict.toLowerCase();
  $('token-symbol').textContent = token.symbol || '???';
  $('token-name').textContent = token.name || 'Unknown token';
  $('token-mint').textContent = address + ' · ' + (info.gt_verified ? '✅ Verified on GeckoTerminal' : 'Not verified');
  $('verdict-reason').textContent = verdictSentence(r, ctx);
  $('score-num').textContent = fmtScore(r.total);
  const vl = $('verdict-label');
  vl.textContent = r.verdict;
  vl.className = 'verdict-label ' + r.verdict.toLowerCase();
  $('mode-badge').textContent = 'Mode: ' + PROVIDERS[$('provider').value].label + ' · 60s cache · checked ' + new Date().toLocaleTimeString('en-US');

  /* Overview */
  const fdv = parseFloat(token.fdv_usd) || parseFloat(token.market_cap_usd) || null;
  const topPool = pools[0];
  const dd = (() => {
    if (!ohlcv || !ohlcv.length) return null;
    const closes = ohlcv.map((c) => c[4]);
    const highs = ohlcv.map((c) => c[2]);
    const maxH = Math.max(...highs);
    const last = closes[closes.length - 1];
    return ((last - maxH) / maxH) * 100;
  })();
  $('overview').innerHTML = [
    ['Price', token.price_usd ? '$' + Number(token.price_usd).toLocaleString('en-US', { maximumSignificantDigits: 6 }) : '—', 'vs USD'],
    ['FDV / Market cap', fdv ? usdCompact(fdv) : '—', 'fully diluted'],
    ['Top pool liquidity', topPool ? usd(parseFloat(topPool.reserve_in_usd) || 0) : '—', topPool ? esc(topPool.name || '') : ''],
    ['Oldest pool age', pools.length ? ageLabel(pools.map((p) => p.pool_created_at).filter(Boolean).sort()[0]) : '—', pools.length + ' top pools tracked'],
    ['Mint authority', info.mint_authority === 'no' ? '✅ Disabled' : info.mint_authority == null ? '❓ Unknown' : '⚠️ STILL LIVE', isWl ? 'Whitelist — by design' : ''],
    ['Freeze authority', info.freeze_authority === 'no' ? '✅ Disabled' : info.freeze_authority == null ? '❓ Unknown' : '⚠️ STILL LIVE', isWl ? 'Whitelist — by design' : ''],
    ['Holders', fmtInt(r.holdersN), 'GT Score ' + (info.gt_score == null ? '—' : info.gt_score.toFixed(1))],
    ['24h drawdown', dd == null ? '—' : pct(dd), dd == null ? 'Pool OHLCV unavailable' : 'from the highest high of the last 24 hours'],
  ].map(([k, v, s]) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + esc(s || '') + '</div></div>').join('');

  /* Breakdown */
  const labels = {
    liq: '💧 Liquidity', age: '⏳ Pool age', auth: '🔐 Mint / freeze authority',
    top10: '🐋 Top-10 concentration', sell: '📉 Sell pressure', trust: '🛡️ Trust & maturity',
  };
  $('breakdown').innerHTML = Object.entries(r.comp).map(([key, c]) => {
    const frac = c.max ? c.pts / c.max : 0;
    const cls = frac >= 0.7 ? 'good' : frac >= 0.4 ? 'warn' : 'bad';
    return '<div class="factor"><div class="factor-head"><span>' + labels[key] + '</span><b>' + fmtScore(c.pts) + ' / ' + c.max + '</b></div>'
      + '<div class="bar"><div class="' + cls + '" style="width:' + Math.round(frac * 100) + '%"></div></div>'
      + '<p>' + esc(c.why) + '</p></div>';
  }).join('') + (r.caps.length
    ? '<p class="small" style="margin-top:10px">⛔ <strong>Hard cap active:</strong> ' + r.caps.map((c) => 'max ' + c.cap + ' (' + esc(c.why) + ')').join('; ') + '</p>' : '');

  /* Cabal card */
  const ws = r.walletStats;
  $('cabal-n').textContent = ws ? ws.n : '—';
  let cabalHtml = '';
  if (!ws) {
    cabalHtml = '<p class="muted">' + (isWl ? 'Whitelisted token — the cabal card is not scored for stablecoins/wrapped tokens.' : 'No pool trade data to analyze.') + '</p>';
  } else {
    cabalHtml = '<table><tr><th>Wallet</th><th class="num">Trades</th><th class="num">% of ' + ws.n + ' trades</th><th></th></tr>'
      + ws.ranked.map(([addr, n], i) => '<tr><td class="mono">#' + (i + 1) + ' ' + shortAddr(addr) + '</td><td class="num">' + n + '</td><td class="num">' + pct((n / ws.n) * 100) + '</td>'
        + '<td><a href="' + solscanAccount(addr) + '" target="_blank" rel="noopener">Solscan ↗</a></td></tr>').join('')
      + '</table><p class="small muted">Top-3 combined: <strong>' + pct(ws.top3share) + '</strong> of the last ' + ws.n + ' trades.</p>';
  }
  $('cabal-body').innerHTML = cabalHtml;
  const realDeductions = r.deductions.filter((d) => d.pts !== 0);
  $('deductions').innerHTML = realDeductions.length
    ? realDeductions.map((d) => '<div class="deduct"><code>' + d.code + ' ' + d.pts + '</code> — ' + esc(d.why) + '</div>').join('')
    : '<div class="deduct ok">✅ No cabal signal from trade frequency in this sample.</div>'
    + (r.deductions.filter((d) => d.pts === 0).map((d) => '<div class="deduct"><code>' + d.code + '</code> — ' + esc(d.why) + '</div>').join(''));

  /* Holders — top-3 individual (CoinGecko mode) + /info distribution bucket */
  const dist = (info.holders && info.holders.distribution_percentage) || {};
  const th = r.topHolders;
  const topHoldersHtml = th ? '<p><strong>Top-3 individual holders</strong> <span class="muted small">(CoinGecko top_holders — CoinGecko mode only):</span></p>'
    + '<table><tr><th>#</th><th>Wallet</th><th class="num">% of supply</th><th></th></tr>'
    + th.top3.map((h) => '<tr><td>' + h.rank + '</td><td class="mono">' + shortAddr(h.address) + (h.label ? ' <span class="muted small">(' + esc(h.label) + ')</span>' : '') + '</td><td class="num">' + pct(h.percentage, 2) + '</td><td><a href="' + solscanAccount(h.address) + '" target="_blank" rel="noopener">Solscan ↗</a></td></tr>').join('')
    + '</table><p class="small muted">Real top-10 (summed ranks 1–10): <strong>' + pct(th.top10, 2) + '</strong> — this is the number used by the concentration component, replacing the /info distribution bucket.</p>' : '';
  const segs = [
    ['Top 10', parseFloat(dist.top_10) || 0, '#f85149'],
    ['11–20', parseFloat(dist['11_20']) || 0, '#d29922'],
    ['21–40', parseFloat(dist['21_40']) || 0, '#58a6ff'],
    ['Rest', parseFloat(dist.rest) || 0, '#3fb950'],
  ];
  if (dist.top_10 == null && !th) {
    $('holders').innerHTML = '<p class="muted">No holder distribution data yet (token too new, or holders not indexed). Empty data = 0 points in the concentration component.</p>';
  } else {
    $('holders').innerHTML = topHoldersHtml
      + (dist.top_10 == null ? '<p class="muted">The /info distribution bucket is unavailable for this token — concentration is calculated from top_holders.</p>'
        : '<div class="stackbar">' + segs.map(([l, v, c]) => v > 0 ? '<div style="width:' + v + '%;background:' + c + '">' + (v >= 8 ? pct(v, 0) : '') + '</div>' : '').join('') + '</div>'
        + '<div class="legend">' + segs.map(([l, v, c]) => '<span><span style="color:' + c + '">■</span> <b>' + l + ':</b> ' + pct(v) + '</span>').join('') + '</div>'
        + '<p class="small muted" style="margin-top:10px">Total holders: <strong>' + fmtInt(r.holdersN) + '</strong> (last updated ' + (info.holders.last_updated ? new Date(info.holders.last_updated).toLocaleString('en-US') : '—') + ').</p>');
  }

  /* Sell pressure */
  const si = r.sellInfo;
  if (isWl) {
    $('sellpressure').innerHTML = '<p class="muted">Stablecoin/wrapped — sell pressure is not scored.</p>';
  } else if (si.share == null) {
    $('sellpressure').innerHTML = '<p class="muted">No trades to analyze.</p>';
  } else {
    const buyPct = 100 - si.share;
    $('sellpressure').innerHTML = '<div class="stackbar"><div style="width:' + buyPct + '%;background:#3fb950">BUY ' + pct(buyPct, 0) + '</div><div style="width:' + si.share + '%;background:#f85149">SELL ' + pct(si.share, 0) + '</div></div>'
      + '<p class="small">Buy <strong>' + usd(si.buyUsd) + '</strong> (' + si.buys + ' trades) vs Sell <strong>' + usd(si.sellUsd) + '</strong> (' + si.sells + ' trades)' + (si.fallback ? ' — calculated from the h24 buy/sell count ratio.' : ' — from the last ' + si.n + ' trades (' + esc(si.source || 'pool trades') + '), measured in USD.') + '</p>'
      + '<p class="small muted">Measured in USD, not trade count — one whale sell can outweigh 50 small buys.</p>';
  }

  /* Pools */
  $('pools').innerHTML = pools.length ? '<table><tr><th>Pool</th><th class="num">Reserve</th><th>Age</th><th class="num">Buy/Sell 24h</th></tr>'
    + pools.slice(0, 3).map((p) => {
      const t = p.transactions && p.transactions.h24;
      return '<tr><td>' + esc(p.name || '—') + '</td><td class="num">' + usd(parseFloat(p.reserve_in_usd) || 0) + '</td><td>' + ageLabel(p.pool_created_at) + '</td><td class="num">' + (t ? fmtInt(t.buys) + ' / ' + fmtInt(t.sells) : '—') + '</td></tr>';
    }).join('') + '</table>' : '<p class="muted">No pools tracked.</p>';
  $('ohlcv-note').textContent = dd == null ? '' : '24h drawdown from the largest pool OHLCV: ' + pct(dd) + ' from the highest high.';

  /* Token info */
  const lp = info.launchpad_details || {};
  $('tokeninfo').innerHTML = '<table>'
    + '<tr><th>Name / Symbol</th><td>' + esc(token.name || '—') + ' (' + esc(token.symbol || '—') + ')</td></tr>'
    + '<tr><th>Decimals</th><td>' + (token.decimals ?? info.decimals ?? '—') + '</td></tr>'
    + '<tr><th>Developer</th><td class="mono">' + (info.developer_address ? '<a href="' + solscanAccount(info.developer_address) + '" target="_blank" rel="noopener">' + shortAddr(info.developer_address) + ' ↗</a>' : '—') + '</td></tr>'
    + '<tr><th>Launchpad</th><td>' + (lp.completed ? 'Graduated' + (lp.completed_at ? ' (' + new Date(lp.completed_at).toLocaleString('en-US') + ')' : '') : lp.graduation_percentage != null ? 'Graduation ' + pct(lp.graduation_percentage, 0) : 'Not a launchpad token / no data') + '</td></tr>'
    + '<tr><th>Website / X</th><td>' + ((info.websites && info.websites[0]) ? '<a href="' + esc(info.websites[0]) + '" target="_blank" rel="noopener">' + esc(info.websites[0]) + ' ↗</a>' : '—') + (info.twitter_handle ? ' · <a href="https://x.com/' + esc(info.twitter_handle) + '" target="_blank" rel="noopener">@' + esc(info.twitter_handle) + ' ↗</a>' : '') + '</td></tr>'
    + '<tr><th>Link</th><td><a href="' + solscanToken(address) + '" target="_blank" rel="noopener">Solscan ↗</a> · <a href="https://www.geckoterminal.com/solana/tokens/' + address + '" target="_blank" rel="noopener">GeckoTerminal ↗</a></td></tr>'
    + '</table>';
}

/* ---------------- Main flow ------------------------------------------------ */
function showError(msg) {
  const el = $('error');
  el.hidden = false;
  el.textContent = msg;
  $('result').hidden = true;
}

async function checkToken(address) {
  const btn = $('btn-check');
  const status = $('status');
  $('error').hidden = true;
  $('result').hidden = true; // hide the old result so it is not mistaken for the new one
  status.hidden = false;
  status.textContent = '⏳ Fetching token data…';
  btn.disabled = true;
  try {
    const providerKey = $('provider').value;
    if (providerKey !== 'geckoterminal' && !getApiKey()) {
      throw Object.assign(new Error('The ' + PROVIDERS[providerKey].label + ' mode needs an API key — enter your key in Settings, or switch to GeckoTerminal (no key).'), { status: 0 });
    }
    status.textContent = '⏳ Fetching token + info from ' + PROVIDERS[providerKey].label + '…';
    const ctx = await fetchTokenData(address);
    ctx.address = address;
    status.textContent = '⏳ Calculating score…';
    const r = scoreToken(ctx);
    render(ctx, r);
    $('result').hidden = false;
    status.hidden = true;
    document.getElementById('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    status.hidden = true;
    if (e.status === 404) showError('❌ Token not found on Solana. Double-check the CA — it may be mistyped, or the token is not indexed by GeckoTerminal yet.');
    else if (e.status === 401) showError('❌ 401 — API key rejected / missing. CoinGecko Onchain endpoints need a key. Enter your Analyst key in Settings, or switch to GeckoTerminal (no key).');
    else if (e.status === 429) showError('❌ 429 — rate limited. Wait about 1 minute and try again. (Results are cached for 60 seconds per token.)');
    else showError('❌ Failed to fetch data: ' + (e.message || e) + ' Check your internet connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

function isValidAddress(a) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Fresh Launches feed -------------------------------------- */
/* Newest Pump.fun tokens from new_pools, scored with the same pipeline as
   the main checker. Rate-limit-aware: rows are scored SEQUENTIALLY with a
   delay between them and revealed progressively. A row whose score call
   hits 429 becomes "Tap to check" instead of failing the whole feed.
   The feed auto-refreshes every 3 minutes; scores already shown are reused
   for 3 minutes so a refresh only scores genuinely new tokens. */
const FEED_MAX = 10;
const FEED_DELAY_MS = 8000;
const FEED_REFRESH_MS = 180000;
const FEED_SCORE_TTL_MS = 180000;
const feedScores = new Map(); // address -> { total, verdict, at }
let feedTimer = null;
let feedLoading = false;

function scheduleFeedRefresh() {
  if (feedTimer) clearTimeout(feedTimer);
  feedTimer = setTimeout(() => { loadFeed(); }, FEED_REFRESH_MS);
}

async function fetchFreshPumpTokens() {
  const seen = new Set();
  const out = [];
  for (const page of [1, 2, 3]) {
    if (out.length >= FEED_MAX) break;
    const res = await apiFetch('/networks/solana/new_pools', { include: 'base_token,dex', page });
    const bases = {};
    for (const inc of res.included || []) if (inc.type === 'token') bases[inc.id] = inc.attributes;
    for (const p of res.data || []) {
      const base = bases[p.relationships.base_token.data.id];
      if (!base || !base.address || !base.address.endsWith('pump')) continue; // Pump.fun mints end in "pump"
      if (seen.has(base.address)) continue;
      seen.add(base.address);
      out.push({
        address: base.address,
        name: base.name || base.symbol || 'Unknown',
        symbol: base.symbol || '',
        poolCreatedAt: p.attributes.pool_created_at,
        reserve: parseFloat(p.attributes.reserve_in_usd) || 0,
      });
      if (out.length >= FEED_MAX) break;
    }
  }
  return out;
}

function buildFeedRow(t) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'feed-row';
  row.dataset.addr = t.address;
  const name = document.createElement('span');
  name.className = 'fr-name';
  name.textContent = t.name + (t.symbol && t.symbol !== t.name ? ' (' + t.symbol + ')' : '');
  const meta = document.createElement('span');
  meta.className = 'fr-meta';
  meta.textContent = 'Pool ' + ageLabel(t.poolCreatedAt) + ' old · ' + usd(t.reserve) + ' liquidity';
  const score = document.createElement('span');
  score.className = 'fr-score';
  score.textContent = 'Scoring…';
  row.append(name, meta, score);
  return row;
}

function renderFeedScore(row, total, verdict) {
  const scoreEl = row.querySelector('.fr-score');
  scoreEl.innerHTML = '';
  const pill = document.createElement('span');
  pill.className = 'pill ' + verdict.toLowerCase();
  pill.textContent = fmtScore(total) + ' · ' + verdict;
  scoreEl.appendChild(pill);
}

async function scoreFeedRow(t) {
  const row = document.querySelector('.feed-row[data-addr="' + t.address + '"]');
  if (!row) return;
  const cached = feedScores.get(t.address);
  if (cached && Date.now() - cached.at < FEED_SCORE_TTL_MS) {
    renderFeedScore(row, cached.total, cached.verdict);
    return;
  }
  const scoreEl = row.querySelector('.fr-score');
  try {
    const ctx = await fetchTokenData(t.address);
    ctx.address = t.address;
    const r = scoreToken(ctx);
    feedScores.set(t.address, { total: r.total, verdict: r.verdict, at: Date.now() });
    renderFeedScore(row, r.total, r.verdict);
  } catch (e) {
    // Never fail the whole feed for one row: tap runs the full check instead.
    scoreEl.innerHTML = '';
    const tap = document.createElement('span');
    tap.className = 'fr-tap';
    tap.textContent = 'Tap to check →';
    scoreEl.appendChild(tap);
    if (e && e.status === 429) await sleep(12000); // let the limit recover before the next row
  }
}

async function loadFeed() {
  if (feedLoading) return;
  feedLoading = true;
  const list = $('feed-list');
  const refreshBtn = $('btn-feed-refresh');
  refreshBtn.disabled = true;
  $('feed-note').textContent = '';
  list.innerHTML = '<p class="muted">Loading fresh launches…</p>';
  try {
    const tokens = await fetchFreshPumpTokens();
    if (!tokens.length) {
      list.innerHTML = '<p class="muted">No fresh Pump.fun launches found right now — try the 🎲 button or refresh.</p>';
      return;
    }
    list.innerHTML = '';
    tokens.forEach((t) => list.appendChild(buildFeedRow(t)));
    for (let i = 0; i < tokens.length; i++) {
      if (i > 0) await sleep(FEED_DELAY_MS);
      await scoreFeedRow(tokens[i]);
    }
    $('feed-note').textContent = 'Scores use the same pipeline as the main checker. Auto-refreshes every 3 minutes — new launches appear on their own.';
  } catch (e) {
    list.innerHTML = '<p class="muted">Couldn\'t load fresh launches (' + esc(e.message || e) + ') — try the 🎲 button or refresh.</p>';
  } finally {
    feedLoading = false;
    refreshBtn.disabled = false;
    scheduleFeedRefresh();
  }
}

/* ---------------- Bookmarklet ---------------------------------------------- */
/* On a pump.fun coin page (pump.fun/coin/<mint>) this opens Cabal Check with
   that token already checked. Short, plain JS, no external requests. */
const SITE_URL = 'https://andrs0x-hue.github.io/cabal-check/';
const BOOKMARKLET_JS = "javascript:(function(){var m=location.pathname.match(/\\/coin\\/([1-9A-HJ-NP-Za-km-z]{32,44})/);if(m){location.href='" + SITE_URL + "?ca='+m[1];}else{alert('Open a Pump.fun coin page first — this bookmark works on pump.fun/coin/<CA>.');}})();";

/* ---------------- Events --------------------------------------------------- */
$('check-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const addr = $('addr').value.trim();
  if (!isValidAddress(addr)) { showError('❌ Invalid CA — a Solana contract address is 32–44 Base58 characters.'); return; }
  persistKeyIfWanted();
  checkToken(addr);
});

document.querySelectorAll('.chip[data-addr]').forEach((chip) => {
  chip.addEventListener('click', () => {
    $('addr').value = chip.dataset.addr;
    persistKeyIfWanted();
    checkToken(chip.dataset.addr);
  });
});

$('btn-new').addEventListener('click', async () => {
  const btn = $('btn-new');
  btn.disabled = true;
  btn.textContent = '⏳ Finding a new meme…';
  try {
    const res = await apiFetch('/networks/solana/new_pools', { include: 'base_token,dex', page: 1 });
    const bases = {};
    for (const inc of res.included || []) if (inc.type === 'token') bases[inc.id] = inc.attributes;
    const candidates = (res.data || [])
      .map((p) => ({ pool: p.attributes, base: bases[p.relationships.base_token.data.id] }))
      .filter((c) => c.base && c.base.address && parseFloat(c.pool.reserve_in_usd) > 0);
    if (!candidates.length) throw new Error('no new pools');
    const pick = candidates[Math.floor(Math.random() * Math.min(10, candidates.length))];
    $('addr').value = pick.base.address;
    $('status').hidden = false;
    $('status').textContent = '🎲 Found a new meme: ' + (pick.base.symbol || pick.base.name) + ' (pool created ' + ageLabel(pick.pool.pool_created_at) + ', reserve ' + usd(parseFloat(pick.pool.reserve_in_usd)) + ') — checking…';
    checkToken(pick.base.address);
  } catch (e) {
    showError('❌ Failed to fetch new_pools: ' + (e.message || e));
  } finally {
    btn.disabled = false;
    btn.textContent = '🎲 New meme from new_pools';
  }
});

/* Feed: tap a row = run the full check for that token */
$('feed-list').addEventListener('click', (ev) => {
  const row = ev.target.closest('.feed-row');
  if (!row) return;
  $('addr').value = row.dataset.addr;
  persistKeyIfWanted();
  checkToken(row.dataset.addr);
});

$('btn-feed-refresh').addEventListener('click', () => { loadFeed(); });

/* Paste: one tap from the clipboard, then auto-run */
$('btn-paste').addEventListener('click', async () => {
  const btn = $('btn-paste');
  try {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      showError('📋 Clipboard access is not available in this browser — paste the CA manually (Ctrl+V / Cmd+V).');
      return;
    }
    btn.disabled = true;
    const text = (await navigator.clipboard.readText() || '').trim();
    if (!isValidAddress(text)) {
      showError('📋 The clipboard does not contain a valid Solana CA (32–44 Base58 characters). Copy the CA from Pump.fun first, then tap Paste.');
      return;
    }
    $('addr').value = text;
    persistKeyIfWanted();
    checkToken(text);
  } catch (e) {
    showError('📋 Could not read the clipboard (permission denied?). Paste the CA manually (Ctrl+V / Cmd+V).');
  } finally {
    btn.disabled = false;
  }
});

/* Bookmarklet: link href is set from JS so the code lives in one place */
$('bookmarklet-link').href = BOOKMARKLET_JS;
$('btn-copy-bookmarklet').addEventListener('click', async () => {
  const status = $('bookmarklet-status');
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(BOOKMARKLET_JS);
    status.textContent = '✅ Copied! Create a new bookmark, paste this as the URL, and name it "Cabal Check".';
  } catch (e) {
    status.textContent = '⚠️ Copy failed in this browser — drag the link to your bookmarks bar instead.';
  }
});

/* Restore saved key (if it was remembered) */
try {
  const saved = localStorage.getItem('cabalcheck.cgkey');
  if (saved) { $('apikey').value = saved; $('remember-key').checked = true; }
} catch (e) { /* ignore */ }

/* Deep link ?ca=<mint> — auto-run the check on load; feed starts after.
   Without ?ca=, the feed loads straight away. */
const deepCa = new URLSearchParams(window.location.search).get('ca');
if (deepCa && isValidAddress(deepCa)) {
  $('addr').value = deepCa;
  persistKeyIfWanted();
  checkToken(deepCa).then(() => setTimeout(loadFeed, 5000));
} else {
  if (deepCa) showError('❌ The ?ca= link has an invalid CA — a Solana contract address is 32–44 Base58 characters.');
  setTimeout(loadFeed, 800);
}
