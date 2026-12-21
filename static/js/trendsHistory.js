// Trends "History" chart, and the chart on a boat's page.
//
// Three stacked charts, one per measure (% of trips, Per angler/day, Total
// fish), sharing three plain choices:
//   Lines    Species | Groups | All fish | Boats   what each line is
//   Period   Week | Month | Day         one point per period
//   Range    90d | 1y | All | Custom
// The % of trips chart has faint gray bars behind its lines: the number of
// trips in each period (the denominator), on its own right-hand axis.
// plus the line picker for the current Lines, and, for Boats, "Counting":
// which species a boat's catch is counted over (empty = all fish).
//
// Everything is per TRIP (date + boat + trip string) as reported: a trip's
// catch lands on its return date, matching Daily Reports. Lobster trips are
// skipped (TripDuration.tripType() is null for them).
//
// Measures:
//   % of trips      Species/Groups: trips that caught it / trips in the period.
//                   Boats: the boat's trips that caught the counted species /
//                   the boat's trips.
//   Per angler/day  catch / (anglers x trip length in legal-limit days).
//                   Species/Groups: over the trips that caught it (the
//                   dashboard's long-standing convention). Boats: over ALL the
//                   boat's trips, so a boat that rarely catches the species
//                   isn't flattered by its one good day.
//   Total fish      the reported count.
//
// An empty line picker charts the top 5 (by trips that caught it, or by
// trips run for boats) within the filters and range. At most 8 lines; colors
// stay with a line while it's picked. Lines only join points close in time
// (3 days for Day, adjacent periods for Week/Month): gaps stay gaps.
//
// TrendsHistory.create(el, ctx) -> instance
//   ctx.getReports()  reports to chart (already filtered by the caller)
//   ctx.end           latest report date in the region (ranges end here)
//   ctx.boat          set for a boat's page: Boats lines are hidden and the
//                     defaults suit one boat (Groups, Per angler/day, Day, 90d)
//   ctx.onJumpDate(d) a Day/Week point was clicked
//   ctx.onOpenBoat(b) a "boat page" link under a Boats chart was clicked
// instance: update() after the reports change, show({ lines, picks, period, range }),
//           resize(), destroy()
//
// Depends on: Chart.js, UI (ui.js), TripDuration, SpeciesFamilies, moon.js.

