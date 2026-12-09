/* ============================================================================
   Cabal Check — pre-swap token check untuk Solana (Long Tail Hackathon)
   Static app, tanpa build step. Sumber data utama: GeckoTerminal keyless
   (api.geckoterminal.com/api/v2). Arsitektur fetch layer siap pindah ke
   CoinGecko Pro (api.coingecko.com/api/v3/onchain + header x-cg-pro-api-key)
   begitu Analyst key tersedia — cukup ganti provider di UI.
   Scoring: lihat scoreToken() — implementasi §9 api-research.md.
   ========================================================================== */
'use strict';

/* ---------------- Whitelist: token yang mint/freeze-nya by design ----------- */
const WHITELIST = {
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { label: 'USDC', issuer: 'Circle' },
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb': { label: 'USDT', issuer: 'Tether' },
  'So11111111111111111111111111111111111111112': { label: 'WSOL', issuer: 'Wrapped SOL' },
};

/* ---------------- Provider / fetch layer ---------------------------------- */
/* Satu fetch layer: path logis selalu "/networks/solana/..." — tiap provider
   menambahkan prefix + header-nya sendiri. */
const PROVIDERS = {
  geckoterminal: {
    label: 'GeckoTerminal (tanpa key)',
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

const CACHE_TTL_MS = 60 * 1000; // CoinGecko sendiri cache info ~60 detik
const cache = new Map(); // key -> { at, data }
let memoryKey = ''; // key hanya di memori kalau user tidak centang "ingat"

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
  } catch (e) { /* localStorage tidak tersedia — key tetap di memori */ }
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
  if (!iso) return 'tidak diketahui';
  const mins = (Date.now() - new Date(iso).getTime()) / 60000;
  if (mins < 1) return 'baru saja';
  if (mins < 60) return Math.floor(mins) + ' menit';
  if (mins < 1440) return (mins / 60).toFixed(1) + ' jam';
  return (mins / 1440).toFixed(1) + ' hari';
}
function ageDays(iso) {
  if (!iso) return 0;
  return (Date.now() - new Date(iso).getTime()) / 86400000;
}
function fmtScore(n) { return Number.isInteger(n) ? String(n) : n.toFixed(1); }

/* ---------------- Data fetching -------------------------------------------- */
async function fetchTokenData(address) {
  // 2 call paralel: token (+top pools) dan info. Lalu pool trades + OHLCV.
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
  // Pool id (address) ada di included[].id? Di GT, id pool = "solana_<address>".
  const poolIds = (tokenRes.included || [])
    .filter((p) => p.type === 'pool')
    .map((p) => ({ id: p.id, address: p.attributes.address, reserve: parseFloat(p.attributes.reserve_in_usd) || 0 }))
    .sort((a, b) => b.reserve - a.reserve);

  const isWl = !!WHITELIST[address];
  let trades = null, tradesSource = 'tidak ada';
  let ohlcv = null;
  if (!isWl && poolIds.length) {
    const topPool = poolIds[0].address;
    try {
      const tr = await apiFetch('/networks/solana/pools/' + topPool + '/trades');
      trades = (tr.data || []).map((t) => t.attributes);
      tradesSource = 'pool trades';
    } catch (e) { trades = null; tradesSource = 'gagal (' + (e.status || 'network') + ') — fallback h24'; }
    try {
      const oh = await apiFetch('/networks/solana/pools/' + topPool + '/ohlcv/hour', { aggregate: 1, limit: 24 });
      ohlcv = oh.data && oh.data.attributes ? oh.data.attributes.ohlcv_list : null;
    } catch (e) { ohlcv = null; }
  }
  return { token, info, pools, poolIds, trades, tradesSource, ohlcv, isWl };
}

