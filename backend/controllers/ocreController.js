const axios = require('axios');
const mongoose = require('mongoose');
const { findConcordance, parsePrefLabel } = require('./wildwindsConcordance');
const TypeSeriesCache = require('../models/typeSeriesCache');

/**
 * Parse a Nomisma URI to a human-readable label.
 * e.g. http://nomisma.org/id/hadrian -> "Hadrian"
 * e.g. http://nomisma.org/id/sestertius -> "Sestertius"
 */
function uriToLabel(uri) {
    if (!uri || typeof uri !== 'string') return '';
    const parts = uri.split('/').pop();
    return parts
        .split(/[_-]/)
        .map(w => /^[ivxlc]+$/.test(w) ? w.toUpperCase() : (w.charAt(0).toUpperCase() + w.slice(1)))
        .join(' ');
}

/**
 * Format a year string from OCRE (e.g. "0130" or "-0025") to a readable year.
 */
function formatYear(yearStr) {
    if (!yearStr) return '';
    const year = parseInt(yearStr, 10);
    if (isNaN(year)) return '';
    if (year < 0) return `${Math.abs(year)} BC`;
    if (year < 1000) return `${year} AD`;
    return `${year}`;
}

/**
 * Format a date range from OCRE start/end dates.
 * Condenses AD/BC ranges (shared leading digits of the end are dropped):
 *   AD 305–AD 306 → AD 305–6
 *   AD 245–AD 246 → AD 245–6
 *   AD 245–AD 248 → AD 245–8
 *   AD 209–AD 211 → AD 209–11
 *   AD 98–AD 117 → AD 98–117 (cross-century, untrimmed)
 *   35 BC–2 BC → 35–2 BC
 *   25 BC–23 BC → 25–3 BC
 */
function formatDateRange(startDate, endDate) {
    if (!startDate || !endDate) {
        return formatYear(startDate) || formatYear(endDate) || '';
    }
    const startY = parseInt(startDate, 10);
    const endY = parseInt(endDate, 10);
    if (isNaN(startY) || isNaN(endY)) return formatYear(startDate) || formatYear(endDate) || '';

    const bothAD = startY >= 0 && endY >= 0;
    const bothBC = startY < 0 && endY < 0;

    if (bothAD) {
        if (startY === endY) return `AD ${startY}`;
        // Same century — trim shared leading digits of the end: AD 305–6, AD 245–8, AD 209–11
        if (Math.floor(startY / 100) === Math.floor(endY / 100)) {
            const ss = String(startY);
            const es = String(endY);
            let i = 0;
            while (i < ss.length && ss[i] === es[i]) i++;
            return `AD ${ss}–${es.slice(i)}`;
        }
        return `AD ${startY}–${endY}`;
    }
    if (bothBC) {
        const s = Math.abs(startY);
        const e = Math.abs(endY);
        if (s === e) return `${s} BC`;
        const ss = String(s);
        const es = String(e);
        let i = 0;
        while (i < ss.length && ss[i] === es[i]) i++;
        return `${ss}–${es.slice(i)} BC`;
    }
    // Mixed BC/AD (rare for Roman coins)
    return `${formatYear(startDate)}–${formatYear(endDate)}`;
}

// Map Nomisma material URIs to standard numismatic abbreviations
const MATERIAL_ABBR = {
    'ar': 'AR', 'av': 'AV', 'ae': 'Æ', 'orichalcum': 'Æ',
    'cu': 'Cu', 'billon': 'Bl', 'lead': 'Pb', 'electrum': 'El',
};

function uriToMaterialAbbr(uri) {
    if (!uri || typeof uri !== 'string') return '';
    const slug = uri.split('/').pop();
    return MATERIAL_ABBR[slug] || '';
}

