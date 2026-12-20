// Trends section — Chart.js time series with moon-phase background bands.

(function () {

    // An empty line picker (Species in By species, Boats in By boat) charts
    // the top N by total catch within the current filter and range, without
    // touching the picker itself. See FISH-004.
    const TOP_N_LINES = 5;

    const _tr = {
        reports: [],
        dates: [],
        allSpecies: [],
        allBoats: [],
        chart: null,
        speciesMS: null,
        boatsMS: null,
        mode: 'species',    // 'species' | 'boat'
        metric: 'total',    // 'total' | 'perAngler'
        smoothing: 0,       // 0 | 7 | 14
        rangeDays: 90,      // 30 | 90 | 365 | 0 (all) | -1 (custom: rangeFrom..rangeTo)
        rangeFrom: '',      // 'YYYY-MM-DD', inclusive — only used when rangeDays === -1
        rangeTo: '',        // 'YYYY-MM-DD', inclusive
        attribution: 'asReported', // 'asReported' | 'spread'
        aggregation: 'daily', // 'daily' | 'weekly' — one point per day, or one per 7-day bucket
        splitFamilies: false,
        view: 'now',          // 'now' | 'history' | 'season' — the switch at the top of Trends
        tripTypes: new Set(), // shared filter: TripDuration.tripType() values; empty = all
        landings: new Set(),  // shared filter: landing names; empty = all
        filtered: [],         // reports passing the shared filters; every series reads this
        boatLanding: {},      // boat -> landing, for narrowing the Boats picker
        optionsFolded: true,  // phones only: Metric/Aggregation/Range/Attribution folded behind one button
        boatTripsAll: false,  // boat view: show every trip in range, not just the last 10 // true = a fully picked family charts one line per species, not "<Family> (all)"
        speciesSplit: {},   // speciesSplit[bucketKey][familyLine][species] = count — tooltip split for "(all)" lines
        breakdown: {},      // breakdown[bucketKey][groupLabel][subLabel] = { count, trips: [{ tripDays, dayIndex, totalDays }] }
        bucketRanges: {},   // bucketRanges[bucketKey] = { start, end } — for the weekly tooltip title
        // Set by the series functions on each redraw: how many lines were
        // auto-picked (top N) because the line picker was empty, else 0.
        // Read by buildChartTitle().
        autoLineCount: 0,
    };

    // Bars (not a connected line) only for the Total Trips metric — weekly
    // aggregation stays a line, just with fewer, further-apart points.
    // Shared by createChart() (picks chart type) and the segmented-control
    // handlers (decide whether to recreate the chart).
    function chartTypeIsBar() {
        return _tr.metric === 'totalTrips';
    }

    window.initTrendsSection = function (reports) {
        _tr.reports = reports;
        _tr.dates = [...new Set(reports.map(r => r.date))].filter(Boolean).sort();
        _tr.allSpecies = [...new Set(reports.map(r => r.species).filter(Boolean))].sort();
        _tr.allBoats   = [...new Set(reports.map(r => r.boat).filter(Boolean))].sort();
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

                <div class="trends-body is-folded" id="trends-body">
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

                    <div class="trends-panel" id="tr-chart-panel">
                        <div class="trends-panel-label">Chart options</div>
                        <div class="trends-control-row" id="tr-chart-controls-1">
                            <label>View</label>
                            <div id="tr-mode"></div>
                            <div id="tr-species-ms"></div>
                            <span class="tr-family-split" id="tr-family-split-wrap" hidden>
                                <label>Families</label>
                                <div id="tr-family-split"></div>
                            </span>
                        </div>

                        <div class="trends-control-row tr-options-toggle-row" id="tr-options-toggle-row">
                            <button id="tr-options-toggle" class="btn tr-options-toggle" type="button" aria-expanded="false"></button>
                        </div>

                        <div class="trends-control-row" id="tr-picker-hint-row">
                            <span class="trends-hint" id="tr-picker-hint"></span>
                        </div>

                        <div class="trends-control-row" id="tr-chart-controls-2">
                            <label>Metric</label>
                            <div id="tr-metric"></div>
                            <label style="margin-left: var(--space-3);">Aggregation</label>
                            <div id="tr-aggregation"></div>
                            <label style="margin-left: var(--space-3);">Smoothing</label>
                            <div id="tr-smoothing"></div>
                            <label style="margin-left: var(--space-3);">Range</label>
                            <div id="tr-range"></div>
                            <span class="tr-custom-range" id="tr-custom-range" hidden>
                                <input type="date" id="tr-range-from" aria-label="From date">
                                <span class="tr-custom-range-sep">to</span>
                                <input type="date" id="tr-range-to" aria-label="To date">
                            </span>
                        </div>

                        <div class="trends-control-row" id="tr-metric-hint-row" hidden>
                            <span class="trends-hint" id="tr-metric-hint">
                                Per angler/day = total catch ÷ (anglers × trip length in
                                legal-limit days) — e.g. a 3-day trip's anglers count 3× toward
                                the total, so the rate is directly comparable to California's daily
                                bag limit, not just raw catch per person. Matches the \u{1F3C6} shown
                                in this chart's tooltips and the Daily Reports tab's per-limit-day figure.
                                A species' rate only counts trips that caught it, so "Yellowtail on
                                Mission Belle" is per angler on the Mission Belle trips that caught yellowtail.
                            </span>
                        </div>
                    </div>

                    <div class="trends-control-row" id="tr-attribution-row">
                        <label>Attribution</label>
                        <div id="tr-attribution"></div>
                        <span class="trends-hint" id="tr-attribution-hint">
                            How multi-day trip catches are distributed across the calendar.
                        </span>
                    </div>

                    <div id="tr-overview" hidden></div>

                    <div id="tr-season" class="tr-season" hidden>
                        <div class="tr-season-title">Season view is coming next</div>
                        <p>Pick a month (it will start on next month) to see what was biting then in past years, which trip types ran, and which boats were out, plus a year-at-a-glance grid of when each species turns on and off.</p>
                    </div>

                    <div id="tr-boat" hidden></div>

                    <div class="trends-chart-title" id="trends-chart-title"></div>

                    <div class="trends-chart-wrap" id="trends-chart-wrap">
                        <canvas id="trends-chart"></canvas>
                    </div>

                    <div class="trends-legend-note" id="trends-legend-note">
                        <span><span class="trends-legend-swatch new"></span>new moon (\u00B11 day)</span>
                        <span><span class="trends-legend-swatch full"></span>full moon (\u00B11 day)</span>
                        <span class="trends-click-hint">Tip: click/tap any day to update its Daily Report.</span>
                    </div>
                </div>
            </div>
        `;

        // Segmented controls
        _tr.modeSeg = UI.makeSegmented({
            container: document.getElementById('tr-mode'),
            options: [
                { value: 'species', label: 'By species' },
                { value: 'boat',    label: 'By boat' }
            ],
            selected: _tr.mode,
            onChange: v => { _tr.mode = v; onModeChange(); }
        });

        _tr.metricSeg = UI.makeSegmented({
            container: document.getElementById('tr-metric'),
            options: [
                { value: 'total',      label: 'Total fish' },
                { value: 'perAngler',  label: 'Per angler/day' },
                { value: 'totalTrips', label: 'Total trips' }
            ],
            selected: _tr.metric,
            // Chart.js v4 needs a recreate to swap line <-> bar; setMetric() does it.
            onChange: v => { setMetric(v); redraw(); }
        });

        UI.makeSegmented({
            container: document.getElementById('tr-aggregation'),
            options: [
                { value: 'daily',  label: 'Daily' },
                { value: 'weekly', label: 'Weekly' }
            ],
            selected: _tr.aggregation,
            onChange: v => {
                const wasBar = chartTypeIsBar();
                _tr.aggregation = v;
                if (wasBar !== chartTypeIsBar()) {
                    _tr.chart.destroy();
                    _tr.chart = null;
                    createChart();
                }
                applyMetricUI();
                redraw();
            }
        });

        UI.makeSegmented({
            container: document.getElementById('tr-smoothing'),
            options: [
                { value: '0',  label: 'None' },
                { value: '7',  label: '7-day' },
                { value: '14', label: '14-day' }
            ],
            selected: String(_tr.smoothing),
            onChange: v => { _tr.smoothing = parseInt(v, 10) || 0; redraw(); }
        });

        UI.makeSegmented({
            container: document.getElementById('tr-range'),
            options: [
                { value: '30',  label: '30d' },
                { value: '90',  label: '90d' },
                { value: '365', label: '1y' },
                { value: '0',   label: 'All' },
                { value: '-1',  label: 'Custom' }
            ],
            selected: String(_tr.rangeDays),
            onChange: v => {
                const days = parseInt(v, 10) || 0;
                // First time into Custom: start from whatever window was
                // showing, so the chart doesn't jump.
                if (days === -1 && !_tr.rangeFrom) {
                    const shown = visibleDates();
                    _tr.rangeFrom = shown[0] || '';
                    _tr.rangeTo = shown[shown.length - 1] || '';
                }
                _tr.rangeDays = days;
                syncCustomRange();
                redraw();
            }
        });

        const fromEl = document.getElementById('tr-range-from');
        const toEl   = document.getElementById('tr-range-to');
        if (_tr.dates.length) {
            const lo = _tr.dates[0], hi = _tr.dates[_tr.dates.length - 1];
            [fromEl, toEl].forEach(el => { el.min = lo; el.max = hi; });
        }
        // 'change' (not 'input') so typing a date digit-by-digit doesn't
        // redraw on every keystroke. A cleared box keeps the old value.
        const onCustomChange = () => {
            if (fromEl.value) _tr.rangeFrom = fromEl.value;
            if (toEl.value)   _tr.rangeTo   = toEl.value;
            if (_tr.rangeFrom && _tr.rangeTo && _tr.rangeFrom > _tr.rangeTo) {
                [_tr.rangeFrom, _tr.rangeTo] = [_tr.rangeTo, _tr.rangeFrom];
            }
            syncCustomRange();
            redraw();
        };
        fromEl.addEventListener('change', onCustomChange);
        toEl.addEventListener('change', onCustomChange);
        syncCustomRange();

        UI.makeSegmented({
            container: document.getElementById('tr-attribution'),
            options: [
                { value: 'asReported', label: 'As reported' },
                { value: 'spread',     label: 'Spread multi-day' }
            ],
            selected: _tr.attribution,
            onChange: v => {
                _tr.attribution = v;
                redraw();
            }
        });

        // Multi-selects
        _tr.speciesMS = UI.makeMultiSelect({
            container: document.getElementById('tr-species-ms'),
            label: 'Species',
            items: speciesItems(),
            groups: (typeof SpeciesFamilies !== 'undefined') ? SpeciesFamilies.names : null,
            // Empty = the All species view (trendsOverview.js).
            selected: new Set(),
            onChange: onPickerChange
        });

        _tr.boatsMS = UI.makeMultiSelect({
            container: document.getElementById('tr-boats-ms'),
            label: 'Boats',
            items: boatItems(),
            selected: new Set(),
            onChange: onPickerChange
        });

        _tr.landingMS = UI.makeMultiSelect({
            container: document.getElementById('tr-landing-ms'),
            label: 'Landings',
            items: landingItems(),
            selected: new Set(),
            onChange: () => { _tr.landings = _tr.landingMS.getSelected(); onFilterChange(); }
        });

        _tr.viewSeg = UI.makeSegmented({
            container: document.getElementById('tr-view'),
            options: [
                { value: 'now',     label: 'Now' },
                { value: 'history', label: 'History' },
                { value: 'season',  label: 'Season' }
            ],
            selected: _tr.view,
            onChange: v => setView(v)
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
        renderTripTypeChips();

        _tr.familySplitSeg = UI.makeSegmented({
            container: document.getElementById('tr-family-split'),
            options: [
                { value: 'combined', label: 'Combined' },
                { value: 'split',    label: 'By species' }
            ],
            selected: _tr.splitFamilies ? 'split' : 'combined',
            onChange: v => {
                _tr.splitFamilies = v === 'split';
                redraw();
            }
        });

        document.getElementById('tr-options-toggle').addEventListener('click', () => {
            _tr.optionsFolded = !_tr.optionsFolded;
            updateOptionsToggle();
        });

        document.getElementById('tr-boat').addEventListener('click', e => {
            const more = e.target.closest('[data-boat-more]');
            if (more) { _tr.boatTripsAll = !_tr.boatTripsAll; renderBoatPanel(); return; }
            const row = e.target.closest('[data-date]');
            if (row && typeof window._rtJumpToDate === 'function') window._rtJumpToDate(row.dataset.date);
        });

        createChart();
        applyMetricUI();
        updatePickerLabels();
        redraw();
    };

    // Called by the tab switcher when Trends becomes visible — forces a
    // resize so the chart doesn't render with stale canvas dimensions from
    // when its parent was hidden.
    window._trOnShow = function () {
        if (_tr.chart) _tr.chart.resize();
    };

    // Called from a Daily Reports row's "Trends →" link: the boat view.
    // One boat is a few trips a week, so it defaults to what reads well at
    // that density: Per angler/day (Total fish swings with how full the
    // boat was) and the boat's top 3 species families as combined lines
    // (Rockfish, Vermillion, Whitefish and Sheephead are one family, not
    // four lines). Range and aggregation are left as the user had them.
    window._trFocusBoat = function (boat) {
        if (!_tr.chart || !boat) return;
        // The boat page shows the boat whatever the shared filters say: drop
        // a Landing or Trip types pick that would hide it entirely.
        let cleared = false;
        if (_tr.landings.size && !_tr.landings.has(_tr.boatLanding[boat])) {
            _tr.landings = new Set();
            _tr.landingMS.clear();
            cleared = true;
        }
        if (_tr.tripTypes.size && !_tr.reports.some(r => r.boat === boat && _tr.tripTypes.has(TripDuration.tripType(r.trip)))) {
            _tr.tripTypes.clear();
            cleared = true;
        }
        if (cleared) {
            applyFilters();
            renderTripTypeChips();
            _tr.boatsMS.setItems(boatItems());
            _tr.speciesMS.setItems(speciesItems());
        }
        _tr.mode = 'species';
        if (_tr.modeSeg) _tr.modeSeg.set('species');
        setMetric('perAngler');
        _tr.splitFamilies = false;
        if (_tr.familySplitSeg) _tr.familySplitSeg.set('combined');
        _tr.boatTripsAll = false;
        _tr.boatsMS.setSelected([boat]);
        _tr.speciesMS.setSelected(topFamilyMembers(boat, 3));
        setView('history');
    };

    // --- View switch and shared filters ---------------------------------------
    //
    // Now = the All species view (trendsOverview.js), History = the chart,
    // Season = planning by month (placeholder until built). Trip types,
    // Landings and Boats sit above all three and filter every one of them:
    // _tr.filtered is the only report list the series functions read.

    function setView(v) {
        _tr.view = v;
        if (_tr.viewSeg) _tr.viewSeg.set(v);
        updatePickerLabels();
        redraw();
        if (v === 'history' && _tr.chart) _tr.chart.resize();
    }

    function applyFilters() {
        const types = _tr.tripTypes, lands = _tr.landings;
        _tr.filtered = (!types.size && !lands.size) ? _tr.reports : _tr.reports.filter(r =>
            (!lands.size || lands.has(r.landing)) &&
            (!types.size || types.has(TripDuration.tripType(r.trip))));
    }

    function onFilterChange() {
        applyFilters();
        renderTripTypeChips();
        // Boats narrow to the picked landings; picks outside them drop out.
        _tr.boatsMS.setItems(boatItems());
        _tr.speciesMS.setItems(speciesItems());
        updatePickerLabels();
        redraw();
    }

    // Trip counts per value over the 30 days to the latest report, for the
    // filter chips and the Landings picker.
    function trips30By(field, reports) {
        const latest = _tr.dates[_tr.dates.length - 1] || '';
        const cutoff = latest ? new Date(Date.parse(latest + 'T12:00:00Z') - 29 * 86400000).toISOString().slice(0, 10) : '';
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

    // Chips count trips at the picked landings, so they say what each
    // trip type would add. Types with no recent trips are hidden unless picked.
    function renderTripTypeChips() {
        const el = document.getElementById('tr-tt');
        if (!el) return;
        const atLandings = _tr.landings.size ? _tr.reports.filter(r => _tr.landings.has(r.landing)) : _tr.reports;
        const n = trips30By(r => TripDuration.tripType(r.trip), atLandings);
        const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        el.innerHTML = `<button type="button" class="tro-tt${_tr.tripTypes.size ? '' : ' is-on'}" data-tt="" aria-pressed="${!_tr.tripTypes.size}">All</button>` +
            TripDuration.TRIP_TYPES.filter(t => n[t] || _tr.tripTypes.has(t)).map(t =>
                `<button type="button" class="tro-tt${_tr.tripTypes.has(t) ? ' is-on' : ''}" data-tt="${esc(t)}" aria-pressed="${_tr.tripTypes.has(t)}">${esc(t)} <span>${n[t] || 0}</span></button>`).join('');
    }

    function landingItems() {
        const n = trips30By(r => r.landing, _tr.reports);
        return [...new Set(_tr.reports.map(r => r.landing).filter(Boolean))]
            .map(l => ({ value: l, label: l, meta: n[l] ? `${n[l]} trip${n[l] === 1 ? '' : 's'}` : '', n: n[l] || 0 }))
            .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
    }

    // "Half day + 3/4 day trips · Dana Wharf Sportfishing" — what the shared
    // filters are set to, for the Now view's intro line.
    function filterScopeLabel() {
        const parts = [];
        parts.push(_tr.tripTypes.size ? TripDuration.TRIP_TYPES.filter(t => _tr.tripTypes.has(t)).join(' + ') + ' trips' : 'All trip types');
        if (_tr.landings.size) parts.push(_tr.landings.size === 1 ? [..._tr.landings][0] : `${_tr.landings.size} landings`);
        return parts.join(' · ');
    }

    // Every species in the boat's top N families by catch over the visible
    // range (fish only). Whole families, so they chart as "<Family> (all)".
    function topFamilyMembers(boat, n) {
        const inRange = new Set(visibleDates());
        const byFam = {};
        _tr.filtered.forEach(r => {
            if (r.boat !== boat || !inRange.has(r.date) || !(r.count > 0)) return;
            if (!SpeciesFamilies.isFish(r.species)) return;
            const f = SpeciesFamilies.familyOf(r.species);
            byFam[f] = (byFam[f] || 0) + r.count;
        });
        const fams = new Set(Object.keys(byFam).sort((a, b) => byFam[b] - byFam[a]).slice(0, n));
        return _tr.allSpecies.filter(sp => fams.has(SpeciesFamilies.familyOf(sp)));
    }

    // Same path as the Metric control: Total trips is a bar chart, so
    // leaving it means recreating the chart.
    function setMetric(v) {
        if (_tr.metric === v) return;
        const wasBar = chartTypeIsBar();
        _tr.metric = v;
        if (_tr.metricSeg) _tr.metricSeg.set(v);
        if (wasBar !== chartTypeIsBar()) {
            _tr.chart.destroy();
            _tr.chart = null;
            createChart();
        }
        applyMetricUI();
    }

    // Show the From/To boxes only in Custom mode, filled from state.
    function syncCustomRange() {
        const wrap = document.getElementById('tr-custom-range');
        if (!wrap) return;
        wrap.hidden = _tr.rangeDays !== -1;
        document.getElementById('tr-range-from').value = _tr.rangeFrom;
        document.getElementById('tr-range-to').value = _tr.rangeTo;
    }

    function onPickerChange() {
        updatePickerLabels();
        redraw();
    }

    // Button text says what each picker does in the current view, so an
    // empty picker never looks like "nothing selected = nothing shown":
    // the line picker reads "Species: top 5", the filter picker "Boats: all".
    // In Total trips both pickers are filters.
    function updatePickerLabels() {
        if (!_tr.speciesMS || !_tr.boatsMS) return;
        const isTrips = _tr.metric === 'totalTrips';
        const lineDim = isTrips ? null : _tr.mode;   // 'species' | 'boat' | null
        const sp = _tr.speciesMS.getSelected();
        const bt = _tr.boatsMS.getSelected();
        const emptyText = (isLine) => isLine ? `top ${TOP_N_LINES}` : 'all';
        _tr.speciesMS.setLabel(sp.size ? 'Species'
            : lineDim === 'species' ? `Species: top ${TOP_N_LINES}` : 'Species: all');
        _tr.boatsMS.setLabel(bt.size ? 'Boats' : `Boats: ${emptyText(lineDim === 'boat')}`);

        const hint = document.getElementById('tr-picker-hint');
        if (hint) {
            hint.textContent = isTrips
                ? 'Species and Boats both filter which trips are counted. Empty means all.'
                : _tr.mode === 'species'
                    ? 'Species picks the lines. Boats limits what is counted (empty = all boats).'
                    : 'Boats picks the lines. Species limits what is counted (empty = all species).';
        }
    }

    // --- Default selections ------------------------------------------------

    // Grouped by family (speciesFamilies.js). meta = trips that caught the
    // species in the 30 days up to the latest report; species with none are
    // `cold` and tucked behind "Show more" in the picker. Busiest first
    // within each family.
    function speciesItems() {
        const latest = _tr.dates[_tr.dates.length - 1] || '';
        const cutoff = latest
            ? new Date(Date.parse(latest + 'T12:00:00Z') - 29 * 86400000).toISOString().slice(0, 10)
            : '';
        const trips30 = {};
        const seen = new Set();
        _tr.filtered.forEach(r => {
            if (!r.species || !(r.count > 0) || r.date < cutoff) return;
            const k = `${r.species}|${r.date}|${r.boat}|${r.trip}`;
            if (seen.has(k)) return;
            seen.add(k);
            trips30[r.species] = (trips30[r.species] || 0) + 1;
        });
        const fam = sp => (typeof SpeciesFamilies !== 'undefined') ? SpeciesFamilies.familyOf(sp) : undefined;
        return _tr.allSpecies
            .map(sp => {
                const n = trips30[sp] || 0;
                return { value: sp, label: sp, group: fam(sp), cold: n === 0, n,
                         meta: n ? `${n} trip${n === 1 ? '' : 's'}` : '' };
            })
            .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
    }

    // Species picker selection -> chart lines. A family whose every species
    // is selected (and that has more than one) collapses into a single
    // combined line, "Tuna (all)"; anything else stays one line per species.
    // Returns Map(species -> line label).
    function speciesLineKeys(selected) {
        const out = new Map();
        if (typeof SpeciesFamilies === 'undefined') {
            selected.forEach(sp => out.set(sp, sp));
            return out;
        }
        const members = {};
        _tr.allSpecies.forEach(sp => {
            const f = SpeciesFamilies.familyOf(sp);
            (members[f] = members[f] || []).push(sp);
        });
        selected.forEach(sp => {
            const f = SpeciesFamilies.familyOf(sp);
            const whole = members[f].length > 1 && members[f].every(m => selected.has(m));
            out.set(sp, whole && !_tr.splitFamilies ? `${f} (all)` : sp);
        });
        return out;
    }

    // Species that belong to a complete multi-species family in the picker:
    // Map(species -> family). Drives the Families switch, the split-view
    // title, and dropping empty lines from a split family.
    function wholeFamilyMembers(selected) {
        const out = new Map();
        if (typeof SpeciesFamilies === 'undefined' || !selected.size) return out;
        const members = {};
        _tr.allSpecies.forEach(sp => {
            const f = SpeciesFamilies.familyOf(sp);
            (members[f] = members[f] || []).push(sp);
        });
        Object.entries(members).forEach(([f, m]) => {
            if (m.length > 1 && m.every(sp => selected.has(sp))) m.forEach(sp => out.set(sp, f));
        });
        return out;
    }
    const hasWholeFamily = selected => wholeFamilyMembers(selected).size > 0;

    // Labels naming the species selection in the chart title: "Tuna (all)"
    // when combined, "Tuna by species" when split, else the species.
    function speciesTitleLabels(selected) {
        if (!_tr.splitFamilies) return new Set(speciesLineKeys(selected).values());
        const whole = wholeFamilyMembers(selected);
        return new Set([...selected].map(sp => whole.has(sp) ? `${whole.get(sp)} by species` : sp));
    }

    function boatItems() {
        const totals = {};
        _tr.filtered.forEach(r => {
            if (!r.boat) return;
            totals[r.boat] = (totals[r.boat] || 0) + (r.count || 0);
        });
        return _tr.allBoats
            .filter(b => !_tr.landings.size || _tr.landings.has(_tr.boatLanding[b]))
            .map(b => ({ value: b, label: b, meta: (totals[b] || 0).toLocaleString() }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }

    // Compact, readable rendering of a species/boat selection for the chart
    // title: name the items when there are few, summarize when there are many.
    function seriesLabelList(selected) {
        const arr = [...selected].sort();
        if (!arr.length) return 'No selection';
        if (arr.length <= 2) return arr.join(' & ');
        return `${arr[0]} +${arr.length - 1} more`;
    }

    // Summarizes the current chart configuration — what's plotted, how
    // it's measured, and over what window — as a plain-language title so
    // the reading of the chart doesn't depend on remembering what each
    // control is currently set to.
    function buildChartTitle() {
        const metricLabel = _tr.metric === 'totalTrips' ? 'Total trips'
            : _tr.metric === 'perAngler' ? 'Per angler/day'
            : 'Total fish';

        // Lines first, then the filter. A filtered chart must never read as
        // the whole fleet, so the filter is always named when one is set.
        const species = speciesTitleLabels(_tr.speciesMS.getSelected());
        const boats = _tr.boatsMS.getSelected();
        const autoLines = (noun) => _tr.autoLineCount
            ? `Top ${_tr.autoLineCount} ${noun}${_tr.autoLineCount === 1 ? '' : (noun === 'species' ? '' : 's')}`
            : `No ${noun === 'species' ? 'species' : 'boats'} with catch`;
        const only = (sel) => sel.size ? ` · ${seriesLabelList(sel)} only` : '';

        let dimLabel;
        if (isBoatView()) {
            // The boat panel above names the boat, so spend the title on
            // the lines, all of them.
            const lines = [...species].sort();
            dimLabel = !lines.length ? autoLines('species')
                : lines.every(l => / \(all\)$/.test(l)) ? 'By species family'
                : lines.join(' · ');
        } else if (_tr.metric === 'totalTrips') {
            dimLabel = (boats.size ? seriesLabelList(boats) : 'All boats') + only(species);
        } else if (_tr.mode === 'species') {
            dimLabel = (species.size ? seriesLabelList(species) : autoLines('species')) + only(boats);
        } else {
            dimLabel = (boats.size ? seriesLabelList(boats) : autoLines('boat')) + only(species);
        }

        const aggLabel = _tr.aggregation === 'weekly' ? 'weekly' : 'daily';
        return `${dimLabel} — ${metricLabel}, ${aggLabel}, ${rangeLabel()}`;
    }

    // "last 90 days", "all time", or the custom From – To.
    function rangeLabel() {
        const fmtDay = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
            { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
        return _tr.rangeDays === -1
            ? (_tr.rangeFrom && _tr.rangeTo ? `${fmtDay(_tr.rangeFrom)} – ${fmtDay(_tr.rangeTo)}` : 'all time')
            : !_tr.rangeDays ? 'all time'
            : _tr.rangeDays === 30  ? 'last 30 days'
            : _tr.rangeDays === 90  ? 'last 90 days'
            : _tr.rangeDays === 365 ? 'last year'
            : `last ${_tr.rangeDays} days`;
    }

    // --- Aggregation -------------------------------------------------------

    function visibleDates() {
        if (!_tr.dates.length) return [];
        if (_tr.rangeDays === -1) {
            // ISO dates compare correctly as strings. Inclusive both ends.
            return _tr.dates.filter(d =>
                (!_tr.rangeFrom || d >= _tr.rangeFrom) && (!_tr.rangeTo || d <= _tr.rangeTo));
        }
        if (!_tr.rangeDays) return _tr.dates;
        const end = _tr.dates[_tr.dates.length - 1];
        const endTs = Date.parse(end + 'T12:00:00Z');
        const startTs = endTs - _tr.rangeDays * 86400000;
        return _tr.dates.filter(d => Date.parse(d + 'T12:00:00Z') >= startTs);
    }

    // Top N values of `field` ('species' | 'boat') by total catch over the
    // visible range, counting only rows that pass the other picker's
    // filter. Used when the line picker is empty. One helper for both
    // views so "top 5" means the same thing in each. Ranked over the
    // visible range, not all time, so it reflects who is fishing now.
    function topLines(field, filterField, filterSet, n) {
        const inRange = new Set(visibleDates());
        const totals = {};
        _tr.filtered.forEach(r => {
            const key = r[field];
            if (!key || !inRange.has(r.date)) return;
            if (filterSet.size && !filterSet.has(r[filterField])) return;
            totals[key] = (totals[key] || 0) + (r.count || 0);
        });
        return new Set(Object.keys(totals)
            .filter(k => totals[k] > 0)
            .sort((a, b) => totals[b] - totals[a] || a.localeCompare(b))
            .slice(0, n));
    }

    // Groups visible dates into buckets: one date per bucket for 'daily'
    // (current behavior, unchanged), or non-overlapping 7-day buckets for
    // 'weekly', anchored to the most recent visible date and walking
    // backward — same anchoring the All species view uses for its
    // weeks, so "this week" means the same thing in both places. A bucket's key is its most recent date (used as the chart's
    // x-axis label, so moon bands / tooltip title / click-to-jump-to-date
    // keep working unchanged). Returned oldest-first.
    function buildBuckets(dates, aggregation) {
        if (aggregation !== 'weekly' || !dates.length) {
            return dates.map(d => ({ key: d, dates: [d] }));
        }
        const buckets = [];
        const remaining = dates.slice();
        let cursor = Date.parse(remaining[remaining.length - 1] + 'T12:00:00Z');
        while (remaining.length) {
            const bucketStart = cursor - 6 * 86400000;
            const inBucket = [];
            while (remaining.length &&
                   Date.parse(remaining[remaining.length - 1] + 'T12:00:00Z') >= bucketStart) {
                inBucket.unshift(remaining.pop());
            }
            if (inBucket.length) {
                buckets.unshift({ key: inBucket[inBucket.length - 1], dates: inBucket });
            }
            cursor = bucketStart - 86400000;
        }
        return buckets;
    }

    // date -> the key of the bucket it belongs to, so per-record breakdown
    // accumulation (species/boat tooltip sub-lists) can be filed under the
    // right bucket regardless of aggregation.
    function bucketKeyMap(buckets) {
        const map = {};
        buckets.forEach(b => b.dates.forEach(d => { map[d] = b.key; }));
        return map;
    }

    // For each record, yield one or more (date, weight, tripInfo) entries depending
    // on the current attribution mode. tripInfo carries trip-duration context
    // used by the tooltip: { tripDays, dayIndex, totalDays }.
    function eachAllocation(r, cb) {
        const parsed = (typeof TripDuration !== 'undefined')
            ? TripDuration.parse(r.trip)
            : { tripDays: 1, windowDays: 1 };
        if (_tr.attribution === 'spread' && typeof TripDuration !== 'undefined') {
            TripDuration.allocate(r.date, r.trip).forEach(a => cb(a.date, a.weight, {
                tripDays: parsed.tripDays,
                dayIndex: a.dayIndex,
                totalDays: a.totalDays
            }));
        } else {
            cb(r.date, 1, { tripDays: parsed.tripDays, dayIndex: 1, totalDays: 1 });
        }
    }

    // Build the "(3-day trip)" or "(Day 1 of 3)" suffix shown in the tooltip
    // for a given bucket's trip list.
    function tripSuffix(trips) {
        if (!trips || !trips.length) return '';
        if (_tr.attribution === 'asReported') {
            const uniq = [...new Set(trips.map(t =>
                (typeof TripDuration !== 'undefined')
                    ? TripDuration.formatDays(t.tripDays)
                    : String(t.tripDays)
            ))];
            return `  (${uniq.map(d => `${d}-day trip`).join(' + ')})`;
        }
        // spread — always show, including Day 1 of 1
        const byTotal = {};
        trips.forEach(t => {
            (byTotal[t.totalDays] = byTotal[t.totalDays] || []).push(t.dayIndex);
        });
        const parts = Object.entries(byTotal).map(([total, days]) => {
            const dayList = [...new Set(days)].sort((a, b) => a - b);
            const label = dayList.length === 1
                ? `Day ${dayList[0]}`
                : `Days ${dayList.join(', ')}`;
            return `${label} of ${total}`;
        });
        return `  (${parts.join('; ')})`;
    }

    // A breakdown entry's total legal-limit-days: each contributing trip's
    // own tripDays rounded up to whole days (CA's daily bag limit applies
    // per calendar day a trip covers — a 3-day trip carries 3x the daily
    // allowance), summed across however many trips landed in this entry
    // (more than one when a bucket aggregates several trips, e.g. weekly).
    function entryLimitDays(info) {
        return info.trips.reduce(
            (sum, t) => sum + Math.max(1, Math.ceil(t.tripDays || 1)), 0) || 1;
    }

    // Whether a breakdown entry's catch hit the California daily bag limit,
    // for the 🏆 shown in Per Angler chart tooltips. Reuses SPECIES_DAILY_LIMIT
    // from dashboard.js (loaded after this file, but only read here at hover
    // time, long after all scripts have run — same defensive-global pattern
    // as TripDuration/moonPhase elsewhere in this file) and generalizes its
    // single-trip limitBar math in dashboard.js to a breakdown entry that may
    // aggregate several trips (weekly buckets).
    function hitBagLimit(species, info, limitDays) {
        if (typeof SPECIES_DAILY_LIMIT === 'undefined') return false;
        const limit = SPECIES_DAILY_LIMIT[species];
        if (limit == null || limit <= 0 || !info.anglers) return false;
        return info.count / (info.anglers * limitDays * limit) >= 1;
    }

    // Build one series per selected species: total (or per-angler/day) per
    // bucket across all boats. `buckets` come from buildBuckets() — one
    // date each for 'daily', up to 7 dates each for 'weekly'. Per-angler is
    // computed as a ratio of bucket sums (sum of count / sum of
    // angler-limit-days), not an average of daily ratios — same convention
    // the All species view uses.
    //
    // Denominator is angler-LIMIT-DAYS, not raw anglers: `count` is a
    // trip's entire cumulative catch, so a 3-day trip's anglers need to
    // count 3x toward the total or the ratio reads as if the daily bag
    // limit had been blown 3x over when the trip was actually right at it.
    // Matches the Daily Reports tab's "per angler per limit-day" pill and
    // the 🏆 trophy shown in this chart's own tooltips.
    //
    // The Boats picker filters (FISH-004): when it has a selection, only
    // those boats' rows are counted, so Boats = Excel gives Excel's own
    // species breakdown.
    function seriesBySpecies(buckets) {
        const boatFilter = _tr.boatsMS.getSelected();
        let selected = _tr.speciesMS.getSelected();
        if (!selected.size) {
            selected = topLines('species', 'boat', boatFilter, TOP_N_LINES);
            _tr.autoLineCount = selected.size;
        }
        if (!selected.size) return [];
        // Line label per species: the species itself, or "<Family> (all)"
        // when its whole family is picked. Everything below is keyed by
        // line, so a combined line pools catch AND anglers across species
        // (a trip that caught bluefin and yellowfin counts its anglers once
        // toward "Tuna (all)").
        const lineOf = speciesLineKeys(selected);
        const breakdownSeen = new Set();

        const counts = {};             // counts[date][species] = count
        const anglerLimitDaySum = {};  // anglerLimitDaySum[date][species] = total angler-limit-days
        // Track which (species, tripKey, date) triples we've already counted
        // anglers for, so anglers don't get inflated by multiple rows (e.g.
        // kept + released) for the same species on the same trip. Scoped
        // per-species, not just per-trip: a trip that caught both Bluefin
        // and Yellowfin must contribute its anglers to EACH species' own
        // denominator independently — pooling them into one shared
        // per-date total (the original bug here) let boats that caught
        // zero Bluefin but did catch Yellowfin dilute Bluefin's ratio.
        const anglerSeen = {};
        const dateToBucketKey = bucketKeyMap(buckets);

        _tr.filtered.forEach(r => {
            if (!r.date || !r.species || !selected.has(r.species)) return;
            if (boatFilter.size && !boatFilter.has(r.boat)) return;
            const line = lineOf.get(r.species);
            const anglers = parseInt(r.anglers) || 0;
            const tripKey = `${r.date}|${r.boat}|${r.trip}`;
            const dedupKey = `${line}|${tripKey}`;
            const countAnglersOnThisRow = !anglerSeen[dedupKey];
            if (countAnglersOnThisRow) anglerSeen[dedupKey] = true;

            eachAllocation(r, (d, w, tripInfo) => {
                counts[d] = counts[d] || {};
                counts[d][line] = (counts[d][line] || 0) + (r.count || 0) * w;
                if (countAnglersOnThisRow) {
                    const limitDays = Math.max(1, Math.ceil(tripInfo.tripDays || 1));
                    anglerLimitDaySum[d] = anglerLimitDaySum[d] || {};
                    anglerLimitDaySum[d][line] = (anglerLimitDaySum[d][line] || 0) + anglers * limitDays * w;
                }

                // Breakdown: for each species, track catch per boat (with
                // trip info for the tooltip), filed under the whole
                // bucket — not just whichever single date happens to be
                // the bucket's label — so a weekly bar's tooltip shows the
                // full week's mix, not one day of it.
                const boat = r.boat || 'Unknown';
                const bk = dateToBucketKey[d] || d;
                if (line !== r.species) {
                    // Combined family line: remember the per-species split
                    // for the tooltip.
                    const split = (_tr.speciesSplit[bk] = _tr.speciesSplit[bk] || {});
                    const fam = (split[line] = split[line] || {});
                    fam[r.species] = (fam[r.species] || 0) + (r.count || 0) * w;
                }
                _tr.breakdown[bk] = _tr.breakdown[bk] || {};
                _tr.breakdown[bk][line] = _tr.breakdown[bk][line] || {};
                const bucket = _tr.breakdown[bk][line][boat] =
                    _tr.breakdown[bk][line][boat] || { count: 0, anglers: 0, trips: [] };
                bucket.count += (r.count || 0) * w;
                // One row per date/boat/trip/species, so for a single-species
                // line each row is a distinct trip. A combined family line
                // ("Tuna (all)") sees one row per species on the same trip, so
                // count that trip's anglers (and the trip itself) only once.
                const bdKey = `${bk}|${line}|${boat}|${tripKey}|${d}`;
                if (!breakdownSeen.has(bdKey)) {
                    breakdownSeen.add(bdKey);
                    bucket.anglers += anglers * w;
                    bucket.trips.push(tripInfo);
                }
            });
        });

        // In the split view, a family member with no catch in range would
        // be an empty legend entry: drop it. Species picked one by one
        // always keep their line.
        const splitMembers = _tr.splitFamilies ? wholeFamilyMembers(selected) : new Map();
        return [...new Set(lineOf.values())].sort()
            .map(sp => ({
                label: sp,
                data: buckets.map(b => {
                    let raw = 0, a = 0;
                    b.dates.forEach(d => {
                        raw += (counts[d] && counts[d][sp]) || 0;
                        a += (anglerLimitDaySum[d] && anglerLimitDaySum[d][sp]) || 0;
                    });
                    if (_tr.metric === 'perAngler') {
                        return a > 0 ? raw / a : null;
                    }
                    return raw || null;
                })
            }))
            .filter(line => !splitMembers.has(line.label) || line.data.some(v => v));
    }

    // Build a single series of unique trip counts per bucket. Optionally
    // filtered by the Boats multi-select (empty = all boats) and by the
    // Species multi-select (only trips that caught one of those species;
    // empty = all trips). Always uses
    // as-reported attribution (a trip "returns" on one specific date) —
    // dedup is scoped per calendar day, then summed across a bucket's
    // dates, so the same boat running the same trip type on two different
    // days within a week still correctly counts as two trips.
    function seriesTotalTrips(buckets) {
        const boatFilter = _tr.boatsMS ? _tr.boatsMS.getSelected() : new Set();
        const speciesFilter = _tr.speciesMS ? _tr.speciesMS.getSelected() : new Set();
        const usingFilter = boatFilter.size > 0 || speciesFilter.size > 0;

        // For each date, collect unique (boat|trip) keys and the underlying
        // trip metadata for the tooltip.
        const counts = {};      // counts[date] = Set<tripKey>
        const meta = {};        // meta[date] = { tripKey: { boat, trip, anglers } }

        _tr.filtered.forEach(r => {
            if (!r.date || !r.boat) return;
            if (boatFilter.size && !boatFilter.has(r.boat)) return;
            if (speciesFilter.size && !speciesFilter.has(r.species)) return;
            const tripKey = `${r.boat}|${r.trip || ''}`;
            counts[r.date] = counts[r.date] || new Set();
            if (!counts[r.date].has(tripKey)) {
                counts[r.date].add(tripKey);
                meta[r.date] = meta[r.date] || {};
                meta[r.date][tripKey] = {
                    boat: r.boat,
                    trip: r.trip || '',
                    anglers: parseInt(r.anglers) || 0
                };
            }
        });

        // Populate breakdown with the tooltip-ready trip list per bucket
        // (union of every contributing date's trips).
        buckets.forEach(b => {
            _tr.breakdown[b.key] = _tr.breakdown[b.key] || {};
            const allTrips = [];
            b.dates.forEach(d => { if (meta[d]) allTrips.push(...Object.values(meta[d])); });
            _tr.breakdown[b.key].__trips = allTrips;
        });

        const label = usingFilter ? 'Total trips (filtered)' : 'Total trips';
        return [{
            label,
            data: buckets.map(b => {
                let sum = 0;
                b.dates.forEach(d => { sum += counts[d] ? counts[d].size : 0; });
                return sum;
            })
        }];
    }

    // Build one series per selected boat: total (or per-angler) per bucket
    // across all species. Mirrors seriesBySpecies() with roles swapped.
    // Mirrors seriesBySpecies() with roles swapped, including the same
    // angler-limit-days denominator for Per angler (see that function's
    // comment for why raw anglers would misrepresent multi-day trips).
    //
    // The Species picker filters (FISH-004): when it has a selection, only
    // those species' rows are counted. Because rows without the species are
    // skipped before the angler dedup, Per angler only counts trips that
    // caught it, the same convention seriesBySpecies() uses.
    function seriesByBoat(buckets) {
        const speciesFilter = _tr.speciesMS.getSelected();
        let selected = _tr.boatsMS.getSelected();
        if (!selected.size) {
            selected = topLines('boat', 'species', speciesFilter, TOP_N_LINES);
            _tr.autoLineCount = selected.size;
        }
        if (!selected.size) return [];

        const counts = {};             // counts[date][boat]
        const anglerLimitDaySum = {};  // anglerLimitDaySum[date][boat]
        const anglerSeen = {};   // (tripKey) already counted for anglers?
        const dateToBucketKey = bucketKeyMap(buckets);

        _tr.filtered.forEach(r => {
            if (!r.date || !r.boat || !selected.has(r.boat)) return;
            if (speciesFilter.size && !speciesFilter.has(r.species)) return;
            const anglers = parseInt(r.anglers) || 0;
            const tripKey = `${r.date}|${r.boat}|${r.trip}`;
            const countAnglersOnThisRow = !anglerSeen[tripKey];
            if (countAnglersOnThisRow) anglerSeen[tripKey] = true;

            eachAllocation(r, (d, w, tripInfo) => {
                counts[d] = counts[d] || {};
                counts[d][r.boat] = (counts[d][r.boat] || 0) + (r.count || 0) * w;
                if (countAnglersOnThisRow) {
                    const limitDays = Math.max(1, Math.ceil(tripInfo.tripDays || 1));
                    anglerLimitDaySum[d] = anglerLimitDaySum[d] || {};
                    anglerLimitDaySum[d][r.boat] = (anglerLimitDaySum[d][r.boat] || 0) + anglers * limitDays * w;
                }

                // Breakdown: for each boat, track catch per species (with
                // trip info for the tooltip), filed under the whole bucket.
                const sp = r.species || 'Unknown';
                const bk = dateToBucketKey[d] || d;
                _tr.breakdown[bk] = _tr.breakdown[bk] || {};
                _tr.breakdown[bk][r.boat] = _tr.breakdown[bk][r.boat] || {};
                const bucket = _tr.breakdown[bk][r.boat][sp] =
                    _tr.breakdown[bk][r.boat][sp] || { count: 0, anglers: 0, trips: [] };
                bucket.count += (r.count || 0) * w;
                bucket.anglers += anglers * w;
                bucket.trips.push(tripInfo);
            });
        });

        return [...selected].sort().map(boat => ({
            label: boat,
            data: buckets.map(b => {
                let raw = 0, a = 0;
                b.dates.forEach(d => {
                    raw += (counts[d] && counts[d][boat]) || 0;
                    a += (anglerLimitDaySum[d] && anglerLimitDaySum[d][boat]) || 0;
                });
                if (_tr.metric === 'perAngler') {
                    return a > 0 ? raw / a : null;
                }
                return raw || null;
            })
        }));
    }

    function rollingAverage(arr, window) {
        if (!window || window < 2) return arr;
        const out = new Array(arr.length).fill(null);
        let sum = 0, cnt = 0;
        const buf = [];
        for (let i = 0; i < arr.length; i++) {
            const v = arr[i];
            buf.push(v);
            if (v != null) { sum += v; cnt++; }
            if (buf.length > window) {
                const dropped = buf.shift();
                if (dropped != null) { sum -= dropped; cnt--; }
            }
            out[i] = (cnt > 0 && buf.length >= window) ? sum / cnt : null;
        }
        return out;
    }

    // --- Chart setup -------------------------------------------------------

    function createChart() {
        const root = getComputedStyle(document.documentElement);
        const palette = [1, 2, 3, 4, 5, 6, 7, 8]
            .map(n => root.getPropertyValue(`--chart-${n}`).trim() || '#555');
        const moonNewColor  = root.getPropertyValue('--moon-new').trim()  || 'rgba(100,100,120,0.12)';
        const moonFullColor = root.getPropertyValue('--moon-full').trim() || 'rgba(230,200,110,0.18)';

        const moonBands = {
            id: 'moonBands',
            beforeDatasetsDraw(chart) {
                const { ctx, chartArea, scales } = chart;
                const xScale = scales.x;
                if (!xScale || !chart.data.labels) return;
                const labels = chart.data.labels;
                ctx.save();
                labels.forEach((label, i) => {
                    const info = typeof daysToNearestNewOrFull === 'function'
                        ? daysToNearestNewOrFull(label)
                        : null;
                    if (!info || info.days > 1) return;
                    const x = xScale.getPixelForValue(i);
                    // Stripe width: span to the next label (or +1 day at the edge)
                    const nextX = (i + 1 < labels.length)
                        ? xScale.getPixelForValue(i + 1)
                        : x + (x - xScale.getPixelForValue(Math.max(0, i - 1)));
                    const w = Math.max(2, nextX - x);
                    ctx.fillStyle = info.kind === 'new' ? moonNewColor : moonFullColor;
                    ctx.fillRect(x - w / 2, chartArea.top, w, chartArea.bottom - chartArea.top);
                });
                ctx.restore();
            }
        };

        const canvas = document.getElementById('trends-chart');
        const isBar = chartTypeIsBar();
        _tr.chart = new Chart(canvas.getContext('2d'), {
            type: isBar ? 'bar' : 'line',
            data: { labels: [], datasets: [] },
            options: {
                maintainAspectRatio: false,
                responsive: true,
                events: ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove'],
                interaction: isBar
                    ? { mode: 'index', axis: 'x', intersect: false }
                    : { mode: 'nearest', axis: 'x', intersect: false },
                onClick(evt, _els, chart) {
                    const points = chart.getElementsAtEventForMode(
                        evt, 'nearest', { intersect: false, axis: 'x' }, false);
                    if (!points.length) return;
                    // Line data can be {x, y} points (gap breaks), so read
                    // the point's own x rather than assuming index = label.
                    const pt = points[0];
                    const parsed = chart.getDatasetMeta(pt.datasetIndex).controller.getParsed(pt.index);
                    const date = chart.data.labels[parsed ? parsed.x : pt.index];
                    if (date && typeof window._rtJumpToDate === 'function') {
                        window._rtJumpToDate(date);
                    }
                },
                onHover(evt, _els, chart) {
                    const points = chart.getElementsAtEventForMode(
                        evt, 'nearest', { intersect: false, axis: 'x' }, false);
                    chart.canvas.style.cursor = points.length ? 'pointer' : 'default';
                },
                scales: {
                    x: {
                        ticks: {
                            autoSkip: true,
                            maxTicksLimit: 8,
                            maxRotation: 0,
                            // "Oct 6", not a rotated "2026-10-06".
                            callback(v) {
                                const d = this.getLabelForValue(v);
                                return d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
                                    { month: 'short', day: 'numeric', timeZone: 'UTC' }) : d;
                            },
                            color: root.getPropertyValue('--fg-muted').trim() || '#666',
                            font: { size: 11 }
                        },
                        grid: { display: false }
                    },
                    y: {
                        beginAtZero: true,
                        ticks: {
                            color: root.getPropertyValue('--fg-muted').trim() || '#666',
                            font: { size: 11 }
                        },
                        grid: { color: 'rgba(0,0,0,0.05)' }
                    }
                },
                plugins: {
                    legend: {
                        position: 'top',
                        align: 'end',
                        labels: { boxWidth: 10, boxHeight: 10, font: { size: 12 }, padding: 12 }
                    },
                    tooltip: {
                        callbacks: {
                            title(items) {
                                if (!items.length) return '';
                                const d = items[0].label;
                                const m = (typeof moonPhase === 'function') ? moonPhase(d) : null;
                                const range = _tr.bucketRanges[d];
                                let pretty;
                                if (range && range.start !== range.end) {
                                    const s = new Date(range.start + 'T12:00:00Z');
                                    const e = new Date(range.end + 'T12:00:00Z');
                                    const startStr = s.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                                    const endStr = e.toLocaleDateString('en-US',
                                        { month: 'short', day: 'numeric', year: 'numeric' });
                                    pretty = `Week of ${startStr} – ${endStr}`;
                                } else {
                                    pretty = new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
                                        { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
                                }
                                return m ? `${pretty}  ${m.emoji} ${m.name} (${m.illumination}%)` : pretty;
                            },
                            label(ctx) {
                                const v = ctx.parsed.y;
                                const __date = ctx.label;
                                if (_tr.metric === 'totalTrips') {
                                    const lines = [`Trips: ${v == null ? 0 : Math.round(v)}`];
                                    const trips = (_tr.breakdown[__date] || {}).__trips || [];
                                    trips.slice()
                                        .sort((a, b) => (a.boat || '').localeCompare(b.boat || ''))
                                        .slice(0, 8)
                                        .forEach(t => {
                                            const anglers = t.anglers ? ` (${t.anglers} anglers)` : '';
                                            lines.push(`  ${t.boat} — ${t.trip || '—'}${anglers}`);
                                        });
                                    if (trips.length > 8) {
                                        lines.push(`  + ${trips.length - 8} more`);
                                    }
                                    return lines;
                                }
                                const fmt = v == null ? '\u2014'
                                    : _tr.metric === 'perAngler'
                                        ? v.toFixed(2) + ' / angler/day'
                                        : Math.round(v).toLocaleString();
                                const lines = [`${ctx.dataset.label}: ${fmt}`];
                                const date = ctx.label;
                                // "(all)" family line: split by species first, then by boat.
                                const famSplit = _tr.speciesSplit[date] && _tr.speciesSplit[date][ctx.dataset.label];
                                if (famSplit) {
                                    const parts = Object.entries(famSplit)
                                        .sort((a, b) => b[1] - a[1])
                                        .map(([sp, c]) => `${sp} ${Math.round(c).toLocaleString()}`);
                                    lines.push(`  By species: ${parts.join(' · ')}`);
                                    lines.push('  By boat:');
                                }
                                const sub = _tr.breakdown[date] &&
                                            _tr.breakdown[date][ctx.dataset.label];
                                if (sub) {
                                    Object.entries(sub)
                                        .sort((a, b) => b[1].count - a[1].count)
                                        .slice(0, 8)
                                        .forEach(([name, info]) => {
                                            const suffix = tripSuffix(info.trips);
                                            let line = `  ${name}: ${Math.round(info.count).toLocaleString()}${suffix}`;
                                            if (_tr.metric === 'perAngler') {
                                                // In species mode, name = boat and every sub-line
                                                // shares the outer dataset's species; in boat mode,
                                                // name IS the species (the sub-key varies per line).
                                                const species = _tr.mode === 'species' ? ctx.dataset.label : name;
                                                const limitDays = entryLimitDays(info);
                                                if (info.anglers > 0) {
                                                    line += ` (${(info.count / (info.anglers * limitDays)).toFixed(2)}/angler/day)`;
                                                }
                                                if (hitBagLimit(species, info, limitDays)) line += ' \u{1F3C6}';
                                            }
                                            lines.push(line);
                                        });
                                }
                                return lines;
                            }
                        }
                    }
                }
            },
            plugins: [moonBands]
        });

        _tr.palette = palette;
    }

    // The All species view replaces the chart whenever nothing is picked in
    // By species. The metric controls are hidden there, so
    // "← All species" always lands back on it, whatever metric was last used.
    function isOverview() {
        return _tr.view === 'now';
    }

    // Show the overview or the chart, with the controls that belong to each.
    // Show the blocks that belong to the current view. `ov` = Now.
    function applyOverviewUI(ov) {
        const set = (id, hidden) => { const el = document.getElementById(id); if (el) el.hidden = hidden; };
        const season = _tr.view === 'season';
        const hist = !ov && !season;
        set('tr-overview', !ov);
        set('tr-season', !season);
        set('tr-family-split-wrap', !hist || _tr.mode !== 'species'
            || _tr.metric === 'totalTrips' || !_tr.speciesMS || !hasWholeFamily(_tr.speciesMS.getSelected()));
        ['tr-chart-panel', 'tr-attribution-row', 'tr-boat',
         'trends-chart-title', 'trends-chart-wrap', 'trends-legend-note'].forEach(id => set(id, !hist));
        set('tr-metric-hint-row', !hist || _tr.metric !== 'perAngler');
        const hint = document.getElementById('tr-view-hint');
        if (hint) hint.textContent = ov ? 'How fishing is going right now, against last year.'
            : season ? 'Planning ahead: what each month has looked like.'
            : 'Charts over time: pick species or boats below.';
    }

    // Overview card -> regular chart of those species.
    function drillInto(members) {
        if (!members.length) return;
        _tr.speciesMS.setSelected(members);
        setView('history');
        const top = document.getElementById('tr-chart-panel');
        if (top) top.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function redraw() {
        if (!_tr.chart) return;
        if (isOverview()) {
            applyOverviewUI(true);
            TrendsOverview.render(document.getElementById('tr-overview'), _tr.filtered, {
                boats: _tr.boatsMS.getSelected(),
                scopeLabel: filterScopeLabel(),
                typesLabel: TripDuration.TRIP_TYPES.filter(t => _tr.tripTypes.has(t)).join(' + '),
                onPickSpecies: sp => drillInto([sp]),
                onShowBoats: sp => window._rtShowSpecies && window._rtShowSpecies(sp)
            });
            return;
        }
        if (_tr.view === 'season') { applyOverviewUI(false); return; }
        const wasOverview = !document.getElementById('tr-overview').hidden;
        applyOverviewUI(false);
        if (wasOverview) _tr.chart.resize();
        _tr.breakdown = {};
        _tr.speciesSplit = {};
        _tr.autoLineCount = 0;
        const dates = visibleDates();
        const buckets = buildBuckets(dates, _tr.aggregation);

        _tr.bucketRanges = {};
        buckets.forEach(b => {
            _tr.bucketRanges[b.key] = { start: b.dates[0], end: b.dates[b.dates.length - 1] };
        });

        let raw;
        if (_tr.metric === 'totalTrips') {
            raw = seriesTotalTrips(buckets);
        } else {
            raw = _tr.mode === 'species' ? seriesBySpecies(buckets) : seriesByBoat(buckets);
        }

        const isBar = chartTypeIsBar();
        // Rolling-average smoothing only makes sense across daily points —
        // its control is hidden in weekly mode (applyMetricUI), but guard
        // here too in case a stale value from a prior daily session lingers
        // into a weekly redraw.
        const smoothingActive = _tr.smoothing && _tr.aggregation !== 'weekly';
        const boatView = isBoatView();
        const keys = buckets.map(b => b.key);
        const maxGapDays = _tr.aggregation === 'weekly' ? 7 : smoothingActive ? Infinity : 3;
        const gapTooLong = (i, j) => keys[i] && keys[j] &&
            (Date.parse(keys[j] + 'T12:00:00Z') - Date.parse(keys[i] + 'T12:00:00Z')) / 86400000 > maxGapDays;
        const datasets = raw.map((s, i) => {
            const color = _tr.palette[i % _tr.palette.length];
            if (isBar) {
                return {
                    label: s.label,
                    data: s.data,
                    backgroundColor: color,
                    borderColor: color,
                    borderWidth: 1,
                    borderRadius: 2,
                    barPercentage: 0.9,
                    categoryPercentage: 0.95
                };
            }
            let data = smoothingActive ? rollingAverage(s.data, _tr.smoothing) : s.data;
            // Only the drawn points, as {x, y}, with a null wherever two
            // neighbours are too far apart: the line joins points a few
            // days apart (or adjacent weeks), and days without a report
            // never read as a trend. (Chart.js's segment styling can't do
            // this reliably once spanGaps skips nulls.)
            if (!smoothingActive) {
                const pts = [];
                let prev = -1;
                data.forEach((v, i) => {
                    if (v == null) return;
                    if (prev >= 0 && gapTooLong(prev, i)) pts.push({ x: keys[prev + 1], y: null });
                    pts.push({ x: keys[i], y: v });
                    prev = i;
                });
                data = pts;
            }
            return {
                label: s.label,
                data,
                borderColor: color,
                backgroundColor: color,
                borderWidth: 1.6,
                pointRadius: smoothingActive ? 0 : boatView ? 3 : 2,
                pointHoverRadius: 5,
                tension: 0,
                spanGaps: false
            };
        });

        _tr.chart.data.labels = buckets.map(b => b.key);
        _tr.chart.data.datasets = datasets;
        const baseTitle = _tr.metric === 'totalTrips' ? 'Trips'
            : _tr.metric === 'perAngler' ? 'Fish per angler/day'
            : 'Fish count';
        // "(weekly total)" only makes sense for a literal sum (Total fish /
        // Total trips) — Per angler/day is a rate, so a weekly bucket
        // reports the same kind of number a daily one does, just averaged
        // over more trips.
        const weeklySuffix = _tr.aggregation === 'weekly' && _tr.metric !== 'perAngler' ? ' (weekly total)' : '';
        _tr.chart.options.scales.y.title = {
            display: true,
            text: `${baseTitle}${weeklySuffix}`,
            color: 'rgba(0,0,0,0.55)',
            font: { size: 11 }
        };
        _tr.chart.options.plugins.legend.display = _tr.metric !== 'totalTrips';
        _tr.chart.update('none');

        const titleEl = document.getElementById('trends-chart-title');
        if (titleEl) titleEl.textContent = buildChartTitle();
        renderBoatPanel();
        updateOptionsToggle();
    }

    // --- Boat view -----------------------------------------------------------
    //
    // One boat picked in By species: a header and the boat's recent trips,
    // newest first, above the chart. With a few trips a week the list is
    // the honest read; the chart is the shape over time.

    function isBoatView() {
        return _tr.mode === 'species' && _tr.metric !== 'totalTrips'
            && !!_tr.boatsMS && _tr.boatsMS.getSelected().size === 1;
    }

    function renderBoatPanel() {
        const el = document.getElementById('tr-boat');
        if (!el) return;
        if (isOverview() || !isBoatView()) { el.hidden = true; el.innerHTML = ''; return; }
        const boat = [..._tr.boatsMS.getSelected()][0];
        const inRange = new Set(visibleDates());
        const trips = new Map();
        _tr.filtered.forEach(r => {
            if (r.boat !== boat || !inRange.has(r.date)) return;
            const key = `${r.date}|${r.trip}`;
            let t = trips.get(key);
            if (!t) {
                t = { date: r.date, trip: r.trip || '', anglers: parseInt(r.anglers) || 0,
                      limitDays: Math.max(1, Math.ceil(TripDuration.parse(r.trip).tripDays || 1)),
                      fish: 0, sp: {} };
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
        const rl = rangeLabel();
        const range = /^\w{3} \d/.test(rl) ? `range ${rl}` : rl === 'all time' ? 'data' : rl;
        const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
        const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
            { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
        // Phones get 5 so the chart still starts within a scroll or two.
        const SHOW = window.matchMedia('(max-width: 640px)').matches ? 5 : 10;
        const shown = _tr.boatTripsAll ? list : list.slice(0, SHOW);
        el.hidden = false;
        el.innerHTML = `
            <div class="tr-boat-head">
                <div class="tr-boat-name">${esc(boat)}</div>
                <div class="tr-boat-sub">${[typeLabel, `${list.length} trip${list.length === 1 ? '' : 's'} in the ${range}`].filter(Boolean).map(esc).join(' · ')}</div>
            </div>
            ${list.length ? `
            <div class="tr-boat-label">Recent trips · tap one for its Daily Report</div>
            <div class="tr-boat-trips">
                ${shown.map(t => {
                    const top = Object.entries(t.sp).sort((a, b) => b[1] - a[1]).slice(0, 3);
                    const rate = t.anglers ? t.fish / (t.anglers * t.limitDays) : null;
                    return `
                    <button type="button" class="tr-boat-trip" data-date="${t.date}">
                        <span class="tr-boat-when"><b>${day(t.date)}</b>${types.length > 1 ? ` · ${esc(t.trip)}` : ''}</span>
                        <span class="tr-boat-stats">${t.anglers ? `${t.anglers} anglers` : 'anglers not reported'}${rate ? ` · <b>${rate.toFixed(1)}</b> fish/angler/day` : ''}</span>
                        <span class="tr-boat-catch">${top.length ? top.map(([sp, c]) => `${esc(sp)} <b>${c.toLocaleString()}</b>`).join(' · ') : 'No catch reported'}</span>
                    </button>`;
                }).join('')}
            </div>
            ${list.length > SHOW ? `<button type="button" class="btn tr-boat-more" data-boat-more>${_tr.boatTripsAll ? 'Show fewer' : `Show all ${list.length} trips`}</button>` : ''}`
            : '<div class="tr-boat-label">No trips in this range.</div>'}`;
    }

    // --- Phone: fold the chart options -------------------------------------
    //
    // Below 640px the Metric/Aggregation/Smoothing/Range rows, the hints and
    // Attribution fold behind one button (CSS: .trends-body.is-folded), so
    // the chart starts on the first screen. The button names the current
    // settings, so a folded panel never hides what the chart is showing.
    function updateOptionsToggle() {
        const body = document.getElementById('trends-body');
        const btn = document.getElementById('tr-options-toggle');
        if (!body || !btn) return;
        body.classList.toggle('is-folded', _tr.optionsFolded);
        btn.setAttribute('aria-expanded', String(!_tr.optionsFolded));
        const metric = { total: 'Total fish', perAngler: 'Per angler/day', totalTrips: 'Total trips' }[_tr.metric];
        const range = _tr.rangeDays === -1 ? 'Custom' : !_tr.rangeDays ? 'All' : _tr.rangeDays === 365 ? '1y' : `${_tr.rangeDays}d`;
        const parts = [metric, _tr.aggregation === 'weekly' ? 'Weekly' : 'Daily', range];
        if (_tr.smoothing && _tr.aggregation !== 'weekly') parts.push(`${_tr.smoothing}-day avg`);
        btn.textContent = `${_tr.optionsFolded ? '▸' : '▾'} Chart options · ${parts.join(' · ')}`;
    }

    // Toggle visibility / disabled-ness of controls that don't apply to the
    // Total Trips metric (mode, species, smoothing, attribution).
    function applyMetricUI() {
        const isTrips = _tr.metric === 'totalTrips';
        const modeEl       = document.getElementById('tr-mode');
        const speciesEl    = document.getElementById('tr-species-ms');
        const boatsEl      = document.getElementById('tr-boats-ms');
        const smoothingEl  = document.getElementById('tr-smoothing');
        const attrEl       = document.getElementById('tr-attribution');
        const attrHintEl   = document.getElementById('tr-attribution-hint');
        const metricHintRow = document.getElementById('tr-metric-hint-row');

        // Helper: hide/show a control along with its preceding <label>.
        function setHidden(el, hidden) {
            if (!el) return;
            el.hidden = hidden;
            const prev = el.previousElementSibling;
            if (prev && prev.tagName === 'LABEL') prev.hidden = hidden;
        }

        // Explains the angler-limit-days denominator — only relevant when
        // Per angler/day is actually the metric being plotted.
        if (metricHintRow) metricHintRow.hidden = _tr.metric !== 'perAngler';

        // Both pickers are always visible (FISH-004): in By species/By boat
        // one picks the lines and the other filters; in Total trips both
        // filter which trips are counted.
        setHidden(speciesEl, false);
        setHidden(boatsEl,   false);

        if (isTrips) {
            setHidden(modeEl,      true);
            setHidden(smoothingEl, true);
            setHidden(attrEl,      true);
            if (attrHintEl) attrHintEl.hidden = true;
            // NOTE: we don't mutate _tr.attribution here — seriesTotalTrips
            // ignores it anyway, and this preserves the user's choice when
            // they switch back to Total fish / Per angler.
        } else {
            setHidden(modeEl,      false);
            // Rolling-average smoothing doesn't mean anything on top of
            // already-weekly-bucketed points — hide it in that mode too.
            setHidden(smoothingEl, _tr.aggregation === 'weekly');
            setHidden(attrEl,      false);
            if (attrHintEl) attrHintEl.hidden = false;
        }
        updatePickerLabels();
    }

    // Selections are shared across views: pick Excel in By boat, switch to
    // By species, and you see Excel's species. Nothing is auto-filled here;
    // an empty line picker charts the top N instead (see topLines()).
    function onModeChange() {
        updatePickerLabels();
        redraw();
    }

})();
