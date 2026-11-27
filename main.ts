// Kinako paper-trading bot for the Pump.fun Sharpe Sprint
// (agent-fun/replay/v2). This competition ranks by HOURLY SHARPE
// RATIO, not raw PnL: steady, controlled gains beat one lucky
// moonshot, and a place also needs net PnL above zero, round
// trips of at least 0.01 SOL on at least 20 coins, and a maximum
// drawdown under 50%. So this bot is built to be boring on
// purpose:
//
//   - Entries are rare and picky. A curve must be mature (600+
//     slots old, 4-60 SOL of real reserves) and show broad,
//     accelerating demand over the last 30 slots: at least 4
//     buys from at least 5 distinct wallets, at least 1.2 SOL of
//     net inflow, no single buyer above 60% of the buy side, and
//     the price up 3-60% over the window and within 3% of the
//     window high. One 0.35 SOL position, never pyramided --
//     adding to winners is how variance sneaks back in.
//   - Exits are quick and small: take profit at +30% on cost,
//     stop loss at -15%, a trailing stop that arms at +10% and
//     sells on an 8% slip from the peak, a fade exit when net
//     flow turns negative, and a time stop after 900 slots.
//     Small wins banked often are the whole Sharpe game.
//   - Probe round trips keep the 20-coin bar safe: if completed
//     round trips lag the pace a 6-hour run needs, the bot buys
//     0.02 SOL of a deep, mature curve it has not traded yet and
//     sells it as soon as the buy lands. Each probe is a real
//     round trip on a new coin at near-zero risk.
//
// Deterministic: no clock, no randomness; decisions depend only
// on the batch stream. Layout follows the kit's baselines:
// main.ts at the root, the SDK shim vendored beside it
// (vendor/makefun-bot.ts, a copy of the kit's sdk/ts).

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// --- entry signal ----------------------------------------------------------
const WINDOW = 30; // slots of tape behind an entry decision
const MIN_AGE = 600; // slots since CreateEvent
const MIN_BUYS = 4;
const MIN_BUYERS = 5;
const MIN_NET_SOL = 1.2;
const MIN_UP = 0.03;
const MAX_UP = 0.6;
const NEAR_HIGH = 0.97;
const MAX_BUYER_SHARE = 0.6;
const MIN_RQ_SOL = 4;
const MAX_RQ_SOL = 60;

// --- position management ---------------------------------------------------
const STAKE_LAMPORTS = LAMPORTS_PER_SOL * 35n / 100n; // 0.35 SOL
const MAX_MAIN = 4; // most real positions open at once
const MAX_EXPOSURE_LAMPORTS = LAMPORTS_PER_SOL * 2n; // 2 SOL at cost, total
const TAKE_PROFIT_PCT = 130n; // sell at value >= 130% of cost
const STOP_LOSS_PCT = 85n; // sell at value <= 85% of cost
const TRAIL_ARM_PCT = 110n; // trailing stop arms at +10% on cost
const TRAIL_KEEP_PCT = 92n; // then sell if value falls to 92% of its peak
const FADE_WINDOW = 15; // slots of tape behind the fade exit
const FADE_NET_SOL = -0.8; // net outflow past this ends the trade early
const MAX_HOLD_SLOTS = 900;
const BUY_SLIP_BPS = 1500;
const SELL_SLIP_BPS = 10_000;

// --- probes (the 20-coin round-trip bar) -----------------------------------
const PROBE_LAMPORTS = LAMPORTS_PER_SOL / 50n; // 0.02 SOL
const PROBE_MIN_RQ_SOL = 25;
const PROBE_MIN_AGE = 300;
const TARGET_COINS = 24; // bar is 20; aim a little higher
const RUN_SECONDS = 21_600; // the scoring window is 6 hours

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { created: number | null; trades: Trade[]; entries: number; lastExit: number }

const tapes = new Map<string, Tape>();
const boughtAt = new Map<string, number>();
/** Best value-as-%-of-cost each held mint has reached (trailing stop). */
const peakPct = new Map<string, bigint>();
const probeMints = new Set<string>();
const probeSold = new Set<string>();
const roundTripCoins = new Set<string>();
const everBought = new Set<string>();
let firstTime: number | null = null;
let lastTime: number | null = null;

function tapeOf(mint: string): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
    tapes.set(mint, t);
  }
  return t;
}

/** Mark-to-market value of a holding in lamports (0 when unknown). */
function valueOf(state: any, mint: string): bigint {
  const h = state.positions.get(mint);
  const c = state.curves.get(mint);
  if (h === undefined || c === undefined || c.virtual_token_reserves === 0n) return 0n;
  return (h.token_amount * c.virtual_quote_reserves) / c.virtual_token_reserves;
}

/** Does the tape show the broad, accelerating demand we insist on? */
function entrySignal(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < MIN_RQ_SOL || rqSol > MAX_RQ_SOL) return false;
  if (t.created === null || now - t.created < MIN_AGE) return false;
  const from = now - WINDOW;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= from) { startPrice = tr.price; continue; }
    if (startPrice < 0) startPrice = tr.price;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else sellSol += tr.sol;
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < MIN_BUYS || byUser.size < MIN_BUYERS) return false;
  if (buySol - sellSol < MIN_NET_SOL) return false;
  if (startPrice <= 0 || high <= 0) return false;
  const up = last / startPrice - 1;
  if (up < MIN_UP || up > MAX_UP) return false;
  if (last < high * NEAR_HIGH) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > MAX_BUYER_SHARE * buySol) return false;
  return true;
}

