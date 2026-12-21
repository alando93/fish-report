// Fishing Dashboard — Daily Reports view.

let allReports = [];

// ---------------------------------------------------------------------------
// Regions — one data file per source site, written by fish_reports_scraper.py.
// The region comes from ?region=, then the last one picked, then the default.
// Switching reloads the page so every view initializes from one region's data.
// ---------------------------------------------------------------------------

const REGIONS = {
    sandiego: { label: 'San Diego', file: 'data/sandiego.json' },
    socal:    { label: 'SoCal',     file: 'data/socal.json' },
    norcal:   { label: 'NorCal',    file: 'data/norcal.json' },
};
const DEFAULT_REGION = 'sandiego';
const REGION_STORAGE_KEY = 'fish-report-region';

function _currentRegion() {
    const fromUrl = new URLSearchParams(window.location.search).get('region');
    if (fromUrl && REGIONS[fromUrl]) return fromUrl;
    try {
        const saved = localStorage.getItem(REGION_STORAGE_KEY);
        if (saved && REGIONS[saved]) return saved;
    } catch (e) { /* storage blocked — fall through */ }
    return DEFAULT_REGION;
}

function _initRegionSelect(region) {
    const select = document.getElementById('regionSelect');
    if (!select) return;
    select.innerHTML = Object.entries(REGIONS)
        .map(([key, r]) => `<option value="${key}"${key === region ? ' selected' : ''}>${r.label}</option>`)
        .join('');
    select.addEventListener('change', () => {
        const url = new URL(window.location.href);
        url.searchParams.set('region', select.value);
        window.location.assign(url.toString());
    });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', initializeDashboard);

async function initializeDashboard() {
    const region = _currentRegion();
    _rt.region = region;
    try { localStorage.setItem(REGION_STORAGE_KEY, region); } catch (e) { /* not critical */ }
    _initRegionSelect(region);
    document.title = `${REGIONS[region].label} · Fishing Dashboard`;

    try {
        const data = await fetchFishingData(region);
        allReports = data.reports || [];
        _rt.siteUrl = data.site_url || '';
        _setSourceLinks();

        const dateRange = getDateRange(allReports);
        document.getElementById('lastUpdated').textContent =
            `Data from ${dateRange} | Last updated: ${data.last_updated || 'Unknown'}`;

        initReportsTable(allReports);
        _rtCheckDelayedData(data.last_updated);
        if (typeof initTrendsSection === 'function') {
            initTrendsSection(allReports);
        }
        if (typeof initMoonCalendar === 'function') {
            initMoonCalendar(allReports);
        }
        initTabs();
    } catch (err) {
        console.error('Dashboard error:', err);
        showErrorMessage('Failed to load dashboard data. Please try again later.');
    }
}

// ---------------------------------------------------------------------------
// Tab navigation — hash-routed (#daily | #trends | #moon).
// ---------------------------------------------------------------------------

const TABS = ['daily', 'trends', 'moon'];

// Navigation: every screen has an address (#daily, #moon, #trends,
// #trends/history, #trends/season, #trends/boat/<name>) and moving between
// screens pushes a browser history entry, so Back and the iOS edge swipe
// step back through the site. Back/forward arrive as hashchange and are
// applied without pushing again. history.state.d counts in-site entries, so
// on-page "← Back" buttons know whether history.back() stays on the site.
function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => _switchTab(btn.dataset.tab, true));
    });
    window.addEventListener('hashchange', _applyRoute);
    _applyRoute();
}