/* ---------------- Scoring — §9 api-research.md ---------------------------- */
/* Semua komponen bisa dihitung dari 4 call dasar. Data kosong = 0 poin. */
function scoreToken(ctx) {
  const { token, info, pools, trades, isWl } = ctx;
  const caps = [];       // { cap, why }
  const deductions = []; // { code, pts, why }
  const comp = {};       // key -> { pts, max, why }

  /* 1. Likuiditas (20) — jumlah reserve_in_usd top pools */
  const liq = pools.reduce((s, p) => s + (parseFloat(p.reserve_in_usd) || 0), 0);
  if (isWl) {
    comp.liq = { pts: 20, max: 20, why: 'Whitelist stablecoin/wrapped — likuiditas tidak dinilai (nilainya selalu ada).' };
  } else {
    const pts = liq >= 1e6 ? 20 : liq >= 250e3 ? 16 : liq >= 100e3 ? 12 : liq >= 25e3 ? 8 : liq >= 5e3 ? 4 : 0;
    comp.liq = { pts, max: 20, why: 'Total reserve top pool ' + usd(liq) + '. Di bawah $5 ribu = 0 — pool sekecil itu bisa dikuras 1 trade.' };
  }

  /* 2. Umur pool (15) — pool top tertua */
  const createdDates = pools.map((p) => p.pool_created_at).filter(Boolean);
  const age = createdDates.length ? Math.max(...createdDates.map(ageDays)) : 0;
  if (isWl) {
    comp.age = { pts: 15, max: 15, why: 'Whitelist — umur pool tidak dinilai.' };
  } else {
    const pts = age >= 90 ? 15 : age >= 30 ? 12 : age >= 7 ? 8 : age >= 1 ? 4 : 0;
    comp.age = { pts, max: 15, why: 'Pool tertua berumur ' + ageLabel(createdDates.sort()[0]) + '. Di bawah 24 jam = 0 — token baru lahir belum terbukti apa-apa.' };
  }

  /* 3. Mint / freeze authority (20) */
  const mint = info.mint_authority, freeze = info.freeze_authority;
  if (isWl) {
    comp.auth = { pts: 20, max: 20, why: 'Mint/freeze dikontrol issuer (' + WHITELIST[ctx.address].issuer + ') — by design, bukan celah. Bukan auto-JANGAN.' };
  } else if (mint !== 'no' && mint != null) {
    comp.auth = { pts: 0, max: 20, why: 'Mint authority MASIH HIDUP (' + shortAddr(mint) + ') — pemiliknya bisa mencetak token baru kapan saja.' };
    caps.push({ cap: 29, why: 'mint authority masih hidup' });
  } else if (freeze !== 'no' && freeze != null) {
    comp.auth = { pts: 8, max: 20, why: 'Freeze authority masih hidup (' + shortAddr(freeze) + ') — pemiliknya bisa membekukan token di wallet lo.' };
    caps.push({ cap: 49, why: 'freeze authority masih hidup' });
  } else if (mint == null || freeze == null) {
    comp.auth = { pts: 8, max: 20, why: 'Mint/freeze tidak diketahui (data null) — tidak dianggap aman, cuma dapat 8.' };
  } else {
    comp.auth = { pts: 20, max: 20, why: 'Mint & freeze authority sudah dimatikan — tidak ada yang bisa mencetak atau membekukan token.' };
  }

  /* 4. Konsentrasi top-10 (20) */
  const dist = (info.holders && info.holders.distribution_percentage) || {};
  const top10 = dist.top_10 != null ? parseFloat(dist.top_10) : null;
  const holdersN = info.holders ? info.holders.count : null;
  let top10pts = 0, top10why;
  if (top10 == null) {
    top10why = 'Tidak ada data distribusi holder — data kosong = 0, bukan “tidak dinilai”.';
  } else {
    const base = top10 <= 20 ? 20 : top10 <= 30 ? 16 : top10 <= 40 ? 12 : top10 <= 50 ? 8 : top10 <= 70 ? 4 : 0;
    top10pts = base;
    top10why = 'Top-10 holder pegang ' + pct(top10) + ' dari supply.';
    if (info.gt_verified && holdersN && holdersN > 500000) {
      top10pts = 20 - (20 - base) / 2;
      top10why += ' Koreksi blue-chip: holder di atas 500 ribu dan terverifikasi — top holder-nya kebanyakan hot wallet exchange, bukan cabal.';
    }
  }
  comp.top10 = { pts: top10pts, max: 20, why: top10why };
  if (top10 != null && top10 > 60) caps.push({ cap: 59, why: 'top-10 pegang > 60% (maks HATI-HATI)' });

  /* 5. Sell pressure (15) — sell USD share dari 300 pool trade terakhir */
  let sellInfo = { buyUsd: 0, sellUsd: 0, buys: 0, sells: 0, n: 0, share: null, thin: false, fallback: false };
  if (isWl) {
    comp.sell = { pts: 15, max: 15, why: 'Stablecoin/wrapped — tekanan jual tidak dinilai (harga dipatok).' };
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
      why: sellInfo.share == null ? 'Tidak ada trade sama sekali — 0 poin.'
        : 'Sell share ' + pct(sellInfo.share) + (sellInfo.fallback ? ' (fallback: rasio jumlah buy/sell h24, karena pool trades tidak bisa diambil).' : ' dari ' + sellInfo.n + ' trade terakhir (USD, bukan jumlah trade).')
        + (sellInfo.thin ? ' Data tipis (transaksi h24 < 50 atau trade < 30) — komponen ini dimaksimalkan 5.' : ''),
    };
  }

  /* 6. Kepercayaan / kematangan (10) — GT Score + holder + verifikasi */
  const gt = info.gt_score;
  const gtPts = gt == null ? 0 : gt >= 70 ? 5 : gt >= 50 ? 3 : 1;
  const hPts = !holdersN ? 0 : holdersN >= 100000 ? 3 : holdersN >= 10000 ? 2 : holdersN >= 1000 ? 1 : 0;
  const vPts = info.gt_verified ? 2 : 0;
  comp.trust = {
    pts: gtPts + hPts + vPts, max: 10,
    why: 'GT Score ' + (gt == null ? 'tidak ada' : gt.toFixed(1)) + ' (' + gtPts + ' poin) + ' + fmtInt(holdersN) + ' holder (' + hPts + ') + ' + (info.gt_verified ? 'terverifikasi GeckoTerminal (2).' : 'belum terverifikasi (0).'),
  };

  /* Sinyal cabal C1–C3 dari pool trades */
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
    if (top1share > 20) deductions.push({ code: 'C1', pts: -15, why: 'Wallet ' + shortAddr(ranked[0][0]) + ' melakukan ' + pct(top1share) + ' dari ' + n + ' trade terakhir (> 20%).' });
    else if (top1share > 10) deductions.push({ code: 'C1', pts: -10, why: 'Wallet ' + shortAddr(ranked[0][0]) + ' melakukan ' + pct(top1share) + ' dari ' + n + ' trade terakhir (> 10%).' });
    if (top3share > 25) deductions.push({ code: 'C2', pts: -10, why: 'Top-3 wallet gabungan melakukan ' + pct(top3share) + ' dari ' + n + ' trade terakhir (> 25%).' });
    const dev = info.developer_address;
    if (dev && n >= 30 && ranked.slice(0, 3).some((r) => r[0] === dev)) {
      deductions.push({ code: 'C3', pts: -10, why: 'Wallet developer token ini masuk top-3 trader terbanyak — dev-nya sendiri aktif trading.' });
    }
  }

  /* C4: graduated tapi mati */
  const lp = info.launchpad_details || {};
  if (lp.completed && pools.length && (parseFloat(pools[0].reserve_in_usd) || 0) < 1000) {
    caps.push({ cap: 29, why: 'sudah graduation tapi pool tujuan < $1.000 (graduated-but-dead)' });
    deductions.push({ code: 'C4', pts: 0, why: 'Sudah graduation 100% tapi pool tujuan cuma ' + usd(parseFloat(pools[0].reserve_in_usd) || 0) + ' — lulus migrasi lalu langsung mati.' });
  }

  const subtotal = Object.values(comp).reduce((s, c) => s + c.pts, 0);
  let total = Math.max(0, subtotal + deductions.reduce((s, d) => s + d.pts, 0));
  const appliedCaps = [];
  for (const c of caps) {
    if (total > c.cap) { total = c.cap; appliedCaps.push(c); }
  }
  const verdict = total >= 70 ? 'AMAN' : total >= 40 ? 'HATI-HATI' : 'JANGAN';
  return { total, verdict, comp, deductions, caps: appliedCaps, sellInfo, walletStats, liq, age, top10, holdersN };
}