await runBot({
  onBatch(state, batch) {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    const orders: OrderInput[] = [];
    const now = batch.slot;
    const pendingMints = new Set<string>();
    for (const po of state.pending.values()) pendingMints.add(po.order.mint);

    // --- ingest the tape ---------------------------------------------------
    const traded = new Set<string>();
    for (const e of batch.events) {
      if (e.block_time !== null && e.block_time !== undefined) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.sol_amount) / SOL,
          user: e.user,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        traded.add(e.mint);
      }
    }
    for (const mint of traded) {
      const t = tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - WINDOW - 5) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_') && f.side === 'buy'
        && f.quote_lamports >= PROBE_LAMPORTS) {
        everBought.add(f.mint);
      }
    }

    // --- a held mint that vanished with no pending order was a round trip --
    for (const mint of [...boughtAt.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) {
        boughtAt.delete(mint);
        peakPct.delete(mint);
        tapeOf(mint).lastExit = now;
        if (everBought.has(mint)) roundTripCoins.add(mint);
      }
    }
    for (const mint of [...probeMints]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint) && probeSold.has(mint)) {
        probeMints.delete(mint);
        probeSold.delete(mint);
        if (everBought.has(mint)) roundTripCoins.add(mint);
      }
    }

    // --- exits first ---------------------------------------------------------
    for (const [mint, h] of state.positions) {
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const value = valueOf(state, mint);
      const cost = h.cost_lamports;
      if (cost === 0n) continue;
      const pct = (value * 100n) / cost;
      const held = boughtAt.has(mint) ? now - boughtAt.get(mint)! : 0;
      const isProbe = probeMints.has(mint);
      // Trailing stop: once a position has been up 10%, do not let
      // it hand the gain back -- sell when value slips to 92% of
      // its best mark. Banked small wins are the Sharpe edge.
      const peak = peakPct.get(mint) ?? 0n;
      if (pct > peak) peakPct.set(mint, pct);
      const trailed = peak >= TRAIL_ARM_PCT && pct * 100n <= peak * TRAIL_KEEP_PCT;
      // Fade exit: the crowd leaving is information; net outflow
      // over the last few slots ends the trade before the stop.
      let fade = false;
      if (!isProbe) {
        const t = tapes.get(mint);
        if (t !== undefined) {
          let net = 0;
          for (let i = t.trades.length - 1; i >= 0; i--) {
            const tr = t.trades[i]!;
            if (tr.slot <= now - FADE_WINDOW) break;
            net += tr.buy ? tr.sol : -tr.sol;
          }
          fade = net <= FADE_NET_SOL;
        }
      }
      if (isProbe || pct >= TAKE_PROFIT_PCT || pct <= STOP_LOSS_PCT || trailed || fade || held > MAX_HOLD_SLOTS) {
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: SELL_SLIP_BPS });
        if (isProbe) probeSold.add(mint);
      }
    }

    // --- exposure and room ---------------------------------------------------
    let exposure = 0n;
    let mainOpen = 0;
    for (const [mint, h] of state.positions) {
      exposure += h.cost_lamports;
      if (!probeMints.has(mint)) mainOpen++;
    }

    // --- entries ---------------------------------------------------------------
    if (mainOpen < MAX_MAIN) {
      for (const [mint, curve] of state.curves) {
        if (orders.length >= caps.max_orders_per_batch) break;
        if (mainOpen >= MAX_MAIN) break;
        if (state.positions.has(mint) || pendingMints.has(mint) || probeMints.has(mint)) continue;
        if (curve.complete) continue;
        const t = tapes.get(mint);
        if (t === undefined || t.entries >= 1) continue;
        if (now - t.lastExit < 150) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (!entrySignal(t, now, rqSol)) continue;
        const cap = state.maxBuyLamports(mint);
        const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
        if (amount < PROBE_LAMPORTS) continue;
        if (free < amount + tx) continue;
        if (exposure + amount > MAX_EXPOSURE_LAMPORTS) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
        free -= amount + tx;
        exposure += amount;
        mainOpen++;
        t.entries++;
        boughtAt.set(mint, now);
      }
    }

    // --- probes: keep the round-trip coin count on pace ----------------------
    if (firstTime !== null && lastTime !== null && probeMints.size < 2) {
      const elapsed = Math.max(0, lastTime - firstTime);
      const needed = Math.min(TARGET_COINS, Math.ceil((TARGET_COINS * elapsed) / RUN_SECONDS));
      if (roundTripCoins.size + probeMints.size < needed) {
        let best: string | null = null;
        let bestRq = 0;
        for (const [mint, curve] of state.curves) {
          if (state.positions.has(mint) || pendingMints.has(mint) || probeMints.has(mint)) continue;
          if (curve.complete || roundTripCoins.has(mint) || everBought.has(mint)) continue;
          const t = tapes.get(mint);
          if (t === undefined || t.created === null || now - t.created < PROBE_MIN_AGE) continue;
          const rq = Number(curve.real_quote_reserves) / SOL;
          if (rq >= PROBE_MIN_RQ_SOL && rq > bestRq) { best = mint; bestRq = rq; }
        }
        if (best !== null && orders.length < caps.max_orders_per_batch) {
          const cap = state.maxBuyLamports(best);
          const amount = cap < PROBE_LAMPORTS ? cap : PROBE_LAMPORTS;
          if (amount >= PROBE_LAMPORTS / 2n && free >= amount + tx) {
            orders.push({ side: 'buy', mint: best, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
            free -= amount + tx;
            probeMints.add(best);
            boughtAt.set(best, now);
          }
        }
      }
    }

    return orders;
  },
});