// Æ-size denominations (nomisma ae1/ae2/ae3/ae4 family): the bare prefLabel is
// just "AE2", so compose a real coin label — "Æ2 Follis" — instead of the
// redundant "Æ Ae2". The NAME is era-dependent: the same module is a dupondius
// before Diocletian's reform (294) and a follis after; an Æ3 is an as before
// Constantine's bronze reform and a centenionalis after; a 3rd-c Æ1 is
// sestertius-size, a 4th-c Æ1 is a majorina. Mark's "AE2 Follis" convention.
const AE_SIZE_COMPOSE = {
    ae1: ['Æ1', (startY) => (startY < 300 ? 'Sestertius' : 'Majorina')],
    ae2: ['Æ2', (startY) => (startY >= 290 ? 'Follis' : 'Dupondius')],
    ae3: ['Æ3', (startY) => (startY >= 300 ? 'Centenionalis' : 'As')],
    ae4: ['Æ4', null],
    'ae3_4': ['Æ3-4', null],
    'large_ae2': ['Æ2', () => 'Large'],
    'reduced_ae2': ['Æ2', () => 'Reduced'],
    'small_ae2': ['Æ2', () => 'Small'],
    'ae_unit': ['Æ', () => 'Unit'],
    'ae_large': ['Æ', () => 'Large'],
    'ae_medium': ['Æ', () => 'Medium'],
    'ae_half_unit': ['Æ', () => 'Half-Unit'],
    'ae_small': ['Æ', () => 'Small'],
};

function composeDenomination(denomUri, denomLabel, materialAbbr, startValue) {
    const denomSlug = String(denomUri || '').split('/').pop();
    if (/^uncertain/.test(denomSlug)) return materialAbbr;
    const comp = AE_SIZE_COMPOSE[denomSlug];
    if (comp && materialAbbr === 'Æ') {
        const startY = startValue ? parseInt(startValue, 10) : 9999;
        const name = comp[1] ? comp[1](isNaN(startY) ? 9999 : startY) : '';
        return [comp[0], name].filter(Boolean).join(' ');
    }
    return materialAbbr && denomLabel ? `${materialAbbr} ${denomLabel}` : denomLabel;
}
function formatReference(ocreId) {
    if (!ocreId) return '';
    // Use the skos:prefLabel if available — handled by caller.
    // Fall back to the raw ID.
    return ocreId;
}

// Spelled-out edition ordinals take up a lot of room on a small label —
// abbreviate them (e.g. "(second edition)" -> "(2nd)").
const ORDINAL_ABBR = {
    first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th',
    sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th',
};

