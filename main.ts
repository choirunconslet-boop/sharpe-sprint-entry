// Steady Sharpe paper bot for the pump.fun replay (agent-fun/replay/v2).
//
// Idea: many small, short, disciplined round trips beat one lucky moonshot.
// Ranking is hourly Sharpe, so the bot wants a stream of small positive
// trades with capped downside, not a single big win. Every position risks
// the same tiny stake (0.02 SOL), exits are mechanical, and no coin is
// chased after it already ran far.
//
// How the replay talks to this bot (hello / batch / orders / slot):
// the harness sends one `hello` line, then one `batch` per slot with the
// slot's events, marks, fills and account, and this bot answers each batch
// with a reply listing its orders for that slot. Orders decided on the
// batch for slot s fill at slot s + latency_slots. Nothing here reads the
// clock, the environment or Math.random, so two runs agree byte for byte.
//
// Entry: a curve earns a buy only when its recent tape shows real,
// broad-based, accelerating buying -- net SOL inflow over the last
// trades, several distinct buyers, price up a little (not a vertical
// moon already), price sitting near its recent high, the newer half of
// the tape bringing at least as much inflow as the older half, and real
// SOL reserves in a sane band. The buy is small on purpose: 0.02 SOL
// floor with room for fees, and five open slots at most keeps total
// exposure at 0.10 SOL out of 10 SOL capital, so one bad coin cannot
// dent the account and drawdown stays far under the 50% guardrail.
//
// Exit: sell the whole position on the first of take-profit (+30% over
// cost), stop-loss (-6% under cost), a trailing stop (8% under the peak
// value once the position is up 10%), a hard time limit, or a fade in
// tape flow (recent net SOL turning clearly negative). Sells go out
// with wide slippage so an exit is never refused for price movement.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// ------------------------------------------------------------------ tuning

/** SOL staked in one position (0.02 SOL: above the 0.01 SOL round-trip floor). */
const STAKE_LAMPORTS = LAMPORTS_PER_SOL / 50n;
/** Trades kept per curve for the entry tape. */
const TAPE_LEN = 20;
/** Smallest net SOL inflow over the tape that counts as buying pressure. */
const MIN_NET_INFLOW_SOL = 3.0;
/** Smallest number of buy trades on the tape. */
const MIN_BUYS = 12;
/** Smallest number of distinct buying wallets on the tape. */
const MIN_BUYERS = 10;
/** Price rise over the tape, lower and upper bound (skip flat coins and vertical moons). */
const MIN_PRICE_UP = 0.1;
const MAX_PRICE_UP = 0.25;
/** Newer-half net inflow must be at least this multiple of the older half's (acceleration). */
const MIN_ACCEL = 1.0;
/** Price now must be at least this share of the tape's high. */
const NEAR_HIGH = 0.9;
/** Real SOL reserves at entry, lower and upper bound. */
const MIN_REAL_SOL = 2;
const MAX_REAL_SOL = 30;
/** Slots after a CreateEvent before a coin may be bought (skip instant dumps). */
const MIN_AGE_SLOTS = 30;
/** Slots to wait after exiting a coin before it may be bought again. */
const COOLDOWN_SLOTS = 200;
/** Take profit / stop loss, as a share of cost. */
const TAKE_PROFIT = 0.35;
const STOP_LOSS = 0.06;
/** Trailing stop: arms once value is up this much, then sells 8% under the peak. */
const TRAIL_ARM = 0.1;
const TRAIL_DROP = 0.08;
/** Hard time limit on a hold, in slots. */
const MAX_HOLD_SLOTS = 3000;
/** Fade exit: net SOL over the last FADE_TRADES trades below this. */
const FADE_TRADES = 10;
const FADE_NET_SOL = -1.0;
/** Buy slippage (bps); sells always go out wide so exits are not refused. */
const BUY_SLIPPAGE_BPS = 1000;
const SELL_SLIPPAGE_BPS = 10_000;

// ------------------------------------------------------------------ per-coin tape

interface TapeTrade {
  price: number; // SOL per token, from virtual reserves after the trade
  sol: number; // signed SOL: +buy, -sell
  isBuy: boolean;
  user: string;
}

interface Coin {
  mint: string;
  createdSlot: number | null;
  tape: TapeTrade[];
  high: number; // highest tape price seen
  cooldownUntil: number;
  boughtSlot: number;
  peakValue: bigint; // best mark-to-market value of the open position, lamports
}

const coins = new Map<string, Coin>();

function coinFor(mint: string): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = { mint, createdSlot: null, tape: [], high: 0, cooldownUntil: -1, boughtSlot: -1, peakValue: 0n };
    coins.set(mint, c);
  }
  return c;
}

/** Price of one token in lamports, from virtual reserves (0 when reserves are missing). */
function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n || virtualQuote <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

