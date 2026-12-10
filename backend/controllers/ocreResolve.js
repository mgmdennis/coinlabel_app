// resolveOcreQuery — turns free-text lookups into OCRE ids against the local
// typeSeriesCache mirror. Powers numistag's citation / WildWinds-row lookup
// (the same logic as the scripts/ocreLookup.js CLI, mongoose-backed).
//
// Accepted inputs:
//   "Tacitus RIC V (1) 167"                 ruler + citation
//   "Rome RIC VII 30"                       mint + citation (VII titles carry the mint)
//   "Trajan Decius RIC 21b"                 attached suffix letters (21B)
//   "<wildwinds-url> <row heading>"         e.g. ".../aurelian/i.html RIC 62, T"
//
// Returns { status:'ok', ocreId, fields } | { status:'ambiguous', candidates }
//        | { status:'none', message }.
// Officina letters / "var" / "(2)" after the number never change the id.

const TypeSeriesCache = require('../models/typeSeriesCache');
const axios = require('axios');
const { composeDenomination, uriToMaterialAbbr } = require('./ocreController');

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
const ROMAN_BY_NUM = Object.fromEntries(Object.entries(ROMAN).map(([k, v]) => [v, k]));
const SLUG_ALIAS = {
    ss: 'septimius severus', crl: 'geta', 'gor_iii': 'gordian iii',
    'ph_i': 'philip i', 'ph_ii': 'philip ii', pn: 'pescennius niger',
    sa: 'severus alexander', el: 'elagabalus', mx: 'maximinus thrax',
    'gall(2)': 'gallienus', sals: 'saloninus', 'tr_d': 'trajan decius',
    ta: 'tacitus',
};
const MINTS = 'Arelate|Antioch(?:eia)?|Alexandria|Aquileia|London(?:inium)?|Lugdunum|Nicomedia|Siscia|Sirmium|Serdica|Thessalonica|Treveri|Ticinum|Rome|Cyzicus|Heraclea|Constantinople';

function fold(s) {
    return String(s || '').toLowerCase().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function uriLabel(uri) {
    if (!uri) return '';
    return String(uri).split('/').pop()
        .replace(/[_-]+/g, ' ')
        .replace(/\(([0-9])\)/g, ' $1 ')
        .trim().toLowerCase();
}

// Suffix only counts when attached to the number ("21b"); a spaced letter
// ("62 T") is officina noise. The number scan strips "RIC + roman + part
// marker" together so "(1)" / ".1" part numbers never read as the citation.
function parseCitation(raw) {
    const text = String(raw).trim();
    const ric = /\bRIC\b/i.exec(text);
    if (!ric) return null;
    const rulerText = text.slice(0, ric.index).replace(/[,;:.\s]+$/, '').trim();
    const rest = text.slice(ric.index);
    const volM = /\bRIC\s*VOL\.?\s*([IVX]+)\b|\bRIC\s*([IVX]+)\b/i.exec(rest);
    const volume = volM ? ROMAN[(volM[1] || volM[2] || '').toUpperCase()] || null : null;
    const stripped = rest.replace(/^\s*RIC\s*(?:VOL\.?\s*)?[IVX]+/i, '').replace(/^\s*\(\s*[12]\s*\)|^\s*\.\s*[12]\s*/, '');
    const numM = /\d{1,4}[A-Za-z]?(?=[\s,.)]|$)/.exec(stripped);
    if (!numM) return { rulerText, volume, number: null, suffix: '' };
    return { rulerText, volume, number: parseInt(numM[0], 10), suffix: /[A-Za-z]$/.test(numM[0]) ? numM[0].slice(-1).toUpperCase() : '' };
}

function graphFields(doc) {
    const graph = doc.graph || [];
    const type = graph.find(n => n['@id'] && !String(n['@id']).includes('#')) || {};
    const obv = graph.find(n => String(n['@id'] || '').includes('#obverse')) || {};
    const rev = graph.find(n => String(n['@id'] || '').includes('#reverse')) || {};
    const first = (a) => (Array.isArray(a) && a.length ? a[0] : null);
    const val = (a) => { const v = first(a); return v && v['@value'] != null ? v['@value'] : ''; };
    const uri = (a) => { const v = first(a); return v && v['@id'] ? v['@id'] : ''; };
    const year = (() => {
        const s = val(type['nmo:hasStartDate']), e = val(type['nmo:hasEndDate']);
        const f = (y) => { const n = parseInt(y, 10); if (isNaN(n)) return ''; return n < 0 ? `${-n} BC` : n < 1000 ? `${n} AD` : `${n}`; };
        if (!s && !e) return '';
        if (!e || s === e) return f(s || e);
        const sn = parseInt(s, 10), en = parseInt(e, 10);
        if (sn >= 0 && en >= 0 && Math.floor(sn / 100) === Math.floor(en / 100) && sn !== en) return `${f(s).replace(' AD', '')}–${en % 100}`;
        return `${f(s)}–${f(e)}`;
    })();
    return {
        ocreId: doc.id,
        title: val(type['skos:prefLabel']),
        mint: uriLabel(uri(type['nmo:hasMint'])),
        year,
        denom: composeDenomination(
            uri(type['nmo:hasDenomination']),
            uriLabel(uri(type['nmo:hasDenomination'])),
            uriToMaterialAbbr(uri(type['nmo:hasMaterial'])),
            val(type['nmo:hasStartDate'])
        ),
        obvLegend: val(obv['nmo:hasLegend']),
        revLegend: val(rev['nmo:hasLegend']),
        obvDesc: val(obv['dcterms:description']),
        revDesc: val(rev['dcterms:description']),
        portrait: uriLabel(uri(obv['nmo:hasPortrait'])),
    };
}

