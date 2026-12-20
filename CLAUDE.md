# CLAUDE.md

Orientation for Claude Code sessions working in this repo. For human-facing setup, data schema, scraper CLI, and deployment, read [`README.md`](./README.md) — don't duplicate it here.

## What this is

**Fishing Dashboard**: a static site (vanilla HTML/CSS/JS) that renders fish-count data scraped from three sister sites: sandiegofishreports.com, socalfishreports.com and norcalfishreports.com. Each site is a region with its own file, `data/<region>.json` (`sandiego`, `socal`, `norcal`). A Python scraper runs every 4h from a systemd timer on the OptiPlex (`scrape_run.sh`) and commits updated JSON back to `main`. GitHub Actions is a disabled, manual-only fallback. No backend, no build step, no framework, no tests.

## Commands

```bash
# Serve the dashboard (must be from repo root — paths are relative)
python -m http.server 8000           # → http://localhost:8000

# Run scraper (writes data/<region>.json)
pip install -r requirements.txt      # once
python automated_scraping/scripts/fish_reports_scraper.py                     # all regions, last 7 days
python automated_scraping/scripts/fish_reports_scraper.py --site socal --dry_run --verbose --date 2026-04-18
python automated_scraping/scripts/fish_reports_scraper.py --data_dir /tmp/scratch --days 7   # leave data/ alone
```

Scraper logs go to `scraper_v3.log` in the working directory. See `README.md` for full CLI flags.

## Repo map

| Path | Role |
|---|---|
| `index.html` | Single entry point. DOM mounts: `#reportsSection`, `#trendsSection`. Script load order (lines 59–66) is load-bearing — see below. |
| `static/js/dashboard.js` | **Daily Reports** view controller. Owns `_rt` state. |
| `static/js/trends.js` | **Trends** controller. Owns `_tr` state. Uses Chart.js. A **Now / History / Season** switch (`_tr.view`, `setView()`): Now = the All species view (trendsOverview.js), History = the chart and its options, Season = placeholder until built. A **shared filter bar** (Trip types chips, Landings and Boats pickers) sits above all three; `applyFilters()` builds `_tr.filtered`, the only report list the series functions and the overview read. Boats narrow to the picked landings. |
| `static/js/trendsOverview.js` | **Trends → All species** view (`window.TrendsOverview.render`): headline tiles, a **Trip types** filter (every block, denominators included, counts only the picked types), the **bite board** ("What's biting": top 8 species by trips that caught them in the last 7 days, plus a sortable all-species list), weekly quality/activity charts, "What's showing up over time" (% of trips by species group and by species, Week = last 52 weeks / Month = all data), trip types. Per-trip, as reported. The old Display: Table (Species Deltas) was retired in favor of the bite board. |
| `static/js/tripDuration.js` | Trip string parser + multi-day allocation, and `tripType()` (Half day / 3/4 day / Full day / Overnight / Multi-day). Reuse for any per-day math. |
| `static/js/landings.js` | Landing name → website map for the "Website" link in Daily Reports (`window.landingUrl`). Add a landing here when a new one shows up in the data. |
| `static/js/moon.js` | Moon phase util (`moonPhase`, `daysToNearestNewOrFull`). |
| `static/js/ui.js` | Shared primitives (multi-select, segmented control) on `window.UI`. Reuse before building new widgets. `makeMultiSelect({ groups })` gives the grouped (family) picker. |
| `static/js/speciesFamilies.js` | Species → family (`window.SpeciesFamilies`): one ordered keyword list that drives the grouped species pickers, the Trends "Family (all)" combined lines, and Daily Reports pill colors. |
| `static/css/style.css` | Design tokens in `:root` (colors, spacing, type scale, chart palette). Edit the token, not the rule. |
| `data/<region>.json` | **Generated output**, one file per source site. Don't hand-edit; the scraper overwrites it. |
| `automated_scraping/scripts/fish_reports_scraper.py` | `FishReportsScraper(site)` + CLI. `SITES` (per-region URL + city allowlist), `SIX_PACK_BOATS`, `BOAT_LANDING_OVERRIDES` at the top. Type-hinted; runs on 3.10+. |
| `scrape_run.sh` + `systemd/` | The scheduled run (every 4h, the only regular data writer). Runs in a dedicated clone that resets to `origin/main` each run. |
| `.github/workflows/scrape.yml` | Manual-only fallback, disabled in GitHub. Stop the timer before dispatching it. |