(function (global) {

    const DAY = 86400000;
    const MAX_LINES = 8;
    const TOP_N = 5;
    // Lines = All fish: one line, no breakdown: every fish on every trip
    // (crab, lobster and squid aren't fish). Per angler/day is over ALL
    // trips, so it is the plain average catch per angler per day.
    const ALL_FISH = 'All fish';
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const ts = iso => Date.parse(iso + 'T12:00:00Z');
    const isoMinus = (iso, days) => new Date(ts(iso) - days * DAY).toISOString().slice(0, 10);
    const fmtDay = (iso, year) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US',
        { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
    const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    const palette = () => Array.from({ length: MAX_LINES }, (_, i) => cssVar(`--chart-${i + 1}`, '#555'));
    const famOf = sp => SpeciesFamilies.familyOf(sp);

    // reports -> one record per trip, with catch by species and by group.
    function buildTrips(reports) {
        const trips = new Map();
        reports.forEach(r => {
            if (!r.date || !r.boat) return;
            const type = TripDuration.tripType(r.trip);
            if (!type) return;
            const key = `${r.date}|${r.boat}|${r.trip}`;
            let t = trips.get(key);
            if (!t) {
                t = {
                    date: r.date, boat: r.boat, type,
                    anglers: parseInt(r.anglers) || 0,
                    limitDays: Math.max(1, Math.ceil(TripDuration.parse(r.trip).tripDays || 1)),
                    sp: new Map(), fams: new Map(), fish: 0
                };
                trips.set(key, t);
            }
            const c = r.count || 0;
            if (c > 0 && r.species) {
                t.sp.set(r.species, (t.sp.get(r.species) || 0) + c);
                const f = famOf(r.species);
                t.fams.set(f, (t.fams.get(f) || 0) + c);
                if (SpeciesFamilies.isFish(r.species)) t.fish += c;
            }
        });
        return [...trips.values()].filter(t => t.anglers > 0);
    }

    function create(el, ctx) {
        const isBoatPage = !!ctx.boat;
        const st = {
            lines: isBoatPage ? 'groups' : 'species',
            period: isBoatPage ? 'day' : 'week',
            range: isBoatPage ? 90 : 365,          // days; 0 = all; -1 = custom
            from: '', to: '',
            picks: { species: [], groups: [], all: [ALL_FISH], boats: [] },
            colors: { species: {}, groups: {}, all: {}, boats: {} },
            counting: new Set()
        };
        const MEASURES = ['pct', 'rate', 'fish'];
        const charts = {};
        let trips = [], buckets = [], series = [];

        el.innerHTML = `
            <div class="th">
                <div class="th-row">
                    <span class="th-label">Lines</span>
                    <div class="th-lines"></div>
                    <div class="th-picker th-picker-species"></div>
                    <div class="th-picker th-picker-boats"></div>
                    <span class="th-label th-counting-label">Counting</span>
                    <div class="th-picker th-picker-counting"></div>
                </div>
                <div class="th-chips" hidden></div>
                <div class="th-row">
                    <span class="th-label">Period</span>
                    <div class="th-period"></div>
                    <span class="th-label">Range</span>
                    <div class="th-range"></div>
                    <span class="th-custom" hidden>
                        <input type="date" class="th-from" aria-label="From date">
                        <span>to</span>
                        <input type="date" class="th-to" aria-label="To date">
                    </span>
                </div>
                <div class="th-title"></div>
                <div class="th-avg" hidden></div>
                ${[['pct', '% of trips'], ['rate', 'Per angler/day'], ['fish', 'Total fish']].map(([m, t]) => `
                <div class="th-panel" data-m="${m}">
                    <div class="th-panel-head"><span class="th-panel-title">${t}</span> <span class="th-panel-note"></span></div>
                    <div class="th-chart"><canvas></canvas></div>
                </div>`).join('')}
                <div class="th-foot">
                    <span class="th-moon"><span class="th-sw new"></span>new moon (±1 day) <span class="th-sw full"></span>full moon (±1 day)</span>
                    <span class="th-boatlinks"></span>
                    <span class="th-tip"></span>
                </div>
            </div>`;
        const $ = sel => el.querySelector(sel);

        // --- controls
        const seg = (sel, options, value, onChange) => UI.makeSegmented({ container: $(sel), options, selected: value, onChange });
        const linesSeg = seg('.th-lines', [
            { value: 'species', label: 'Species' },
            { value: 'groups', label: 'Groups' },
            { value: 'all', label: 'All fish' },
            ...(isBoatPage ? [] : [{ value: 'boats', label: 'Boats' }])
        ], st.lines, v => { st.lines = v; syncControls(); draw(); });
        const periodSeg = seg('.th-period', [
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
            { value: 'day', label: 'Day' }
        ], st.period, v => {
            st.period = v;
            // A month view over 90 days is three points: widen it.
            if (v === 'month' && st.range > 0 && st.range < 365) { st.range = 0; rangeSeg.set('0'); }
            syncControls(); draw();
        });
        const rangeSeg = seg('.th-range', [
            { value: '90', label: '90d' },
            { value: '365', label: '1y' },
            { value: '0', label: 'All' },
            { value: '-1', label: 'Custom' }
        ], String(st.range), v => {
            st.range = parseInt(v, 10);
            if (st.range === -1 && !st.from) { st.to = ctx.end; st.from = isoMinus(ctx.end, 89); }
            syncControls(); draw();
        });
        $('.th-from').addEventListener('change', e => { st.from = e.target.value; draw(); });
        $('.th-to').addEventListener('change', e => { st.to = e.target.value; draw(); });

        const speciesMS = UI.makeMultiSelect({
            container: $('.th-picker-species'), label: 'Species', items: [],
            groups: SpeciesFamilies.names, selected: new Set(),
            onChange: sel => { st.picks.species = keepOrder(st.picks.species, sel); draw(); }
        });
        const boatsMS = UI.makeMultiSelect({
            container: $('.th-picker-boats'), label: 'Boats', items: [], selected: new Set(),
            onChange: sel => { st.picks.boats = keepOrder(st.picks.boats, sel); draw(); }
        });
        const countingMS = UI.makeMultiSelect({
            container: $('.th-picker-counting'), label: 'Counting', items: [],
            groups: SpeciesFamilies.names, selected: new Set(),
            onChange: sel => { st.counting = sel; syncControls(); draw(); }
        });
        // Picks keep the order they were made in (it decides colors and the
        // 8-line cut): survivors stay put, new picks go on the end.
        const keepOrder = (prev, sel) => prev.filter(v => sel.has(v)).concat([...sel].filter(v => !prev.includes(v)));

        $('.th-chips').addEventListener('click', e => {
            const b = e.target.closest('[data-g]');
            if (!b) return;
            const g = b.dataset.g;
            // Starting from the auto top 5, a tap edits that set.
            const cur = st.picks.groups.length ? st.picks.groups : autoPicks('groups');
            st.picks.groups = cur.includes(g) ? cur.filter(x => x !== g) : cur.concat(g);
            if (!st.picks.groups.length) st.picks.groups = [];
            draw();
        });
        $('.th-boatlinks').addEventListener('click', e => {
            const a = e.target.closest('[data-boat]');
            if (!a) return;
            e.preventDefault();
            ctx.onOpenBoat && ctx.onOpenBoat(a.dataset.boat);
        });

        function syncControls() {
            const boats = st.lines === 'boats';
            $('.th-picker-species').hidden = st.lines !== 'species';
            $('.th-picker-boats').hidden = !boats;
            $('.th-picker-counting').hidden = !boats;
            $('.th-counting-label').hidden = !boats;
            $('.th-chips').hidden = st.lines !== 'groups';
            $('.th-custom').hidden = st.range !== -1;
            $('.th-from').value = st.from; $('.th-to').value = st.to;
            countingMS.setLabel(st.counting.size ? 'Counting' : 'Counting: all fish');
            $('.th-moon').hidden = st.period !== 'day';
            $('.th-tip').textContent = st.period === 'month' ? '' : 'Tip: tap a point to open that day in Daily Reports.';
            MEASURES.forEach(m => { el.querySelector(`.th-panel[data-m="${m}"] .th-panel-note`).innerHTML = noteFor(m); });
        }

        // One-line explanation under each chart's name.
        function noteFor(m) {
            const boats = st.lines === 'boats';
            const what = boats ? (st.counting.size ? [...st.counting].join(', ') : 'any fish') : null;
            if (m === 'pct') {
                if (boats) return `of each boat's trips that caught ${esc(what)}${st.counting.size ? '' : ' (nearly always 100%: pick a species under Counting)'} · gray bars = the shown boats' trips`;
                return `that caught ${st.lines === 'all' ? 'any fish' : 'at least one'} · gray bars = trips that period (the denominator)`;
            }
            if (m === 'rate') {
                if (boats) return `${esc(what === 'any fish' ? 'fish' : what)} per angler per legal-limit day, over all of the boat's trips`;
                if (st.lines === 'all') return 'every fish, every trip: the plain average (a 3-day trip counts its anglers 3 times)';
                return 'on the trips that caught it (a 3-day trip counts its anglers 3 times)';
            }
            return 'reported count; rises and falls with how many boats ran';
        }

        // --- data
        function rangeBounds() {
            if (st.range === -1) return [st.from || '0000', st.to || ctx.end];
            if (!st.range) return ['0000', ctx.end];
            return [isoMinus(ctx.end, st.range - 1), ctx.end];
        }

        function makeBuckets(inRange, lo) {
            if (st.period === 'day') {
                const byDate = {};
                inRange.forEach(t => { (byDate[t.date] = byDate[t.date] || []).push(t); });
                return Object.keys(byDate).sort().map(d => ({ key: d, start: d, end: d, trips: byDate[d] }));
            }
            if (st.period === 'week') {
                const hi = inRange.reduce((m, t) => t.date > m ? t.date : m, '') || ctx.end;
                const endTs = ts(st.range === -1 ? (st.to || ctx.end) : ctx.end);
                const first = inRange.reduce((m, t) => t.date < m ? t.date : m, hi);
                const n = Math.floor((endTs - ts(first)) / DAY / 7) + 1;
                const out = Array.from({ length: n }, (_, k) => {
                    const end = isoMinus(st.range === -1 ? (st.to || ctx.end) : ctx.end, (n - 1 - k) * 7);
                    return { key: end, start: isoMinus(end, 6), end, trips: [] };
                });
                inRange.forEach(t => {
                    const i = n - 1 - Math.floor((endTs - ts(t.date)) / DAY / 7);
                    if (out[i]) out[i].trips.push(t);
                });
                return out;
            }
            const byMonth = {};
            inRange.forEach(t => { (byMonth[t.date.slice(0, 7)] = byMonth[t.date.slice(0, 7)] || []).push(t); });
            const keys = Object.keys(byMonth).sort();
            if (!keys.length) return [];
            const out = [];
            for (let [y, m] = keys[0].split('-').map(Number); ;) {
                const k = `${y}-${String(m).padStart(2, '0')}`;
                out.push({ key: k, start: k + '-01', end: k + '-31', trips: byMonth[k] || [], partial: k === ctx.end.slice(0, 7) });
                if (k === keys[keys.length - 1]) break;
                if (++m > 12) { m = 1; y++; }
            }
            return out;
        }

        // Top 5 for an empty picker, within filters and range.
        function autoPicks(kind, inRange) {
            inRange = inRange || inRangeTrips();
            const n = {};
            inRange.forEach(t => {
                if (kind === 'boats') { n[t.boat] = (n[t.boat] || 0) + 1; return; }
                (kind === 'species' ? t.sp : t.fams).forEach((c, k) => { n[k] = (n[k] || 0) + 1; });
            });
            return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b)).slice(0, TOP_N);
        }
        function inRangeTrips() {
            const [lo, hi] = rangeBounds();
            return trips.filter(t => t.date >= lo && t.date <= hi);
        }

        // One line's value in one bucket, plus what the tooltip needs.
        function valueOf(kind, k, b) {
            if (kind === 'boats') {
                const tb = b.trips.filter(t => t.boat === k);
                if (!tb.length) return null;
                let hit = 0, catchN = 0, ad = 0;
                tb.forEach(t => {
                    const c = st.counting.size ? [...st.counting].reduce((s, sp) => s + (t.sp.get(sp) || 0), 0) : t.fish;
                    if (c > 0) hit++;
                    catchN += c; ad += t.anglers * t.limitDays;
                });
                return { pct: hit / tb.length * 100, rate: ad ? catchN / ad : null, fish: catchN, n: tb.length, hit, catchN };
            }
            if (!b.trips.length) return null;
            let hit = 0, catchN = 0, ad = 0;
            const byBoat = {};
            if (kind === 'all') {
                b.trips.forEach(t => {
                    if (t.fish > 0) hit++;
                    catchN += t.fish; ad += t.anglers * t.limitDays;
                    byBoat[t.boat] = (byBoat[t.boat] || 0) + t.fish;
                });
                return { pct: hit / b.trips.length * 100, rate: ad ? catchN / ad : null, fish: catchN, n: b.trips.length, hit, catchN, byBoat, all: true };
            }
            b.trips.forEach(t => {
                const c = (kind === 'species' ? t.sp : t.fams).get(k) || 0;
                if (!c) return;
                hit++; catchN += c; ad += t.anglers * t.limitDays;
                byBoat[t.boat] = (byBoat[t.boat] || 0) + c;
            });
            return { pct: hit / b.trips.length * 100, rate: ad ? catchN / ad : null, fish: catchN, n: b.trips.length, hit, catchN, byBoat };
        }

        function colorFor(kind, k, picked) {
            const map = st.colors[kind];
            Object.keys(map).forEach(x => { if (!picked.includes(x)) delete map[x]; });
            if (!map[k]) {
                const used = new Set(Object.values(map));
                map[k] = palette().find(c => !used.has(c)) || '#999';
            }
            return map[k];
        }

        // --- draw
        function draw() {
            const inRange = inRangeTrips();
            const kind = st.lines;
            const explicit = st.picks[kind].length > 0;
            const picked = (explicit ? st.picks[kind] : autoPicks(kind, inRange)).slice(0, MAX_LINES);
            const overflow = explicit && st.picks[kind].length > MAX_LINES ? st.picks[kind].length - MAX_LINES : 0;
            buckets = makeBuckets(inRange);
            series = picked.map(k => ({ k, color: colorFor(kind, k, picked), vals: buckets.map(b => valueOf(kind, k, b)) }));

            // picker labels / group chips
            speciesMS.setLabel(st.picks.species.length ? 'Species' : `Species: top ${TOP_N}`);
            boatsMS.setLabel(st.picks.boats.length ? 'Boats' : `Boats: top ${TOP_N}`);
            if (kind === 'groups') {
                const present = new Set();
                inRange.forEach(t => t.fams.forEach((_, f) => present.add(f)));
                $('.th-chips').innerHTML = SpeciesFamilies.names.filter(f => present.has(f) || picked.includes(f)).map(f => {
                    const on = picked.includes(f);
                    return `<button type="button" class="tro-pill${on ? ' is-on' : ''}" data-g="${esc(f)}" aria-pressed="${on}"><i style="${on ? `background:${st.colors.groups[f]}` : ''}"></i>${esc(f)}</button>`;
                }).join('') + (explicit ? '' : ` <span class="th-auto">top ${TOP_N} shown · tap to change</span>`);
            }
            // Whole-range average for the All fish line.
            const avgEl = $('.th-avg');
            avgEl.hidden = !(kind === 'all' && inRange.length);
            if (!avgEl.hidden) {
                const fishN = inRange.reduce((a, t) => a + t.fish, 0);
                const ad = inRange.reduce((a, t) => a + t.anglers * t.limitDays, 0);
                const hitN = inRange.filter(t => t.fish > 0).length;
                const anglers = inRange.reduce((a, t) => a + t.anglers, 0);
                avgEl.innerHTML = `<b>Whole range:</b> <b>${ad ? (fishN / ad).toFixed(1) : '—'}</b> fish per angler/day` +
                    ` · ${fishN.toLocaleString()} fish over ${ad.toLocaleString()} angler-days (${inRange.length} trip${inRange.length === 1 ? '' : 's'}${anglers !== ad ? `, ${anglers.toLocaleString()} anglers` : ''})` +
                    ` · caught fish on ${Math.round(hitN / inRange.length * 100)}% of trips`;
            }
            $('.th-boatlinks').innerHTML = kind === 'boats' && !isBoatPage && picked.length
                ? 'Boat pages: ' + picked.map(b => `<a href="#trends" data-boat="${esc(b)}">${esc(b)} &rsaquo;</a>`).join(' ')
                : '';

            const periodLabel = { week: 'weekly', month: 'monthly', day: 'daily' }[st.period];
            const [lo, hi] = rangeBounds();
            const rangeLabel = st.range === -1 ? `${fmtDay(lo, true)} – ${fmtDay(hi, true)}` : !st.range ? 'all data' : st.range === 365 ? 'last year' : `last ${st.range} days`;
            const what = kind === 'all' ? ALL_FISH : !picked.length ? 'Nothing to chart' : explicit ? (picked.length > 3 ? `${picked.slice(0, 3).join(', ')} +${picked.length - 3} more` : picked.join(', ')) : `Top ${picked.length} ${kind === 'boats' ? 'boats' : kind === 'groups' ? 'groups' : 'species'}`;
            const counting = kind === 'boats' ? ` · counting ${st.counting.size ? [...st.counting].join(', ') : 'all fish'}` : '';
            $('.th-title').textContent = `${what}${counting} — ${periodLabel}, ${rangeLabel}` + (overflow ? ` (showing the first ${MAX_LINES}; ${overflow} more picked)` : '');

            if (typeof Chart === 'undefined') return;
            MEASURES.forEach(m => { if (charts[m]) charts[m].destroy(); charts[m] = null; });
            const keys = buckets.map(b => b.key);
            const maxGap = st.period === 'day' ? 3 : st.period === 'week' ? 7 : 31;
            const gapTooLong = (i, j) => (ts(buckets[j].start) - ts(buckets[i].start)) / DAY > maxGap;
            const lineSets = m => series.map(s => {
                const pts = [];
                let prev = -1;
                s.vals.forEach((o, i) => {
                    if (!o || o[m] == null) return;
                    if (prev >= 0 && gapTooLong(prev, i)) pts.push({ x: keys[prev + 1], y: null });
                    pts.push({ x: keys[i], y: o[m] });
                    prev = i;
                });
                return {
                    type: 'line', label: s.k, data: pts, borderColor: s.color, backgroundColor: s.color,
                    borderWidth: 2, pointRadius: st.period === 'week' && buckets.length > 40 ? 0 : 2.5, pointHoverRadius: 5,
                    tension: 0, spanGaps: false, order: 0
                };
            });
            // Denominator bars for % of trips: trips per period (for Boats,
            // the shown boats' trips).
            const shownBoats = new Set(picked);
            const tripsIn = b => kind === 'boats' ? b.trips.filter(t => shownBoats.has(t.boat)).length : b.trips.length;
            const tripBars = {
                type: 'bar', label: 'Trips', data: buckets.map(b => tripsIn(b)), yAxisID: 'yTrips', order: 10,
                backgroundColor: 'rgba(120, 120, 120, 0.16)', hoverBackgroundColor: 'rgba(120, 120, 120, 0.28)',
                borderRadius: 2, barPercentage: 0.9, categoryPercentage: 0.9, isTrips: true
            };

            const muted = cssVar('--fg-muted', '#666');
            const moonNew = cssVar('--moon-new', 'rgba(100,100,120,0.12)');
            const moonFull = cssVar('--moon-full', 'rgba(230,200,110,0.18)');
            const moonBands = {
                id: 'thMoon',
                beforeDatasetsDraw(c) {
                    if (st.period !== 'day' || typeof daysToNearestNewOrFull !== 'function') return;
                    const { ctx: g, chartArea, scales } = c;
                    g.save();
                    keys.forEach((d, i) => {
                        const info = daysToNearestNewOrFull(d);
                        if (!info || info.days > 1) return;
                        const x = scales.x.getPixelForValue(i);
                        const w = Math.max(3, keys.length > 1 ? Math.abs(scales.x.getPixelForValue(1) - scales.x.getPixelForValue(0)) : 6);
                        g.fillStyle = info.kind === 'new' ? moonNew : moonFull;
                        g.fillRect(x - w / 2, chartArea.top, w, chartArea.bottom - chartArea.top);
                    });
                    g.restore();
                }
            };
            const fmt = {
                pct: v => v == null ? '—' : Math.round(v) + '%',
                rate: v => v == null ? '—' : v.toFixed(2),
                fish: v => v == null ? '—' : Math.round(v).toLocaleString()
            };
            const titleFor = items => {
                const b = buckets[items[0].parsed.x];
                if (!b) return '';
                const head = st.period === 'day'
                    ? new Date(b.key + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
                    : st.period === 'week' ? `Week of ${fmtDay(b.start)} – ${fmtDay(b.end, true)}`
                    : `${MONTHS[+b.key.slice(5) - 1]} ${b.key.slice(0, 4)}${b.partial ? ' (so far)' : ''}`;
                const mp = st.period === 'day' && typeof moonPhase === 'function' ? moonPhase(b.key) : null;
                return `${head} · ${b.trips.length} trip${b.trips.length === 1 ? '' : 's'}${mp ? `  ${mp.emoji} ${mp.name}` : ''}`;
            };
            const labelFor = m => c => {
                if (c.dataset.isTrips) return ` Trips: ${c.parsed.y}${kind === 'boats' ? ' (shown boats)' : ''}`;
                const sr = series[c.datasetIndex];
                const o = sr && sr.vals[c.parsed.x];
                if (!o) return ` ${c.dataset.label}: —`;
                let line = ` ${c.dataset.label}: ${fmt[m](o[m])}`;
                if (m === 'pct') line += ` (${o.hit} of ${o.n} trips)`;
                else if (m === 'rate') line += kind === 'boats' || o.all ? ` (${o.catchN.toLocaleString()} fish, ${o.n} trip${o.n === 1 ? '' : 's'})` : ` (on ${o.hit} trip${o.hit === 1 ? '' : 's'} that caught it)`;
                else line += ' fish';
                const out = [line];
                if (o.byBoat && !isBoatPage && m !== 'pct') {
                    const top = Object.entries(o.byBoat).sort((a, b) => b[1] - a[1]).slice(0, 3);
                    if (top.length) out.push(`    ${top.map(([bt, n]) => `${bt} ${n.toLocaleString()}`).join(' · ')}`);
                }
                return out;
            };
            const onClick = (evt, _els, c) => {
                if (st.period === 'month' || !ctx.onJumpDate) return;
                const p = c.getElementsAtEventForMode(evt, 'nearest', { intersect: false, axis: 'x' }, false)[0];
                if (!p) return;
                const parsed = c.getDatasetMeta(p.datasetIndex).controller.getParsed(p.index);
                const b = buckets[parsed ? parsed.x : p.index];
                if (!b) return;
                // The bucket's last day with a report.
                const last = b.trips.reduce((mx, t) => t.date > mx ? t.date : mx, '');
                if (last) ctx.onJumpDate(last);
            };
            const grid = { color: 'rgba(0,0,0,0.05)' };
            const tick = { color: muted, font: { size: 11 } };
            // Fixed axis widths so a date sits at the same x in all three charts
            // (the % chart's right-hand Trips axis is matched by padding).
            const Y_W = 46, TRIPS_W = 40;
            const fitW = w => sc => { sc.width = w; };
            const yFor = m => m === 'pct'
                ? { min: 0, max: 100, grid, afterFit: fitW(Y_W), ticks: { ...tick, stepSize: 25, callback: v => v + '%' } }
                : { beginAtZero: true, grid, afterFit: fitW(Y_W), ticks: { ...tick, maxTicksLimit: 5,
                    callback: v => m === 'fish' && v >= 1000 ? (v / 1000).toLocaleString() + 'k' : v.toLocaleString() } };

            MEASURES.forEach((m, mi) => {
                const datasets = lineSets(m);
                const scales = {
                    x: { grid: { display: false }, ticks: { ...tick, maxRotation: 0, autoSkip: true, maxTicksLimit: el.clientWidth < 500 ? 4 : 8,
                        callback: (v, i) => { const b = buckets[i]; return !b ? '' : st.period === 'month' ? `${MONTHS[+b.key.slice(5) - 1]} ${b.key.slice(2, 4)}` : fmtDay(b.key); } } },
                    y: yFor(m)
                };
                if (m === 'pct') {
                    datasets.push(tripBars);
                    scales.yTrips = { position: 'right', beginAtZero: true, grid: { display: false }, afterFit: fitW(TRIPS_W),
                        ticks: { ...tick, color: '#999', maxTicksLimit: 5, precision: 0 },
                        title: { display: true, text: 'Trips', color: '#999', font: { size: 11 }, padding: 0 } };
                }
                charts[m] = new Chart(el.querySelector(`.th-panel[data-m="${m}"] canvas`), {
                    type: 'line',
                    data: { labels: keys, datasets },
                    plugins: [moonBands],
                    options: {
                        responsive: true, maintainAspectRatio: false, animation: false,
                        interaction: { mode: 'index', intersect: false },
                        layout: { padding: { right: m === 'pct' ? 0 : TRIPS_W } },
                        onClick,
                        plugins: {
                            // One legend, on the top chart: the colors are the same in all three.
                            legend: { display: mi === 0 && kind !== 'all', position: 'top', align: 'end',
                                labels: { boxWidth: 10, boxHeight: 10, font: { size: 12 }, padding: 12, filter: it => it.text !== 'Trips' } },
                            tooltip: {
                                itemSort: (a, b) => (a.dataset.isTrips ? 1 : 0) - (b.dataset.isTrips ? 1 : 0) || b.parsed.y - a.parsed.y,
                                callbacks: { title: titleFor, label: labelFor(m) }
                            }
                        },
                        scales
                    }
                });
            });
            if (!picked.length) $('.th-title').textContent = 'No catch in this range with the current filters.';
        }

        // Picker items: what's in the data now (filters applied), busiest first.
        function refreshItems() {
            const inRange = inRangeTrips();
            const nSp = {}, nBoat = {};
            inRange.forEach(t => {
                nBoat[t.boat] = (nBoat[t.boat] || 0) + 1;
                t.sp.forEach((_, sp) => { nSp[sp] = (nSp[sp] || 0) + 1; });
            });
            const allSp = [...new Set(trips.flatMap(t => [...t.sp.keys()]))];
            const spItems = allSp.map(sp => ({ value: sp, label: sp, group: famOf(sp), cold: !nSp[sp], n: nSp[sp] || 0,
                meta: nSp[sp] ? `${nSp[sp]} trip${nSp[sp] === 1 ? '' : 's'}` : '' }))
                .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
            speciesMS.setItems(spItems);
            countingMS.setItems(spItems);
            st.picks.species = st.picks.species.filter(v => allSp.includes(v));
            speciesMS.setSelected(st.picks.species);
            const allBoats = [...new Set(trips.map(t => t.boat))];
            boatsMS.setItems(allBoats.map(b => ({ value: b, label: b, n: nBoat[b] || 0, meta: nBoat[b] ? `${nBoat[b]} trips` : '' }))
                .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)));
            st.picks.boats = st.picks.boats.filter(v => allBoats.includes(v));
            boatsMS.setSelected(st.picks.boats);
        }

        function update() {
            trips = buildTrips(ctx.getReports());
            refreshItems();
            syncControls();
            draw();
        }

        update();
        return {
            update,
            resize() { MEASURES.forEach(m => charts[m] && charts[m].resize()); },
            destroy() { MEASURES.forEach(m => { if (charts[m]) charts[m].destroy(); charts[m] = null; }); },
            // Open on given lines/picks, e.g. a bite board card -> that species.
            show(o) {
                if (o.lines) { st.lines = o.lines; linesSeg.set(o.lines); }
                if (o.picks) st.picks[st.lines] = o.picks.slice();
                if (o.period) { st.period = o.period; periodSeg.set(o.period); }
                if (o.range != null) { st.range = o.range; rangeSeg.set(String(o.range)); }
                refreshItems();
                syncControls();
                draw();
            }
        };
    }

    global.TrendsHistory = { create, buildTrips };
})(window);
