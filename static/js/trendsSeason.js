// Trends "Season" view: planning ahead.
//
// Two parts:
//   1. One month across every year we have (the month picker starts on NEXT
//      month). Years sit side by side and are never averaged: with two or
//      three years of data, one odd year shouldn't be smoothed away. "Last
//      30 days" is shown alongside so you can see what's on its way out.
//      Blocks: headline, a tile per year, "biting now, rare then" / "shows up
//      then, rare now", what was biting (% of trips per year), what kind of
//      trips ran, and the boats that ran that month in the latest year.
//   2. Year at a glance: species down the side, months across, each cell
//      shaded by % of trips that caught it (average of the years, or one
//      year). Clicking a month opens it in part 1.
//
// Per trip, as reported (catch on the return date), from the same trip
// records as History (TrendsHistory.buildTrips). Only COMPLETE months
// count: the month of the latest report is partial, and so is the first
// month when the data starts after its 7th. Lobster, crab and squid are
// left out of the species lists (they aren't fish; trips that target them
// are already skipped).
//
// TrendsSeason.render(el, reports, opts)
//   reports              already filtered by the shared filter bar
//   opts.end             latest report date in the region
//   opts.scopeLabel      e.g. "All trip types" or "Full day trips · H&M Landing"
//   opts.onPickSpecies(sp)  a species row was clicked (-> History)
//   opts.onOpenBoat(b)      a boat card was clicked (-> boat page)
//
// Depends on: TrendsHistory (buildTrips), TripDuration, SpeciesFamilies.