/* ---------------- Render --------------------------------------------------- */
function verdictSentence(r, ctx) {
  const { token, info } = ctx;
  if (r.verdict === 'AMAN') return 'Data sejauh ini terlihat sehat: ' + (ctx.isWl ? 'token whitelist (stablecoin/wrapped) dengan likuiditas dan holder yang besar.' : 'likuiditas cukup, authority sudah dimatikan, dan tidak ada pola trade yang mencurigakan.');
  if (r.verdict === 'HATI-HATI') {
    const reasons = [];
    if (r.deductions.length) reasons.push(r.deductions.map((d) => d.code).join(' + ') + ' — ada wallet yang mendominasi trade');
    if (r.top10 != null && r.top10 > 50) reasons.push('top-10 holder pegang ' + pct(r.top10));
    if (r.sellInfo.share != null && r.sellInfo.share > 55) reasons.push('tekanan jual ' + pct(r.sellInfo.share));
    if (r.age < 7) reasons.push('pool masih sangat muda');
    return 'Bisa di-trade, tapi jangan besar: ' + (reasons.join('; ') || 'beberapa faktor di bawah standar') + '.';
  }
  const reasons = [];
  if (r.liq < 5000) reasons.push('likuiditas cuma ' + usd(r.liq));
  if (r.age < 1) reasons.push('pool berumur di bawah 24 jam');
  if (r.top10 == null) reasons.push('belum ada data holder sama sekali');
  else if (r.top10 > 60) reasons.push('top-10 pegang ' + pct(r.top10));
  if (r.caps.some((c) => c.why.includes('graduation'))) reasons.push('sudah graduation tapi pool-nya mati');
  return 'Jangan beli dulu: ' + (reasons.join('; ') || 'skor di bawah 40 dari data yang ada') + '.';
}

