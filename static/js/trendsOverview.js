// Trends "All species" view — what the Trends tab opens to when no species
// is picked. Answers "how is fishing overall?" in five blocks:
//
//   1. Headline tiles: last 7 days vs the same 7 days a year earlier.
//   1b. Bite board: what's biting this week, one card per species, ranked
//      by trips that caught it. Tap a card for its chart, or "Boats
//      catching it" for Daily Reports filtered to it.
//   2. Quality + activity: weekly fish per angler/day and trips per week,
//      last 52 weeks vs the 52 before. Two charts on one timeline, never
//      one chart with two y-axes.
//   3. What's showing up over time: % of trips catching each species
//      group and each species, by week (last 52) or month (all data).
//   4. Trip types: what each kind of trip produced in the last 30 days.
//
// A Trip types filter at the top (Half day, 3/4 day, ...) narrows every
// block to those trips, denominators included: "% of trips" means % of the
// picked types' trips.
//
// Everything is per TRIP (date + boat + trip string), as reported: a trip's
// catch lands on its return date, matching Daily Reports. Lobster trips are
// skipped, and lobster/crab never count as fish (speciesFamilies.js).
// Fish per angler/day uses angler-limit-days like the rest of Trends
// (anglers x trip length rounded up), so a 3-day trip isn't read as 3x the
// bag limit. Weeks are 7-day windows ending on the latest report date.
//
// Depends on: Chart.js, TripDuration (tripDuration.js), SpeciesFamilies.

