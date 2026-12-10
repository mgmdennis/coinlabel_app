#!/usr/bin/env node
// ocreLookup.js — resolve RIC citations / WildWinds rows / bare ids to OCRE ids
// from the LOCAL typeSeriesCache mirror (no nomisma/numismatics needed).
//
// Usage:
//   node scripts/ocreLookup.js "Tacitus RIC V (1) 167"        # ruler + citation
//   node scripts/ocreLookup.js "Trajan Decius RIC 21b"        # suffix letters attach (no space)
//   node scripts/ocreLookup.js "Rome RIC VII 30"              # mint + citation (VII titles carry the mint)
//   node scripts/ocreLookup.js --ww https://www.wildwinds.com/coins/ric/aurelian/i.html "RIC 62, T"
//   node scripts/ocreLookup.js ric.5.aur.62                   # bare id: show the cached record
//
// Notes:
//   - Officina letters / "var" / "(2)" after the number are display details —
//     they never change the OCRE id; the tool notes them but ignores them.
//   - Suffix letters attach directly to the number in OCRE ids (21B, not "21, B").
//   - If a match is ambiguous the tool lists every candidate with mint, year
//     and legends so you can pick.

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const { MongoClient } = require('mongodb');
const axios = require('axios');
const { composeDenomination, uriToMaterialAbbr } = require('../controllers/ocreController');

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
// OCRE slugs uriToLabel can't expand — title text fills most, but portrait
// matching needs these for the awkward ones (mostly RIC VII-era slugs).
const SLUG_ALIAS = {
    ss: 'septimius severus', crl: 'geta', 'gor_iii': 'gordian iii',
    'ph_i': 'philip i', 'ph_ii': 'philip ii', pn: 'pescennius niger',
    sa: 'severus alexander', el: 'elagabalus', mx: 'maximinus thrax',
    'gall(2)': 'gallienus', sals: 'saloninus', 'tr_d': 'trajan decius',
    ta: 'tacitus',
};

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

// Parse a citation: returns { rulerText, volume, number, suffix } or null.
// Suffix only counts when attached to the number ("21b"); a spaced letter
// ("62 T") is officina noise.
function parseCitation(raw) {
    const text = String(raw).trim();
    const ric = /\bRIC\b/i.exec(text);
    if (!ric) return null;
    const rulerText = text.slice(0, ric.index).replace(/[,;:.\s]+$/, '').trim();
    const rest = text.slice(ric.index);
    const volM = /\bRIC\s*VOL\.?\s*([IVX]+)\b|\bRIC\s*([IVX]+)\b/i.exec(rest);
    const volume = volM ? ROMAN[(volM[1] || volM[2] || '').toUpperCase()] || null : null;
    const numM = /\d{1,4}[A-Za-z]?(?=[\s,.)]|$)/.exec(
        rest.replace(/^\s*RIC\s*(?:VOL\.?\s*)?[IVX]+/i, '').replace(/^\s*\(\s*[12]\s*\)|^\s*\.\s*[12]\s*/, '')
    );
    if (!numM) return { rulerText, volume, number: null, suffix: '' };
    const number = parseInt(numM[0], 10);
    const suffix = /[A-Za-z]$/.test(numM[0]) ? numM[0].slice(-1).toUpperCase() : '';
    return { rulerText, volume, number, suffix };
}

// Extract fields from a cached @graph doc.
function graphFields(doc) {
    const type = (doc.graph || []).find(n => n['@id'] && !String(n['@id']).includes('#')) || {};
    const obv = (doc.graph || []).find(n => String(n['@id'] || '').includes('#obverse')) || {};
    const rev = (doc.graph || []).find(n => String(n['@id'] || '').includes('#reverse')) || {};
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
    // Ruler given without numeral ("constantine") matches "constantine i/ii"
    if (f.portrait && fold(f.portrait).split(' ')[0] === r) return true;
    return false;
}

function volumeMatch(f, volume) {
    if (!volume) return true;
    return new RegExp(`\\bRIC ${Object.keys(ROMAN).find(k => ROMAN[k] === volume)}\\b`).test(f.title);
}

function mintMatch(f, mint) {
    if (!mint) return true;
    return fold(f.title).includes(fold(mint)) || fold(f.mint).includes(fold(mint));
}

function show(f, extra) {
    console.log(`  id      : ${f.id}`);
    console.log(`  title   : ${f.title}`);
    console.log(`  mint    : ${f.mint || '?'} | year: ${f.year || '?'} | denom: ${f.denom || '?'}`);
    if (f.obvLegend) console.log(`  obv     : ${f.obvLegend}`);
    if (f.revLegend) console.log(`  rev     : ${f.revLegend}`);
    if (extra) console.log(`  note    : ${extra}`);
    console.log(`  uri     : https://numismatics.org/ocre/id/${f.id}`);
}

