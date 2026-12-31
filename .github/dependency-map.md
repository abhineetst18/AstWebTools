# ZP3-AstWebTools — Dependency Map

Static PWA ("My Tools"), no build step. Served as-is; `sw.js` caches the app shell.

## Files

| File | Role | Consumed by |
|------|------|-------------|
| `index.html` | All views, CSS tokens, DOM ids used by every module | `js/*.js` (by element id) |
| `js/app.js` | View routing (`VIEWS`), theme toggle | `index.html` |
| `js/phev.js` | PHEV cost calculator | `index.html`; imports `csv-parser.js`; fetches `data/fuel-price.json` |
| `js/csv-parser.js` | Volvo trip CSV parsing | `phev.js` |
| `js/fuel-history.js` | Fuel price history chart; fetches `data/fuel-price-history.json`; exposes nearest-data-point and keyboard selection helpers for the chart crosshair | `index.html` (`#view-phev`), `tests/fuel-history.test.mjs` |
| `data/fuel-price.json` | Göteborg 95 E10 snapshot; `scripts/update_fuel_price.py` fetches and parses every numbered listing page with bounded retries and a 20-page cap. It fails before writing on incomplete pagination, fewer than 50 unique listed stations, fewer than 3 fresh priced stations, or a fresh price outside 10–30 SEK/l. The workflow (`.github/workflows/update-fuel-price.yml`) upserts daily history, commits both data files, and stages both in the Pages artifact. It runs on two daily schedules under the `fuel-price` concurrency group and rebases before pushing; the temporary listing-HTML diagnostic artifact is removed. | `phev.js` (network-first in `sw.js`) |
| `data/fuel-price-history.json` | Sorted array of unique daily `{date YYYY-MM-DD Stockholm day, median, cheapest, mostExpensive, average, stationCount}` entries; same-day entries are replaced by the latest price snapshot. | `js/fuel-history.js` (network-first in `sw.js`); `Publish AstWebTools` artifact |
| `scripts/backfill-fuel-history.py` | Rebuilds history from the Git history of `data/fuel-price.json` (e.g. `--ref origin/main`) | CLI |
| `js/banana-cake.js` | Banana cake formulation, recipe text, consistency check | `index.html`, tests |
| `sw.js` | Cache-first app shell (`mytools-v15`, `SHELL`); network-first `/data/` with cached fallback | browser; `tests/fuel-cache.test.mjs` |
| `tests/banana-cake.test.mjs` | `node --test tests/*.test.mjs` acceptance tests | — |
| `tests/fuel-history.test.mjs` | Fuel history date-range, gap, and chart behavior tests | `node --test tests/*.test.mjs` |
| `tests/fuel-cache.test.mjs` | Reads and executes `sw.js` in a VM to check data caching | `node --test tests/*.test.mjs` |

### GitHub Pages

Set **Settings > Pages > Source** to **GitHub Actions**. The **Publish AstWebTools**
workflow deploys on pushes to `main`. Scheduled and manual runs on `main` also
refresh `data/fuel-price.json` before uploading the public files. A separate
deployment job publishes the artifact and checks that the public snapshot matches
it. No personal access token is required. If branch rules reject the workflow's
snapshot commit, review the run's push error before changing any branch rules.

The published artifact contains `index.html`, `manifest.json`, `sw.js`, `icon.svg`,
all files under `js/`, and both `data/fuel-price.json` and
`data/fuel-price-history.json`.

The calculator labels snapshots at least 48 hours old as stale and does not
apply them automatically. Manually entered prices survive reloads; use the fuel
refresh button to replace one with the station snapshot. When the request fails,
the service worker can reuse one previously downloaded snapshot.
Trip-log imports prefill the electric-share slider; the calculator uses the
slider value if the user later adjusts it.

**Mutation trigger:** changing or adding any shell JS file requires updating `SHELL` and bumping `CACHE` in `sw.js` (currently `mytools-v15`), otherwise installed PWAs keep serving the old file.

## Fuel price snapshot contracts

- The parser reads only `li.cp-row` inside `ul.cp-list`; a station key is the normalized station link/slug when present, otherwise normalized brand plus address. Reports dated today or yesterday in `Europe/Stockholm` are fresh; `0,00` and missing prices are not reports. Duplicate stations keep the newest report.
- Existing snapshot fields remain: `median`, `cheapest`, `mostExpensive`, `average` (2 decimal places), `updatedAt` (UTC run time), `source` (`bensinpriser.nu`), and `commune` (`goteborg`). **`stationCount` now means fresh priced stations used across all fetched pages**, not all reported prices in the first page.
- `cheapestNoMembership` is the lowest fresh St1/Ingo report; `cheapestNoMembershipInclPreem` also considers Preem. Each is `{price, brand, station (address), reportedDate}` or `null` when no eligible fresh report exists.
- `brandStats` contains fresh priced count/min/median/max by brand. `listedStations` is the total number of unique stations seen (including rows with no current price); `pagesFetched` is the number of successfully fetched unique pagination pages; `oldestReportUsed` is the oldest fresh report date used for the summary.
- A snapshot is written only after pagination is exhausted and all station-count, freshness-count, and price-range checks pass. The workflow removes the temporary listing HTML diagnostic upload.
- The history upsert keeps its existing whitelist/schema: `{date, median, cheapest, mostExpensive, average, stationCount}`. Additive snapshot fields are not copied into history.

