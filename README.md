# Steady Sharpe Paper Bot

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/choirunconslet-boop/sharpe-sprint-entry/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/choirunconslet-boop/sharpe-sprint-entry/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A steady-Sharpe paper-trading bot for make.fun's "Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins" bounty ($2 in USDC). It trades paper money on a 6-hour pump.fun forward replay and is ranked by hourly Sharpe ratio, so steady, controlled gains beat one lucky moonshot.

## Strategy

Many small, short, disciplined round trips. Every position risks the same tiny stake (0.02 SOL out of 10 SOL paper capital, at most 5 open), exits are mechanical, and no coin is chased after it already ran far.

- **Entry — strict momentum only.** A coin qualifies only when its recent tape shows real, broad-based, accelerating buying: net SOL inflow of at least 3 SOL over the last 20 trades, at least 12 buy trades from at least 10 distinct buyers, price up 10–25% over the tape, price near its recent high, the newer half of the tape bringing at least as much inflow as the older half, and real SOL reserves between 2 and 30 SOL. Coins younger than 30 slots are skipped.
- **Exit — whole position, first trigger wins.** Take-profit +35%, stop-loss −6%, a trailing stop (8% under the peak once up 10%), a hard time limit, or a fade in tape flow (recent net SOL turning clearly negative). Sells go out with wide slippage so an exit is never refused for price movement.
- **Guardrails.** 0.02 SOL per round trip clears the 0.01 SOL floor; the strict entry still traded 129 distinct coins on the dev window, far above the 20-coin minimum, with a 1.5% max drawdown against the 50% limit.

## Run it

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

Pure TypeScript, zero dependencies, no network, no real funds. Deterministic by construction (no clock, no environment reads, no randomness), so the two grading runs match byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=j32a98da&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>