function render(ctx, r) {
  const { token, info, pools, trades, ohlcv, isWl, address } = ctx;
  const card = $('verdict-card');
  card.className = 'card verdict-card ' + r.verdict.toLowerCase().replace('hati-hati', 'hati');
  $('token-symbol').textContent = token.symbol || '???';
  $('token-name').textContent = token.name || 'Token tidak dikenal';
  $('token-mint').textContent = address + ' · ' + (info.gt_verified ? '✅ Terverifikasi GeckoTerminal' : 'Belum terverifikasi');
  $('verdict-reason').textContent = verdictSentence(r, ctx);
  $('score-num').textContent = fmtScore(r.total);
  const vl = $('verdict-label');
  vl.textContent = r.verdict;
  vl.className = 'verdict-label ' + r.verdict.toLowerCase().replace('hati-hati', 'hati');
  $('mode-badge').textContent = 'Mode: ' + PROVIDERS[$('provider').value].label + ' · cache 60 detik · dicek ' + new Date().toLocaleTimeString('id-ID');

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
    ['Harga', token.price_usd ? '$' + Number(token.price_usd).toLocaleString('en-US', { maximumSignificantDigits: 6 }) : '—', 'vs USD'],
    ['FDV / Market cap', fdv ? usdCompact(fdv) : '—', 'fully diluted'],
    ['Likuiditas top pool', topPool ? usd(parseFloat(topPool.reserve_in_usd) || 0) : '—', topPool ? esc(topPool.name || '') : ''],
    ['Umur pool tertua', pools.length ? ageLabel(pools.map((p) => p.pool_created_at).filter(Boolean).sort()[0]) : '—', pools.length + ' pool teratas terlacak'],
    ['Mint authority', info.mint_authority === 'no' ? '✅ Dimatikan' : info.mint_authority == null ? '❓ Tidak diketahui' : '⚠️ MASIH HIDUP', isWl ? 'Whitelist — by design' : ''],
    ['Freeze authority', info.freeze_authority === 'no' ? '✅ Dimatikan' : info.freeze_authority == null ? '❓ Tidak diketahui' : '⚠️ MASIH HIDUP', isWl ? 'Whitelist — by design' : ''],
    ['Holder', fmtInt(r.holdersN), 'GT Score ' + (info.gt_score == null ? '—' : info.gt_score.toFixed(1))],
    ['Drawdown 24j', dd == null ? '—' : pct(dd), dd == null ? 'OHLCV pool tidak tersedia' : 'dari high tertinggi 24 jam terakhir'],
  ].map(([k, v, s]) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + esc(s || '') + '</div></div>').join('');

  /* Breakdown */
  const labels = {
    liq: '💧 Likuiditas', age: '⏳ Umur pool', auth: '🔐 Mint / freeze authority',
    top10: '🐋 Konsentrasi top-10', sell: '📉 Tekanan jual', trust: '🛡️ Kepercayaan & kematangan',
  };
  $('breakdown').innerHTML = Object.entries(r.comp).map(([key, c]) => {
    const frac = c.max ? c.pts / c.max : 0;
    const cls = frac >= 0.7 ? 'good' : frac >= 0.4 ? 'warn' : 'bad';
    return '<div class="factor"><div class="factor-head"><span>' + labels[key] + '</span><b>' + fmtScore(c.pts) + ' / ' + c.max + '</b></div>'
      + '<div class="bar"><div class="' + cls + '" style="width:' + Math.round(frac * 100) + '%"></div></div>'
      + '<p>' + esc(c.why) + '</p></div>';
  }).join('') + (r.caps.length
    ? '<p class="small" style="margin-top:10px">⛔ <strong>Hard cap aktif:</strong> ' + r.caps.map((c) => 'maks ' + c.cap + ' (' + esc(c.why) + ')').join('; ') + '</p>' : '');

  /* Cabal card */
  const ws = r.walletStats;
  $('cabal-n').textContent = ws ? ws.n : '—';
  let cabalHtml = '';
  if (!ws) {
    cabalHtml = '<p class="muted">' + (isWl ? 'Token whitelist — kartu cabal tidak dinilai untuk stablecoin/wrapped.' : 'Tidak ada data trade pool yang bisa dihitung.') + '</p>';
  } else {
    cabalHtml = '<table><tr><th>Wallet</th><th class="num">Trade</th><th class="num">% dari ' + ws.n + ' trade</th><th></th></tr>'
      + ws.ranked.map(([addr, n], i) => '<tr><td class="mono">#' + (i + 1) + ' ' + shortAddr(addr) + '</td><td class="num">' + n + '</td><td class="num">' + pct((n / ws.n) * 100) + '</td>'
        + '<td><a href="' + solscanAccount(addr) + '" target="_blank" rel="noopener">Solscan ↗</a></td></tr>').join('')
      + '</table><p class="small muted">Top-3 gabungan: <strong>' + pct(ws.top3share) + '</strong> dari ' + ws.n + ' trade terakhir.</p>';
  }
  $('cabal-body').innerHTML = cabalHtml;
  const realDeductions = r.deductions.filter((d) => d.pts !== 0);
  $('deductions').innerHTML = realDeductions.length
    ? realDeductions.map((d) => '<div class="deduct"><code>' + d.code + ' ' + d.pts + '</code> — ' + esc(d.why) + '</div>').join('')
    : '<div class="deduct ok">✅ Tidak ada sinyal cabal dari frekuensi trade di sampel ini.</div>'
    + (r.deductions.filter((d) => d.pts === 0).map((d) => '<div class="deduct"><code>' + d.code + '</code> — ' + esc(d.why) + '</div>').join(''));

  /* Holders */
  const dist = (info.holders && info.holders.distribution_percentage) || {};
  const segs = [
    ['Top 10', parseFloat(dist.top_10) || 0, '#f85149'],
    ['11–20', parseFloat(dist['11_20']) || 0, '#d29922'],
    ['21–40', parseFloat(dist['21_40']) || 0, '#58a6ff'],
    ['Sisanya', parseFloat(dist.rest) || 0, '#3fb950'],
  ];
  if (dist.top_10 == null) {
    $('holders').innerHTML = '<p class="muted">Belum ada data distribusi holder (token terlalu baru, atau holder belum terindeks). Data kosong = 0 poin di komponen konsentrasi.</p>';
  } else {
    $('holders').innerHTML = '<div class="stackbar">' + segs.map(([l, v, c]) => v > 0 ? '<div style="width:' + v + '%;background:' + c + '">' + (v >= 8 ? pct(v, 0) : '') + '</div>' : '').join('') + '</div>'
      + '<div class="legend">' + segs.map(([l, v, c]) => '<span><span style="color:' + c + '">■</span> <b>' + l + ':</b> ' + pct(v) + '</span>').join('') + '</div>'
      + '<p class="small muted" style="margin-top:10px">Total holder: <strong>' + fmtInt(r.holdersN) + '</strong> (update terakhir ' + (info.holders.last_updated ? new Date(info.holders.last_updated).toLocaleString('id-ID') : '—') + ').</p>';
  }

  /* Sell pressure */
  const si = r.sellInfo;
  if (isWl) {
    $('sellpressure').innerHTML = '<p class="muted">Stablecoin/wrapped — tekanan jual tidak dinilai.</p>';
  } else if (si.share == null) {
    $('sellpressure').innerHTML = '<p class="muted">Tidak ada trade yang bisa dihitung.</p>';
  } else {
    const buyPct = 100 - si.share;
    $('sellpressure').innerHTML = '<div class="stackbar"><div style="width:' + buyPct + '%;background:#3fb950">BUY ' + pct(buyPct, 0) + '</div><div style="width:' + si.share + '%;background:#f85149">SELL ' + pct(si.share, 0) + '</div></div>'
      + '<p class="small">Buy <strong>' + usd(si.buyUsd) + '</strong> (' + si.buys + ' trade) vs Sell <strong>' + usd(si.sellUsd) + '</strong> (' + si.sells + ' trade)' + (si.fallback ? ' — dihitung dari rasio jumlah buy/sell h24.' : ' — dari ' + si.n + ' trade terakhir, dihitung dari nilai USD.') + '</p>'
      + '<p class="small muted">Dihitung dari USD, bukan jumlah trade — 1 sell paus bisa lebih berat dari 50 buy kecil.</p>';
  }

  /* Pools */
  $('pools').innerHTML = pools.length ? '<table><tr><th>Pool</th><th class="num">Reserve</th><th>Umur</th><th class="num">Buy/Sell 24j</th></tr>'
    + pools.slice(0, 3).map((p) => {
      const t = p.transactions && p.transactions.h24;
      return '<tr><td>' + esc(p.name || '—') + '</td><td class="num">' + usd(parseFloat(p.reserve_in_usd) || 0) + '</td><td>' + ageLabel(p.pool_created_at) + '</td><td class="num">' + (t ? fmtInt(t.buys) + ' / ' + fmtInt(t.sells) : '—') + '</td></tr>';
    }).join('') + '</table>' : '<p class="muted">Tidak ada pool terlacak.</p>';
  $('ohlcv-note').textContent = dd == null ? '' : 'Drawdown 24 jam dari OHLCV pool terbesar: ' + pct(dd) + ' dari high tertinggi.';

  /* Token info */
  const lp = info.launchpad_details || {};
  $('tokeninfo').innerHTML = '<table>'
    + '<tr><th>Nama / Simbol</th><td>' + esc(token.name || '—') + ' (' + esc(token.symbol || '—') + ')</td></tr>'
    + '<tr><th>Decimals</th><td>' + (token.decimals ?? info.decimals ?? '—') + '</td></tr>'
    + '<tr><th>Developer</th><td class="mono">' + (info.developer_address ? '<a href="' + solscanAccount(info.developer_address) + '" target="_blank" rel="noopener">' + shortAddr(info.developer_address) + ' ↗</a>' : '—') + '</td></tr>'
    + '<tr><th>Launchpad</th><td>' + (lp.completed ? 'Sudah graduation' + (lp.completed_at ? ' (' + new Date(lp.completed_at).toLocaleString('id-ID') + ')' : '') : lp.graduation_percentage != null ? 'Graduation ' + pct(lp.graduation_percentage, 0) : 'Bukan token launchpad / tidak ada data') + '</td></tr>'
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
  $('result').hidden = true; // sembunyikan hasil lama supaya tidak dikira hasil baru
  status.hidden = false;
  status.textContent = '⏳ Mengambil data token…';
  btn.disabled = true;
  try {
    const providerKey = $('provider').value;
    if (providerKey !== 'geckoterminal' && !getApiKey()) {
      throw Object.assign(new Error('Mode ' + PROVIDERS[providerKey].label + ' butuh API key — isi kolom key di Pengaturan, atau ganti ke GeckoTerminal (tanpa key).'), { status: 0 });
    }
    status.textContent = '⏳ Mengambil data token + info dari ' + PROVIDERS[providerKey].label + '…';
    const ctx = await fetchTokenData(address);
    ctx.address = address;
    status.textContent = '⏳ Menghitung skor…';
    const r = scoreToken(ctx);
    render(ctx, r);
    $('result').hidden = false;
    status.hidden = true;
    document.getElementById('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    status.hidden = true;
    if (e.status === 404) showError('❌ Token tidak ditemukan di Solana. Cek lagi alamat mint-nya — mungkin salah ketik, atau token belum terindeks GeckoTerminal.');
    else if (e.status === 401) showError('❌ 401 — API key ditolak / tidak ada. Endpoint CoinGecko Onchain butuh key. Isi key Analyst di Pengaturan, atau ganti provider ke GeckoTerminal (tanpa key).');
    else if (e.status === 429) showError('❌ 429 — kena rate limit. Tunggu ~1 menit lalu coba lagi. (Hasil di-cache 60 detik per token.)');
    else showError('❌ Gagal mengambil data: ' + (e.message || e) + ' Cek koneksi internet, lalu coba lagi.');
  } finally {
    btn.disabled = false;
  }
}

