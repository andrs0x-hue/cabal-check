# Cabal Check — Cek Token Solana Sebelum Beli

Web app static (HTML/CSS/JS murni, tanpa build step) untuk **Long Tail: a CoinGecko API Hackathon on Solana** — Consumer Apps track, Superteam Earn. Build window 1–15 Des 2026, submit sebelum **15 Des 2026 23:59 UTC**.

Paste alamat mint token Solana → dapat verdict **AMAN (≥70) / HATI-HATI (40–69) / JANGAN (<40)** + breakdown skor 0–100 dalam Bahasa Indonesia, plus **Kartu Cabal**: wallet mana yang paling sering trade di 300 trade terakhir.

## Yang bikin beda dari rug-checker biasa

Rug-checker biasa berhenti di mint authority + likuiditas. Cabal Check menambahkan **sinyal frekuensi wallet dari pool trades** (C1–C3): 1 wallet yang melakukan >10–20% dari 300 trade terakhir, atau top-3 wallet gabungan >25%, adalah pola yang mencurigakan — dan itu yang menurunkan BONK dari 76 (AMAN) ke 66 (HATI-HATI) di pengujian live kami. Disclaimer jujur selalu tampil: ini sinyal frekuensi trade, **bukan bukti komplotan** — CoinGecko tidak menyediakan funding graph.

## Cara menjalankan

```bash
cd cabal-check
python3 -m http.server 8000
# buka http://localhost:8000
```

Atau langsung buka `index.html` di browser (fetch ke GeckoTerminal butuh internet; beberapa browser membatasi `fetch` dari `file://`, jadi `http.server` lebih aman).

## Cara pakai

1. Paste alamat mint Solana, tekan **Cek Token**.
2. Atau klik contoh: **BONK**, **Pippin**, **USDC (Solana)**, **Spider-Man** (meme baru dari `new_pools`), atau tombol 🎲 untuk ambil meme baru acak.
3. (Opsional) Buka **Pengaturan data** untuk ganti provider ke CoinGecko Pro dan memasukkan Analyst key.

## Arsitektur data

Satu fetch layer di `app.js` (`apiFetch()`): path logis selalu `/networks/solana/...`, tiap provider menambahkan prefix + header-nya sendiri.

| Mode (pilih di UI) | Base URL | Header | Key |
|---|---|---|---|
| GeckoTerminal — default, mode demo | `https://api.geckoterminal.com/api/v2` | — | tidak perlu |
| CoinGecko Pro | `https://pro-api.coingecko.com/api/v3` | `x-cg-pro-api-key` | Analyst key hackathon |
| CoinGecko Demo | `https://api.coingecko.com/api/v3` | `x-cg-demo-api-key` | Demo key gratis |

Endpoint yang dipakai (sama di kedua host, beda prefix `/onchain` saja):

| # | Endpoint | Buat apa |
|---|---|---|
| 1 | `GET /networks/solana/tokens/{address}?include=top_pools` | Harga, FDV, top pools + `pool_created_at`, `reserve_in_usd`, txns buy/sell h24 |
| 2 | `GET /networks/solana/tokens/{address}/info` | `mint_authority`, `freeze_authority`, GT Score, holder count + distribusi top_10/11_20/21_40/rest, `developer_address`, `launchpad_details` |
| 3 | `GET /networks/solana/pools/{pool}/trades` | 300 trade terakhir pool terbesar: `kind`, `volume_in_usd`, `tx_from_address` |
| 4 | `GET /networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=24` | Drawdown 24j |
| 5 | `GET /networks/solana/new_pools?include=base_token,dex` | Tombol 🎲 meme baru |

1x cek token = 4 call. Hasil di-cache 60 detik per token (in-memory). Key API **tidak pernah** dikirim ke server mana pun (tidak ada server), tidak pernah di-commit — kolom key di UI hanya disimpan di `localStorage` kalau user mencentang "ingat", kalau tidak, key hanya hidup di memori selama halaman dibuka.

## Scoring 0–100 (skor Cabal Check, bukan skor CoinGecko)

Detail lengkap + bukti live: [`../api-research.md`](../api-research.md) §9.

| # | Komponen | Bobot | Aturan singkat |
|---|---|---|---|
| 1 | Likuiditas (jumlah reserve top pools) | 20 | ≥$1 jt: 20 · $250 rb–1 jt: 16 · $100–250 rb: 12 · $25–100 rb: 8 · $5–25 rb: 4 · <$5 rb: 0 |
| 2 | Umur pool (pool top tertua) | 15 | ≥90 h: 15 · 30–90 h: 12 · 7–30 h: 8 · 1–7 h: 4 · <24 jam: 0 |
| 3 | Mint / freeze authority | 20 | Keduanya `no`: 20 · salah satu null: 8 · mint hidup: hard cap 29 · hanya freeze hidup: hard cap 49 |
| 4 | Konsentrasi top-10 | 20 | ≤20%: 20 … >70%: 0 · null: 0 · koreksi blue-chip (verified + holder >500 rb, penalti dipotong setengah) · top-10 >60%: hard cap 59 |
| 5 | Sell pressure (sell USD share, 300 trade terakhir) | 15 | ≤45%: 15 · 45–55%: 11 · 55–65%: 7 · 65–75%: 3 · >75%: 0 · data tipis: maks 5 |
| 6 | Kepercayaan (GT Score + holder + verifikasi) | 10 | GT ≥70: 5 · 50–70: 3 · <50: 1 · holder ≥100 rb: 3 · 10–100 rb: 2 · 1–10 rb: 1 · verified: 2 |

