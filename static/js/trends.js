// Trends tab controller.
//
// A Now / History / Season switch (_tr.view) picks one of three views, and a
// shared filter bar above them (Trip types, Landings, Boats) applies to all
// three. The switch alone decides the view; no picker state changes it.
//
//   Now      the All species view (trendsOverview.js): is the bite on?
//   History  one chart over time (trendsHistory.js): Lines / Measure /
//            Period / Range, picked explicitly
//   Season   planning by month (placeholder until built)
//
// A boat's page is a fourth screen, reached by tapping into a boat (Daily
// Reports "Trends →", a "Boat pages" link under a Boats chart). It ignores
// the shared filters, has its own trip type chips, and lists the boat's
// trips one row per trip above its chart.
//
// applyFilters() builds _tr.filtered (Trip types + Landings); the Boats
// filter is applied on top by reportsFor(). Every view reads those.
//
// Depends on: Chart.js, UI, TripDuration, SpeciesFamilies, TrendsOverview,
// TrendsHistory, moon.js. Calls window._rtJumpToDate / _rtShowSpecies
// (dashboard.js).

(function () {

    const _tr = {
        reports: [],
        end: '',
        view: 'now',            // 'now' | 'history' | 'season' | 'boat'
        prevView: 'now',        // where "← Back" goes from a boat's page
        tripTypes: new Set(),   // TripDuration.tripType() values; empty = all
        landings: new Set(),    // empty = all
        filtered: [],           // reports passing Trip types + Landings
        boatLanding: {},        // boat -> landing, to narrow the Boats picker
        allBoats: [],
        boatsMS: null,
        landingMS: null,
        viewSeg: null,
        history: null,          // TrendsHistory instance for the History view
        boatPage: null          // { boat, fromDate, types:Set, all:bool, chart }
    };

    const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const isoMinus = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') - days * 86400000).toISOString().slice(0, 10);

    window.initTrendsSection = function (reports) {
        _tr.reports = reports;
        _tr.end = reports.reduce((m, r) => (r.date && r.date > m ? r.date : m), '');
        _tr.allBoats = [...new Set(reports.map(r => r.boat).filter(Boolean))].sort();
        reports.forEach(r => { if (r.boat && r.landing) _tr.boatLanding[r.boat] = r.landing; });
        applyFilters();

        const mount = document.getElementById('trendsSection');
        if (!mount) return;
        if (typeof Chart === 'undefined') {
            mount.innerHTML = '<div class="trends-empty">Chart library failed to load.</div>';
            return;
        }

        mount.innerHTML = `
            <div class="app-section">
                <div class="section-toolbar">
                    <div>
                        <div class="toolbar-title">Trends</div>
                        <div class="toolbar-sub">What is biting now, how it has changed over time, and what each season looks like.</div>
                    </div>
                </div>

                <div class="trends-body" id="trends-body">
                    <div class="tr-viewbar">
                        <div id="tr-view"></div>
                        <span class="trends-hint" id="tr-view-hint"></span>
                    </div>

                    <div class="tr-filters" id="tr-filters">
                        <div class="tr-filter-group">
                            <span class="tr-filter-label">Trip types</span>
                            <div class="tr-tt" id="tr-tt"></div>
                        </div>
                        <div class="tr-filter-group">
                            <div id="tr-landing-ms"></div>
                            <div id="tr-boats-ms"></div>
                        </div>
                    </div>

                    <div id="tr-overview"></div>
                    <div class="tr-hist-back" id="tr-hist-back" hidden></div>
                    <div id="tr-history" hidden></div>
                    <div id="tr-season" hidden></div>
                    <div id="tr-boatpage" hidden></div>
                </div>
            </div>
        `;

        _tr.viewSeg = UI.makeSegmented({
            container: document.getElementById('tr-view'),
            options: [
                { value: 'now', label: 'Now' },
                { value: 'history', label: 'History' },
                { value: 'season', label: 'Season' }
            ],
            selected: _tr.view,
            onChange: v => setView(v)
        });

        _tr.landingMS = UI.makeMultiSelect({
            container: document.getElementById('tr-landing-ms'),
            label: 'Landings',
            items: landingItems(),
            selected: new Set(),
            onChange: sel => { _tr.landings = sel; onFilterChange(); }
        });

        _tr.boatsMS = UI.makeMultiSelect({
            container: document.getElementById('tr-boats-ms'),
            label: 'Boats: all',
            items: boatItems(),
            selected: new Set(),
            onChange: () => { updateBoatsLabel(); refreshView(); }
        });

        document.getElementById('tr-tt').addEventListener('click', e => {
            const b = e.target.closest('[data-tt]');
            if (!b) return;
            const t = b.dataset.tt;
            if (!t) _tr.tripTypes.clear();
            else if (_tr.tripTypes.has(t)) _tr.tripTypes.delete(t);
            else _tr.tripTypes.add(t);
            onFilterChange();
        });

        document.getElementById('tr-boatpage').addEventListener('click', onBoatPageClick);
        document.getElementById('tr-hist-back').addEventListener('click', e => {
            if (!e.target.closest('button') || !_tr.compareFrom) return;
            if (window._navCanGoBack && window._navCanGoBack()) history.back();
            else openBoatPage(_tr.compareFrom, { fromView: 'history' });
        });

        renderTripTypeChips();
        setView('now');
    };

    // Called by the tab switcher when Trends becomes visible: charts drawn
    // while hidden have stale sizes.
    window._trOnShow = function () {
        if (_tr.view === 'history' && _tr.history) _tr.history.resize();
        if (_tr.view === 'boat' && _tr.boatPage && _tr.boatPage.chart) _tr.boatPage.chart.resize();
    };

    // Daily Reports "Trends →": open that boat's page. `fromDate` is the
    // Daily Reports date to go back to.
    window._trFocusBoat = function (boat, fromDate) {
        if (!boat || !_tr.viewSeg) return;
        openBoatPage(boat, { fromDate });
    };

    // --- Routes ----------------------------------------------------------------
    //
    // #trends, #trends/history, #trends/season, #trends/boat/<name>.
    // setView() pushes the route (dashboard.js _navPush) unless it is being
    // applied from the address bar / Back (_tr.applyingRoute).

    function routeOf() {
        if (_tr.view === 'boat' && _tr.boatPage) return 'trends/boat/' + encodeURIComponent(_tr.boatPage.boat);
        return _tr.view === 'history' || _tr.view === 'season' ? 'trends/' + _tr.view : 'trends';
    }
    window._trRoute = routeOf;

    function pushRoute(state) {
        if (_tr.applyingRoute || !window._navPush) return;
        const panel = document.getElementById('trendsSection');
        if (panel && panel.closest('[hidden]')) return;      // Trends tab not showing (e.g. at start-up)
        window._navPush(routeOf(), state);
    }

    window._trApplyRoute = function (sub) {
        if (!_tr.viewSeg) return;
        _tr.applyingRoute = true;
        try {
            const [v, ...rest] = (sub || '').split('/');
            const boat = v === 'boat' ? decodeURIComponent(rest.join('/')) : '';
            if (boat && _tr.reports.some(r => r.boat === boat)) {
                if (_tr.view !== 'boat' || !_tr.boatPage || _tr.boatPage.boat !== boat) {
                    openBoatPage(boat, { fromLabel: (history.state && history.state.from) || 'Trends' });
                }
            } else {
                const view = v === 'history' || v === 'season' ? v : 'now';
                if (_tr.view !== view) setView(view);
            }
        } finally {
            _tr.applyingRoute = false;
        }
    };

    // --- Views ---------------------------------------------------------------

    function setView(v) {
        // The "← <boat>" link: set by Compare, or restored from the history entry on Back/Forward.
        _tr.compareFrom = v !== 'history' ? null
            : _tr.nextCompareFrom || (_tr.applyingRoute && history.state && history.state.compareFrom) || null;
        _tr.nextCompareFrom = null;
        if (v !== 'boat' && _tr.boatPage) closeBoatPage();
        _tr.view = v;
        _tr.viewSeg.set(v === 'boat' ? '' : v);
        const show = (id, on) => { const el = document.getElementById(id); if (el) el.hidden = !on; };
        show('tr-overview', v === 'now');
        show('tr-history', v === 'history');
        show('tr-season', v === 'season');
        show('tr-boatpage', v === 'boat');
        show('tr-filters', v !== 'boat');
        const hint = document.getElementById('tr-view-hint');
        if (hint) hint.textContent = { now: 'How fishing is going right now, against last year.',
            history: 'Any species, group or boat over time.', season: 'Planning ahead: what each month has looked like.',
            boat: '' }[v];
        renderHistBack();
        refreshView();
        pushRoute(v === 'boat' && _tr.boatPage ? { from: _tr.boatPage.fromLabel }
            : _tr.compareFrom ? { compareFrom: _tr.compareFrom } : null);
    }

    // "← <boat>" above History after "Compare with other boats".
    function renderHistBack() {
        const el = document.getElementById('tr-hist-back');
        if (!el) return;
        const on = _tr.view === 'history' && !!_tr.compareFrom;
        el.hidden = !on;
        el.innerHTML = on ? `<button type="button" class="btn">&larr; ${esc(_tr.compareFrom)}</button>` : '';
    }

    function refreshView() {
        if (_tr.view === 'now') {
            TrendsOverview.render(document.getElementById('tr-overview'), _tr.filtered, {
                boats: _tr.boatsMS.getSelected(),
                scopeLabel: filterScopeLabel(),
                typesLabel: TripDuration.TRIP_TYPES.filter(t => _tr.tripTypes.has(t)).join(' + '),
                onPickSpecies: sp => openHistory({ lines: 'species', picks: [sp] }),
                onShowBoats: sp => window._rtShowSpecies && window._rtShowSpecies(sp)
            });
        } else if (_tr.view === 'history') {
            if (!_tr.history) {
                _tr.history = TrendsHistory.create(document.getElementById('tr-history'), {
                    getReports: () => reportsFor(),
                    end: _tr.end,
                    onJumpDate: d => window._rtJumpToDate && window._rtJumpToDate(d),
                    onOpenBoat: b => openBoatPage(b, { fromView: 'history' })
                });
            } else {
                _tr.history.update();
            }
            _tr.history.resize();
        } else if (_tr.view === 'season') {
            TrendsSeason.render(document.getElementById('tr-season'), reportsFor(), {
                end: _tr.end,
                scopeLabel: seasonScopeLabel(),
                onPickSpecies: sp => openHistory({ lines: 'species', picks: [sp], measure: 'pct', period: 'month', range: 0 }),
                onOpenBoat: b => openBoatPage(b, { fromView: 'season' })
            });
        }
    }

    function seasonScopeLabel() {
        const n = _tr.boatsMS ? _tr.boatsMS.getSelected().size : 0;
        return filterScopeLabel() + (n ? ` · ${n === 1 ? [..._tr.boatsMS.getSelected()][0] : n + ' boats'}` : '');
    }

    function openHistory(o) {
        setView('history');
        _tr.history.show(o);
        document.getElementById('tr-history').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // --- Shared filters --------------------------------------------------------

    function applyFilters() {
        const types = _tr.tripTypes, lands = _tr.landings;
        _tr.filtered = (!types.size && !lands.size) ? _tr.reports : _tr.reports.filter(r =>
            (!lands.size || lands.has(r.landing)) &&
            (!types.size || types.has(TripDuration.tripType(r.trip))));
    }

    // Filtered reports with the Boats filter on top.
    function reportsFor() {
        const boats = _tr.boatsMS ? _tr.boatsMS.getSelected() : new Set();
        return boats.size ? _tr.filtered.filter(r => boats.has(r.boat)) : _tr.filtered;
    }

    function onFilterChange() {
        applyFilters();
        renderTripTypeChips();
        // Boats narrow to the picked landings; picks outside them drop out.
        _tr.boatsMS.setItems(boatItems());
        updateBoatsLabel();
        refreshView();
    }

    function updateBoatsLabel() {
        _tr.boatsMS.setLabel(_tr.boatsMS.getSelected().size ? 'Boats' : 'Boats: all');
    }

    // Trips per value over the 30 days to the latest report.
    function trips30By(field, reports) {
        const cutoff = _tr.end ? isoMinus(_tr.end, 29) : '';
        const seen = new Set(), out = {};
        reports.forEach(r => {
            if (!r.date || r.date < cutoff) return;
            const k = `${r.date}|${r.boat}|${r.trip}`;
            if (seen.has(k)) return;
            seen.add(k);
            const v = field(r);
            if (v) out[v] = (out[v] || 0) + 1;
        });
        return out;
    }

    function tripTypeChips(counts, picked, attr) {
        return `<button type="button" class="tro-tt${picked.size ? '' : ' is-on'}" ${attr}="" aria-pressed="${!picked.size}">All</button>` +
            TripDuration.TRIP_TYPES.filter(t => counts[t] || picked.has(t)).map(t =>
                `<button type="button" class="tro-tt${picked.has(t) ? ' is-on' : ''}" ${attr}="${esc(t)}" aria-pressed="${picked.has(t)}">${esc(t)} <span>${counts[t] || 0}</span></button>`).join('');
    }

    // Chip counts are trips at the picked landings. Types with no recent
    // trips are hidden unless picked.
    function renderTripTypeChips() {
        const el = document.getElementById('tr-tt');
        if (!el) return;
        const atLandings = _tr.landings.size ? _tr.reports.filter(r => _tr.landings.has(r.landing)) : _tr.reports;
        el.innerHTML = tripTypeChips(trips30By(r => TripDuration.tripType(r.trip), atLandings), _tr.tripTypes, 'data-tt');
    }

    function landingItems() {
        const n = trips30By(r => r.landing, _tr.reports);
        return [...new Set(_tr.reports.map(r => r.landing).filter(Boolean))]
            .map(l => ({ value: l, label: l, meta: n[l] ? `${n[l]} trip${n[l] === 1 ? '' : 's'}` : '', n: n[l] || 0 }))
            .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
    }

    function boatItems() {
        const n = trips30By(r => r.boat, _tr.filtered);
        return _tr.allBoats
            .filter(b => !_tr.landings.size || _tr.landings.has(_tr.boatLanding[b]))
            .map(b => ({ value: b, label: b, meta: n[b] ? `${n[b]} trip${n[b] === 1 ? '' : 's'}` : '', n: n[b] || 0 }))
            .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
    }

    // "All trip types · Dana Wharf Sportfishing", for the Now intro line.
    function filterScopeLabel() {
        const parts = [_tr.tripTypes.size ? TripDuration.TRIP_TYPES.filter(t => _tr.tripTypes.has(t)).join(' + ') + ' trips' : 'All trip types'];
        if (_tr.landings.size) parts.push(_tr.landings.size === 1 ? [..._tr.landings][0] : `${_tr.landings.size} landings`);
        return parts.join(' · ');
    }

    // --- Boat page -------------------------------------------------------------
    //
    // Header, the boat's own trip type chips (when it runs more than one
    // type), its trips in the last 90 days one row per trip, newest first,
    // and its chart (TrendsHistory in boat mode: top 3 groups, Per
    // angler/day, by day). Ignores the shared filters.

    const BOAT_DAYS = 90;

    function openBoatPage(boat, from) {
        const prev = _tr.view === 'boat' ? _tr.prevView : _tr.view;
        if (_tr.boatPage) closeBoatPage();
        _tr.prevView = prev;
        const viewLabel = { now: 'Now', history: 'History', season: 'Season' };
        const fromLabel = from.fromLabel || (from.fromDate ? 'Daily Reports' : viewLabel[from.fromView || prev] || 'Trends');
        _tr.boatPage = { boat, fromDate: from.fromDate || null, fromLabel, types: new Set(), all: false, chart: null };
        setView('boat');
        renderBoatPage();
        window.scrollTo({ top: document.getElementById('trendsSection').offsetTop - 10 });
    }

    function closeBoatPage() {
        if (_tr.boatPage && _tr.boatPage.chart) _tr.boatPage.chart.destroy();
        _tr.boatPage = null;
        const el = document.getElementById('tr-boatpage');
        if (el) el.innerHTML = '';
    }

    function boatReports() {
        const bp = _tr.boatPage;
        return _tr.reports.filter(r => r.boat === bp.boat &&
            (!bp.types.size || bp.types.has(TripDuration.tripType(r.trip))));
    }

    function renderBoatPage() {
        const bp = _tr.boatPage;
        const el = document.getElementById('tr-boatpage');
        const backLabel = `&larr; ${esc(bp.fromLabel)}`;
        const all = _tr.reports.filter(r => r.boat === bp.boat);
        const typeN = trips30By(r => TripDuration.tripType(r.trip), all);
        el.innerHTML = `
            <div class="tr-bp-nav">
                <button type="button" class="btn" data-bp="back">${backLabel}</button>
                <button type="button" class="btn" data-bp="compare">Compare with other boats &rarr;</button>
            </div>
            <div class="tr-boat-head">
                <div class="tr-boat-name">${esc(bp.boat)}</div>
                <div class="tr-boat-sub" id="tr-bp-sub"></div>
            </div>
            ${Object.keys(typeN).length > 1 ? `<div class="tr-tt tr-bp-tt">${tripTypeChips(typeN, bp.types, 'data-bptt')}</div>` : ''}
            <div id="tr-bp-trips"></div>
            <div class="tr-bp-chart-label">What it catches over time</div>
            <div id="tr-bp-chart"></div>`;
        renderBoatTrips();
        bp.chart = TrendsHistory.create(document.getElementById('tr-bp-chart'), {
            boat: bp.boat,
            getReports: boatReports,
            end: _tr.end,
            onJumpDate: d => window._rtJumpToDate && window._rtJumpToDate(d)
        });
        // Opens on All fish (one line + the whole-range average); Groups is
        // primed with the boat's top 3 for when it's picked.
        bp.chart.show({ lines: 'groups', picks: topGroups(3) });
        bp.chart.show({ lines: 'all' });
    }

    // The boat's top N species groups by catch over the last 90 days (fish only).
    function topGroups(n) {
        const lo = isoMinus(_tr.end, BOAT_DAYS - 1);
        const by = {};
        boatReports().forEach(r => {
            if (r.date < lo || !(r.count > 0) || !SpeciesFamilies.isFish(r.species)) return;
            const f = SpeciesFamilies.familyOf(r.species);
            by[f] = (by[f] || 0) + r.count;
        });
        return Object.keys(by).sort((a, b) => by[b] - by[a]).slice(0, n);
    }

    function renderBoatTrips() {
        const bp = _tr.boatPage;
        const lo = isoMinus(_tr.end, BOAT_DAYS - 1);
        const trips = new Map();
        boatReports().forEach(r => {
            if (r.date < lo) return;
            const key = `${r.date}|${r.trip}`;
            let t = trips.get(key);
            if (!t) {
                t = { date: r.date, trip: r.trip || '', anglers: parseInt(r.anglers) || 0,
                      limitDays: Math.max(1, Math.ceil(TripDuration.parse(r.trip).tripDays || 1)), fish: 0, sp: {} };
                trips.set(key, t);
            }
            const c = r.count || 0;
            if (c > 0) {
                t.sp[r.species] = (t.sp[r.species] || 0) + c;
                if (SpeciesFamilies.isFish(r.species)) t.fish += c;
            }
        });
        const list = [...trips.values()].sort((a, b) => b.date.localeCompare(a.date) || a.trip.localeCompare(b.trip));
        const typeCounts = {};
        list.forEach(t => { typeCounts[t.trip] = (typeCounts[t.trip] || 0) + 1; });
        const types = Object.keys(typeCounts).filter(Boolean).sort((a, b) => typeCounts[b] - typeCounts[a]);
        const typeLabel = types.length > 2 ? `${types.slice(0, 2).join(', ')} +${types.length - 2} more` : types.join(', ');
        document.getElementById('tr-bp-sub').textContent =
            [_tr.boatLanding[bp.boat], typeLabel, `${list.length} trip${list.length === 1 ? '' : 's'} in the last ${BOAT_DAYS} days`].filter(Boolean).join(' · ');
        const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
        // Phones get 5 so the chart still starts within a scroll or two.
        const SHOW = window.matchMedia('(max-width: 640px)').matches ? 5 : 10;
        const shown = bp.all ? list : list.slice(0, SHOW);
        document.getElementById('tr-bp-trips').innerHTML = list.length ? `
            <div class="tr-boat-label">Recent trips · tap one for its Daily Report</div>
            <div class="tr-boat-trips">
                ${shown.map(t => {
                    // Every species, biggest catch first, as Daily Reports pills.
                    const cat = Object.entries(t.sp).sort((a, b) => b[1] - a[1]).map(([sp, cnt]) => ({ sp, cnt }));
                    const rate = t.anglers ? t.fish / (t.anglers * t.limitDays) : null;
                    const pills = cat.length && window.rtCatchPills ? window.rtCatchPills(cat, t.anglers, t.trip) : '';
                    return `
                    <button type="button" class="tr-boat-trip" data-date="${t.date}">
                        <span class="tr-boat-when"><b>${day(t.date)}</b><span class="tr-boat-tripname">${esc(t.trip)}</span></span>
                        <span class="tr-boat-stats"><span>${t.anglers ? `${t.anglers} anglers` : 'anglers not reported'}</span>${rate ? `<span><b>${rate.toFixed(1)}</b> fish/angler/day</span>` : ''}${t.fish ? `<span>${t.fish.toLocaleString()} fish</span>` : ''}</span>
                        <span class="tr-boat-catch rt-catch-list">${pills || 'No catch reported'}</span>
                    </button>`;
                }).join('')}
            </div>
            ${list.length > SHOW ? `<button type="button" class="btn tr-boat-more" data-bp="more">${bp.all ? 'Show fewer' : `Show all ${list.length} trips`}</button>` : ''}`
            : '<div class="tr-boat-label">No trips in the last 90 days.</div>';
    }

    function onBoatPageClick(e) {
        const bp = _tr.boatPage;
        if (!bp) return;
        const act = e.target.closest('[data-bp]');
        if (act) {
            const a = act.dataset.bp;
            if (a === 'more') { bp.all = !bp.all; renderBoatTrips(); }
            else if (a === 'back') {
                // Same as the browser's Back when we got here inside the site.
                if (window._navCanGoBack && window._navCanGoBack()) history.back();
                else if (bp.fromDate && window._rtJumpToDate) { const d = bp.fromDate; setView(_tr.prevView); window._rtJumpToDate(d); }
                else setView(_tr.prevView === 'boat' ? 'now' : _tr.prevView || 'now');
            } else if (a === 'compare') {
                const boat = bp.boat;
                // Make sure the shared filters don't hide the boat in History.
                if (_tr.landings.size && !_tr.landings.has(_tr.boatLanding[boat])) { _tr.landings = new Set(); _tr.landingMS.clear(); }
                if (_tr.tripTypes.size && !_tr.reports.some(r => r.boat === boat && _tr.tripTypes.has(TripDuration.tripType(r.trip)))) _tr.tripTypes.clear();
                const sel = _tr.boatsMS.getSelected();
                if (sel.size && !sel.has(boat)) _tr.boatsMS.clear();
                applyFilters(); renderTripTypeChips(); _tr.boatsMS.setItems(boatItems()); updateBoatsLabel();
                _tr.nextCompareFrom = boat;
                openHistory({ lines: 'boats', picks: [boat] });
            }
            return;
        }
        const tt = e.target.closest('[data-bptt]');
        if (tt) {
            const t = tt.dataset.bptt;
            if (!t) bp.types.clear(); else if (bp.types.has(t)) bp.types.delete(t); else bp.types.add(t);
            el('.tr-bp-tt').innerHTML = tripTypeChips(trips30By(r => TripDuration.tripType(r.trip), _tr.reports.filter(r => r.boat === bp.boat)), bp.types, 'data-bptt');
            renderBoatTrips();
            bp.chart.update();
            return;
        }
        const row = e.target.closest('[data-date]');
        if (row && window._rtJumpToDate) window._rtJumpToDate(row.dataset.date);
    }
    const el = sel => document.querySelector('#tr-boatpage ' + sel);

})();