async function searchCitation(coll, raw) {
    const c = parseCitation(raw);
    if (!c || !c.number) {
        console.log(`Could not parse a RIC citation from: "${raw}"`);
        console.log('Try: "Tacitus RIC V (1) 167" or "Trajan Decius RIC 21b".');
        return;
    }
    const docs = await coll.find({ id: new RegExp(`\\.${c.number}[A-Z]*$`) }).toArray();
    let cands = docs.map(d => ({ d, f: { ...graphFields(d), id: d.id } }))
        .filter(x => rulerMatch(x.f, c.rulerText) && volumeMatch(x.f, c.volume));

    // A leading word that is not the ruler may be the mint ("Rome RIC VII 30").
    if (!cands.length && c.rulerText) {
        cands = docs.map(d => ({ d, f: { ...graphFields(d), id: d.id } }))
            .filter(x => mintMatch(x.f, c.rulerText) && volumeMatch(x.f, c.volume));
        if (cands.length) console.log(`(matched "${c.rulerText}" as the mint)`);
    }

    if (!cands.length) {
        console.log(`No cached OCRE type matches "${raw}".`);
        console.log(' (New types appear in OCRE occasionally — an app lookup will cache them; rerun after.)');
        return;
    }

    // Suffix preference: exact suffix > bare > suffixed-with-annotation.
    if (c.suffix) {
        const exact = cands.filter(x => x.f.id.toUpperCase().endsWith(`.${c.number}${c.suffix}`));
        const bare = cands.filter(x => x.f.id.toUpperCase().endsWith(`.${c.number}`));
        if (exact.length) cands = exact;
        else if (bare.length) { show1(bare, `base type for RIC ${c.number}${c.suffix} (suffix not digitized)`); return; }
    } else {
        const bare = cands.filter(x => x.f.id.toUpperCase().endsWith(`.${c.number}`));
        if (bare.length) cands = bare;
    }

    if (cands.length === 1) { show1(cands); return; }
    console.log(`Ambiguous — ${cands.length} candidates for "${raw}":`);
    cands.sort((a, b) => a.f.id.localeCompare(b.f.id)).forEach(x => {
        console.log(`  ${x.f.id}  |  ${x.f.title}  |  ${x.f.mint}  |  ${x.f.year}`);
        console.log(`     obv: ${x.f.obvLegend || x.f.obvDesc}  rev: ${x.f.revLegend || x.f.revDesc}`);
    });
}

function show1(cands, note) {
    const list = Array.isArray(cands) ? cands : [cands];
    list.forEach(x => { show(x.f, note); console.log(''); });
}