function abbreviateEditions(text) {
    if (!text) return text;
    return text
        .replace(
            /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+edition\b/gi,
            (match, word) => ORDINAL_ABBR[word.toLowerCase()] || match
        )
        // Mark's label convention: drop Part/edition markers entirely —
        // "RIC II, Part 1 (2nd) 689" -> "RIC II 689", "RIC I (2nd) 7A" ->
        // "RIC I 7A". The ocreId keeps the full precision.
        .replace(/,\s*Part\s*\d+(\s*\(\d+(?:st|nd|rd|th)\))?/gi, '')
        .replace(/\s*\(\d+(?:st|nd|rd|th)\)\s+([IVX]+\b)?/gi, ' $1')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

// HRC label references run long in Numishare prefLabel form ("Seleucid Coins
// (part 2) 2257.2") — collapse the series name to its corpus abbreviation for
// the label line. The number disambiguates the part, so it drops too.
// Unmatched prefLabels pass through unchanged.
const REF_SIMPLIFY = {
    sco: [/^Seleucid\s+Coins(?:\s*\(part\s*\d+\))?\s+(.+)$/i, 'SC $1'],
    pella: [/^Price.*?([0-9]+[A-Za-z]*)$/i, 'Price $1'],
    pco: [/^(?:Ptolemaic\s+Coins\s+Online|CPE)\s+?(.+)$/i, 'CPE $1'],
};

function simplifyReference(datasetName, reference) {
    const rule = REF_SIMPLIFY[datasetName];
    if (!rule) return reference;
    const m = rule[0].exec(String(reference || '').trim());
    return m ? rule[1].replace('$1', m[1]) : reference;
}

/**
 * Fetch an OCRE coin type by its identifier (e.g. "ric.2_3(2).hdn.1907")
 * and parse the JSON-LD response into a flat object suitable for the frontend.
 */

// Compose the label's obverse block ("Ruler: X\nObv: ...") — the Ruler is
// OCRE's filing emperor (prefLabel), NOT necessarily the effigy: consecration
// and family coinage ("RIC III Marcus Aurelius 441" = DIVVS ANTONINVS) show
// someone else's portrait. When the effigy matches the ruler, the Obv line
// stays short ("Bust, laureate, draped, right."); when it differs the line
// keeps the name ("Obv: Head of Antoninus Pius, bare, right.").
const normName = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');

// Does a prefLabel segment name the record's mint? Exact equality is not
// enough: uriToLabel expands compound nomisma ids ("heraclea_thracica" ->
// "Heraclea Thracica") while the prefLabel keeps the bare mint ("RIC VII
// Heraclea 97"), so either side containing the other catches the pairing.
// Greek transliterations fold too — nomisma labels the mint "Alexandreia
// Egypt" while the prefLabel reads "RIC VIII Alexandria 53", and the stray
// 'e' defeated the containment check, stripping the mint from the citation
// and leaking it into the Ruler line. "eia" -> "ia" pairs Alexandreia/
// Antiocheia-style spellings with their Latin equivalents.
// Length floor keeps short tokens ("Aq") from matching by accident.
const normMintToken = (s) => String(s || '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/eia/g, 'ia');
function nameMatchesMint(name, mintNorm) {
    const n = normMintToken(name);
    if (!n || !mintNorm) return false;
    if (n === mintNorm) return true;
    if (n.length >= 5 && mintNorm.includes(n)) return true;
    if (mintNorm.length >= 5 && n.includes(mintNorm)) return true;
    return false;
}

function composeObverseDescription(obvDesc, prefLabel, authorityNames = [], mintName = '') {
    // Ruler names come from the prefLabel's emperor segment (the RIC series
    // ruler — for joint reigns that is the numbering emperor alone). The
    // recorded authorities are only a FALLBACK for RIC VI-style mint-filing
    // prefLabels, whose ruler segment is actually the mint ("RIC VI
    // Londinium 71") — those can leave only "Ruler: Londinium".
    const parsed = parsePrefLabel(prefLabel);
    const prefNames = (parsed && parsed.names && parsed.names.length) ? parsed.names : [];
    const mintNorm = normMintToken(mintName);
    const prefRulerNames = prefNames.filter((n) => !nameMatchesMint(n, mintNorm));
    const rulerNames = prefRulerNames.length ? prefRulerNames : authorityNames;
    const text = String(obvDesc || '').trim().replace(/\.$/, '');
    const head = /^(?:(Laureate|Radiate|Draped|Cuirassed)\s+)?([Bb]ust|[Hh]ead|[Pp]ortrait)\s+of\s+([^.]+)$/.exec(text);
    if (!head) {
        const cleanF = rulerNames
            .map((rn) => String(rn).replace(/\([^)]*\)/g, '').trim())
            .filter(Boolean)
            .sort((a, b) => a.length - b.length)[0];
        return [cleanF ? `Ruler: ${cleanF}` : '', text && `Obv: ${text}.`].filter(Boolean).join('\n');
    }

    const parts = head[3].split(',').map((s) => s.trim()).filter(Boolean);
    // Display keeps the full name — regnal numerals are part of it
    // ("Bust of Constantius II"), so Caesar-era coins read correctly.
    const effigy = (parts.shift() || '').trim();
    const effigyCompare = effigy
        .replace(/\s+(the\s+[A-Za-z]+)$/i, '')
        .replace(/\s+[IVX]+$/, '')
        .trim();

    const mods = [];
    if (head[1]) mods.push(head[1].toLowerCase());
    for (const p of parts) {
        const m = p.replace(/,?\s*viewed from.*$/i, '').trim();
        if (m) mods.push(m);
    }

    // Effigy matches the ruler when the normalized names overlap.
    // The prefLabel can drag edition fragments in ("(second edition)
    // Hadrian") — clean them before comparing with the effigy name.
    const cleanLabelName = (rn) => normName(String(rn).replace(/\([^)]*\)/g, '').replace(/^\s*\S+\s+/, '').trim());
    const effigyNorm = normName(effigyCompare);
    const same = effigyNorm && rulerNames.some((rn) => {
        const r = normName(String(rn).replace(/\([^)]*\)/g, '').trim());
        const r2 = normName(String(rn).replace(/\([^)]*\)/g, '').replace(/^\s*\S+\s+/, '').trim());
        return r === effigyNorm || r2 === effigyNorm || (r2.length > 3 && effigyNorm.includes(r2)) || (r.length > 3 && effigyNorm.includes(r));
    });

    const noun = head[2][0].toUpperCase() + head[2].slice(1).toLowerCase();
    const cleanRuler = rulerNames
        .map((rn) => String(rn).replace(/\([^)]*\)/g, '').trim())
        .filter(Boolean)
        .sort((a, b) => a.length - b.length)[0];
    if (same) {
        const plain = [noun, ...mods].filter(Boolean).join(', ');
        return `Ruler: ${cleanRuler || effigy}\nObv: ${plain ? plain + '.' : ''}`.trim();
    }
    const obvBody = `${noun} of ${effigy}${mods.length ? ', ' + mods.join(', ') : ''}`;
    return `Ruler: ${cleanRuler || effigy}\nObv: ${obvBody}.`.trim();
}

