// Trends "All species" view — what the Trends tab opens to when no species
// is picked. Answers "how is fishing overall?" in four blocks:
//
//   1. Headline tiles: last 7 days vs the same 7 days a year earlier.
//   2. Quality + activity: weekly fish per angler/day and trips per week,
//      last 52 weeks vs the 52 before. Two charts on one timeline, never
//      one chart with two y-axes.
//   3. Family panels: % of trips catching each species family, weekly.
//      Tapping one drills into that family in the regular chart.
//   4. Trip types: what each kind of trip produced in the last 30 days.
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
                    fish: 0, fams: new Set()
                };
                trips.set(key, t);
            }
            const c = r.count || 0;
            if (c > 0) {
                t.fams.add(SpeciesFamilies.familyOf(r.species));
                if (SpeciesFamilies.isFish(r.species)) t.fish += c;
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
        _charts.forEach(c => c.destroy());
        _charts = [];

        const end = reports.reduce((m, r) => (r.date && r.date > m ? r.date : m), '');
        if (!end) { el.innerHTML = '<div class="trends-empty">No report data.</div>'; return; }
        const trips = buildTrips(reports, opts.boats);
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

        // --- 3. families
        const famRows = fams.map(f => ({
            f,
            cur: idx.map(i => famShare(weeks[i], f)),
            ly: idx.map(i => famShare(weeks[i + 52], f))
        // Only families that matter here: caught on at least 8% of trips in
        // some week of either year.
        })).filter(r => Math.max(0, ...r.cur.filter(v => v != null), ...r.ly.filter(v => v != null)) >= 0.08);
        famRows.sort((a, b) => (b.cur[51] || 0) - (a.cur[51] || 0));
        const famMax = Math.max(0.05, ...famRows.flatMap(r => [...r.cur, ...r.ly].filter(v => v != null)));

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

        el.innerHTML = `
            <div class="tro">
                <div class="tro-intro">
                    <b>All species · ${scope}.</b>
                    Last 7 days (${fmtDay(isoMinus(end, 6))} – ${fmtDay(end)}) against the same week last year.
                    Pick species above, or tap a family below, to drill in.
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
                    <div class="tro-card-title">Which families are showing up</div>
                    <div class="tro-sub">% of trips that caught at least one · weekly · last 52 weeks${hasLY ? ' · gray = a year earlier' : ''} · <b>tap a family to drill in</b></div>
                    <div class="tro-mults">
                        ${famRows.map(r => {
                            const now = r.cur[51], ly = r.ly[51];
                            const d = now != null && ly != null ? Math.round((now - ly) * 100) : null;
                            const cmp = d == null ? (hasLY ? 'no trips the same week last year' : '')
                                : d === 0 ? 'same as last year'
                                : `<span class="${d > 0 ? 'tro-up' : 'tro-down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)} pts</span> vs same week last year`;
                            return `
                                <button class="tro-mult" data-family="${esc(r.f)}" type="button">
                                    <span class="tro-mult-head"><span class="tro-mult-name">${esc(r.f)}</span><span class="tro-mult-val">${pct(now)}</span></span>
                                    <span class="tro-mult-cmp">${cmp}</span>
                                    ${sparkSvg(r.cur, r.ly, famMax)}
                                </button>`;
                        }).join('')}
                    </div>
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

        el.querySelectorAll('.tro-mult').forEach(btn => {
            btn.addEventListener('click', () => opts.onPickFamily && opts.onPickFamily(btn.dataset.family));
        });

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
                    { label: 'This year', data: rate, borderColor: main, backgroundColor: main, borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 4, tension: 0.25, spanGaps: true },
                    ...(hasLY ? [{ label: 'Year before', data: rateLY, borderColor: ref, backgroundColor: ref, borderWidth: 2, pointRadius: 0, pointHoverRadius: 3, tension: 0.25, spanGaps: true }] : [])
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
                    ...(hasLY ? [{ type: 'line', label: 'Year before', data: tripsLY, borderColor: ref, borderWidth: 2, pointRadius: 0, tension: 0.25 }] : [])
                ]
            },
            options: common
        }));
    }

    global.TrendsOverview = { render };
})(window);