function _applyRoute() {
    const h = (window.location.hash || '').replace(/^#/, '');
    const tab = _tabFromHash();
    _switchTab(tab, false);
    if (tab === 'trends' && typeof window._trApplyRoute === 'function') {
        window._trApplyRoute(h.split('/').slice(1).join('/'));
    }
}

function _navPush(hash, state) {
    if ((window.location.hash || '').replace(/^#/, '') === hash) return;
    const d = ((history.state && history.state.d) || 0) + 1;
    history.pushState({ ...(state || {}), d }, '', '#' + hash);
}
window._navPush = _navPush;
window._navCanGoBack = () => !!(history.state && history.state.d > 0);

function _tabFromHash() {
    const h = (window.location.hash || '').replace(/^#/, '').split('/')[0];
    return TABS.includes(h) ? h : 'daily';
}

function _switchTab(tab, updateHash) {
    if (!TABS.includes(tab)) tab = 'daily';
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach(panel => {
        panel.hidden = panel.dataset.tab !== tab;
    });
    if (updateHash) {
        _navPush(tab === 'trends' && typeof window._trRoute === 'function' ? window._trRoute() : tab);
    }
    // Let views know they became visible (e.g. Chart.js may need a resize).
    if (tab === 'trends' && window._trOnShow) window._trOnShow();
}

// Exposed so Trends chart / Moon Calendar can jump the Daily view to a date.
window._rtJumpToDate = function (date) {
    if (!date) return;
    if (_rt.minDate && date < _rt.minDate) return;
    if (_rt.maxDate && date > _rt.maxDate) return;
    _switchTab('daily', true);
    _rtChangeDate(date);
};

// Trends bite board "Boats catching it →": open Daily Reports on the latest
// day that species was caught, filtered to it. _rtChangeDate() rebuilds the
// species filter, so the pick is applied after the date change.
window._rtShowSpecies = function (sp) {
    if (!sp || !_rt.speciesFilter) return;
    const latest = ok => _rt.allReports.reduce((m, r) =>
        (r.species === sp && r.count > 0 && r.date > m && ok(r) ? r.date : m), '');
    // Stay within the picked landings when they caught it; otherwise show all.
    let date = _rt.landings.size ? latest(r => _rt.landings.has(r.landing)) : '';
    if (!date) {
        date = latest(() => true);
        if (date && _rt.landings.size) { _rt.landings = new Set(); _rtSaveLandings(); }
    }
    if (!date) return;
    _switchTab('daily', true);
    _rtChangeDate(date);
    _rt.speciesFilter.setSelected([sp]);
    _rtApplyFilter();
    window.scrollTo({ top: 0 });
};

async function fetchFishingData(region) {
    const response = await fetch(REGIONS[region].file);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

function _siteHost() {
    try { return new URL(_rt.siteUrl).hostname.replace(/^www\./, ''); }
    catch (e) { return 'the source site'; }
}

function _dockTotalsUrl(date) {
    return `${_rt.siteUrl}/dock_totals/boats.php?date=${date}`;
}

function _setSourceLinks() {
    const footer = document.getElementById('sourceLink');
    if (footer) {
        footer.href = _rt.siteUrl;
        footer.textContent = _siteHost();
    }
}

// ---------------------------------------------------------------------------
// Species metadata — daily bag limits (per angler per day) and categories.
// ---------------------------------------------------------------------------

const SPECIES_DAILY_LIMIT = {
    // California daily bag limits per angler, keyed by the exact species name
    // the scraper emits. Checked against CDFW 2026-11-11 (Groundfish Summary,
    // Southern Region map, Ask Marine summary table). Species with no bag limit
    // (skipjack, mackerel, sanddabs, petrale/starry flounder) are left out on
    // purpose, along with season-dependent or ambiguous names (salmon, generic
    // "Perch", "Blue Perch", opaleye/halfmoon/sargo), so no bar shows for them.
    // Tunas & pelagics
    'Yellowtail': 10,
    'Bluefin Tuna': 2,
    'Pacific Bluefin Tuna': 2,
    'Yellowfin Tuna': 10,
    'Bigeye Tuna': 10,
    'Albacore': 10,            // south of Pt. Conception; 25 north of it
    'Dorado': 10,
    'Wahoo': 10,               // general limit: 10 of any one species
    'Barracuda': 10,
    'Bonito': 10,
    'Pacific Bonito': 10,
    'Striped Marlin': 1,
    'Blue Marlin': 1,
    'Swordfish': 2,
    // Inshore
    'White Seabass': 3,
    'White Sea Bass': 3,
    'Halibut': 5,
    'California Halibut': 5,
    'Calico Bass': 5,          // kelp/barred sand/spotted sand bass: 5 combined
    'Kelp Bass': 5,
    'Sand Bass': 4,            // max 4 barred sand bass within the 5
    'Barred Sand Bass': 4,
    'Spotted Sand Bass': 5,
    'Spotted Bay Bass': 5,
    'Sheephead': 2,
    'Sculpin': 5,              // California scorpionfish
    'Whitefish': 10,           // ocean whitefish
    'Ocean Whitefish': 10,
    'Rubberlip Seaperch': 10,  // surfperch: 20 combined, 10 of any one species
    'Giant Seabass': 0,
    'White Sturgeon': 0,       // catch-and-release only
    // Groundfish — RCG complex (rockfish, cabezon, greenling): 10 combined
    'Rockfish': 10,
    'Red Rockfish': 10,
    'Copper Rockfish': 1,
    'Vermilion Rockfish': 2,   // 2 south of the Northern Mgmt Area; 4 in it
    'Vermillion Rockfish': 2,
    'Red Snapper': 2,          // SoCal landings' name for vermilion rockfish
    'Canary Rockfish': 2,
    'Bocaccio': 10,
    'Salmon Grouper': 10,      // bocaccio
    'Chilipepper': 10,
    'Blue Rockfish': 10,
    'Black Rockfish': 10,
    'Brown Rockfish': 10,
    'Gopher Rockfish': 10,
    'Starry Rockfish': 10,
    'Flag Rockfish': 10,
    'Greenspotted Rockfish': 10,
    'Olive Rockfish': 10,
    'Yellowtail Rockfish': 10,
    'China Rockfish': 10,
    'Rosy Rockfish': 10,
    'Treefish': 10,
    'Cabezon': 10,
    'Cowcod': 0,
    'Lingcod': 2,
    // Sharks
    'Mako Shark': 2,
    'Thresher Shark': 2,
    'Blue Shark': 2,
    'Sevengill Shark': 1,
    'Leopard Shark': 3,
    // Invertebrates
    'Spiny Lobster': 7,
    'Lobster': 7,
    'Rock Crab': 35,
    'Red Rock Crab': 35,
};

// Pill color for a species ('tuna', 'rockfish', ... or null). The families
// live in speciesFamilies.js, shared with the grouped species pickers.
function _rtSpeciesCategory(sp) {
    return (typeof SpeciesFamilies !== 'undefined') ? SpeciesFamilies.colorOf(sp) : null;
}

// ---------------------------------------------------------------------------
// Reports Table — date-navigable, landing-grouped, species-filterable.
// ---------------------------------------------------------------------------

let _rt = {
    region: DEFAULT_REGION,
    siteUrl: '',
    allReports: [],
    currentDate: '',
    minDate: '',
    maxDate: '',
    speciesFilter: null, // UI.makeMultiSelect handle
    landingFilter: null, // UI.makeMultiSelect handle
    landings: new Set()  // picked landings; kept across dates, saved per region
};

function initReportsTable(reports) {
    _rt.allReports = reports;

    const dates = [...new Set(reports.map(r => r.date))].filter(Boolean).sort();
    if (!dates.length) {
        document.getElementById('reportsSection').innerHTML =
            '<p class="has-text-grey">No report data available.</p>';
        return;
    }
    _rt.minDate = dates[0];
    _rt.maxDate = dates[dates.length - 1];
    _rt.currentDate = _rt.maxDate;

    document.getElementById('reportsSection').innerHTML = `
        <div class="app-section">
            <div class="section-toolbar">
                <div>
                    <div id="rt-title"    class="toolbar-title"></div>
                    <div id="rt-sub"      class="toolbar-sub"></div>
                    <a   id="rt-src" href="#" target="_blank" rel="noopener"
                         class="toolbar-link">${_siteHost()} &rarr;</a>
                </div>

                <div class="toolbar-controls">
                    <div class="date-group">
                        <button id="rt-prev" aria-label="Previous day">&#8249;</button>
                        <input type="date" id="rt-date"
                               min="${_rt.minDate}" max="${_rt.maxDate}">
                        <button id="rt-next" aria-label="Next day">&#8250;</button>
                    </div>
                    <button id="rt-latest" class="btn">Latest</button>
                    <div id="rt-landing-filter"></div>
                    <div id="rt-species-filter"></div>
                </div>
            </div>

            <div id="rt-legend" class="rt-legend"></div>
            <div id="rt-card"   class="rt-card"></div>
        </div>
    `;

    // Navigation
    document.getElementById('rt-prev').addEventListener('click', () => _rtShiftDay(-1));
    document.getElementById('rt-next').addEventListener('click', () => _rtShiftDay(1));
    document.getElementById('rt-latest').addEventListener('click', () => _rtChangeDate(_rt.maxDate));
    document.getElementById('rt-date').addEventListener('change', e => _rtChangeDate(e.target.value));

    // "Trends →" under each boat (FISH-004): open Trends on that boat's
    // species breakdown. One delegated listener, since rt-card is rebuilt
    // on every date change. Mirrors _rtJumpToDate in the other direction.
    document.getElementById('rt-card').addEventListener('click', e => {
        if (e.target.closest('.rt-clear-landings')) {
            _rt.landings = new Set();
            _rtSaveLandings();
            _rtChangeDate(_rt.currentDate);
            return;
        }
        const link = e.target.closest('.rt-trends-link');
        if (!link) return;
        e.preventDefault();
        _switchTab('trends', false);
        if (typeof window._trFocusBoat === 'function') {
            window._trFocusBoat(decodeURIComponent(link.dataset.boat), _rt.currentDate);
        }
        window.scrollTo({ top: 0 });
    });

    // Species filter (shared UI helper)
    _rt.speciesFilter = UI.makeMultiSelect({
        container: document.getElementById('rt-species-filter'),
        label: 'Filter species',
        items: [],
        onChange: () => _rtApplyFilter()
    });

    // Landing filter: unlike species it sticks across dates, and is saved per
    // region, since you usually fish out of the same landing or two.
    _rt.landings = _rtLoadLandings();
    _rt.landingFilter = UI.makeMultiSelect({
        container: document.getElementById('rt-landing-filter'),
        label: 'Landings',
        items: [],
        selected: new Set(_rt.landings),
        onChange: sel => {
            _rt.landings = sel;
            _rtSaveLandings();
            _rtChangeDate(_rt.currentDate, { keepSpecies: true });
        }
    });

    _rtChangeDate(_rt.currentDate);
}

function _rtLandingKey() { return `rt-landings-${_rt.region}`; }
function _rtLoadLandings() {
    try {
        const known = new Set(_rt.allReports.map(r => r.landing).filter(Boolean));
        const saved = JSON.parse(localStorage.getItem(_rtLandingKey()) || '[]');
        return new Set(saved.filter(l => known.has(l)));
    } catch (e) { return new Set(); }
}
function _rtSaveLandings() {
    try { localStorage.setItem(_rtLandingKey(), JSON.stringify([..._rt.landings])); } catch (e) { /* private mode */ }
}

// Landing picker items for a date: every landing with trips that day, plus any
// picked landing without trips that day (so the pick isn't dropped), labelled
// with its trip count.
function _rtUpdateLandingItems(allTrips) {
    if (!_rt.landingFilter) return;
    const counts = {};
    allTrips.forEach(r => { counts[r.landing] = (counts[r.landing] || 0) + 1; });
    const names = [...new Set([...Object.keys(counts), ..._rt.landings])].sort();
    _rt.landingFilter.setItems(names.map(l => ({
        value: l, label: l, meta: counts[l] ? `${counts[l]} trip${counts[l] === 1 ? '' : 's'}` : 'none'
    })));
    _rt.landingFilter.setSelected(_rt.landings);
}

function _rtCheckDelayedData(lastUpdated) {
    if (!lastUpdated || !_rt.maxDate) return;
    const scrapeDateStr = lastUpdated.slice(0, 10);
    if (scrapeDateStr <= _rt.maxDate) return;

    const dismissKey = `delayed-banner-${_rt.region}-${scrapeDateStr}`;
    if (sessionStorage.getItem(dismissKey)) return;

    const maxDt = new Date(_rt.maxDate + 'T12:00:00Z');
    const fmtMax = maxDt.toLocaleDateString('en-US',
        { weekday: 'long', month: 'long', day: 'numeric' });

    const banner = document.createElement('div');
    banner.className = 'rt-delayed-banner';
    banner.innerHTML =
        `<span><strong>Today’s reports aren’t posted yet</strong> — ` +
        `${_siteHost()} hasn’t published data for ${scrapeDateStr}. ` +
        `Showing the most recent available data (${fmtMax}).</span>` +
        `<button class="rt-delayed-banner__close" aria-label="Dismiss">×</button>`;
    banner.querySelector('button').addEventListener('click', () => {
        banner.remove();
        sessionStorage.setItem(dismissKey, '1');
    });

    const section = document.querySelector('#reportsSection .app-section');
    if (section) section.prepend(banner);
}

function _rtGetTripsForDate(date) {
    const byKey = {};
    const keyOrder = [];

    _rt.allReports
        .filter(r => r.date === date)
        .forEach(r => {
            const key = `${r.landing || 'Unknown'}|||${r.boat || 'Unknown'}|||${r.trip || ''}`;
            if (!byKey[key]) {
                keyOrder.push(key);
                byKey[key] = {
                    landing:   r.landing   || 'Unknown',
                    boat:      r.boat      || 'Unknown',
                    trip:      r.trip      || '',
                    anglers:   parseInt(r.anglers) || 0,
                    catch:     {},
                    sourceUrl: r.source_url || _dockTotalsUrl(date)
                };
            }
            if (r.species && r.count) {
                byKey[key].catch[r.species] = (byKey[key].catch[r.species] || 0) + r.count;
            }
        });

    return keyOrder.map(key => {
        const row = byKey[key];
        return {
            ...row,
            catch: Object.entries(row.catch)
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([sp, cnt]) => ({ sp, cnt }))
        };
    });
}

function _rtShiftDay(n) {
    const dt = new Date(_rt.currentDate + 'T12:00:00Z');
    const nextDt = new Date(dt.getTime() + n * 86400000);
    const next = nextDt.toISOString().slice(0, 10);
    if (next >= _rt.minDate && next <= _rt.maxDate) _rtChangeDate(next);
}

function _rtChangeDate(date, opts) {
    _rt.currentDate = date;
    const keepSpecies = opts && opts.keepSpecies && _rt.speciesFilter ? _rt.speciesFilter.getSelected() : null;

    const dateInput = document.getElementById('rt-date');
    const prevBtn   = document.getElementById('rt-prev');
    const nextBtn   = document.getElementById('rt-next');
    const latestBtn = document.getElementById('rt-latest');

    dateInput.value  = date;
    prevBtn.disabled = date <= _rt.minDate;
    nextBtn.disabled = date >= _rt.maxDate;

    const isLatest = date === _rt.maxDate;
    latestBtn.classList.toggle('btn--active', isLatest);

    // Header (counts follow the landing filter)
    const allTrips = _rtGetTripsForDate(date);
    const trips = _rt.landings.size ? allTrips.filter(r => _rt.landings.has(r.landing)) : allTrips;
    _rtUpdateLandingItems(allTrips);
    const totalFish  = trips.reduce((s, r) => s + r.catch.reduce((a, c) => a + c.cnt, 0), 0);
    const totalTrips = trips.length;
    const dt = new Date(date + 'T12:00:00Z');
    const fmtDate = dt.toLocaleDateString('en-US',
        { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

    const moon = (typeof moonPhase === 'function') ? moonPhase(date) : null;
    const moonHtml = moon
        ? ` \u00B7 <span class="rt-moon" title="${moon.illumination}% illuminated">${moon.emoji} ${moon.name} (${moon.illumination}%)</span>`
        : '';

    document.getElementById('rt-title').textContent =
        isLatest ? 'Counts for today' : `Counts for ${fmtDate}`;

    const subEl = document.getElementById('rt-sub');
    const scope = _rt.landings.size ? ` at ${_rt.landings.size === 1 ? [..._rt.landings][0] : _rt.landings.size + ' landings'} (of ${allTrips.length})` : '';
    if (trips.length) {
        subEl.innerHTML = `${fmtDate} \u2014 ${totalTrips} trip${totalTrips !== 1 ? 's' : ''}${scope} \u00B7 ${totalFish.toLocaleString()} fish${moonHtml}`;
    } else if (allTrips.length) {
        subEl.innerHTML = `${fmtDate} \u2014 no trips${scope}${moonHtml}`;
    } else {
        subEl.innerHTML = `${fmtDate} \u2014 no data scraped for this date${moonHtml}`;
    }
    document.getElementById('rt-src').href = _dockTotalsUrl(date);

    // Refresh species filter items for the new date
    const speciesList = [...new Set(trips.flatMap(r => r.catch.map(c => c.sp)))].sort();
    const speciesItems = speciesList.map(sp => {
        const total = trips.reduce(
            (s, r) => s + (r.catch.find(c => c.sp === sp)?.cnt || 0), 0);
        return { value: sp, label: sp, meta: total.toLocaleString() };
    });
    _rt.speciesFilter.clear();
    _rt.speciesFilter.setItems(speciesItems);
    if (keepSpecies && keepSpecies.size) {
        const have = new Set(speciesList);
        _rt.speciesFilter.setSelected([...keepSpecies].filter(sp => have.has(sp)));
    }

    _rtBuildTable(trips, allTrips.length);
    _rtUpdateLegend(trips);
    _rtApplyFilter();
}

const _RT_CATEGORY_LABELS = {
    tuna: 'Tuna', rockfish: 'Rockfish & bottom', bass: 'Bass',
    yellowtail: 'Yellowtail', flatfish: 'Flatfish', pelagic: 'Pelagic',
};

function _rtUpdateLegend(trips) {
    const el = document.getElementById('rt-legend');
    if (!el) return;
    const present = new Set(
        trips.flatMap(r => r.catch.map(c => _rtSpeciesCategory(c.sp))).filter(Boolean)
    );
    if (!present.size) { el.innerHTML = ''; return; }
    el.innerHTML = Object.keys(_RT_CATEGORY_LABELS)
        .filter(cat => present.has(cat))
        .map(cat =>
            `<span class="rt-legend-item rt-legend--${cat}">` +
            `<span class="rt-legend-swatch"></span>${_RT_CATEGORY_LABELS[cat]}</span>`
        ).join('');
}

// Species pills for one trip: count, per angler (whole trip), per angler per
// limit-day on multi-day trips, % of the CA bag limit, family color. Used by
// Daily Reports and by the Trends boat page's trip rows, so both read the same.
// catchList: [{ sp, cnt }]; anglers: number; trip: the trip string.
function rtCatchPills(catchList, anglers, trip) {
    const r = { anglers };
    const td = (typeof TripDuration !== 'undefined')
        ? TripDuration.parse(trip)
        : { tripDays: 1, windowDays: 1, isMultiDay: false, matched: true };
    // Limit-days = the number of calendar days the CA daily bag limit
    // applies across for this trip. A 1.5-day trip covers 2 limit-days,
    // a 2-day trip covers 2, a 3-day trip covers 3, etc.
    const limitDays = Math.max(1, Math.ceil(td.tripDays));
    return catchList.map(c => {
        const avgVal = r.anglers > 0 ? c.cnt / r.anglers : null;
        const avgStr = avgVal != null
            ? avgVal.toFixed(1) + ' per angler (full trip)'
            : '';
        const avgTitle = avgVal != null
            ? `${avgVal.toFixed(2)} ${c.sp} per angler \u2014 average across the entire `
              + `${TripDuration.formatDays(td.tripDays)}-day trip`
            : '';
        const perDayVal = td.isMultiDay && r.anglers > 0
            ? c.cnt / (r.anglers * limitDays)
            : null;
        const perDayStr = perDayVal != null
            ? perDayVal.toFixed(2) + ' per angler per limit-day'
            : '';
        const perDayTitle = perDayVal != null
            ? `${perDayVal.toFixed(2)} ${c.sp} per angler per limit-day `
              + `(${TripDuration.formatDays(td.tripDays)}-day trip counts as `
              + `${limitDays} limit-day${limitDays === 1 ? '' : 's'} under CA regs)`
            : '';
        const parts = [];
        if (avgStr)    parts.push(`<span class="rt-pill-avg" title="${avgTitle}">${avgStr}</span>`);
        if (perDayStr) parts.push(`<span class="rt-pill-avg rt-pill-perday" title="${perDayTitle}">${perDayStr}</span>`);
        if (!parts.length && r.anglers <= 0) parts.push('<span class="rt-pill-avg">\u2014</span>');

        const limit = SPECIES_DAILY_LIMIT[c.sp];
        let limitBar = '';
        if (limit != null && r.anglers > 0 && limit > 0) {
            const pct = Math.min(1, c.cnt / (r.anglers * limitDays * limit));
            const pctRound = Math.round(pct * 100);
            const barClass = pct >= 1    ? 'rt-limit-bar--full'
                           : pct >= 0.8 ? 'rt-limit-bar--high'
                           : pct >= 0.5 ? 'rt-limit-bar--mid'
                           :              'rt-limit-bar--low';
            const trophy = pct >= 1 ? '\u{1F3C6}' : '';
            const regText = `California daily bag limit: ${limit} ${c.sp} per angler`;
            limitBar = `<span class="rt-limit-wrap" title="${pctRound}% of limit \u2014 ${regText}">` +
                       `<span class="rt-limit-bar ${barClass}" style="width:${Math.round(pct * 40)}px"></span>` +
                       `<span class="rt-limit-pct">${pctRound}%</span>` +
                       `${trophy}</span>`;
        } else if (limit === 0 && c.cnt > 0) {
            limitBar = `<span class="rt-limit-wrap" title="Protected species \u2014 retention prohibited (California)">\u26A0\uFE0F</span>`;
        }

        const cat = _rtSpeciesCategory(c.sp);
        const catClass = cat ? ` rt-pill--${cat}` : '';
        return `
            <span class="rt-pill${catClass}" data-sp="${c.sp}">
                <span class="rt-pill-count">${c.cnt}</span>
                <span class="rt-pill-species">${c.sp}</span>
                ${parts.join('')}${limitBar}
            </span>`;
    }).join('');
}
window.rtCatchPills = rtCatchPills;

function _rtBuildTable(trips, allCount) {
    const card = document.getElementById('rt-card');

    if (!trips.length && allCount) {
        card.innerHTML = `
            <div class="rt-empty">
                No trips from the picked landing${_rt.landings.size === 1 ? '' : 's'} on this date
                (${allCount} trip${allCount === 1 ? '' : 's'} at other landings).<br>
                <button type="button" class="btn rt-clear-landings">Show all landings</button>
            </div>`;
        return;
    }
    if (!trips.length) {
        card.innerHTML = `
            <div class="rt-empty">
                No catch data available for this date.<br>
                The scraper may not have run yet, or there were no reported trips.
            </div>`;
        return;
    }

    const landingOrder = [];
    const byLanding = {};
    trips.forEach(r => {
        if (!byLanding[r.landing]) {
            landingOrder.push(r.landing);
            byLanding[r.landing] = [];
        }
        byLanding[r.landing].push(r);
    });

    card.innerHTML = landingOrder.map(landing => {
        const lrows = byLanding[landing];
        const uniqueBoatCount = new Set(lrows.map(r => r.boat)).size;

        const tableRows = lrows.map(r => {
            const isMultiTrip = lrows.filter(x => x.boat === r.boat).length > 1;
            const pills = rtCatchPills(r.catch, r.anglers, r.trip);

            const totalFish = r.catch.reduce((sum, c) => sum + c.cnt, 0);
            const perAngler = r.anglers > 0 && totalFish > 0
                ? `<div class="rt-trip-total" title="${totalFish} fish \u00F7 ${r.anglers} anglers, whole trip">`
                  + `${(totalFish / r.anglers).toFixed(1)} fish/angler</div>`
                : '';

            return `
                <tr class="rt-trip-row${isMultiTrip ? ' rt-multi-trip' : ''}">
                    <td class="rt-col-boat">
                        <div class="rt-boat-name">${r.boat}</div>
                        <a href="#trends" class="toolbar-link rt-trends-link"
                           data-boat="${encodeURIComponent(r.boat)}">Trends &rarr;</a>
                    </td>
                    <td class="rt-col-trip">
                        <div class="rt-trip-anglers">${r.anglers ? `${r.anglers} Anglers` : '\u2014'}</div>
                        <div class="rt-trip-name">${r.trip}</div>
                        ${perAngler}
                    </td>
                    <td class="rt-col-catch">
                        <div class="rt-catch-list">${pills}</div>
                    </td>
                </tr>`;
        }).join('');

        const url = window.landingUrl(landing);
        const link = url ? `
                    <a class="rt-landing-link" href="${url}" target="_blank" rel="noopener noreferrer"
                       title="Open ${landing}'s website">
                        Website
                        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                            <path d="M4 1.5H1.5v7h7V6M6 1.5h2.5V4M8.5 1.5 4.5 5.5" stroke="currentColor" stroke-width="1.1"/>
                        </svg>
                    </a>` : '';

        return `
            <div class="rt-landing-block">
                <div class="rt-landing-header">
                    <svg class="rt-landing-icon" width="12" height="12" viewBox="0 0 12 12" fill="none">
                        <circle cx="6" cy="6" r="5" stroke="currentColor" stroke-width="1.2"/>
                        <path d="M3 8 Q6 4 9 8" stroke="currentColor" stroke-width="1.2" fill="none"/>
                    </svg>
                    <span class="rt-landing-name">${landing}</span>
                    ${link}
                    <span class="rt-landing-count">
                        ${uniqueBoatCount} boat${uniqueBoatCount !== 1 ? 's' : ''}
                    </span>
                </div>
                <div class="rt-table-scroll">
                <table class="rt-table">
                    <colgroup>
                        <col class="rt-col-boat">
                        <col class="rt-col-trip">
                        <col class="rt-col-catch">
                    </colgroup>
                    <thead>
                        <tr>
                            <th>Boat</th>
                            <th>Trip Details</th>
                            <th>Catch <span class="rt-th-hint">count &middot; per angler (full trip) &middot; per angler per limit-day</span></th>
                        </tr>
                    </thead>
                    <tbody>${tableRows}</tbody>
                </table>
                </div>
            </div>`;
    }).join('');
}

// Apply the species filter without rebuilding the table DOM.
function _rtApplyFilter() {
    const active = _rt.speciesFilter ? _rt.speciesFilter.getSelected() : new Set();

    document.querySelectorAll('#rt-card .rt-pill').forEach(pill => {
        const show = active.size === 0 || active.has(pill.dataset.sp);
        pill.style.display = show ? 'inline-flex' : 'none';
    });

    document.querySelectorAll('#rt-card .rt-trip-row').forEach(row => {
        const hasVisible = [...row.querySelectorAll('.rt-pill')]
            .some(p => p.style.display !== 'none');
        row.style.display = (active.size > 0 && !hasVisible) ? 'none' : '';
    });
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getDateRange(reports) {
    if (!reports || reports.length === 0) return 'No data';
    const dates = reports.map(r => new Date(r.date + 'T12:00:00Z')).filter(d => !isNaN(d));
    if (!dates.length) return 'No valid dates';
    const min = new Date(Math.min(...dates));
    const max = new Date(Math.max(...dates));
    const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${fmt(min)} to ${fmt(max)}`;
}

function showErrorMessage(message) {
    const container = document.querySelector('.container');
    const div = document.createElement('div');
    div.className = 'notification is-danger';
    div.innerHTML = `<i class="fas fa-exclamation-triangle mr-2"></i>${message}`;
    container.insertBefore(div, container.firstChild);
    setTimeout(() => div.remove(), 10000);
}