// Dataset configs — OCRE and CRRO are sibling numismatics.org
// TypeSeries products with identical JSON-LD shapes; only the base URL,
// source tag and date range differ (CRRO covers the Roman Republic).
const DATASETS = {
    ocre: {
        idPath: 'ocre/id',
        source: 'OCRE',
        label: 'OCRE',
    },
    crro: {
        idPath: 'crro/id',
        source: 'CRRO',
        label: 'CRRO',
    },
    // HRC family (Seleucids / Ptolemies / Macedon / Antigonids) — same
    // Numishare TypeSeries shape as OCRE/CRRO, one row per sub-dataset.
    sco: {
        idPath: 'sco/id',
        source: 'SCO',
        label: 'SCO',
    },
    pella: {
        idPath: 'pella/id',
        source: 'PELLA',
        label: 'PELLA',
    },
    pco: {
        idPath: 'pco/id',
        source: 'PCO',
        label: 'PCO',
    },
    agco: {
        idPath: 'agco/id',
        source: 'AGCO',
        label: 'AGCO',
    },
};

// Republic types are filed by moneyer, not emperor — the obverse block leads
// with the Issuer line ("Issuer: Sulla") followed by the raw CRRO obverse
// description under "Obv:". No Ruler line: republic portraits are deities
// (Roma, Janus) and would read as wrong rulers.
function composeRepublicObverse(issuerLabel, obvDesc) {
    const text = String(obvDesc || '').trim();
    return [
        issuerLabel ? `Issuer: ${issuerLabel}` : '',
        text ? `Obv: ${text}` : '',
    ].filter(Boolean).join('\n');
}

// HRC royal coinage: the king is the ruler (nmo:hasAuthority — the record has
// no moneyer), falling back to issuer when a dataset files one. Obverse
// description rides under "Obv:" like the other datasets.
function composeRoyalObverse(authorityLabel, issuerLabel, obvDesc) {
    const ruler = String(authorityLabel || issuerLabel || '').trim();
    const text = String(obvDesc || '').trim();
    return [
        ruler ? `Ruler: ${ruler}` : '',
        text ? `Obv: ${text}` : '',
    ].filter(Boolean).join('\n');
}

// Nomisma's SPARQL triplestore mirrors every Numishare TypeSeries dataset
// (OCRE, CRRO, SCO, PELLA, PCO, AGCO) — a single-record query is fast and the
// host has proven far steadier than numismatics.org, so it serves as the
// PRIMARY lookup source. The result is synthesized into the same JSON-LD
// @graph shape the numismatics.org parser consumes, so one code path parses
// both sources.
const SPARQL_ENDPOINT = 'https://nomisma.org/query';

// Collect the distinct values of a SPARQL variable across bindings, in order
// of first appearance. Cross-product rows (several authorities × moneyers)
// just repeat values; dedupe restores one clean array per property.
// Blank nodes are skipped: the triplestore exposes them as meaningless ids
// ("b0") while the numismatics.org JSON-LD embeds them without @id/@value,
// so both paths yield an empty label downstream — the bnode values must NOT
// leak into synthesized URIs.
// Returns [{ value, lang }] so language-tagged literals can be picked below.
function collectBindingValues(bindings, name) {
    const seen = new Set();
    const out = [];
    for (const b of bindings) {
        const v = b[name];
        if (!v || v.value == null || v.type === 'bnode') continue;
        if (seen.has(v.value)) continue;
        seen.add(v.value);
        out.push({ value: v.value, lang: v['xml:lang'] || '' });
    }
    return out;
}

// Language-tagged literals (prefLabel, descriptions) may appear in several
// languages in the triplestore — prefer the English one, else the first.
function pickPreferredLang(items) {
    if (!items.length) return null;
    return items.find((i) => i.lang === 'en') || items[0];
}