function rulerMatch(f, ruler) {
    if (!ruler) return true;
    const r = fold(ruler);
    if (!r) return true;
    if (fold(f.title).includes(r)) return true;
    if (f.portrait && (f.portrait.includes(r) || (SLUG_ALIAS[f.portrait.replace(/\s+/g, '_')] || '').includes(r))) return true;
    if (f.portrait && fold(f.portrait).split(' ')[0] === r) return true;
    return false;
}

function volumeMatch(f, volume) {
    if (!volume) return true;
    return new RegExp(`\\bRIC ${ROMAN_BY_NUM[volume] || ''}\\b`).test(f.title);
}

function mintMatch(f, mint) {
    if (!mint) return true;
    return fold(f.title).includes(fold(mint)) || fold(f.mint).includes(fold(mint));
}

async function searchByNumber(number) {
    const docs = await TypeSeriesCache.find({ id: new RegExp(`\\.${number}[A-Z]*$`) }).lean();
    return docs.map(d => graphFields(d));
}

async function resolveCitation(raw) {
    const c = parseCitation(raw);
    if (!c || !c.number) {
        return { status: 'none', message: `Could not parse a RIC citation from "${raw}". Try "Tacitus RIC V (1) 167" or "Trajan Decius RIC 21b".` };
    }
    let cands = (await searchByNumber(c.number))
        .filter(f => rulerMatch(f, c.rulerText) && volumeMatch(f, c.volume));

    // A leading word that is not the ruler may be the mint ("Rome RIC VII 30").
    if (!cands.length && c.rulerText) {
        cands = (await searchByNumber(c.number))
            .filter(f => mintMatch(f, c.rulerText) && volumeMatch(f, c.volume));
        if (cands.length) var mintUsed = true;
    }
    if (!cands.length) {
        return { status: 'none', message: `No cached OCRE type matches "${raw}".` };
    }

    if (c.suffix) {
        const exact = cands.filter(f => f.ocreId.toUpperCase().endsWith(`.${c.number}${c.suffix}`));
        const bare = cands.filter(f => f.ocreId.toUpperCase().endsWith(`.${c.number}`));
        if (exact.length) cands = exact;
        else if (bare.length === 1) {
            return { status: 'ok', ocreId: bare[0].ocreId, fields: bare[0], note: `base type for RIC ${c.number}${c.suffix} (suffix not digitized)` };
        } else if (bare.length) cands = bare;
    } else {
        const bare = cands.filter(f => f.ocreId.toUpperCase().endsWith(`.${c.number}`));
        if (bare.length) cands = bare;
    }

    if (cands.length === 1) {
        return { status: 'ok', ocreId: cands[0].ocreId, fields: cands[0], note: mintUsed ? `matched "${c.rulerText}" as the mint` : undefined };
    }
    cands.sort((a, b) => a.ocreId.localeCompare(b.ocreId));
    return { status: 'ambiguous', query: raw, candidates: cands };
}