// --- WildWinds mode: page URL + row id -> OCRE id -------------------------
async function resolveWildwinds(url, rowId) {
    const { data: html } = await axios.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 30000 });
    const rulerHint = decodeURIComponent(url.split('/coins/ric/')[1] || '').split('/')[0]
        .replace(/_+i\.html?$/i, '').replace(/_(I{1,3}|IV|VI{0,3}|IX|X)$/i, '').toLowerCase();

    const rows = [];
    const trs = html.split(/<TR/i).slice(1);
    for (const tr of trs) {
        const tds = [...tr.matchAll(/<T[Dd][^>]*>([\s\S]*?)<\/T[Dd]>/gi)].map(m =>
            m[1].replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim());
        if (tds.length < 2) continue;
        rows.push({ heading: tds[0], desc: tds.reduce((a, b) => (b.length > a.length ? b : a), '') });
    }

    const want = fold(rowId);
    let row = rows.find(r => fold(r.heading) === want)
        || rows.find(r => fold(r.heading).includes(want) || want.includes(fold(r.heading).replace(/\s+/g, '')));
    if (!row) {
        console.log(`Row "${rowId}" not found on that page. Row headings there look like:`);
        rows.slice(0, 8).forEach(r => console.log('   ', r.heading));
        console.log(`   ... (${rows.length} rows total)`);
        return;
    }
    console.log(`Row: ${row.heading}`);
    console.log(`  ${row.desc.slice(0, 180)}`);

    const cit = parseCitation(row.heading) || {};
    if (!cit.number) {
        const m = /RIC[^0-9]*([0-9]{1,4})/.exec(row.desc);
        if (m) { cit.number = parseInt(m[1], 10); cit.suffix = ''; }
    }
    if (!cit.volume) {
        // "RIC V-I, 62" / "RIC V.1 62" / "RIC VII 62" — always take the FIRST
        // roman run after RIC (the part marker follows a dash/dot and must
        // not be read as the volume).
        const m = /\bRIC\s*([IVX]+)/i.exec(row.desc + ' ' + row.heading);
        if (m) cit.volume = ROMAN[m[1].toUpperCase()] || null;
    }
    if (!cit.number) { console.log('Could not parse the RIC number from the row.'); return; }

    const { MongoClient } = require('mongodb');
    const client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    const coll = client.db().collection('typeSeriesCache');
    try {
        const docs = await coll.find({ id: new RegExp(`\\.${cit.number}[A-Z]*$`) }).toArray();
        let cands = docs.map(d => ({ d, f: { ...graphFields(d), id: d.id } }))
            .filter(x => volumeMatch(x.f, cit.volume) && rulerMatch(x.f, rulerHint));

        // Legend-tier matching (same tiers as the browser extension). The
        // obverse legend is the LAST all-caps run before a comma on the obv
        // side (mint prose like "Aurelian Antoninianus. Rome mint. AD
        // 274-275." precedes it); the reverse legend is the first comma run
        // of the rev side.
        const norm = (s) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const obvTxt = (row.desc.split(' / ')[0] || '').toUpperCase();
        const revTxt = (row.desc.split(' / ')[1] || '').toUpperCase();
        const caps = [...obvTxt.matchAll(/([A-Z][A-Z' \-]{2,}?)\s*,/g)];
        const legObv = caps.length ? norm(caps[caps.length - 1][1]) : (/^[A-Z][A-Z' \-]+$/.test(obvTxt.trim()) ? norm(obvTxt.trim()) : '');
        const revLegendM = /^[^,]+/.exec(revTxt);
        const legRev = norm(revLegendM ? revLegendM[0] : '');
        // Tiered narrowing: exact legends > normalized-contains legends (row
        // prose adds words like "dot") > the mint word the row itself names.
        const has = (a, b) => a && (a === b || a.includes(b) || b.includes(a));
        const bothE = cands.filter(x => legObv && legRev && norm(x.f.obvLegend) === legObv && norm(x.f.revLegend) === legRev);
        const revE = cands.filter(x => legRev && norm(x.f.revLegend) === legRev);
        const obvE = cands.filter(x => legObv && norm(x.f.obvLegend) === legObv);
        const bothC = cands.filter(x => has(norm(x.f.obvLegend), legObv) && has(norm(x.f.revLegend), legRev));
        const revC = cands.filter(x => has(norm(x.f.revLegend), legRev));
        const MINTS = 'Arelate|Antioch(?:eia)?|Alexandria|Aquileia|London(?:inium)?|Lugdunum|Nicomedia|Siscia|Sirmium|Serdica|Thessalonica|Treveri|Ticinum|Rome|Cyzicus|Heraclea|Constantinople';
        const mintM = new RegExp(`\\b(${MINTS})\\b`, 'i').exec(row.desc);
        const mintC = mintM ? cands.filter(x => mintMatch(x.f, mintM[1])) : [];

        let picked = null, tier = '';
        for (const [list, label] of [
            [bothE, 'exact obverse+reverse legends'],
            [revE, 'unique reverse legend'],
            [obvE, 'unique obverse legend'],
            [bothC, 'obverse+reverse legends (normalized contains)'],
            [revC, 'reverse legend (normalized contains)'],
            [mintC, 'row mint'],
        ]) {
            if (list.length === 1) { picked = list; tier = label; break; }
        }

        if (!cands.length) { console.log('No cached OCRE type matches this row.'); return; }
        if (picked) { console.log(`Matched via: ${tier}`); show1(picked); return; }
        if (cands.length === 1) { console.log('Matched via: single candidate'); show1(cands); return; }
        console.log(`Ambiguous — ${cands.length} candidates:`);
        cands.sort((a, b) => a.f.id.localeCompare(b.f.id)).forEach(x => console.log(`  ${x.f.id} | ${x.f.title} | obv: ${x.f.obvLegend} | rev: ${x.f.revLegend}`));
    } finally {
        await client.close();
    }
}

// --- bare id mode ----------------------------------------------------------
async function showId(coll, id) {
    const doc = await coll.findOne({ dataset: 'ocre', id });
    if (!doc) { console.log(`${id} is not in the local cache (yet).`); return; }
    show1([{ f: { ...graphFields(doc), id: doc.id } }]);
}

// --- main -------------------------------------------------------------------
(async () => {
    const args = process.argv.slice(2);
    if (!args.length) {
        console.log('Usage:\n  node scripts/ocreLookup.js "Tacitus RIC V (1) 167"\n  node scripts/ocreLookup.js --ww <wildwinds-url> "RIC 62, T"\n  node scripts/ocreLookup.js ric.5.aur.62');
        process.exit(0);
    }
    if (args[0] === '--ww') {
        if (!args[2]) { console.log('Usage: --ww <wildwinds-page-url> "<row heading>"'); process.exit(1); }
        return resolveWildwinds(args[1], args[2]);
    }
    if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set'); process.exit(1); }
    const client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    const coll = client.db().collection('typeSeriesCache');
    try {
        if (/^ric\./i.test(args[0].trim())) return await showId(coll, args[0].trim());
        return await searchCitation(coll, args.join(' '));
    } finally {
        await client.close();
    }
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