async function fetchGraphViaSparql(id, dataset) {
    // The triplestore indexes records under plain-http URIs; ids contain no
    // spaces or %-escapes, so the IRI can be inlined verbatim.
    const uri = `http://numismatics.org/${dataset.idPath}/${id}`;
    const query = `PREFIX nmo: <http://nomisma.org/ontology#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?title ?denom ?mat ?auth ?mint ?issuer ?manuf ?start ?end
       ?obvLegend ?obvDesc ?obvPortrait ?revLegend ?revDesc WHERE {
  <${uri}> skos:prefLabel ?title . FILTER(lang(?title) = "en")
  OPTIONAL { <${uri}> nmo:hasDenomination ?denom }
  OPTIONAL { <${uri}> nmo:hasMaterial ?mat }
  OPTIONAL { <${uri}> nmo:hasAuthority ?auth }
  OPTIONAL { <${uri}> nmo:hasMint ?mint }
  OPTIONAL { <${uri}> nmo:hasIssuer ?issuer }
  OPTIONAL { <${uri}> nmo:hasManufacture ?manuf }
  OPTIONAL { <${uri}> nmo:hasStartDate ?start }
  OPTIONAL { <${uri}> nmo:hasEndDate ?end }
  OPTIONAL { <${uri}> nmo:hasObverse ?obv .
    OPTIONAL { ?obv nmo:hasLegend ?obvLegend }
    OPTIONAL { ?obv dcterms:description ?obvDesc }
    OPTIONAL { ?obv nmo:hasPortrait ?obvPortrait } }
  OPTIONAL { <${uri}> nmo:hasReverse ?rev .
    OPTIONAL { ?rev nmo:hasLegend ?revLegend }
    OPTIONAL { ?rev dcterms:description ?revDesc } }
}`;
    // nomisma.org/query rides through flaky capacity windows like its
    // sibling numismatics.org (503s, hung connections) — ride out a bump
    // with one spaced retry instead of failing the whole lookup. HTML
    // responses (Orbeon error page on a malformed/blocked request) and
    // legit empty results (unknown id) are NOT retried.
    const sparqlGet = () => axios.get(SPARQL_ENDPOINT, {
        params: { query, output: 'json' },
        timeout: 15000,
    });
    let data;
    try {
        ({ data } = await sparqlGet());
    } catch (err) {
        const status = err?.response?.status;
        const isNetish = !status || status >= 500;
        if (!isNetish) throw err;
        console.log(`nomisma SPARQL hiccup (status ${status || 'network'}) — retrying once...`);
        await new Promise((r) => setTimeout(r, 2000));
        ({ data } = await sparqlGet());
    }
    const bindings = (data && data.results && data.results.bindings) || [];
    if (!bindings.length) return null;
    return buildGraphFromBindings(uri, bindings);
}

// Synthesize the JSON-LD @graph for ONE type from SPARQL bindings — used by
// the live single-record lookup above AND by scripts/exportNomismaCache.js,
// which batches pages and groups rows by id before calling this per record.
// One synthesis for both paths = zero parser drift between cache and live.
function buildGraphFromBindings(uri, bindings) {
    const graph = [];

    // Type node — URIs stay bare {@id} objects exactly like the numismatics.org
    // JSON-LD (labels are derived downstream via uriToLabel, so no joins with
    // the concepts' prefLabels are needed).
    const title = pickPreferredLang(collectBindingValues(bindings, 'title'));
    const typeNode = { '@id': uri };
    if (title) typeNode['skos:prefLabel'] = [{ '@value': title.value, '@language': 'en' }];
    for (const [prop, name] of [
        ['nmo:hasDenomination', 'denom'],
        ['nmo:hasMaterial', 'mat'],
        ['nmo:hasAuthority', 'auth'],
        ['nmo:hasMint', 'mint'],
        ['nmo:hasIssuer', 'issuer'],
        ['nmo:hasManufacture', 'manuf'],
    ]) {
        const uris = collectBindingValues(bindings, name);
        if (uris.length) typeNode[prop] = uris.map((u) => ({ '@id': u.value }));
    }
    for (const [prop, name] of [['nmo:hasStartDate', 'start'], ['nmo:hasEndDate', 'end']]) {
        const v = collectBindingValues(bindings, name);
        if (v.length) typeNode[prop] = [{ '@value': v[0].value }];
    }
    graph.push(typeNode);

    // Obverse/reverse nodes — present only when the record has one.
    const obvParts = {
        'nmo:hasLegend': collectBindingValues(bindings, 'obvLegend').map((i) => ({ '@value': i.value })),
        'dcterms:description': (() => {
            const d = pickPreferredLang(collectBindingValues(bindings, 'obvDesc'));
            return d ? [{ '@value': d.value, '@language': 'en' }] : [];
        })(),
        'nmo:hasPortrait': collectBindingValues(bindings, 'obvPortrait').map((u) => ({ '@id': u.value })),
    };
    if (Object.values(obvParts).some((arr) => arr.length)) {
        graph.push({ '@id': `${uri}#obverse`, ...obvParts });
    }
    const revParts = {
        'nmo:hasLegend': collectBindingValues(bindings, 'revLegend').map((i) => ({ '@value': i.value })),
        'dcterms:description': (() => {
            const d = pickPreferredLang(collectBindingValues(bindings, 'revDesc'));
            return d ? [{ '@value': d.value, '@language': 'en' }] : [];
        })(),
    };
    if (Object.values(revParts).some((arr) => arr.length)) {
        graph.push({ '@id': `${uri}#reverse`, ...revParts });
    }
    return graph;
}

