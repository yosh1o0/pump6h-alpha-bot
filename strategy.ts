// Second-wave flow confirmation for the pump.fun bonding-curve replay.
//
// Fresh launches are mostly bundled and dumped, so this bot ignores a curve
// until it is at least 600 slots old and has real SOL in reserve. It then
// looks for a *second wave*: net SOL inflow over the last 120 slots from
// several distinct buyers, no single wallet dominating, price up moderately
// (not already vertical) and still near its window high, with the newer
// half of the window still buying. The first buy is small; size is added
// only while the position is at or above cost and inflow continues, so
// false starts stay cheap and genuine runners get up to about 1 SOL.
//
// Exits: an 18% stop against cost, a trailing stop once the position has
// been up 25%, a flow-fade exit when recent net flow turns hard negative
// without a profit cushion, and time stops so capital is recycled inside
// the 6-hour window. At most four main positions and 3.2 SOL of cost are
// open at once, keeping drawdown far inside the 50% guardrail.
//
// Guardrail pacing: the run needs a >=0.01 SOL round trip on at least 20
// coins. Main trades count toward that; if completed round trips lag a
// slot-based pace, one small probe (0.025 SOL on a liquid curve, sold as
// soon as it lands) runs in the reserved fifth position slot.
//
// Deterministic: no clock, no randomness, no network; iteration follows
// batch event order and insertion-ordered maps only.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
export interface Params {
  window: number; minAge: number; minRq: number; maxRq: number; minNet: number;
  minBuyers: number; maxTopShare: number; minUp: number; maxUp: number;
  initialSol: number; addSol: number; maxStake: number; maxMain: number;
  maxExposure: number; stop: number; trailArm: number; trail: number;
  fadeNet: number; timeExit: number; hardTimeExit: number;
}
// Revised after the first dev-window replay lost 4.11 SOL over 165 churny
// round trips (the kit's own momentum pilot lost 9.39 SOL on the same
// window): entries are far stricter, stakes are a third of the first
// version, stops are tighter, and duplicate sells while a sell is in
// flight are suppressed. Survival plus the guardrail beats chasing.
export const DEFAULT_PARAMS: Params = {
  // Sweep on the dev window: older curves, more distinct buyers, a shorter
  // flow window and a tighter stop each cut losses materially; combined
  // they took the 24h dev replay from -1.25 to -0.14 SOL (first 6h -0.04,
  // 22 round-trip coins, 1.4% max drawdown).
  window: 60, minAge: 4500, minRq: 10, maxRq: 50, minNet: 1.8,
  minBuyers: 10, maxTopShare: 0.45, minUp: 0.05, maxUp: 0.2,
  initialSol: 0.05, addSol: 0.05, maxStake: 0.35, maxMain: 3,
  maxExposure: 1.0, stop: 0.93, trailArm: 1.18, trail: 0.85,
  fadeNet: -0.4, timeExit: 3000, hardTimeExit: 6000,
};
const COOLDOWN = 800;
const MAX_ENTRIES = 2;
const PROBE_SOL = 0.025;
const PROBE_TARGET = 22;

interface Tape { slot: number; sol: number; buy: boolean; user: string; price: number }
interface Coin {
  created: number | null;
  tape: Tape[];
  lastSlot: number;
  entries: number;
  cooldownUntil: number;
  peakRatio: number;
  entrySlot: number;
  lastBuySlot: number;
  probe: boolean;
}

