# Stage 1 first-screen prototype

This directory is an isolated measurement prototype. It is **not** referenced by
`a9-mini-app/` or `a9-official-web/` production entries and is not deployed.

## Variants

| Variant | First screen | Hydration |
| --- | --- | --- |
| A | current production entry | none (already full app) |
| B | inline HTML + inline critical CSS | only on first tab/CTA/wallet interaction |
| C | inline HTML + inline critical CSS | on idle after `load` |
| D | inline HTML + inline critical CSS | immediately after first paint |

The shell always uses server-provided round data, four tab links and a CTA. It
never writes storage and never calls a wallet SDK or a fund action. After the
real `app.js` is loaded, the shell removes its listeners and lets the production
router take over. The CTA only clicks the real CTA after hydration.

## Run

```bash
# terminal 1: official fixture API (live mode)
node a9-official-web/scripts/dev-server.mjs --port 14173

# terminal 2: mini demo prototype
node prototype/stage1-first-screen/server.mjs --entry mini --port 18491

# terminal 3: official live prototype
node prototype/stage1-first-screen/server.mjs --entry web --port 18473
```

Open:

- `http://127.0.0.1:18491/?variant=D`
- `http://127.0.0.1:18473/?variant=D`
- `?variant=B|C|D`, `?theme=dark`, `?lang=en`
- `http://127.0.0.1:18473/?variant=D&fail=1` for the live missing-data state

The web server proxies `/api/*` to the local fixture on `14173` and overrides
`/js/runtime-config.js` with `live + lockMode + testnet + apiBase:'' + fixture:true`.
It keeps `script-src 'self'`; there is no inline script.

## Measurement

The scripts and raw samples live in the external evidence directory
`/Users/yu1/Desktop/A9-stage1-evidence-20261205`:

- `scripts/measure-phase1.mjs`: A/B/C/D, 5 cold runs each, 390×844, 4× CPU,
  10/5 Mbps, 100 ms RTT, FCP/LCP/ready/CTA/hydration/requests/JS/CSS.
- `scripts/decompose-phase1.mjs`: TTFB, HTML transfer, FCP, hydration CSS/JS end.
- `03-tests/functional-phase1.json`: 32-cell viewport/theme/language matrix,
  interactions, fail state, Demo/Live isolation.
- `02-prototype/screens/`: first-screen and hydrated screenshots.

## Result summary

- Inline first screen: about **320 ms** (FCP 324–340 ms), 2 requests, 6.3–6.6 KB JS,
  0 external CSS.
- Hydration: about **1.4–1.6 s**; hydration complete 1.79–1.90 s from navigation.
- CTA action (real sheet): about **1.83–1.99 s** from navigation, i.e. the wait is
  moved to the first click, not removed.
- The 187/186 ms target is below the observed first-screen floor under these
  conditions; the full app cannot be hydrated in the remaining budget.

See the evidence report for the full breakdown and the decision request.