(function (global) {

    const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const MFULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const DAY = 86400000;
    const TOP_SPECIES = 12;
    const TOP_BOATS = 9;
    const MAX_YEARS = 3;
    const GRID_MIN = 0.08;      // a species makes the grid if any complete month hit 8% of trips
    const LIST_MIN = 0.02;      // and the month list if its mean across years is 2%+

    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const pct = v => v == null ? '—' : (v > 0 && v < 0.005 ? '<1%' : Math.round(v * 100) + '%');
    const fx = v => v == null ? '—' : v.toFixed(1);
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const mkey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
    const isoMinus = (iso, days) => new Date(Date.parse(iso + 'T12:00:00Z') - days * DAY).toISOString().slice(0, 10);

    // UI state survives re-renders (filter changes) within a page load.
    const ui = { month: null, gridYear: 'avg', allSpecies: false, allBoats: false };
    let model = null, modelFor = null, last = null;

    // --- Data ----------------------------------------------------------------

    function stats(trips) {
        const sp = new Map();
        let fish = 0, ad = 0;
        const boats = new Set();
        trips.forEach(t => {
            const tad = t.anglers * t.limitDays;
            fish += t.fish; ad += tad; boats.add(t.boat);
            t.sp.forEach((c, s) => {
                if (!SpeciesFamilies.isFish(s)) return;
                let a = sp.get(s);
                if (!a) sp.set(s, a = { n: 0, fish: 0, ad: 0 });
                a.n++; a.fish += c; a.ad += tad;
            });
        });
        const n = trips.length;
        const species = {};
        sp.forEach((a, s) => { species[s] = { pct: a.n / n, n: a.n, fish: a.fish, rate: a.ad ? a.fish / a.ad : null }; });
        return { n, boats: boats.size, rate: ad ? fish / ad : null, species };
    }

    function buildModel(reports, end) {
        const trips = TrendsHistory.buildTrips(reports);
        const byMonth = new Map();
        let first = null;
        trips.forEach(t => {
            const k = t.date.slice(0, 7);
            if (!byMonth.has(k)) byMonth.set(k, []);
            byMonth.get(k).push(t);
            if (!first || t.date < first) first = t.date;
        });
        const months = {};
        byMonth.forEach((ts, k) => {
            const partial = k === end.slice(0, 7) || (first && k === first.slice(0, 7) && parseInt(first.slice(8), 10) > 7);
            months[k] = { trips: ts, partial, ...stats(ts) };
        });
        const cutoff = isoMinus(end, 29);
        const now = stats(trips.filter(t => t.date >= cutoff));
        const years = [...new Set(Object.keys(months).map(k => k.slice(0, 4)))].sort();
        return { months, now, years, end };
    }

    const nextMonth = () => (parseInt(model.end.slice(5, 7), 10) % 12) + 1;

    // Complete month m in each year, latest MAX_YEARS.
    function yearsFor(m) {
        return model.years.map(y => ({ y, d: model.months[mkey(y, m)] }))
            .filter(x => x.d && !x.d.partial).slice(-MAX_YEARS);
    }

    // Trips and catch by trip type, and boats, for one month (computed on demand).
    function typesOf(d) {
        return TripDuration.TRIP_TYPES.map(type => {
            const ts = d.trips.filter(t => t.type === type);
            if (!ts.length) return null;
            const s = stats(ts);
            const top = Object.keys(s.species).sort((a, b) => s.species[b].pct - s.species[a].pct).slice(0, 3);
            return { type, n: s.n, rate: s.rate, top: top.map(sp => [sp, s.species[sp].pct]) };
        });
    }
    function boatsOf(d) {
        const by = new Map();
        d.trips.forEach(t => { if (!by.has(t.boat)) by.set(t.boat, []); by.get(t.boat).push(t); });
        return [...by].map(([boat, ts]) => {
            const s = stats(ts);
            const types = {};
            ts.forEach(t => { types[t.type] = (types[t.type] || 0) + 1; });
            return {
                boat, n: s.n, rate: s.rate,
                type: Object.keys(types).sort((a, b) => types[b] - types[a])[0],
                top: Object.keys(s.species).sort((a, b) => s.species[b].fish - s.species[a].fish).slice(0, 3)
            };
        }).sort((a, b) => b.n - a.n || a.boat.localeCompare(b.boat));
    }

    // --- Render --------------------------------------------------------------

    function render(el, reports, opts) {
        last = { el, reports, opts };
        if (modelFor !== reports || !model || model.end !== opts.end) {
            model = buildModel(reports, opts.end);
            modelFor = reports;
        }
        if (ui.month == null) ui.month = nextMonth();
        if (!el.dataset.tsWired) wire(el);

        const nx = nextMonth();
        el.innerHTML = `
            <div class="ts-scope">${esc(opts.scopeLabel || '')}${opts.scopeLabel ? ' · ' : ''}% of trips that caught it unless noted · complete months only</div>
            <div class="ts-months" role="group" aria-label="Month">
                ${MN.map((m, i) => `<button type="button" class="ts-month${i + 1 === ui.month ? ' is-on' : ''}" data-m="${i + 1}" aria-pressed="${i + 1 === ui.month}">${m}${i + 1 === nx ? '<span class="ts-next">next</span>' : ''}</button>`).join('')}
            </div>
            <div class="ts-season">${seasonHTML()}</div>
            <div class="tro-card ts-card">
                <div class="tro-card-title">Year at a glance</div>
                <div class="tro-sub">When each species turns on and off: % of trips that caught it, by month. Click a month to open it above. Hover or tap a cell for each year's number.</div>
                ${gridHTML()}
            </div>
            <div class="ts-tip" hidden></div>`;
    }

    function rerender() { if (last) render(last.el, last.reports, last.opts); }

    function seasonHTML() {
        const m = ui.month, M = MFULL[m - 1];
        const ys = yearsFor(m);
        const now = model.now;
        if (!ys.length) {
            const ks = Object.keys(model.months).sort();
            const since = ks.length ? ` Reports here start in ${MFULL[parseInt(ks[0].slice(5), 10) - 1]} ${ks[0].slice(0, 4)}.` : '';
            return `<div class="trends-empty">No complete ${M} in the data yet.${since}</div>`;
        }
        const latest = ys[ys.length - 1];
        const spPct = (d, s) => (d.species[s] || {}).pct || 0;
        const nowPct = s => (now.species[s] || {}).pct || 0;

        const all = new Set();
        ys.forEach(({ d }) => Object.keys(d.species).forEach(s => all.add(s)));
        const mean = s => ys.reduce((a, { d }) => a + spPct(d, s), 0) / ys.length;
        const rows = [...all].map(s => ({ s, m: mean(s) })).filter(r => r.m >= LIST_MIN).sort((a, b) => b.m - a.m);
        const shown = ui.allSpecies ? rows : rows.slice(0, TOP_SPECIES);

        // Leaving: common now, rare in this month every year. Arriving: the reverse.
        const leaving = now.n ? Object.keys(now.species)
            .filter(s => nowPct(s) >= 0.12 && ys.every(({ d }) => spPct(d, s) < 0.03))
            .sort((a, b) => nowPct(b) - nowPct(a)).slice(0, 6) : [];
        const arriving = rows.filter(r => ys.every(({ d }) => spPct(d, r.s) >= 0.08) && nowPct(r.s) < 0.04).map(r => r.s).slice(0, 6);

        const tripsTxt = ys.map(({ y, d }, i) => `<b>${d.n}</b>${i ? '' : ' trips'} in ${y}`).join(', ');
        const top3 = rows.slice(0, 3).map(r => esc(r.s));
        const headline = `In ${M}, the fleet ran ${tripsTxt} (vs <b>${now.n}</b> in the last 30 days).` +
            (top3.length ? ` The most reliable catches were <b>${top3.join(', ')}</b>.` : '') +
            (leaving.length ? ` <b>${leaving.slice(0, 2).map(esc).join(' and ')}</b>, common right now, ${leaving.length > 1 ? 'were' : 'was'} barely seen in ${M}.` : '') +
            (ys.length > 1 ? swingText(ys) : '');

        const maxP = Math.max(0.05, ...shown.flatMap(r => ys.map(({ d }) => spPct(d, r.s))), ...shown.map(r => nowPct(r.s)));
        const bar = (v, ref) => `<span class="ts-bar${ref ? ' is-ref' : ''}"><i style="--w:${(v / maxP).toFixed(3)}"></i><b>${pct(v)}</b></span>`;

        const typeCols = ys.map(({ d }) => typesOf(d));
        const typeRows = TripDuration.TRIP_TYPES.map((t, i) => ({ t, cells: typeCols.map(c => c[i]) })).filter(r => r.cells.some(Boolean));

        const boats = boatsOf(latest.d);
        const prevBoats = ys.length > 1 ? new Set(ys[ys.length - 2].d.trips.map(t => t.boat)) : null;
        const boatsShown = ui.allBoats ? boats : boats.slice(0, TOP_BOATS);

        return `
            <p class="ts-headline">${headline}</p>
            <div class="ts-tiles">
                ${ys.map(({ y, d }) => `<div class="ts-tile"><div class="ts-tile-l">${M} ${y}</div><div class="ts-tile-v">${plural(d.n, 'trip')}</div><div class="ts-tile-c">${plural(d.boats, 'boat')} · ${fx(d.rate)} fish per angler/day</div></div>`).join('')}
                <div class="ts-tile is-now"><div class="ts-tile-l">Last 30 days (for comparison)</div><div class="ts-tile-v">${plural(now.n, 'trip')}</div><div class="ts-tile-c">${plural(now.boats, 'boat')} · ${fx(now.rate)} fish per angler/day</div></div>
            </div>
            <div class="ts-moves">
                <div class="ts-move"><div class="ts-move-h">▼ Biting now, rare in ${M}</div>${leaving.length ? leaving.map(s => `<span class="ts-tag">${esc(s)} · now ${pct(nowPct(s))}</span>`).join('') : '<span class="ts-muted">Nothing common now drops out.</span>'}</div>
                <div class="ts-move"><div class="ts-move-h">▲ Shows up in ${M}, rare now</div>${arriving.length ? arriving.map(s => `<span class="ts-tag">${esc(s)} · ${ys.map(({ d }) => pct(spPct(d, s))).join(' / ')}</span>`).join('') : '<span class="ts-muted">Nothing new shows up; same species as now.</span>'}</div>
            </div>

            <div class="tro-card ts-card">
                <div class="tro-card-title">What was biting in ${M}</div>
                <div class="tro-sub">% of trips that caught it, each year side by side. Gray = last 30 days. Click a species for its chart in History.</div>
                <div class="ts-wrap"><table class="ts-table">
                    <thead><tr><th>Species</th>${ys.map(({ y }) => `<th>${MN[m - 1]} ${y}</th>`).join('')}<th>Last 30 days</th><th class="ts-num ts-wide">Fish per angler/day<br>(${latest.y})</th></tr></thead>
                    <tbody>${shown.map(r => `<tr class="ts-sp" data-sp="${esc(r.s)}" tabindex="0">
                        <td><b>${esc(r.s)}</b><span class="ts-fam">${esc(SpeciesFamilies.familyOf(r.s))}</span></td>
                        ${ys.map(({ d }) => `<td>${bar(spPct(d, r.s))}</td>`).join('')}
                        <td>${bar(nowPct(r.s), true)}</td>
                        <td class="ts-num ts-wide">${fx((latest.d.species[r.s] || {}).rate)}</td></tr>`).join('')}</tbody>
                </table></div>
                ${rows.length > TOP_SPECIES ? `<button type="button" class="btn ts-more" data-more="species">${ui.allSpecies ? 'Show fewer' : `Show all ${rows.length} species`}</button>` : ''}
                ${!rows.length ? '<div class="ts-muted">No fish reported.</div>' : ''}
            </div>

            <div class="tro-card ts-card">
                <div class="tro-card-title">What kind of trips ran</div>
                <div class="tro-sub">Trips and fish per angler/day by trip type, each year. "Mostly catching" = the top catches by % of trips in ${latest.y}.</div>
                <div class="ts-wrap"><table class="ts-table">
                    <thead><tr><th>Trip type</th>${ys.map(({ y }) => `<th class="ts-num">${y}</th>`).join('')}<th class="ts-wide">Mostly catching (${latest.y})</th></tr></thead>
                    <tbody>${typeRows.map(({ t, cells }) => {
                        const lastCell = cells[cells.length - 1];
                        return `<tr><td><b>${esc(t)}</b></td>${cells.map(c => `<td class="ts-num">${c ? `${plural(c.n, 'trip')} · <b>${fx(c.rate)}</b>/angler` : '<span class="ts-muted">none</span>'}</td>`).join('')}
                            <td class="ts-wide">${lastCell ? lastCell.top.map(([s, p]) => `<span class="ts-tag">${esc(s)} ${pct(p)}</span>`).join('') : ''}</td></tr>`;
                    }).join('')}</tbody>
                </table></div>
            </div>

            <div class="tro-card ts-card">
                <div class="tro-card-title">Boats that ran in ${M} ${latest.y}</div>
                <div class="tro-sub">Most trips first, with their biggest catches. Click one for its boat page.${prevBoats ? ` <b>New</b> = didn't run in ${M} ${ys[ys.length - 2].y}.` : ''}</div>
                <div class="ts-boats">${boatsShown.map(b => `
                    <button type="button" class="ts-boat" data-boat="${esc(b.boat)}">
                        <span class="ts-boat-n">${esc(b.boat)}${prevBoats && !prevBoats.has(b.boat) ? ' <span class="ts-tag ts-new">New</span>' : ''}</span>
                        <span class="ts-boat-s">${esc(b.type)} · ${plural(b.n, 'trip')}${b.rate ? ` · ${fx(b.rate)} fish/angler/day` : ''}</span>
                        <span class="ts-boat-s">${b.top.map(esc).join(' · ') || 'No catch reported'}</span>
                    </button>`).join('')}</div>
                ${boats.length > TOP_BOATS ? `<button type="button" class="btn ts-more" data-more="boats">${ui.allBoats ? 'Show fewer' : `Show all ${boats.length} boats`}</button>` : ''}
            </div>`;
    }

    // The biggest year-to-year swing among species, in plain words.
    function swingText(ys) {
        const a = ys[ys.length - 2], b = ys[ys.length - 1];
        const p = (d, s) => (d.species[s] || {}).pct || 0;
        let best = null;
        new Set([...Object.keys(a.d.species), ...Object.keys(b.d.species)]).forEach(s => {
            const d = p(b.d, s) - p(a.d, s);
            if (!best || Math.abs(d) > Math.abs(best.d)) best = { s, d };
        });
        if (!best || Math.abs(best.d) < 0.15) return ` ${a.y} and ${b.y} looked alike.`;
        return ` Biggest difference between years: <b>${esc(best.s)}</b>, on ${pct(p(a.d, best.s))} of trips in ${a.y} and ${pct(p(b.d, best.s))} in ${b.y}.`;
    }

    // --- Year at a glance ------------------------------------------------------

    // Sequential, one hue light -> dark; square-root so low shares still show.
    const LO = [244, 247, 251], HI = [31, 63, 99];
    function shade(v) {
        const t = Math.min(1, Math.sqrt(v / 0.6));
        const c = LO.map((l, i) => Math.round(l + (HI[i] - l) * t));
        return { bg: `rgb(${c.join(',')})`, fg: t > 0.55 ? '#fff' : 'var(--fg)' };
    }

    function cellVal(sp, m) {
        const per = model.years.map(y => {
            const d = model.months[mkey(y, m)];
            return d && !d.partial ? { y, v: (d.species[sp] || {}).pct || 0, n: d.n } : null;
        }).filter(Boolean);
        if (!per.length) return { v: null, per };
        if (ui.gridYear === 'avg') return { v: per.reduce((a, x) => a + x.v, 0) / per.length, per };
        const one = per.find(x => x.y === ui.gridYear);
        return { v: one ? one.v : null, per };
    }

    function gridHTML() {
        const yrs = model.years.filter(y => Object.keys(model.months).some(k => k.startsWith(y) && !model.months[k].partial));
        if (!yrs.length) return '<div class="trends-empty">No complete months in the data yet.</div>';
        if (ui.gridYear !== 'avg' && !yrs.includes(ui.gridYear)) ui.gridYear = 'avg';

        const sp = new Set();
        Object.values(model.months).forEach(d => {
            if (!d.partial) Object.entries(d.species).forEach(([s, x]) => { if (x.pct >= GRID_MIN) sp.add(s); });
        });
        const vals = {};
        sp.forEach(s => { vals[s] = MN.map((_, i) => cellVal(s, i + 1)); });
        const peak = s => Math.max(...vals[s].map(c => c.v || 0));
        const byFam = SpeciesFamilies.names
            .map(f => ({ f, list: [...sp].filter(s => SpeciesFamilies.familyOf(s) === f).sort((a, b) => peak(b) - peak(a)) }))
            .filter(g => g.list.length);
        const nx = nextMonth();

        const yearBtns = [['avg', yrs.length > 1 ? `Average of ${yrs.length} years` : yrs[0]], ...(yrs.length > 1 ? yrs.map(y => [y, y]) : [])];
        const cell = (s, i) => {
            const { v, per } = vals[s][i];
            const tip = `<b>${esc(s)}</b> · ${MFULL[i]}<br>` + (per.length ? per.map(x => `${x.y}: ${pct(x.v)} of ${plural(x.n, 'trip')}`).join('<br>') : 'No complete month in the data');
            const cls = `ts-cell-td${i + 1 === nx ? ' is-next' : ''}${i + 1 === ui.month ? ' is-picked' : ''}`;
            if (v == null) return `<td class="${cls}" data-m="${i + 1}"><div class="ts-cell is-nodata" data-tip="${esc(tip)}"></div></td>`;
            const c = shade(v);
            return `<td class="${cls}" data-m="${i + 1}"><div class="ts-cell" style="background:${c.bg};color:${c.fg}" data-tip="${esc(tip)}">${v >= 0.05 ? Math.round(v * 100) : ''}</div></td>`;
        };
        return `
            <div class="ts-row">
                <span class="th-label">Show</span>
                <div class="seg ts-gridyear">${yearBtns.map(([k, l]) => `<button type="button" class="seg-btn${k === ui.gridYear ? ' is-on' : ''}" data-gy="${k}">${l}</button>`).join('')}</div>
            </div>
            <div class="ts-grid-wrap"><table class="ts-heat">
                <thead><tr><th></th>${MN.map((m, i) => `<th class="ts-mon${i + 1 === nx ? ' is-next' : ''}${i + 1 === ui.month ? ' is-picked' : ''}" data-m="${i + 1}">${m}${i + 1 === nx ? '<span class="ts-next">next</span>' : ''}</th>`).join('')}</tr></thead>
                <tbody>${byFam.map(g => `<tr class="ts-fh"><td colspan="13"><span>${esc(g.f)}</span></td></tr>` +
                    g.list.map(s => `<tr><td class="ts-spname">${esc(s)}</td>${MN.map((_, i) => cell(s, i)).join('')}</tr>`).join('')).join('')}</tbody>
            </table></div>
            <div class="ts-legend">
                <span>% of trips:</span>
                <span class="ts-ramp">${[0, 0.05, 0.15, 0.3, 0.45, 0.6].map(v => `<span style="background:${shade(v).bg}"></span>`).join('')}</span>
                <span>0 → 60%+</span>
                <span class="ts-cell is-nodata ts-key"></span><span>no complete month</span>
                <span class="ts-key ts-key-next"></span><span>next month</span>
            </div>`;
    }

    // --- Events (delegated once per container) ----------------------------------

    function wire(el) {
        el.dataset.tsWired = '1';
        let pointer = 'mouse', tipFor = null;
        const tipEl = () => el.querySelector('.ts-tip');
        const hideTip = () => { const t = tipEl(); if (t) t.hidden = true; tipFor = null; };
        const showTip = (cellEl, x, y, extra) => {
            const t = tipEl();
            if (!t) return;
            t.innerHTML = cellEl.dataset.tip + (extra || '');
            t.hidden = false;
            t.style.left = Math.max(8, Math.min(x + 12, innerWidth - 250)) + 'px';
            t.style.top = (y + 14) + 'px';
            tipFor = cellEl;
        };
        const pickMonth = m => {
            ui.month = m; ui.allSpecies = false; ui.allBoats = false;
            hideTip();
            rerender();
            const months = el.querySelector('.ts-months');
            if (months) months.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };

        el.addEventListener('pointerdown', e => { pointer = e.pointerType || 'mouse'; });
        el.addEventListener('mouseover', e => {
            if (pointer === 'touch') return;
            const c = e.target.closest('[data-tip]');
            if (c) showTip(c, e.clientX, e.clientY); else hideTip();
        });
        el.addEventListener('mousemove', e => {
            const t = tipEl();
            if (pointer === 'touch' || !t || t.hidden) return;
            t.style.left = Math.max(8, Math.min(e.clientX + 12, innerWidth - 250)) + 'px';
            t.style.top = (e.clientY + 14) + 'px';
        });
        el.addEventListener('mouseleave', hideTip);
        window.addEventListener('scroll', () => { if (pointer === 'touch') hideTip(); }, { passive: true });

        el.addEventListener('click', e => {
            const mb = e.target.closest('.ts-month');
            if (mb) { ui.month = +mb.dataset.m; ui.allSpecies = false; ui.allBoats = false; rerender(); return; }
            const gy = e.target.closest('[data-gy]');
            if (gy) { ui.gridYear = gy.dataset.gy; rerender(); return; }
            const more = e.target.closest('[data-more]');
            if (more) {
                if (more.dataset.more === 'species') ui.allSpecies = !ui.allSpecies; else ui.allBoats = !ui.allBoats;
                rerender(); return;
            }
            const sp = e.target.closest('.ts-sp');
            if (sp && last.opts.onPickSpecies) { last.opts.onPickSpecies(sp.dataset.sp); return; }
            const boat = e.target.closest('.ts-boat');
            if (boat && last.opts.onOpenBoat) { last.opts.onOpenBoat(boat.dataset.boat); return; }
            const th = e.target.closest('.ts-mon[data-m]');
            if (th) { pickMonth(+th.dataset.m); return; }
            const cellEl = e.target.closest('.ts-cell[data-tip]');
            if (cellEl) {
                const m = +cellEl.parentElement.dataset.m;
                // Touch has no hover: the first tap shows the numbers, a second opens the month.
                if (pointer === 'touch' && tipFor !== cellEl) {
                    showTip(cellEl, e.clientX, e.clientY, `<br><span class="ts-tip-hint">Tap again to open ${MFULL[m - 1]}</span>`);
                    return;
                }
                pickMonth(m);
                return;
            }
            hideTip();
        });
        el.addEventListener('keydown', e => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const sp = e.target.closest('.ts-sp');
            if (sp && last.opts.onPickSpecies) { e.preventDefault(); last.opts.onPickSpecies(sp.dataset.sp); }
        });
    }

    global.TrendsSeason = { render };
})(window);