async function getOcreDetailsJSON(ocreId, datasetName = 'ocre') {
    const id = String(ocreId).trim();
    const dataset = DATASETS[datasetName] || DATASETS.ocre;

    // numismatics.org has flaky capacity windows (503s, hung connections) —
    // ride out a bump with one spaced retry instead of failing the lookup.
    const fetchNumismatics = async (url) => {
        try {
            return await axios.get(url, {
                headers: { 'Accept': 'application/ld+json' },
                timeout: 25000,
            });
        } catch (err) {
            const status = err?.response?.status;
            const isNetish = !status || status >= 500;
            if (!isNetish) throw err;
            console.log(`numismatics.org hiccup (status ${status || 'network'}) — retrying once...`);
            return await axios.get(url, {
                headers: { 'Accept': 'application/ld+json' },
                timeout: 25000,
            });
        }
    };

    // Cache-first: the local typeSeriesCache mirrors the triplestore (see
    // scripts/exportNomismaCache.js), so a populated index answers in ~1ms
    // with zero dependence on the flaky upstream hosts. Reads are skipped
    // when Mongo isn't connected (readyState !== 1) so lookups degrade to
    // the live sources instead of stalling on buffering timeouts.
    let graph = null;
    if (mongoose.connection.readyState === 1) {
        try {
            const cached = await TypeSeriesCache.findOne({ dataset: datasetName, id }).lean();
            if (cached && cached.graph) {
                graph = cached.graph;
                console.log(`${dataset.label} ${id} resolved from typeSeriesCache`);
            }
        } catch (err) {
            console.log(`typeSeriesCache read failed (${err.message}) — live lookup`);
        }
    }

    // Primary live source: Nomisma's SPARQL triplestore (fast, dependable
    // host). An empty result (type not mirrored) or endpoint error falls back
    // to the numismatics.org JSON-LD record, which also keeps its friendly
    // 404 path.
    if (!graph) {
        try {
            graph = await fetchGraphViaSparql(id, dataset);
            if (graph) console.log(`${dataset.label} ${id} resolved via Nomisma SPARQL`);
        } catch (err) {
            console.log(`Nomisma SPARQL lookup failed (${err.message}) — falling back to numismatics.org`);
        }
    }
    // Self-healing: anything resolved live gets written back so the next
    // lookup answers from the cache. Fire-and-forget — a cache write must
    // never fail or slow the response.
    if (graph && mongoose.connection.readyState === 1) {
        TypeSeriesCache.updateOne(
            { dataset: datasetName, id },
            { $set: { graph, updatedAt: new Date() } },
            { upsert: true }
        ).catch((err) => console.log(`typeSeriesCache write failed (${err.message})`));
    }

    try {
        if (!graph) {
            console.log(`Fetching ${dataset.label} data for ID:`, id);
            const url = `https://numismatics.org/${dataset.idPath}/${encodeURIComponent(id)}.jsonld`;
            const res = await fetchNumismatics(url);
            graph = res.data['@graph'];
        }
        if (!graph || !Array.isArray(graph)) {
            return { error: 'Invalid OCRE response: no @graph array' };
        }

        // The first node is the coin type; find obverse and reverse nodes by #obverse/#reverse
        const typeNode = graph.find(n => n['@id'] && !n['@id'].includes('#'));
        const obvNode = graph.find(n => n['@id'] && n['@id'].includes('#obverse'));
        const revNode = graph.find(n => n['@id'] && n['@id'].includes('#reverse'));

        if (!typeNode) {
            return { error: 'Coin type node not found in OCRE response' };
        }

        // Extract label
        const prefLabel = typeNode['skos:prefLabel']?.find(l => l['@language'] === 'en')?.['@value']
            || typeNode['skos:prefLabel']?.[0]?.['@value']
            || id;

        // Extract URIs to labels
        const getFirst = (arr) => Array.isArray(arr) && arr.length > 0 ? arr[0] : null;
        const getUri = (arr) => {
            const v = getFirst(arr);
            return v?.['@id'] || '';
        };
        const getLabel = (arr) => {
            const v = getFirst(arr);
            if (!v) return '';
            if (v['@value']) return v['@value'];
            if (v['@id']) return uriToLabel(v['@id']);
            return '';
        };

        const denomUri = getUri(typeNode['nmo:hasDenomination']);
        const denomLabel = getLabel(typeNode['nmo:hasDenomination']);
        const materialAbbr = uriToMaterialAbbr(getUri(typeNode['nmo:hasMaterial']));
        const startValue = getFirst(typeNode['nmo:hasStartDate'])?.['@value'];
        // Non-committal denomination slugs (nomisma "uncertain_value" & co.)
        // contribute nothing after the material symbol — "Æ Uncertain Value"
        // reads worse than the plain Æ. Bare symbol (or nothing) it is.
        const denomination = composeDenomination(denomUri, denomLabel, materialAbbr, startValue);

        // The emperor belongs in the notes, not the citation — strip it from
        // the reference (e.g. "RIC V Saloninus 36" -> "RIC V 36", "RIC IV
        // Philip I 53" -> "RIC IV 53"). Sources of the name to strip:
        //   1. EVERY authority label (joint reigns list several), and
        //   2. the prefLabel's own emperor segment (junior emperors carry
        //      their senior co-rulers as authorities — Saloninus's are
        //      Valerian and Gallienus — so the prefLabel is the only place
        //      his name actually appears).
        const authorities = typeNode['nmo:hasAuthority'] || [];
        const authorityLabels = (Array.isArray(authorities) ? authorities : [authorities])
            .map((a) => (a && typeof a === 'object' ? (a['@value'] || uriToLabel(a['@id'])) : a))
            .filter(Boolean);
        const parsedLabel = parsePrefLabel(prefLabel);
        const mintLabel = getLabel(typeNode['nmo:hasMint']);
        const issuerLabel = getLabel(typeNode['nmo:hasIssuer']);
        // RIC VI-style prefLabels carry a MINT in the emperor segment
        // ("RIC VI Siscia 146") — the mint belongs on the citation, so
        // never strip a segment that names the record's mint. (normMintToken
        // applies the Greek-transliteration fold on both sides.)
        const mintName = normMintToken(mintLabel);
        const namesToStrip = [...((parsedLabel && parsedLabel.names) || [])]
            .filter((name) => !nameMatchesMint(name, mintName));
        let reference = prefLabel;
        for (const name of new Set([...authorityLabels, ...namesToStrip])) {
            const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            reference = reference.replace(new RegExp(`\\s*${escaped}\\s*`, 'gi'), ' ');
        }
        // Orphaned conjunctions/punctuation left by the stripped names
        // ("Valerian and Gallienus" -> " and "), then tidy whitespace.
        reference = reference
            .replace(/\s*\b(?:and|&)\b\s*/gi, ' ')
            .replace(/\s+,/g, ',')
            .replace(/\s{2,}/g, ' ')
            .trim();
            reference = abbreviateEditions(reference);
            reference = simplifyReference(datasetName, reference);

            const features = {
            ocreId: id,
            title: prefLabel,
            reference,
            denomination: denomination,
            issuer: issuerLabel,
            authority: getLabel(typeNode['nmo:hasAuthority']),
            mint: (() => {
                const m = getLabel(typeNode['nmo:hasMint']);
                return /^uncertain/i.test(m) ? 'Unknown' : m;
            })(),
            material: getLabel(typeNode['nmo:hasMaterial']),
            manufacture: getLabel(typeNode['nmo:hasManufacture']),
            dateRange: formatDateRange(
                getFirst(typeNode['nmo:hasStartDate'])?.['@value'],
                getFirst(typeNode['nmo:hasEndDate'])?.['@value']
            ),
            year: formatDateRange(
                getFirst(typeNode['nmo:hasStartDate'])?.['@value'],
                getFirst(typeNode['nmo:hasEndDate'])?.['@value']
            ),
            // Obverse composition per dataset family: ruler/effigy-aware for
            // OCRE, moneyer-led for CRRO, king-led for the HRC datasets.
            obverseLegend: getLabel(obvNode?.['nmo:hasLegend']),
            obverseDescription: getLabel(obvNode?.['dcterms:description']),
            obverseText: (() => {
                // Description-less obverses fall back by data richness:
                // many OCRE types (RIC V Lugdunum joint reigns) carry only
                // the legend — nmo:hasPortrait records the DEPICTED person
                // explicitly when description is absent. The portrait line
                // is composed directly (NOT through the head parser — its
                // same-name branch would strip the effigy and leave a bare
                // "Obv: Portrait.").
                let obvDesc = getLabel(obvNode?.['dcterms:description']);
                if (!obvDesc) {
                    const portrait = getLabel(obvNode?.['nmo:hasPortrait']);
                    if (portrait) {
                        const rulerClean = [prefLabel]
                            .map((pl) => (parsePrefLabel(pl)?.names || []))
                            .flat()
                            .filter((n) => {
                                const mn = normMintToken(mintLabel);
                                return !mn || String(n).toLowerCase().replace(/[^a-z]/g, '') !== mn;
                            })
                            .map((n) => String(n).replace(/\([^)]*\)/g, '').trim())
                            .filter(Boolean)
                            .sort((a, b) => a.length - b.length)[0];
                        return [rulerClean ? `Ruler: ${rulerClean}` : '', `Obv: Portrait of ${portrait}.`]
                            .filter(Boolean).join('\n');
                    }
                }
                if (!obvDesc) obvDesc = getLabel(obvNode?.['nmo:hasLegend']);
                if (datasetName === 'crro') {
                    return composeRepublicObverse(issuerLabel, obvDesc);
                }
                if (['sco', 'pella', 'pco', 'agco'].includes(datasetName)) {
                    return composeRoyalObverse(
                        getLabel(typeNode['nmo:hasAuthority']),
                        issuerLabel,
                        obvDesc
                    );
                }
                return composeObverseDescription(obvDesc, prefLabel, authorityLabels, mintLabel);
            })(),
            // Reverse
            reverseLegend: getLabel(revNode?.['nmo:hasLegend']),
            reverseDescription: getLabel(revNode?.['dcterms:description']),
            // Source
            source: dataset.source,
        };

            console.log(`${dataset.label} features extracted:`, features.title);

            // Enrich with RSC/BMC cross-references from the local WildWinds
            // concordance (swept into the `concordances` collection) — OCRE
            // only; the concordance is RIC-era and never has RRC entries.
            // Label convention: RSC line, BMC line, then the RIC citation.
            // Missing concordance leaves the reference unchanged.
            if (datasetName === 'ocre') {
                const concordance = await findConcordance(id, prefLabel);
                if (concordance) {
                    const lines = [];
                    if (concordance.rsc.length) lines.push(`RSC ${concordance.rsc[0]}`);
                    // Sear is a fallback when BMC is missing (Sear's numbering
                    // lumps RIC variants, so BMC/RSC stay preferred).
                    if (concordance.bmc.length) lines.push(`BMC ${concordance.bmc[0]}`);
                    else if (concordance.sear.length) lines.push(`Sear ${concordance.sear[0]}`);
                    if (lines.length) {
                        features.reference = [...lines, reference].join('\n');
                        // Provenance for the frontend — lets the user one-click the
                        // WildWinds entry and verify the cross-references.
                        features.concordance = {
                            rsc: concordance.rsc[0] || null,
                            bmc: concordance.bmc[0] || null,
                            sear: concordance.sear[0] || null,
                            sourceUrl: concordance.sourceUrl,
                        };
                    }
                }
            }

            return features;

    } catch (err) {
        if (err.response) {
            const status = err.response.status;
            console.error(`${dataset.label} API Error: ${status}`);
            if (status === 404) {
                return { error: `${dataset.label} record "${id}" was not found. Check the identifier and try again.`, status: 404 };
            }
            return { error: `${dataset.label} API returned an error (${status}).`, status };
        }
        console.error(`${dataset.label} API Connection Error:`, err.message);
        return { error: `Failed to connect to ${dataset.label}. Please check your connection and try again.` };
    }
}

module.exports.getOcreDetailsJSON = getOcreDetailsJSON;
module.exports.composeObverseDescription = composeObverseDescription;
module.exports.fetchGraphViaSparql = fetchGraphViaSparql;
module.exports.buildGraphFromBindings = buildGraphFromBindings;
module.exports.DATASETS = DATASETS;
module.exports.composeDenomination = composeDenomination;
module.exports.uriToMaterialAbbr = uriToMaterialAbbr;
module.exports.formatDateRange = formatDateRange;
module.exports.SPARQL_ENDPOINT = SPARQL_ENDPOINT;