function isValidAddress(a) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
}

/* ---------------- Events --------------------------------------------------- */
$('check-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const addr = $('addr').value.trim();
  if (!isValidAddress(addr)) { showError('❌ Alamat tidak valid — alamat mint Solana itu 32–44 karakter Base58.'); return; }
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
  btn.textContent = '⏳ Mencari meme baru…';
  try {
    const res = await apiFetch('/networks/solana/new_pools', { include: 'base_token,dex', page: 1 });
    const bases = {};
    for (const inc of res.included || []) if (inc.type === 'token') bases[inc.id] = inc.attributes;
    const candidates = (res.data || [])
      .map((p) => ({ pool: p.attributes, base: bases[p.relationships.base_token.data.id] }))
      .filter((c) => c.base && c.base.address && parseFloat(c.pool.reserve_in_usd) > 0);
    if (!candidates.length) throw new Error('tidak ada pool baru');
    const pick = candidates[Math.floor(Math.random() * Math.min(10, candidates.length))];
    $('addr').value = pick.base.address;
    $('status').hidden = false;
    $('status').textContent = '🎲 Dapat meme baru: ' + (pick.base.symbol || pick.base.name) + ' (pool dibuat ' + ageLabel(pick.pool.pool_created_at) + ', reserve ' + usd(parseFloat(pick.pool.reserve_in_usd)) + ') — mengecek…';
    checkToken(pick.base.address);
  } catch (e) {
    showError('❌ Gagal mengambil new_pools: ' + (e.message || e));
  } finally {
    btn.disabled = false;
    btn.textContent = '🎲 Meme baru dari new_pools';
  }
});

/* Restore key tersimpan (kalau pernah dicentang) */
try {
  const saved = localStorage.getItem('cabalcheck.cgkey');
  if (saved) { $('apikey').value = saved; $('remember-key').checked = true; }
} catch (e) { /* abaikan */ }