## Frontend architecture

- **Script load order matters.** `index.html` loads `moon.js` → `speciesFamilies.js` → `ui.js` → `tripDuration.js` → `trendsOverview.js` → `trends.js` → `moonCalendar.js` → `landings.js` → `dashboard.js`. Later files depend on globals defined earlier. Don't reorder without tracing dependencies.
- **No modules, no bundler.** Each JS file is a `<script>` tag; module scope is achieved with IIFEs / file-level closures.
- **State lives in one object per view.** `_rt` in `dashboard.js`, `_tr` in `trends.js`. No Redux, no observers — just module-scoped objects mutated by event handlers.
- **Public vs. private.** Underscore-prefixed helpers (`_rtChangeDate`, `_trRender`) are file-internal. Anything callable from another file or from HTML is attached to `window`.

## Scraper notes

- `scrape_date_range` is **idempotent per region file**: when new records are saved, any existing records for the dates in the new batch are dropped first. That is only safe because each file has exactly one source; never point two sites at one file.
- **Tracked cities are an allowlist** (`SITES[...].cities`). The socal and norcal pages also return Ventura, Avila Beach, San Francisco, Sausalito, Half Moon Bay, Monterey, Santa Cruz, Bodega Bay, Eureka and San Jose for free. Adding one is a line in `SITES` plus a backfill of that region.
- **Unposted dates come back as another day's page.** `_page_date` reads the `<h1>` date; on a mismatch `scrape_date` returns `None`, and `save_reports` removes any stored records for that date. Don't "fix" a missing day by hand-editing data: it's usually the site, not the scraper.
- **Six-packs are excluded** by name (`SIX_PACK_BOATS`). A boat new to a region that never carried more than 6 anglers logs a `WARNING` to review.
- **Landing comes from the boat cell's second link**, not the panel heading. On socal/norcal the panel is a city.
- Dedup key: `(date, location, boat, trip, anglers, species, count, released)`, plus `_dedupe_trips` for one trip listed under two landings. Each file is capped at 100,000 records (trimming logs a warning).
- Validate parsing changes with `--dry_run --verbose`, or `--data_dir` to a scratch folder, before touching the committed JSON.

## Gotchas

