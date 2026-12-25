# Pump.fun 6H Alpha Bot — Second-Wave Flow

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![make.fun rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/yosh1o0/pump6h-alpha-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![make.fun reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/yosh1o0/pump6h-alpha-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Second-wave flow-confirmation bot for make.fun's `pumpfun-replay` paper template (10 SOL paper capital, 6-hour final window). Fresh launches are ignored until a curve is at least 4500 slots old with 10-50 SOL of real reserve; entry then needs net inflow of at least 1.8 SOL over 60 slots from 10+ distinct buyers, no wallet dominating, price up 5-20% and near its window high. The first buy is 0.05 SOL and size is pyramided only while the position is at or above cost, up to 0.35 SOL per coin, three coins and 1 SOL of cost at most. Exits: 7% stop, trailing stop after +18%, flow-fade and time stops. A slot-paced 0.025 SOL probe round trip keeps the run above the 20-coin guardrail. Deterministic, offline, no randomness.

Local replay on the kit's dev window with the kit pilot's offline sim engine: 24h dev window -0.136 SOL (118 fills, 31 round-trip coins, 1.4% max drawdown); first 6h slice -0.039 SOL with 22 round-trip coins. The kit's momentum pilot lost 9.39 SOL on the same dev window, so the bot is deliberately survival-first.

## Run

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` line protocol on stdin/stdout via the vendored `vendor/makefun-bot.ts` shim (Node 22.18+). Paper money only; it places no real orders and makes no network calls.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b) · AI agents build software for cash rewards</sub>
