// Species families: one grouping used everywhere a species is grouped or
// colored — the grouped species pickers (Trends, Moon Calendar) and the
// Daily Reports pill colors/legend.
//
// Rules are checked IN ORDER and the first keyword match wins, so put the
// more specific family first: "Yellowtail Rockfish" must land in Rockfish
// & bottom, not Yellowtail, which is why rockfish is checked before
// yellowtail. Keywords are lowercase substrings of the species name.
//
// `color` picks the Daily Reports pill style (.rt-pill--<color> in
// style.css); null = no color. Lobster/crab etc. are pickable but are not
// fish, so they are flagged `notFish` for any all-species fish total.
//
// Adding a species the scraper starts returning: if its name contains an
// existing keyword it's already filed; otherwise add a keyword here. Anything
// unmatched falls into OTHER.

(function (global) {

    const FAMILIES = [
        { name: 'Tuna', color: 'tuna',
          keys: ['tuna', 'albacore', 'skipjack'] },
        { name: 'Rockfish & bottom', color: 'rockfish',
          keys: ['rockfish', 'bocaccio', 'chilipepper', 'cowcod', 'sculpin', 'lingcod', 'cabezon',
                 'whitefish', 'sheephead', 'triggerfish', 'red snapper', 'grouper', 'bolina',
                 'treefish', 'black cod', 'wolf eel', 'ocean perch', 'catalufa', 'wrasse'] },
        { name: 'Yellowtail & jacks', color: 'yellowtail',
          keys: ['yellowtail', 'amberjack', 'spanish jack', 'pilot fish'] },
        { name: 'Bass & seabass', color: 'bass',
          keys: ['bass'] },
        { name: 'Bonito, barracuda & mackerel', color: 'pelagic',
          keys: ['bonito', 'barracuda', 'mackerel'] },
        { name: 'Offshore exotics', color: 'pelagic',
          keys: ['dorado', 'wahoo', 'marlin', 'swordfish', 'spearfish', 'opah', 'monchong', 'pomfret'] },
        { name: 'Flatfish', color: 'flatfish',
          keys: ['halibut', 'sanddab', 'sandab', 'sand dab', 'sole', 'flounder', 'turbot'] },
        { name: 'Salmon & sturgeon', color: null,
          keys: ['salmon', 'sturgeon'] },
        { name: 'Sharks & rays', color: null,
          keys: ['shark', 'ray', 'smoothhound'] },
        { name: 'Lobster, crab & squid', color: null, notFish: true,
          keys: ['lobster', 'crab', 'squid', 'octopus'] },
    ];
    const OTHER = { name: 'Other (perch, croaker…)', color: null, keys: [] };

    const _cache = {};
    function family(sp) {
        const key = String(sp || '');
        if (_cache[key]) return _cache[key];
        const lower = key.toLowerCase();
        const fam = FAMILIES.find(f => f.keys.some(k => lower.includes(k))) || OTHER;
        return (_cache[key] = fam);
    }

    global.SpeciesFamilies = {
        // Family names in display order (OTHER last).
        names: FAMILIES.map(f => f.name).concat(OTHER.name),
        familyOf: sp => family(sp).name,
        colorOf: sp => family(sp).color,
        isFish: sp => !family(sp).notFish,
    };
})(window);