- **Multi-day trip allocation.** The source credits a trip's entire catch to its *return* date. `static/js/tripDuration.js` exposes two modes: **as-reported** (what the JSON stores) and **spread** (catch divided across the days the trip spanned). `trends.js` uses spread; `dashboard.js` surfaces a "Days" column and per-day rate. Any new per-day aggregation should reuse `tripDuration.js` — don't reimplement.
- **Moon phase is approximate.** Synodic cycle anchored to 2000-01-06, ±1 day accuracy. Fine for fishing. Don't swap in an astronomy dependency.
- **Relative paths.** The dashboard fetches `data/<region>.json` relative to the page, so it works from any directory that holds the whole repo (GitHub Pages serves it at `/fish-report/`, staging branch previews at `/b/<branch>/`). Never make a fetch or asset path absolute (leading `/`).
- **Regions switch by page reload.** `REGIONS` in `dashboard.js` maps region → file; the region comes from `?region=`, then localStorage, then `sandiego`. Changing it reloads the page, so Trends and Moon Calendar always initialize from one region's data. Don't add in-place region switching without making both views re-initializable.
- **Source links come from the data file** (`site_url`). Don't hard-code a site in the JS.
- **Species lookups.** Bag limits are `SPECIES_DAILY_LIMIT` in `dashboard.js` (species → daily limit per angler); add new species there. Families (pill color, grouped pickers) are in `speciesFamilies.js`: an **ordered** keyword list where the first match wins, so put specific families first (rockfish is checked before yellowtail so "Yellowtail Rockfish" lands in rockfish). A new species whose name contains an existing keyword is filed automatically; unmatched ones fall into "Other". Check new keywords against every region's species names for false matches.
- **Trends boat view** (`trends.js`, `isBoatView()`: By species with exactly one boat picked). Shows a boat header and its recent trips, one row per trip, newest first (10, or 5 on phones; tap one → Daily Reports), above the chart. Daily Reports "Trends →" (`_trFocusBoat`) opens it with Per angler/day and the boat's top 3 species families as combined lines. The chart title then reads "By species family"; the panel names the boat.
- **Trends line charts don't bridge gaps.** Line data is `{x, y}` points with a null inserted where neighbours are more than 3 days apart (daily) or not adjacent weeks (weekly), so no-report stretches show as breaks, not trends. No curve smoothing (`tension: 0`). Because data isn't index-aligned, tooltips and click handlers read `ctx.label` / the point's parsed x, never `labels[dataIndex]`. Chart.js `segment` styling can't do the gap break once `spanGaps` skips nulls; don't go back to it. X ticks are "Oct 6", unrotated.
- **Phone chart options fold.** Below 640px, Metric/Aggregation/Smoothing/Range, the hints and Attribution sit behind one "Chart options · …" button (`updateOptionsToggle()`, `.trends-body.is-folded`) that names the current settings.
- **Trends views are explicit, never implied by picker state.** The view switch alone decides Now / History / Season; an empty Species picker in History charts the top 5, not the overview. Drill-ins (bite board card, Daily Reports "Trends →") call `setView('history')`. `_trFocusBoat` clears a Landing or Trip types pick that would hide the boat entirely. Planned next: History rebuilt around Lines (Species / Groups / Boats) + Measure + Period, and boat detail as its own page.
- **% of trips is the dashboard's one share measure** (decided 2026-12-20). Not % of boats: over a month a boat counts if it caught a species once, which overstates the odds on any one trip. Don't mix the two.
- **Bite board rules** (`trendsOverview.js`). Metric is % of trips that caught the species; fish per angler/day counts only those trips. Change vs the prior week is in points, shown as "—" / "Too few trips to compare" when either week has <5 trips or the species was on <2 trips in both. ±8 points (`BITE_SWING`) = Heating up / Cooling, else Steady. Sparklines are a 7-day rolling % of trips; windows with <5 trips are gaps (scrape gaps otherwise spike to 0%/100%). Cards drill into the species chart; "Boats catching it →" calls `window._rtShowSpecies(sp)` in `dashboard.js` (Daily Reports on the latest day it was caught, filtered to it).
- **Combined family lines.** In Trends "By species", picking every species of a family charts one `<Family> (all)` line (`speciesLineKeys()` in `trends.js`); the "Families: Combined / By species" switch (`_tr.splitFamilies`) splits it back into one line per species, dropping members with no catch in range. The tooltip of an "(all)" line lists the per-species split (`_tr.speciesSplit`) before the boats. Counts, angler-days and the tooltip breakdown are keyed by line, so a trip that caught two species of the family counts its anglers once.
- **Trends breakdown is rebuilt on every `redraw()`.** `_tr.breakdown` (reset at the top of `redraw()`) is populated inside `seriesBySpecies()` and `seriesByBoat()` as a side effect of the main aggregation loop. The tooltip `label` callback reads from it synchronously. If you refactor the aggregation functions, ensure `_tr.breakdown` is still populated before `_tr.chart.update()` is called.

## Conventions

- JS: underscore prefix for private module state and helpers; public API on `window`. kebab-case for CSS classes and DOM IDs.
- CSS: change tokens in `:root` rather than individual rules. `[hidden]` is forced to `display: none` globally, so toggling `el.hidden` always works even on flex rows.
- Python: type hints, `logging` to both stdout and `scraper_v3.log`, constants UPPER_CASE at module top.

## Verifying a change (no test suite exists)

- **Scraper:** `python automated_scraping/scripts/fish_reports_scraper.py --dry_run --verbose --date <recent-date>` (add `--site` to narrow) and inspect stdout + `scraper_v3.log`. Check a few parsed records match the source page.
- **Frontend:** `python -m http.server 8000`, open the dashboard, exercise date nav, species filter, and the Trends section. Watch the browser console. If you can't actually open a browser in your environment, say so explicitly — don't claim the UI works.
- **Both:** `git diff data/` should be empty unless you intentionally ran the scraper without `--dry_run`.