(function (global) {

    const DAY = 86400000;
    let _charts = [];   // Chart.js instances to destroy on re-render
    // View state that outlives a re-render: the trip type filter, Week/Month
    // for the showing-up charts, and which lines those charts show.
    const _ui = { types: new Set(), per: 'week', famOn: null, spSel: null, spColor: {}, spMore: false };
    let _last = null;   // [el, reports, opts] of the last render, to re-render on a control change
    const PALETTE_N = 8;

    const esc = s => String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
    const isoMinus = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') - days * DAY).toISOString().slice(0, 10);
    const fmtDay = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
    const fmt1 = v => v == null ? '—' : v.toFixed(1);
    const fmt2 = v => v == null ? '—' : v.toFixed(2);
    const cssVar = (name, fallback) =>
        getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

    // reports -> one record per trip.
    function buildTrips(reports, boats) {
        const trips = new Map();
        reports.forEach(r => {
            if (!r.date || !r.boat) return;
            if (boats && boats.size && !boats.has(r.boat)) return;
            const type = TripDuration.tripType(r.trip);
            if (!type) return;
            const key = `${r.date}|${r.boat}|${r.trip}`;
            let t = trips.get(key);
            if (!t) {
                t = {
                    date: r.date, type,
                    anglers: parseInt(r.anglers) || 0,
                    limitDays: Math.max(1, Math.ceil(TripDuration.parse(r.trip).tripDays || 1)),
                    fish: 0, fams: new Set(), sp: new Map()
                };
                trips.set(key, t);
            }
            const c = r.count || 0;
            if (c > 0) {
                t.fams.add(SpeciesFamilies.familyOf(r.species));
                if (SpeciesFamilies.isFish(r.species)) {
                    t.fish += c;
                    t.sp.set(r.species, (t.sp.get(r.species) || 0) + c);
                }
            }
        });
        return [...trips.values()].filter(t => t.anglers > 0);
    }

    function stats(trips) {
        if (!trips || !trips.length) return null;
        let fish = 0, anglers = 0, angDays = 0;
        trips.forEach(t => { fish += t.fish; anglers += t.anglers; angDays += t.anglers * t.limitDays; });
        return { n: trips.length, fish, anglers, rate: angDays ? fish / angDays : null };
    }
    const famShare = (trips, fam) =>
        trips && trips.length ? trips.filter(t => t.fams.has(fam)).length / trips.length : null;

    // Week index 0 = the 7 days ending on `end`, 1 = the 7 before, ...
    function byWeek(trips, end, count) {
        const endTs = Date.parse(end + 'T12:00:00Z');
        const weeks = Array.from({ length: count }, () => []);
        trips.forEach(t => {
            const i = Math.floor((endTs - Date.parse(t.date + 'T12:00:00Z')) / DAY / 7);
            if (i >= 0 && i < count) weeks[i].push(t);
        });
        return weeks;
    }

    // One species over a set of trips. Fish per angler/day only counts the
    // trips that caught it, like the species chart.
    function spStats(trips, sp) {
        let n = 0, fish = 0, angDays = 0;
        trips.forEach(t => {
            const c = t.sp.get(sp);
            if (c) { n++; fish += c; angDays += t.anglers * t.limitDays; }
        });
        return { n, fish, pct: trips.length ? n / trips.length : null, rate: angDays ? fish / angDays : null };
    }

    // Bite board change vs the prior week, in points of "% of trips". Null
    // (shown as "—") when either week is too thin to compare: fewer than 5
    // trips in the week, or the species on fewer than 2 trips in both.
    const BITE_SWING = 8;   // points of change that count as heating up / cooling
    function biteChange(cur, prev, curN, prevN) {
        if (curN < 5 || prevN < 5 || (cur.n < 2 && prev.n < 2)) return null;
        return Math.round((cur.pct - prev.pct) * 100);
    }
    function biteStatus(d) {
        if (d == null) return '';
        if (d >= BITE_SWING) return '<span class="tro-chip is-up">▲ Heating up</span>';
        if (d <= -BITE_SWING) return '<span class="tro-chip is-down">▼ Cooling</span>';
        return '<span class="tro-chip">● Steady</span>';
    }
    const fmtPts = d => d == null ? '—' : d === 0 ? 'no change'
        : `<span class="${d > 0 ? 'tro-up' : 'tro-down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)} pt${Math.abs(d) === 1 ? '' : 's'}</span>`;
    const fmtRate = v => v == null ? '—' : v > 0 && v < 0.1 ? '&lt;0.1' : v.toFixed(1);

    // Rolling 7-day "% of trips that caught it", one point per day for the
    // `days` days ending `offset` days before the latest report. A window
    // with fewer than 5 trips is a gap, not a point: scrape gaps otherwise
    // leave a 1-trip window that reads as a 0% or 100% spike.
    function rollingShare(byDay, sp, offset, days) {
        const out = [];
        for (let k = days - 1; k >= 0; k--) {
            let n = 0, hit = 0;
            for (let d = offset + k; d < offset + k + 7; d++) {
                const ts = byDay[d];
                if (!ts) continue;
                n += ts.length;
                ts.forEach(t => { if (t.sp.has(sp)) hit++; });
            }
            out.push(n >= 5 ? hit / n : null);
        }
        return out;
    }

    // "+32% vs 41 same week last year" — always with an arrow and a word,
    // never color alone.
    function vsLastYear(now, ly, fmt) {
        if (now == null || ly == null || ly === 0) return '<span class="tro-muted">no data for the same week last year</span>';
        const d = (now - ly) / ly * 100;
        const cls = d >= 0 ? 'tro-up' : 'tro-down';
        return `<span class="${cls}">${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}%</span> vs ${fmt(ly)} same week last year`;
    }

    function sparkSvg(cur, ly, ymax) {
        const W = 300, H = 64, n = cur.length;
        const x = i => 2 + i / (n - 1) * (W - 4);
        const y = v => H - 3 - (v / ymax) * (H - 8);
        const path = a => a.map((v, i) => v == null ? ''
            : (i && a[i - 1] != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
            <line x1="0" x2="${W}" y1="${H - 3}" y2="${H - 3}" stroke="var(--border)" vector-effect="non-scaling-stroke"/>
            <path d="${path(ly)}" fill="none" stroke="var(--tro-ref)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
            <path d="${path(cur)}" fill="none" stroke="var(--tro-main)" stroke-width="2" vector-effect="non-scaling-stroke"/>
        </svg>`;
    }

    function render(el, reports, opts) {
        opts = opts || {};
        _last = [el, reports, opts];
        _charts.forEach(c => c.destroy());
        _charts = [];

        const end = reports.reduce((m, r) => (r.date && r.date > m ? r.date : m), '');
        if (!end) { el.innerHTML = '<div class="trends-empty">No report data.</div>'; return; }
        // Trip type filter: everything below, denominators included, only
        // sees trips of the picked types. Empty = all types.
        const allTrips = buildTrips(reports, opts.boats);
        const trips = _ui.types.size ? allTrips.filter(t => _ui.types.has(t.type)) : allTrips;
        const typeCounts30 = {};
        allTrips.forEach(t => { if (t.date >= isoMinus(end, 29)) typeCounts30[t.type] = (typeCounts30[t.type] || 0) + 1; });
        const weeks = byWeek(trips, end, 104);
        const W0 = stats(weeks[0]), LY0 = stats(weeks[52]);
        const hasLY = weeks.slice(52).some(w => w.length);

        // --- 1. tiles
        const fams = SpeciesFamilies.names.filter(f => f !== 'Lobster, crab & squid');
        const topFam = fams.map(f => [f, famShare(weeks[0], f)]).sort((a, b) => (b[1] || 0) - (a[1] || 0))[0];
        const tiles = [
            ['Trips reported', W0 ? W0.n : 0, vsLastYear(W0 && W0.n, LY0 && LY0.n, v => v)],
            ['Fish landed', W0 ? W0.fish.toLocaleString() : 0, vsLastYear(W0 && W0.fish, LY0 && LY0.fish, v => v.toLocaleString())],
            ['Anglers out', W0 ? W0.anglers.toLocaleString() : 0, vsLastYear(W0 && W0.anglers, LY0 && LY0.anglers, v => v.toLocaleString())],
            ['Fish per angler/day', fmt2(W0 && W0.rate), vsLastYear(W0 && W0.rate, LY0 && LY0.rate, fmt2)],
            ['Most common catch', topFam && topFam[1] ? topFam[0] : '—',
             topFam && topFam[1] ? `on ${pct(topFam[1])} of trips${hasLY ? ` · last year ${pct(famShare(weeks[52], topFam[0]))}` : ''}` : '']
        ];

        // --- 1b. bite board: species caught in the last 14 days
        const endTs = Date.parse(end + 'T12:00:00Z');
        const byDay = [];
        trips.forEach(t => {
            const d = Math.round((endTs - Date.parse(t.date + 'T12:00:00Z')) / DAY);
            (byDay[d] || (byDay[d] = [])).push(t);
        });
        const recentSp = new Set();
        weeks[0].concat(weeks[1]).forEach(t => t.sp.forEach((_, sp) => recentSp.add(sp)));
        const bite = [...recentSp].map(sp => {
            const cur = spStats(weeks[0], sp), prev = spStats(weeks[1], sp), ly = spStats(weeks[52], sp);
            return {
                sp, cur, prev,
                ly: weeks[52].length ? ly.pct : null,
                d: biteChange(cur, prev, weeks[0].length, weeks[1].length)
            };
        }).sort((a, b) => b.cur.n - a.cur.n || b.cur.fish - a.cur.fish || a.sp.localeCompare(b.sp));
        const BITE_CARDS = 8;
        const cards = bite.slice(0, BITE_CARDS).map(b => {
            const spark = rollingShare(byDay, b.sp, 0, 90);
            const sparkLY = hasLY ? rollingShare(byDay, b.sp, 364, 90) : [];
            const max = Math.max(0.1, ...spark.concat(sparkLY).filter(v => v != null));
            return { ...b, spark, sparkLY, max };
        });

        // --- 2. weekly series, oldest -> newest
        const idx = Array.from({ length: 52 }, (_, k) => 51 - k);
        const weekEnd = i => isoMinus(end, i * 7);
        const rate = idx.map(i => { const s = stats(weeks[i]); return s ? s.rate : null; });
        const rateLY = idx.map(i => { const s = stats(weeks[i + 52]); return s ? s.rate : null; });
        const tripsN = idx.map(i => weeks[i].length);
        const tripsLY = idx.map(i => weeks[i + 52].length);
        const sum = (a, k) => a.slice(-k).reduce((p, c) => p + (c || 0), 0);
        const last4 = stats([].concat(...weeks.slice(0, 4)));
        const last4LY = stats([].concat(...weeks.slice(52, 56)));
        const headline = last4
            ? `Over the last 4 weeks, boats averaged <b>${fmt1(last4.rate)} fish per angler/day</b>` +
              (last4LY ? `, compared with <b>${fmt1(last4LY.rate)}</b> in the same weeks a year earlier.` : '.') +
              ` The fleet ran <b>${sum(tripsN, 4)} trips</b>` + (last4LY ? ` (vs ${sum(tripsLY, 4)}).` : '.')
            : 'No trips in the last 4 weeks.';

        // --- 3. showing up over time: % of trips by family and by species,
        // per week (last 52) or per calendar month (all data).
        const periods = showingUpPeriods(trips, weeks, end);
        const lastFull = periods.filter(p => !p.partial && p.n).pop() || periods[periods.length - 1];
        const share = (p, kind, k) => p && p.n ? (p[kind][k] || 0) / p.n : null;
        const peak = (kind, k) => Math.max(0, ...periods.map(p => share(p, kind, k) || 0));
        const byLatest = kind => (a, b) => (share(lastFull, kind, b) || 0) - (share(lastFull, kind, a) || 0);
        // Families on at least 10% of trips in some period; color by registry order.
        const showFams = fams.filter(f => peak('fam', f) >= 0.1);
        const famColor = {};
        showFams.forEach((f, i) => { famColor[f] = palette(i); });
        if (!_ui.famOn) _ui.famOn = new Set(showFams.slice().sort(byLatest('fam')).slice(0, 5));
        const showSp = [...new Set(periods.flatMap(p => Object.keys(p.sp)))]
            .filter(sp => peak('sp', sp) >= 0.1).sort(byLatest('sp')).slice(0, 24);
        if (!_ui.spSel) { _ui.spSel = showSp.slice(0, 5); _ui.spColor = {}; }
        _ui.spSel = _ui.spSel.filter(sp => showSp.includes(sp));
        // A species keeps its color while it's picked; a new pick takes the
        // first free one, so adding or removing never repaints the others.
        _ui.spSel.forEach(sp => {
            if (_ui.spColor[sp]) return;
            const used = new Set(_ui.spSel.map(x => _ui.spColor[x]).filter(Boolean));
            _ui.spColor[sp] = Array.from({ length: PALETTE_N }, (_, i) => palette(i)).find(c => !used.has(c));
        });
        const spChips = _ui.spMore ? showSp : showSp.filter((sp, i) => i < 8 || _ui.spSel.includes(sp));
        const perWord = _ui.per === 'week' ? 'week' : 'month';
        const chip = (kind, k, on, color) => `<button type="button" class="tro-pill${on ? ' is-on' : ''}" data-${kind}="${esc(k)}" aria-pressed="${on}">
            <i style="${on ? `background:${color}` : ''}"></i>${esc(k)} <span>${pct(share(lastFull, kind === 'fam' ? 'fam' : 'sp', k))}</span></button>`;

        // --- 4. trip types, last 30 days
        const cutoff = isoMinus(end, 29);
        const recent = trips.filter(t => t.date >= cutoff);
        const typeRows = TripDuration.TRIP_TYPES.map(type => {
            const ts = recent.filter(t => t.type === type);
            const s = stats(ts);
            if (!s) return null;
            const top = fams.map(f => [f, famShare(ts, f)]).filter(x => x[1] > 0)
                .sort((a, b) => b[1] - a[1]).slice(0, 2);
            return { type, s, top };
        }).filter(Boolean);
        const typeMax = Math.max(0.01, ...typeRows.map(r => r.s.rate || 0));

        const scope = opts.boats && opts.boats.size
            ? `${opts.boats.size === 1 ? esc([...opts.boats][0]) : opts.boats.size + ' boats'}`
            : 'All boats';
        const typeScope = _ui.types.size
            ? TripDuration.TRIP_TYPES.filter(t => _ui.types.has(t)).join(' + ') + ' trips'
            : 'All trip types';
        const ofTrips = _ui.types.size ? `of ${typeScope.replace(/ trips$/, '')} trips` : 'of trips';

        el.innerHTML = `
            <div class="tro">
                <div class="tro-filter" role="group" aria-label="Trip types">
                    <span class="tro-filter-label">Trip types</span>
                    <button type="button" class="tro-tt${_ui.types.size ? '' : ' is-on'}" data-tt="" aria-pressed="${!_ui.types.size}">All</button>
                    ${TripDuration.TRIP_TYPES.filter(t => typeCounts30[t] || _ui.types.has(t)).map(t => `
                        <button type="button" class="tro-tt${_ui.types.has(t) ? ' is-on' : ''}" data-tt="${esc(t)}" aria-pressed="${_ui.types.has(t)}">${esc(t)} <span>${typeCounts30[t] || 0}</span></button>`).join('')}
                    <span class="tro-filter-hint">trips in the last 30 days · every number below counts only the picked types</span>
                </div>

                <div class="tro-intro">
                    <b>All species · ${scope} · ${esc(typeScope)}.</b>
                    Last 7 days (${fmtDay(isoMinus(end, 6))} – ${fmtDay(end)}) against the same week last year.
                    Pick species above, or tap any card below, to drill in.
                </div>

                <div class="tro-tiles">
                    ${tiles.map(([l, v, c]) => `
                        <div class="tro-tile">
                            <div class="tro-tile-label">${l}</div>
                            <div class="tro-tile-value${String(v).length > 8 ? ' is-long' : ''}">${esc(v)}</div>
                            <div class="tro-tile-cmp">${c}</div>
                        </div>`).join('')}
                </div>

                <div class="tro-card">
                    <div class="tro-card-title">What's biting</div>
                    <div class="tro-sub">Ranked by trips that caught it in the last 7 days. Change is against the week before. Lines show the last 90 days (7-day rolling % of trips${hasLY ? ', gray = a year earlier' : ''}), each on its own scale. <b>Tap a card for its chart.</b></div>
                    ${cards.length ? `<div class="tro-bites">
                        ${cards.map(b => `
                            <div class="tro-bite" role="button" tabindex="0" data-species="${esc(b.sp)}" aria-label="${esc(b.sp)}: open chart">
                                <div class="tro-bite-head"><span class="tro-bite-name">${esc(b.sp)}</span>${biteStatus(b.d)}</div>
                                <div class="tro-bite-big">${pct(b.cur.pct)}<span> of trips · ${b.cur.n} of ${weeks[0].length}</span></div>
                                <div class="tro-bite-line">${b.cur.fish.toLocaleString()} fish · ${fmtRate(b.cur.rate)} per angler/day</div>
                                <div class="tro-bite-line">${b.d == null ? '<span class="tro-muted">Too few trips to compare</span>' : fmtPts(b.d) + ' vs last week'}${b.ly != null ? ` · last year ${pct(b.ly)}` : ''}</div>
                                ${sparkSvg(b.spark, b.sparkLY, b.max)}
                                <a class="tro-bite-boats" href="#daily" data-species="${esc(b.sp)}">Boats catching it &rarr;</a>
                            </div>`).join('')}
                    </div>` : '<p class="tro-muted">No fish reported in the last 14 days.</p>'}
                    ${bite.length > cards.length ? `
                    <details class="tro-all">
                        <summary>Show all ${bite.length} species caught in the last 14 days</summary>
                        <div class="tro-all-wrap"><table class="tro-types tro-all-table">
                            <thead><tr>
                                <th data-k="sp">Species</th>
                                <th data-k="n" class="num">Trips</th>
                                <th data-k="pct" class="num">% of trips</th>
                                <th data-k="d" class="num">vs last week</th>
                                <th data-k="fish" class="num tro-hide-narrow">Fish</th>
                                <th data-k="rate" class="num tro-hide-narrow">Per angler/day</th>
                                <th></th>
                            </tr></thead>
                            <tbody></tbody>
                        </table></div>
                    </details>` : ''}
                </div>

                <div class="tro-card">
                    <div class="tro-card-title">How's fishing overall</div>
                    <p class="tro-headline">${headline}</p>
                    <div class="tro-legend">
                        <span><i style="background:var(--tro-main)"></i>Last 52 weeks</span>
                        ${hasLY ? '<span><i style="background:var(--tro-ref)"></i>Same weeks a year earlier</span>' : '<span class="tro-muted">No data from a year earlier yet</span>'}
                    </div>
                    <div class="tro-sub">Fish per angler/day · all species · weekly</div>
                    <div class="tro-chart" style="height:220px"><canvas id="tro-rate"></canvas></div>
                    <div class="tro-sub">Trips reported per week</div>
                    <div class="tro-chart" style="height:130px"><canvas id="tro-trips"></canvas></div>
                </div>

                <div class="tro-card">
                    <div class="tro-card-head">
                        <div class="tro-card-title">What's showing up over time</div>
                        <div class="tro-seg" role="group" aria-label="Period">
                            <button type="button" data-per="week" class="${_ui.per === 'week' ? 'is-on' : ''}">Week</button>
                            <button type="button" data-per="month" class="${_ui.per === 'month' ? 'is-on' : ''}">Month</button>
                        </div>
                    </div>
                    <div class="tro-sub">% ${ofTrips} that caught at least one, ${_ui.per === 'week' ? 'each week, last 52 weeks' : 'each month, all data'}. Chips show or hide lines; their number is the latest full ${perWord}.</div>
                    <p class="tro-headline">${moverText(periods, 'fam', showFams, share, perWord)}</p>
                    <div class="tro-sub"><b>By species group</b></div>
                    <div class="tro-pills" data-kind="fam">${showFams.map(f => chip('fam', f, _ui.famOn.has(f), famColor[f])).join('')}</div>
                    <div class="tro-chart" style="height:280px"><canvas id="tro-fam"></canvas></div>
                    <div class="tro-sub" style="margin-top:var(--space-4)"><b>By species</b> · up to 8 at a time</div>
                    <div class="tro-pills" data-kind="sp">${spChips.map(sp => chip('sp', sp, _ui.spSel.includes(sp), _ui.spColor[sp])).join('')}${showSp.length > 8 ? `<button type="button" class="tro-pill tro-pill-more" data-more="1">${_ui.spMore ? 'Fewer' : `+${showSp.length - spChips.length} more`}</button>` : ''}</div>
                    <div class="tro-chart" style="height:280px"><canvas id="tro-sp"></canvas></div>
                </div>

                <div class="tro-card">
                    <div class="tro-card-title">What each trip type is producing</div>
                    <div class="tro-sub">Last 30 days · fish per angler/day evens out trip length, but half days catch smaller fish, so the families matter too</div>
                    <table class="tro-types">
                        <thead><tr><th>Trip type</th><th>Trips</th><th>Fish per angler/day</th><th class="tro-hide-narrow">Mostly catching (% of trips)</th></tr></thead>
                        <tbody>
                        ${typeRows.map(r => `
                            <tr>
                                <td><b>${r.type}</b></td>
                                <td>${r.s.n}${r.s.n < 10 ? ' <span class="tro-muted">· small sample</span>' : ''}</td>
                                <td class="tro-barcell"><span class="tro-bar"><span class="tro-bar-fill" style="width:${((r.s.rate || 0) / typeMax * 70).toFixed(1)}%"></span><b>${fmt2(r.s.rate)}</b></span></td>
                                <td class="tro-hide-narrow">${r.top.map(([f, p]) => `<span class="tro-tag">${esc(f)} ${pct(p)}</span>`).join('')}</td>
                            </tr>`).join('') || '<tr><td colspan="4" class="tro-muted">No trips in the last 30 days.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>`;

        // Bite board: card / row -> chart, link -> Daily Reports.
        const pick = sp => opts.onPickSpecies && opts.onPickSpecies(sp);
        el.querySelectorAll('.tro-bite').forEach(card => {
            card.addEventListener('click', e => {
                const link = e.target.closest('.tro-bite-boats');
                e.preventDefault();
                if (link) { opts.onShowBoats && opts.onShowBoats(link.dataset.species); return; }
                pick(card.dataset.species);
            });
            card.addEventListener('keydown', e => {
                if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); pick(card.dataset.species); }
            });
        });
        const table = el.querySelector('.tro-all-table');
        if (table) {
            const rows = bite.map(b => ({ sp: b.sp, n: b.cur.n, pct: b.cur.pct, d: b.d, fish: b.cur.fish, rate: b.cur.rate }));
            let sortK = 'n', dir = -1;
            const draw = () => {
                rows.sort((a, b) => {
                    const x = a[sortK], y = b[sortK];
                    if (x == null && y == null) return 0;
                    if (x == null) return 1;          // blanks always last
                    if (y == null) return -1;
                    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
                });
                table.querySelectorAll('th[data-k]').forEach(th => {
                    th.classList.toggle('sort-asc', th.dataset.k === sortK && dir > 0);
                    th.classList.toggle('sort-desc', th.dataset.k === sortK && dir < 0);
                });
                table.tBodies[0].innerHTML = rows.map(r => `
                    <tr data-species="${esc(r.sp)}">
                        <td><b>${esc(r.sp)}</b></td>
                        <td class="num">${r.n}</td>
                        <td class="num">${pct(r.pct)}</td>
                        <td class="num">${fmtPts(r.d)}</td>
                        <td class="num tro-hide-narrow">${r.fish.toLocaleString()}</td>
                        <td class="num tro-hide-narrow">${fmtRate(r.rate)}</td>
                        <td class="num">${r.n ? `<a class="tro-bite-boats" href="#daily" data-species="${esc(r.sp)}">Boats &rarr;</a>` : ''}</td>
                    </tr>`).join('');
            };
            table.querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => {
                if (sortK === th.dataset.k) dir = -dir;
                else { sortK = th.dataset.k; dir = sortK === 'sp' ? 1 : -1; }
                draw();
            }));
            table.tBodies[0].addEventListener('click', e => {
                const tr = e.target.closest('tr[data-species]');
                if (!tr) return;
                e.preventDefault();
                const link = e.target.closest('.tro-bite-boats');
                if (link) opts.onShowBoats && opts.onShowBoats(link.dataset.species);
                else pick(tr.dataset.species);
            });
            draw();
        }

        const rerender = () => render(..._last);
        el.querySelector('.tro-filter').addEventListener('click', e => {
            const b = e.target.closest('[data-tt]');
            if (!b) return;
            const t = b.dataset.tt;
            if (!t) _ui.types.clear();
            else if (_ui.types.has(t)) _ui.types.delete(t);
            else _ui.types.add(t);
            rerender();
        });
        el.querySelectorAll('[data-per]').forEach(b => b.addEventListener('click', () => {
            if (_ui.per === b.dataset.per) return;
            _ui.per = b.dataset.per;
            rerender();
        }));
        el.querySelectorAll('.tro-pills').forEach(box => box.addEventListener('click', e => {
            if (e.target.closest('[data-more]')) { _ui.spMore = !_ui.spMore; rerender(); return; }
            const f = e.target.closest('[data-fam]');
            if (f) { const k = f.dataset.fam; _ui.famOn.has(k) ? _ui.famOn.delete(k) : _ui.famOn.add(k); rerender(); return; }
            const sp = e.target.closest('[data-sp]');
            if (sp) {
                const k = sp.dataset.sp;
                if (_ui.spSel.includes(k)) { _ui.spSel = _ui.spSel.filter(x => x !== k); delete _ui.spColor[k]; }
                else if (_ui.spSel.length < PALETTE_N) _ui.spSel.push(k);
                rerender();
            }
        }));

        // Charts (Chart.js), one shared timeline.
        if (typeof Chart === 'undefined') return;
        const main = cssVar('--chart-1', '#4c6e91');
        const ref = cssVar('--tro-ref', '#b5b5b5');
        const labels = idx.map(i => weekEnd(i));
        const weekLabel = iso => `${fmtDay(isoMinus(iso, 6))} – ${fmtDay(iso)}`;
        const common = {
            responsive: true, maintainAspectRatio: false, animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { title: items => weekLabel(labels[items[0].dataIndex]) } }
            },
            scales: {
                x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6, callback: (v, i) => fmtDay(labels[i]), color: '#888', font: { size: 11 } } },
                y: { beginAtZero: true, grid: { color: '#f0f0f0' }, ticks: { color: '#888', font: { size: 11 }, maxTicksLimit: 5 } }
            }
        };
        _charts.push(new Chart(document.getElementById('tro-rate'), {
            type: 'line',
            data: {
                labels,
                datasets: [
                    { label: 'This year', data: rate, borderColor: main, backgroundColor: main, borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 4, tension: 0, spanGaps: true },
                    ...(hasLY ? [{ label: 'Year before', data: rateLY, borderColor: ref, backgroundColor: ref, borderWidth: 2, pointRadius: 0, pointHoverRadius: 3, tension: 0, spanGaps: true }] : [])
                ]
            },
            options: { ...common, plugins: { ...common.plugins, tooltip: { callbacks: {
                title: common.plugins.tooltip.callbacks.title,
                label: c => ` ${c.dataset.label}: ${fmt2(c.parsed.y)} fish per angler/day`
            } } } }
        }));
        _charts.push(new Chart(document.getElementById('tro-trips'), {
            data: {
                labels,
                datasets: [
                    { type: 'bar', label: 'Trips', data: tripsN, backgroundColor: main + '73', borderRadius: 3, barPercentage: 0.85, categoryPercentage: 1 },
                    ...(hasLY ? [{ type: 'line', label: 'Year before', data: tripsLY, borderColor: ref, borderWidth: 2, pointRadius: 0, tension: 0 }] : [])
                ]
            },
            options: common
        }));

        const showingUp = (id, kind, keys, colorOf) => {
            const plabels = periods.map(p => p.k);
            _charts.push(new Chart(document.getElementById(id), {
                type: 'line',
                data: {
                    labels: plabels,
                    datasets: keys.map(k => ({
                        label: k, borderColor: colorOf(k), backgroundColor: colorOf(k),
                        data: periods.map(p => { const v = share(p, kind, k); return v == null ? null : Math.round(v * 1000) / 10; }),
                        borderWidth: 2, pointRadius: _ui.per === 'month' ? 3 : 0, pointHoverRadius: 4, tension: 0, spanGaps: false
                    }))
                },
                options: {
                    responsive: true, maintainAspectRatio: false, animation: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            itemSort: (a, b) => b.parsed.y - a.parsed.y,
                            callbacks: {
                                title: it => { const p = periods[it[0].dataIndex]; return `${periodTitle(p)} · ${p.n} trip${p.n === 1 ? '' : 's'}`; },
                                label: c => { const p = periods[c.dataIndex]; return ` ${c.dataset.label}: ${Math.round(c.parsed.y)}% (${p[kind][c.dataset.label] || 0} of ${p.n} trips)`; }
                            }
                        }
                    },
                    scales: {
                        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8, color: '#888', font: { size: 11 },
                             callback: (v, i) => periodTick(periods[i]) } },
                        y: { min: 0, max: 100, grid: { color: '#f0f0f0' }, ticks: { stepSize: 25, callback: v => v + '%', color: '#888', font: { size: 11 } } }
                    }
                }
            }));
        };
        showingUp('tro-fam', 'fam', showFams.filter(f => _ui.famOn.has(f)), f => famColor[f]);
        showingUp('tro-sp', 'sp', _ui.spSel, sp => _ui.spColor[sp]);
    }

    function palette(i) { return cssVar(`--chart-${(i % PALETTE_N) + 1}`, '#555'); }

    // Week (last 52, 7-day windows ending on the latest report) or calendar
    // month (all data; the current month is flagged partial). Per period:
    // trips, and trips that caught each family / species.
    function showingUpPeriods(trips, weeks, end) {
        const tally = (k, ts, extra) => {
            const p = { k, n: ts.length, fam: {}, sp: {}, ...extra };
            ts.forEach(t => {
                t.fams.forEach(f => { p.fam[f] = (p.fam[f] || 0) + 1; });
                t.sp.forEach((_, sp) => { p.sp[sp] = (p.sp[sp] || 0) + 1; });
            });
            return p;
        };
        if (_ui.per === 'week') {
            return Array.from({ length: 52 }, (_, k) => 51 - k)
                .map(i => tally(isoMinus(end, i * 7), weeks[i], { start: isoMinus(end, i * 7 + 6) }));
        }
        const byMonth = {};
        trips.forEach(t => { (byMonth[t.date.slice(0, 7)] = byMonth[t.date.slice(0, 7)] || []).push(t); });
        const keys = Object.keys(byMonth).sort();
        if (!keys.length) return [];
        // Every month from first to last, so a month with no trips is a gap.
        const out = [];
        for (let [y, m] = keys[0].split('-').map(Number); ; ) {
            const k = `${y}-${String(m).padStart(2, '0')}`;
            out.push(tally(k, byMonth[k] || [], { partial: k === end.slice(0, 7) }));
            if (k === keys[keys.length - 1]) break;
            if (++m > 12) { m = 1; y++; }
        }
        return out;
    }
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    function periodTitle(p) {
        if (!p) return '';
        if (p.start) return `Week of ${fmtDay(p.start)} – ${fmtDay(p.k)}`;
        return `${MONTHS[+p.k.slice(5) - 1]} ${p.k.slice(0, 4)}${p.partial ? ' (so far)' : ''}`;
    }
    function periodTick(p) {
        if (!p) return '';
        return p.start ? fmtDay(p.k) : `${MONTHS[+p.k.slice(5) - 1]} ${p.k.slice(2, 4)}`;
    }

    // "In Nov 2026, Rockfish & bottom was caught on 81% of the 338 trips.
    // Biggest change from the month before: ..." Latest two full periods.
    function moverText(periods, kind, keys, share, perWord) {
        const full = periods.filter(p => !p.partial && p.n);
        if (!full.length || !keys.length) return 'No trips in this range.';
        const b = full[full.length - 1], a = full.length > 1 ? full[full.length - 2] : null;
        const top = keys.map(k => ({ k, v: share(b, kind, k) || 0 })).sort((x, y) => y.v - x.v)[0];
        const when = b.start ? 'the latest week' : periodTitle(b);
        let s = `In ${when}, <b>${esc(top.k)}</b> was caught on <b>${pct(top.v)}</b> of the ${b.n} trips.`;
        if (a && a.n >= 5 && b.n >= 5) {
            const mv = keys.map(k => ({ k, d: (share(b, kind, k) || 0) - (share(a, kind, k) || 0) }))
                .filter(x => Math.abs(x.d) >= 0.1).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 2);
            s += mv.length ? ` Biggest change from the ${perWord} before: ` + mv.map(x =>
                `${esc(x.k)} <span class="${x.d > 0 ? 'tro-up' : 'tro-down'}">${x.d > 0 ? '▲' : '▼'} ${Math.round(Math.abs(x.d) * 100)} pts</span>`).join(', ') + '.'
                : ` No group moved 10 points from the ${perWord} before.`;
        }
        return s;
    }

    global.TrendsOverview = { render };
})(window);