// --- WildWinds row mode -----------------------------------------------------
function norm(s) { return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

async function resolveWildwindsRow(url, rowId) {
    let html;
    try {
        ({ data: html } = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 30000 }));
    } catch (e) {
        return { status: 'none', message: `Could not fetch that WildWinds page (${e.message}).` };
    }
    const rulerHint = decodeURIComponent(url.split('/coins/ric/')[1] || '').split('/')[0]
        .replace(/_+i\.html?$/i, '').replace(/_(I{1,3}|IV|VI{0,3}|IX|X)$/i, '').toLowerCase();

    const rows = [];
    for (const tr of html.split(/<TR/i).slice(1)) {
        const tds = [...tr.matchAll(/<T[Dd][^>]*>([\s\S]*?)<\/T[Dd]>/gi)].map(m =>
            m[1].replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim());
        if (tds.length < 2) continue;
        rows.push({ heading: tds[0], desc: tds.reduce((a, b) => (b.length > a.length ? b : a), '') });
    }

    const want = fold(rowId);
    let row = rows.find(r => fold(r.heading) === want)
        || rows.find(r => fold(r.heading).includes(want) || want.includes(fold(r.heading).replace(/\s+/g, '')));
    if (!row) {
        return { status: 'none', message: `Row "${rowId}" not found on that page.`, headings: rows.slice(0, 10).map(r => r.heading) };
    }

    const cit = parseCitation(row.heading) || {};
    if (!cit.number) {
        const m = /RIC[^0-9]*([0-9]{1,4})/.exec(row.desc);
        if (m) { cit.number = parseInt(m[1], 10); cit.suffix = ''; }
    }
    if (!cit.volume) {
        // "RIC V-I, 62" — always the FIRST roman run after RIC; the part
        // marker follows a dash/dot and must not be read as the volume.
        const m = /\bRIC\s*([IVX]+)/i.exec(row.desc + ' ' + row.heading);
        if (m) cit.volume = ROMAN[m[1].toUpperCase()] || null;
    }
    if (!cit.number) return { status: 'none', message: 'Could not parse the RIC number from that row.' };

    let cands = (await searchByNumber(cit.number))
        .filter(f => volumeMatch(f, cit.volume) && rulerMatch(f, rulerHint));
    if (!cands.length) return { status: 'none', message: 'No cached OCRE type matches this row.' };

    // The obverse legend is the LAST all-caps run before a comma on the obv
    // side (mint prose precedes it); the reverse legend is the first comma
    // run of the rev side.
    const obvTxt = (row.desc.split(' / ')[0] || '').toUpperCase();
    const revTxt = (row.desc.split(' / ')[1] || '').toUpperCase();
    const caps = [...obvTxt.matchAll(/([A-Z][A-Z' \-]{2,}?)\s*,/g)];
    const legObv = caps.length ? norm(caps[caps.length - 1][1]) : (/^[A-Z][A-Z' \-]+$/.test(obvTxt.trim()) ? norm(obvTxt.trim()) : '');
    const revLegendM = /^[^,]+/.exec(revTxt);
    const legRev = norm(revLegendM ? revLegendM[0] : '');

    const has = (a, b) => a && (a === b || a.includes(b) || b.includes(a));
    const bothE = cands.filter(f => legObv && legRev && norm(f.obvLegend) === legObv && norm(f.revLegend) === legRev);
    const revE = cands.filter(f => legRev && norm(f.revLegend) === legRev);
    const obvE = cands.filter(f => legObv && norm(f.obvLegend) === legObv);
    const bothC = cands.filter(f => has(norm(f.obvLegend), legObv) && has(norm(f.revLegend), legRev));
    const revC = cands.filter(f => has(norm(f.revLegend), legRev));
    const mintM = new RegExp(`\\b(${MINTS})\\b`, 'i').exec(row.desc);
    const mintC = mintM ? cands.filter(f => mintMatch(f, mintM[1])) : [];

    const tiers = [
        [bothE, 'exact obverse+reverse legends'],
        [revE, 'unique reverse legend'],
        [obvE, 'unique obverse legend'],
        [bothC, 'obverse+reverse legends (normalized contains)'],
        [revC, 'reverse legend (normalized contains)'],
        [mintC, 'row mint'],
    ];
    for (const [list, via] of tiers) {
        if (list.length === 1) {
            return { status: 'ok', ocreId: list[0].ocreId, fields: list[0], note: `matched via ${via}` };
        }
    }
    if (cands.length === 1) return { status: 'ok', ocreId: cands[0].ocreId, fields: cands[0], note: 'single candidate' };
    cands.sort((a, b) => a.ocreId.localeCompare(b.ocreId));
    return { status: 'ambiguous', query: rowId, candidates: cands };
}

async function resolveQuery(q) {
    const text = String(q || '').trim();
    if (!text) return { status: 'none', message: 'Nothing to resolve.' };
    const ww = /(https?:\/\/)?(?:www\.)?wildwinds\.com\/\S+/i.exec(text);
    if (ww) {
        const url = ww[0].startsWith('http') ? ww[0] : 'https://' + ww[0];
        const rowId = text.replace(ww[0], '').trim();
        if (!rowId) {
            return { status: 'none', message: 'Add the row heading after the link, e.g. ".../aurelian/i.html RIC 62, T".' };
        }
        return resolveWildwindsRow(url, rowId);
    }
    return resolveCitation(text);
}

module.exports.resolveQuery = resolveQuery;
module.exports.resolveCitation = resolveCitation;
module.exports.resolveWildwindsRow = resolveWildwindsRow;