Pengurang cabal (dari pool trades): **C1** top-1 wallet >10% trade: −10 (>20%: −15) · **C2** top-3 gabungan >25%: −10 · **C3** wallet dev masuk top-3 trader: −10 · **C4** graduated tapi pool tujuan <$1.000: hard cap 29.

**Whitelist:** USDC, USDT, WSOL — mint/freeze `"yes"` mereka by design (issuer), jadi tidak auto-JANGAN; likuiditas/umur/sell pressure tidak dinilai, masing-masing dapat poin penuh dengan label penjelas di UI.

**Yang sengaja TIDAK diklaim:** "bukan honeypot" (`is_honeypot` selalu `unknown` di Solana), "dev pegang x%" (`developer_holding_percentage` selalu 0.0 di pengujian), holder individual teratas (butuh `/top_holders`, Analyst+).

## Hasil uji live (9 Des 2026, ~01:15 UTC, via GeckoTerminal keyless)

| Token | Skor | Verdict | Catatan |
|---|---|---|---|
| BONK `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | **66** | HATI-HATI | Subtotal 76, C1 −10 (wallet `MfDu…GVWa` 38/300 trade = 12,7%). Ekspektasi riset ~56 — selisih karena C2 tidak kena (top-3 kini 20,3% < 25%); verdict sama (HATI-HATI) |
| Pippin `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump` | **58** | HATI-HATI | Subtotal 83, C1 −15 + C2 −10 (wallet yang sama `MfDu…GVWa` 118/300 = 39,3% trade Pippin!), cap 59 tidak mengikat. Ekspektasi riset 59 ✓ |
| USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | **94** | AMAN | Whitelist — semua komponen by-design dijelaskan di UI. Lebih tinggi dari rentang riset (69–84) karena komponen sell pressure whitelist dihitung 15, bukan 0–15 |
| Spider-Man `HfSsLrJerYknhTVRjNMXo2gdtC8ofSgEAYJ6yaVhpzJQ` | **44** | HATI-HATI | Meme baru dari `new_pools` (dibuat 01:09:30Z, dites ~13 menit kemudian): likuiditas $28,5 rb, umur <1 hari, tanpa data holder. Skor referensi Python di menit awal: 39 (JANGAN) — naik ke 44 karena sell share turun ke ≤45% (15 poin, tadinya 11) dan GT Score muncul (1 poin). Data meme baru bergerak cepat; token berumur ~2 menit seperti DCKY di riset tetap JANGAN (~25). Tombol 🎲 di app mengambil meme yang benar-benar baru saat demo |

Catatan menarik: wallet `MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa` adalah top trader di **dua** pool berbeda (BONK dan Pippin) — contoh pola yang Kartu Cabal memang dirancang untuk menangkap. Bukan bukti komplotan, tapi layak ditampilkan.

## How CoinGecko API is used

CoinGecko API adalah inti produk: semua angka (harga, FDV, likuiditas, umur pool, mint/freeze, distribusi holder, trade terakhir) berasal dari endpoint Onchain di atas. Tanpa data CoinGecko, tidak ada skor sama sekali. Atribusi "Data by CoinGecko API" tampil di footer dan di setiap tampilan data.

## How Solana is used

Produk ini khusus membaca **data onchain Solana**: token mint, pool DEX Solana (Orca, Raydium, Pump.fun), trade di pool Solana, dan alamat wallet Solana (link Solscan di setiap wallet). Tidak ada chain lain yang didukung.

## File

- `index.html` — struktur UI (Bahasa Indonesia)
- `app.js` — fetch layer + scoring §9 + render (tanpa dependency)
- `styles.css` — styling (dark, mobile-first)
- `.env.example` — template env kosong (tanpa key asli)
- `../api-research.md` — riset endpoint + bukti live + scoring

## Yang belum / tidak dilakukan

- Repo GitHub: https://github.com/andrs0x-hue/cabal-check (publik, commit bde1160, 9 Des 2026). Belum di-submit ke Superteam; Analyst key belum diklaim (deadline 12 Des 2026 23:59 UTC).
- `/top_holders`, `/holders_chart`, `/top_traders`, `/megafilter` butuh Analyst key — belum diuji bentuk responsnya; akan ditambahkan setelah key diklaim (deadline klaim 12 Des 2026 23:59 UTC).
