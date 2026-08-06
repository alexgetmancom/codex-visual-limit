# Codex Visual Limit

For Codex gamblers who can’t relax while unused tokens are still on the table.

This tiny unofficial macOS hack rewrites the remaining-percentage number Codex
shows you. Your real limit stays the same. Only the dopamine interface gets
recalibrated — so your brain may finally discover life outside coding.

Either command quits Codex and relaunches it already patched — nothing to do by
hand.

**Update (2026-08-06):** random mode is new, suggested by
[@madewithv](https://x.com/madewithv) and [@bolayer](https://x.com/bolayer) —
halving is reversible arithmetic, a random number is not.

## Random mode — you never know the real number

`42% → 82%` · `88% → 32%` · `100% → 20%`

```bash
CODEX_LIMIT_MODE=random node codex-visual-limit.mjs --restart
```

The one thing it never lies about is running out. At `10%` real and below the
true number is shown untouched, and random mode never displays anything under
`11%` — so a low number on screen always means a low number for real.

The fake value is derived from the real one plus a per-run seed, so it stays put
while you work and changes the next time you run the script.

## Half mode — the original

`100% → 50%` · `7% → 4%`

```bash
node codex-visual-limit.mjs --restart
```

Predictable, and that is the catch: you can always multiply the number back.

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `CODEX_LIMIT_MODE` | `half` | `half` or `random` |
| `CODEX_LIMIT_FACTOR` | `0.5` | multiplier used by `half` |
| `CODEX_LIMIT_TRUTH_FLOOR` | `10` | at or below this real percentage, `random` tells the truth |
| `CODEX_LIMIT_DEBUG_PORT` | `9222` | CDP port used to inject the patch |

Unofficial and unaffiliated with OpenAI. Updates may break it.
