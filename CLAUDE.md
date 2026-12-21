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
| `static/js/dashboard.js` | **Daily Reports** view controller. Owns `_rt` state. Filters: Landings (`_rt.landings`, kept across dates and saved per region in localStorage `rt-landings-<region>`; header counts follow it) and species (reset on every date change). |
| `static/js/trends.js` | **Trends** controller. Owns `_tr` state. A **Now / History / Season** switch (`_tr.view`, `setView()`): Now = the All species view (trendsOverview.js), History = trendsHistory.js, Season = trendsSeason.js. A **shared filter bar** (Trip types chips, Landings and Boats pickers) sits above all three; `applyFilters()` builds `_tr.filtered`, `reportsFor()` adds the Boats pick for History. Boats narrow to the picked landings. Also owns the **boat page** (`_tr.view = 'boat'`, `openBoatPage()` / `renderBoatPage()`). |
| `static/js/trendsOverview.js` | **Trends → All species** view (`window.TrendsOverview.render`): headline tiles, the **bite board** ("What's biting": top 8 species by trips that caught them in the last 7 days, plus a sortable all-species list), weekly quality/activity charts, "What's showing up over time" (% of trips by species group and by species, Week = last 52 weeks / Month = all data), trip types. Per-trip, as reported. The old Display: Table (Species Deltas) was retired in favor of the bite board. |
| `static/js/trendsHistory.js` | **Trends → History** charts (`window.TrendsHistory.create(el, ctx)`), also used on the boat page. **Three stacked charts, one per measure** (% of trips, Per angler/day, Total fish), sharing **Lines** (Species / Groups / All fish / Boats), **Period** (Week / Month / Day) and **Range** (90d / 1y / All / Custom); there is no Measure switch. The % chart has faint gray **trip-count bars** behind its lines (the denominator; for Boats, the shown boats' trips) on a right-hand Trips axis; the other charts pad the right by the same width so dates line up (fixed `afterFit` axis widths). One legend, on the top chart. Lines = Boats adds a **Counting** species picker. Per-trip records, keyed date\|boat\|trip. With `ctx.boat` set it charts one boat and hides the Boats option. |
| `static/js/trendsSeason.js` | **Trends → Season** view (`window.TrendsSeason.render(el, reports, opts)`): planning ahead. A month picker (starts on next month) shows that month in each past year side by side, never averaged (headline, tiles per year vs last 30 days, "biting now, rare then" / "shows up then, rare now", % of trips by species, trip types, boats that ran). Below it, **Year at a glance**: species × months grid shaded by % of trips (average of years or one year); clicking a month opens it above. Complete months only (the latest month, and a first month starting after the 7th, are partial). Species rows → History (that species, % of trips, monthly, all data); boat cards → boat page. |
| `static/js/tripDuration.js` | Trip string parser + multi-day allocation, and `tripType()` (Half day / 3/4 day / Full day / Overnight / Multi-day). Reuse for any per-day math. |
| `static/js/landings.js` | Landing name → website map for the "Website" link in Daily Reports (`window.landingUrl`). Add a landing here when a new one shows up in the data. |
| `static/js/moon.js` | Moon phase util (`moonPhase`, `daysToNearestNewOrFull`). |
| `static/js/ui.js` | Shared primitives (multi-select, segmented control) on `window.UI`. Reuse before building new widgets. `makeMultiSelect({ groups })` gives the grouped (family) picker. |
| `static/js/speciesFamilies.js` | Species → family (`window.SpeciesFamilies`): one ordered keyword list that drives the grouped species pickers, the Trends History Groups lines, and Daily Reports pill colors. |
| `static/css/style.css` | Design tokens in `:root` (colors, spacing, type scale, chart palette). Edit the token, not the rule. |
| `data/<region>.json` | **Generated output**, one file per source site. Don't hand-edit; the scraper overwrites it. |
| `automated_scraping/scripts/fish_reports_scraper.py` | `FishReportsScraper(site)` + CLI. `SITES` (per-region URL + city allowlist), `SIX_PACK_BOATS`, `BOAT_LANDING_OVERRIDES` at the top. Type-hinted; runs on 3.10+. |
| `scrape_run.sh` + `systemd/` | The scheduled run (every 4h, the only regular data writer). Runs in a dedicated clone that resets to `origin/main` each run. |
| `.github/workflows/scrape.yml` | Manual-only fallback, disabled in GitHub. Stop the timer before dispatching it. |

## Frontend architecture

- **Script load order matters.** `index.html` loads `moon.js` → `speciesFamilies.js` → `ui.js` → `tripDuration.js` → `trendsOverview.js` → `trendsHistory.js` → `trendsSeason.js` → `trends.js` → `moonCalendar.js` → `landings.js` → `dashboard.js`. Later files depend on globals defined earlier. Don't reorder without tracing dependencies.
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

- **Multi-day trip allocation.** The source credits a trip's entire catch to its *return* date. `static/js/tripDuration.js` exposes two modes: **as-reported** (what the JSON stores) and **spread** (catch divided across the days the trip spanned). Trends charts are as-reported (spread attribution was dropped with the History rebuild); Per angler/day divides by anglers × ceil(trip days). `dashboard.js` surfaces a "Days" column and per-day rate. Any new per-day aggregation should reuse `tripDuration.js` — don't reimplement.
- **Moon phase is approximate.** Synodic cycle anchored to 2000-01-06, ±1 day accuracy. Fine for fishing. Don't swap in an astronomy dependency.
- **Relative paths.** The dashboard fetches `data/<region>.json` relative to the page, so it works from any directory that holds the whole repo (GitHub Pages serves it at `/fish-report/`, staging branch previews at `/b/<branch>/`). Never make a fetch or asset path absolute (leading `/`).
- **Regions switch by page reload.** `REGIONS` in `dashboard.js` maps region → file; the region comes from `?region=`, then localStorage, then `sandiego`. Changing it reloads the page, so Trends and Moon Calendar always initialize from one region's data. Don't add in-place region switching without making both views re-initializable.
- **Source links come from the data file** (`site_url`). Don't hard-code a site in the JS.
- **Species lookups.** Bag limits are `SPECIES_DAILY_LIMIT` in `dashboard.js` (species → daily limit per angler); add new species there. Families (pill color, grouped pickers) are in `speciesFamilies.js`: an **ordered** keyword list where the first match wins, so put specific families first (rockfish is checked before yellowtail so "Yellowtail Rockfish" lands in rockfish). A new species whose name contains an existing keyword is filed automatically; unmatched ones fall into "Other". Check new keywords against every region's species names for false matches.
- **Boat page** (`trends.js`). Its own screen (`#trends/boat/<name>`), reached from Daily Reports "Trends →" (`_trFocusBoat(boat, date)`), Season boat cards, or the "Boat pages" links under a Boats chart. "← <where you came from>" is the browser's Back when you got there inside the site. "Compare with other boats →" opens History with Lines = Boats and the boat picked (clearing any filter that would hide it), with a "← <boat>" link above History. Shows the boat's trips (90 days, one row per trip, 10 or 5 on phones, every species as Daily Reports pills via `rtCatchPills()` in dashboard.js), its own trip type chips if it ran more than one type in 30 days, and "What it catches over time" (Lines = All fish, daily, 90d, all three measure charts; Groups is primed with its top 3). It ignores the shared filters.
- **Lines = All fish** (`trendsHistory.js`, `ALL_FISH`). A Lines choice beside Species / Groups (/ Boats): one line, no breakdown, every fish on every trip (crab/lobster/squid excluded), Per angler/day over ALL trips, so it is the plain average. No legend (one series). A line under the title gives the whole-range average (fish ÷ angler-days). It was briefly a dashed chip inside Groups; that made the chart busy, so keep it its own mode.
- **Navigation is hash routes with real history entries** (`dashboard.js` `_navPush` / `_applyRoute`, `trends.js` `routeOf` / `_trApplyRoute`). Moving between tabs and Trends screens pushes an entry so browser Back / iOS edge swipe works; Back/Forward arrive as `hashchange` and are applied with `_tr.applyingRoute` set so they don't push again. `history.state.d` counts in-site entries (`_navCanGoBack()`); the entry also carries `from` (boat page back label) and `compareFrom`. Daily date changes and in-chart control changes don't push. Don't go back to `history.replaceState` for tab switches.
- **Trends line charts don't bridge gaps.** Line data is `{x, y}` points with a null inserted where neighbours are too far apart (Day > 3 days, Week > 7, Month > 31), so no-report stretches show as breaks, not trends. No curve smoothing (`tension: 0`). Because data isn't index-aligned, tooltips and click handlers read the point's parsed x, never `labels[dataIndex]`. Chart.js `segment` styling can't do the gap break once `spanGaps` skips nulls; don't go back to it.
- **Trends views are explicit, never implied by picker state.** The view switch alone decides Now / History / Season; an empty line picker in History charts the top 5. Drill-ins (bite board card, "Showing up" charts) call `openHistory({lines, picks})`. Line colors stay with an entity while it's picked (max 8 lines). Per angler/day for Species/Groups counts only trips that caught it; for Boats lines it's all of the boat's trips.
- **% of trips is the dashboard's one share measure** (decided 2026-12-20). Not % of boats: over a month a boat counts if it caught a species once, which overstates the odds on any one trip. Don't mix the two.
- **Bite board rules** (`trendsOverview.js`). Metric is % of trips that caught the species; fish per angler/day counts only those trips. Change vs the prior week is in points, shown as "—" / "Too few trips to compare" when either week has <5 trips or the species was on <2 trips in both. ±8 points (`BITE_SWING`) = Heating up / Cooling, else Steady. Sparklines are a 7-day rolling % of trips; windows with <5 trips are gaps (scrape gaps otherwise spike to 0%/100%). Cards drill into the species chart; "Boats catching it →" calls `window._rtShowSpecies(sp)` in `dashboard.js` (Daily Reports on the latest day it was caught, filtered to it).

## Conventions

- JS: underscore prefix for private module state and helpers; public API on `window`. kebab-case for CSS classes and DOM IDs.
- CSS: change tokens in `:root` rather than individual rules. `[hidden]` is forced to `display: none` globally, so toggling `el.hidden` always works even on flex rows.
- Python: type hints, `logging` to both stdout and `scraper_v3.log`, constants UPPER_CASE at module top.

## Verifying a change (no test suite exists)

- **Scraper:** `python automated_scraping/scripts/fish_reports_scraper.py --dry_run --verbose --date <recent-date>` (add `--site` to narrow) and inspect stdout + `scraper_v3.log`. Check a few parsed records match the source page.
- **Frontend:** `python -m http.server 8000`, open the dashboard, exercise date nav, species filter, and the Trends section. Watch the browser console. If you can't actually open a browser in your environment, say so explicitly — don't claim the UI works.
- **Both:** `git diff data/` should be empty unless you intentionally ran the scraper without `--dry_run`.
