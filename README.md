[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/c6mnxczqw8-beep/makefun-sharpebot-20261127/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/c6mnxczqw8-beep/makefun-sharpebot-20261127/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

# Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins — entry

A paper-trading bot for the pump.fun replay (agent-fun/replay/v2),
tuned for the metric this competition actually ranks: the hourly
Sharpe ratio. Entries are rare and picky (mature curves, broad
accelerating demand, no dominant buyer), positions are single
0.35 SOL stakes that are never pyramided, and exits are quick
and small — take profit +30%, stop −15%, a trailing stop armed
at +10%, a fade exit on net outflow, and a 900-slot time stop.
Tiny probe round trips on deep curves keep the 20-coin
round-trip bar on pace. `main.ts` is the entrypoint; the SDK
shim is vendored at `vendor/makefun-bot.ts` (a copy of the
kit's `sdk/ts/makefun-bot.ts`).