## Fuel history contracts

- Week is the trailing 7 Stockholm calendar days inclusive; Month is the trailing 30 Stockholm calendar days inclusive; All has no date bounds; Custom validates ISO dates and requires `from <= to`.
- Missing calendar days break the median line; no line is drawn across gaps.
- The interactive chart starts on the latest day in the active range and uses a vertical crosshair plus median dot to inspect the nearest day with data; sparse-date gaps are skipped. The readout announces ISO date, exact median, and cheapest–most expensive range in kr/l via `#fuel-history-readout`. Mouse hover and pointer/touch drag or tap update the selection; desktop pointer leave and Escape hide the crosshair, while touch keeps the last tapped day. The focusable chart supports Left/Right by data point and Home/End; range changes preserve a selected day when present, otherwise reset to the latest day, and resize keeps the selected day.
- The range selection is written to `localStorage` under `mytools_fuelhistory_v1`, but each page open defaults the active preset to Week (saved presets are ignored); previously saved custom `from`/`to` dates are retained for reuse.
- The history JSON schema is consumed by `js/fuel-history.js`; changing `data/fuel-price-history.json` without updating that module breaks the consumer.

## Banana cake contracts

- `ANCHORS` (banana-cake.js) hold the **calculated** (pre-calibration) quantities of tested bakes: 200, 270, 320 and 450 g. Between anchors values are linearly interpolated. Below 200 g they are scaled proportionally from the 200 g anchor (linear extrapolation drives milk and oil negative). Above 450 g the last segment is extrapolated.
- Spoon measures round to ⅛ tsp (`formatTsp`).
- `bananaCondition` (`normal` | `wet`) **never changes the calculated flour**. `wet` only adds a warning that cites the one observed 200 g wet-banana bake (+30 g, 125 → 155 g) as an example, not a rule.
- Every generated method contains the `CONSISTENCY CHECK (mandatory, before baking)` step, before `Bake at…`. The tests assert this.
- No bake history is stored. UI state only: `localStorage['mytools_bananacake_v1']` (inputs, including `bananaCondition`, `bananaState` (`fresh` | `frozen`) and `vanillaType` (`essence` | `sugar`)).
- Displayed ingredient, method, and moisture-note gram/ml quantities of 20 or more are rounded to the nearest 5 at presentation; quantities below 20 retain nearest-1 precision. The entered banana weight is not rounded. Presentation rounding does not feed back into calculations; spoon measures retain ⅛-tsp rounding. `ANCHORS` are unchanged.
- UI state under `localStorage['mytools_bananacake_v1']` now also includes `bananaState` (`fresh` | `frozen`, default `fresh`) and `vanillaType` (`essence` | `sugar`, default `sugar`). Legacy saved objects merge `DEFAULTS`, so missing fields receive defaults. Frozen state adds method guidance only and does not change calculated flour or milk; `bananaCondition` remains independent and `wet` never changes calculated flour.
- Vanilla sugar uses 2 tsp per 1 tsp vanilla essence and about 4 g per teaspoon; it is mixed with dry ingredients and its weight is deducted from granulated sugar. Vanilla essence is mixed with wet ingredients and does not reduce granulated sugar.
- `STANDARD_LOAF_PAN` documents an approximate 1.5 L / 23 × 13 cm pan and a ⅔ fill limit; capacity warnings use an approximate batter mass-to-volume estimate and suggest muffins for the remainder or the round pan. Loaf guidance uses the same temperature with longer bake ranges and centre-skewer/foil guidance.
- Glass bake times add 10 min to the low end and 15 min to the high end of each numeric base range and display as one combined range with the reason; the extrapolated loaf case keeps its caution. Glass pans are unmoulded after about 10 min (metal stays 15 min), with doneness judged at the centre rather than the edges. Glass plus blueberries adds a combined warning recommending a metal pan.
- When blueberries are selected, the consistency check says to aim for the thicker end of the target; toss berries with 1 tbsp of measured flour, fold about ⅔ in by hand at the end, and scatter the remaining ⅓ on top after pouring.