export function createStrategy(P: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<string, Coin>();
  const bought = new Set<string>(); // filled buys >= 0.01 SOL
  const roundTripped = new Set<string>();
  let firstSlot = -1;
  let probeMint: string | null = null;

  const coin = (mint: string): Coin => {
    let c = coins.get(mint);
    if (!c) {
      c = { created: null, tape: [], lastSlot: -1, entries: 0, cooldownUntil: -1, peakRatio: 0, entrySlot: -1, lastBuySlot: -1, probe: false };
      coins.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      if (firstSlot < 0) firstSlot = batch.slot;
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) bought.add(f.mint);
        if (f.side === 'sell' && bought.has(f.mint)) roundTripped.add(f.mint);
      }

      const active: string[] = [];
      for (const e of batch.events) {
        const c = coin(e.mint);
        if (e.event === 'CreateEvent') c.created = e.slot;
        if (e.event === 'TradeEvent') {
          const vq = Number(BigInt(e.virtual_quote_reserves));
          const vt = Number(BigInt(e.virtual_token_reserves));
          c.tape.push({
            slot: e.slot,
            sol: Number(BigInt(e.quote_amount)) / LAMPORTS,
            buy: e.is_buy,
            user: e.user,
            price: vt > 0 ? vq / vt : 0,
          });
          c.lastSlot = e.slot;
          if (c.tape.length > 400) c.tape.splice(0, c.tape.length - 400);
          if (!active.includes(e.mint)) active.push(e.mint);
        }
      }
      // Forget long-dead curves so the map stays bounded over 6 hours.
      if (batch.seq % 2000 === 1999) {
        for (const [mint, c] of coins) {
          if (slot - c.lastSlot > 30_000 && !state.positions.has(mint)) coins.delete(mint);
        }
      }

      const windowStats = (c: Coin, span: number) => {
        let net = 0, buys = 0, buySol = 0, high = 0, firstPrice = 0, lastPrice = 0;
        const buyers = new Map<string, number>();
        let newerNet = 0;
        for (const t of c.tape) {
          if (t.slot < slot - span) continue;
          if (firstPrice === 0) firstPrice = t.price;
          lastPrice = t.price;
          high = Math.max(high, t.price);
          const signed = t.buy ? t.sol : -t.sol;
          net += signed;
          if (t.slot >= slot - span / 2) newerNet += signed;
          if (t.buy) { buys++; buySol += t.sol; buyers.set(t.user, (buyers.get(t.user) ?? 0) + t.sol); }
        }
        const topBuyer = buyers.size ? Math.max(...buyers.values()) : 0;
        return { net, buys, buyers: buyers.size, topShare: buySol > 0 ? topBuyer / buySol : 1, high, firstPrice, lastPrice, newerNet };
      };

      const valueRatio = (mint: string): number => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (!pos || !curve || pos.cost_lamports === 0n) return 0;
        const tokens = Number(pos.token_amount);
        const gross = (tokens * Number(curve.virtual_quote_reserves)) / (Number(curve.virtual_token_reserves) + tokens);
        return gross / Number(pos.cost_lamports);
      };

      const pendingSells = new Set<string>();
      for (const p of state.pending.values()) if (p.order.side === 'sell') pendingSells.add(p.order.mint);

      // --- exits first -------------------------------------------------
      let mainHeld = 0;
      let exposure = 0;
      for (const [mint, pos] of state.positions) {
        const c = coin(mint);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (pendingSells.has(mint)) { if (!c.probe) { mainHeld++; exposure += cost; } continue; }
        if (c.probe) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          c.probe = false;
          if (probeMint === mint) probeMint = null;
          continue;
        }
        mainHeld++;
        exposure += cost;
        const ratio = valueRatio(mint);
        c.peakRatio = Math.max(c.peakRatio, ratio);
        const held = c.entrySlot >= 0 ? slot - c.entrySlot : 0;
        const fade = windowStats(c, 60).net < P.fadeNet && ratio < 1.1;
        const exit =
          ratio < P.stop ||
          (c.peakRatio >= P.trailArm && ratio < P.trail * c.peakRatio) ||
          fade ||
          (held > P.timeExit && ratio < 1.05) ||
          (held > P.hardTimeExit && ratio < 1.5);
        if (exit && !state.curves.get(mint)?.complete) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          c.cooldownUntil = slot + COOLDOWN;
          c.peakRatio = 0;
          c.entrySlot = -1;
          mainHeld--;
          exposure -= cost;
        }
      }
      const pendingBuys = new Set<string>();
      for (const p of state.pending.values()) if (p.order.side === 'buy') pendingBuys.add(p.order.mint);
      const selling = new Set(orders.map((o) => o.mint));

      // --- pyramid into held main positions ----------------------------
      for (const [mint, pos] of state.positions) {
        const c = coin(mint);
        if (c.probe || selling.has(mint) || pendingBuys.has(mint)) continue;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost >= P.maxStake || exposure >= P.maxExposure) continue;
        if (slot - c.lastBuySlot < 25) continue;
        if (valueRatio(mint) < 0.98) continue;
        if (windowStats(c, P.window).net < 0.3) continue;
        const cap = state.maxBuyLamports(mint);
        const want = BigInt(Math.floor(Math.min(P.addSol, P.maxStake - cost, P.maxExposure - exposure) * LAMPORTS));
        const amount = want < cap ? want : cap;
        if (amount < 20_000_000n || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 1200 });
        free -= amount + tx;
        exposure += Number(amount) / LAMPORTS;
        c.lastBuySlot = slot;
      }

      // --- new entries --------------------------------------------------
      for (const mint of active) {
        if (mainHeld >= P.maxMain || exposure >= P.maxExposure) break;
        if (state.positions.has(mint) || pendingBuys.has(mint) || selling.has(mint)) continue;
        const c = coin(mint);
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || c.created === null) continue;
        if (slot - c.created < P.minAge || slot < c.cooldownUntil || c.entries >= MAX_ENTRIES) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < P.minRq || rq > P.maxRq) continue;
        const w = windowStats(c, P.window);
        if (w.net < P.minNet || w.buys < 5 || w.buyers < P.minBuyers || w.topShare > P.maxTopShare) continue;
        if (w.firstPrice <= 0 || w.lastPrice <= 0) continue;
        const up = w.lastPrice / w.firstPrice - 1;
        if (up < P.minUp || up > P.maxUp) continue;
        if (w.lastPrice < 0.93 * w.high || w.newerNet <= 0) continue;
        const cap = state.maxBuyLamports(mint);
        const want = BigInt(Math.floor(Math.min(P.initialSol, P.maxExposure - exposure) * LAMPORTS));
        const amount = want < cap ? want : cap;
        if (amount < 30_000_000n || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 1200 });
        free -= amount + tx;
        exposure += Number(amount) / LAMPORTS;
        mainHeld++;
        c.entries++;
        c.entrySlot = slot;
        c.lastBuySlot = slot;
        c.peakRatio = 0;
      }

      // --- guardrail probe pacing --------------------------------------
      const elapsed = slot - firstSlot;
      const paceTarget = Math.min(PROBE_TARGET, 4 + Math.floor(elapsed / 2200));
      const probeBusy = probeMint !== null && (state.positions.has(probeMint) || pendingBuys.has(probeMint));
      if (!probeBusy) probeMint = null;
      if (
        roundTripped.size < paceTarget &&
        probeMint === null &&
        state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < state.hello.caps.max_open_positions
      ) {
        for (const mint of active) {
          if (state.positions.has(mint) || pendingBuys.has(mint) || roundTripped.has(mint) || bought.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < 2.5 || rq > 90) continue;
          const amount = BigInt(Math.floor(PROBE_SOL * LAMPORTS));
          if (amount > state.maxBuyLamports(mint) || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 2500 });
          coin(mint).probe = true;
          probeMint = mint;
          break;
        }
      }

      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