/** Net SOL over the last n tape trades. */
function netSol(tape: TapeTrade[], n: number): number {
  let sum = 0;
  const start = Math.max(0, tape.length - n);
  for (let i = start; i < tape.length; i++) sum += tape[i].sol;
  return sum;
}

// ------------------------------------------------------------------ the bot

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slotsLeft = caps.max_open_positions - state.committedPositionCount();
    // Mints with an order already in flight (pending is keyed by client_id).
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);
    // Coins already bought on this batch, so one batch never buys the same mint twice.
    const boughtThisBatch = new Set<string>();

    // Fold this batch's events into the per-coin tapes first.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinFor(e.mint);
        c.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const c = coinFor(e.mint);
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (price > 0) {
          c.tape.push({
            price,
            sol: (e.is_buy ? 1 : -1) * Number(BigInt(e.sol_amount)) / 1e9,
            isBuy: e.is_buy,
            user: e.user,
          });
          if (c.tape.length > TAPE_LEN) c.tape.splice(0, c.tape.length - TAPE_LEN);
          if (price > c.high) c.high = price;
        }
      } else {
        // CompleteEvent: the curve is done; drop it so it is never re-entered.
        coins.delete(e.mint);
      }
    }

    // Exits first: every open position is checked against its mechanical rules.
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      const value = (holding.token_amount * BigInt(Math.floor(price * 1e12))) / 1_000_000_000_000n;
      const cost = holding.cost_lamports;
      const c = coinFor(mint);
      if (value > c.peakValue) c.peakValue = value;
      const heldSlots = c.boughtSlot >= 0 ? batch.slot - c.boughtSlot : 0;
      const up = Number(value - cost) / Number(cost);
      const fade = netSol(c.tape, FADE_TRADES);
      const shouldSell =
        up >= TAKE_PROFIT ||
        up <= -STOP_LOSS ||
        (c.peakValue > (cost * BigInt(Math.floor((1 + TRAIL_ARM) * 1000))) / 1000n &&
          value < (c.peakValue * BigInt(Math.floor((1 - TRAIL_DROP) * 1000))) / 1000n) ||
        heldSlots >= MAX_HOLD_SLOTS ||
        fade <= FADE_NET_SOL;
      if (!shouldSell) continue;
      if (orders.length >= caps.max_orders_per_batch) break;
      orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      c.cooldownUntil = batch.slot + COOLDOWN_SLOTS;
      c.boughtSlot = -1;
      c.peakValue = 0n;
    }

    // Entries: walk the batch's coins in event order, buy only the tape that
    // shows broad, accelerating buying and has not already run away.
    for (const e of batch.events) {
      if (orders.length >= caps.max_orders_per_batch || slotsLeft <= 0) break;
      if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
      const mint = e.mint;
      if (state.positions.has(mint)) continue;
      if (pendingMints.has(mint)) continue;
      if (boughtThisBatch.has(mint)) continue;
      const c = coins.get(mint);
      if (c === undefined) continue;
      if (c.createdSlot !== null && batch.slot - c.createdSlot < MIN_AGE_SLOTS) continue;
      if (batch.slot < c.cooldownUntil) continue;
      if (c.tape.length < 8) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const realSol = Number(curve.real_quote_reserves) / 1e9;
      if (realSol < MIN_REAL_SOL || realSol > MAX_REAL_SOL) continue;
      const first = c.tape[0].price;
      const last = c.tape[c.tape.length - 1].price;
      if (first <= 0 || last <= 0) continue;
      const rise = last / first - 1;
      if (rise < MIN_PRICE_UP || rise > MAX_PRICE_UP) continue;
      if (last < NEAR_HIGH * c.high) continue;
      if (netSol(c.tape, TAPE_LEN) < MIN_NET_INFLOW_SOL) continue;
      // Acceleration: the newer half of the tape must bring at least as
      // much net inflow as the older half; fading pushes are skipped.
      const half = Math.floor(c.tape.length / 2);
      const oldFlow = netSol(c.tape.slice(0, half), half);
      const newFlow = netSol(c.tape.slice(half), c.tape.length - half);
      if (newFlow < MIN_ACCEL * Math.max(oldFlow, 0)) continue;
      let buys = 0;
      const buyers = new Set<string>();
      for (const t of c.tape) if (t.isBuy) { buys++; buyers.add(t.user); }
      if (buys < MIN_BUYS || buyers.size < MIN_BUYERS) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < STAKE_LAMPORTS) continue;
      if (free < STAKE_LAMPORTS + txFee) continue;
      orders.push({ side: 'buy', mint, quote_lamports: STAKE_LAMPORTS, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= STAKE_LAMPORTS + txFee;
      slotsLeft -= 1;
      c.boughtSlot = batch.slot;
      c.peakValue = 0n;
      boughtThisBatch.add(mint);
    }

    return orders;
  },
});
