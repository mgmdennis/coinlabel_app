// Sweep Nomisma's SPARQL triplestore into the local typeSeriesCache
// collection so app lookups never depend on the flaky upstream hosts
// (nomisma.org/query / numismatics.org — repeated shoddy-uptime windows).
//
// Usage:
//   node scripts/exportNomismaCache.js --dataset=ocre --limit=1   # test slice
//   node scripts/exportNomismaCache.js                            # all six datasets, full
//   node scripts/exportNomismaCache.js --dataset=ocre --force     # re-sweep from the start
//
// RESUMABLE: each dataset starts at the last stored id (keyset pagination,
// FILTER id > last), so an interrupted run picks up where it stopped.
// --force restarts that dataset from the beginning (upserts are idempotent).
// ADDITIVE-ONLY writes: nothing existing is modified or deleted.
//
// Reads MONGODB_URI from the environment (repo .env is loaded as fallback;
// an explicit env var wins) — the db name is printed so you always know
// which database you are writing to.

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const { MongoClient } = require('mongodb');
const axios = require('axios');
const { buildGraphFromBindings, DATASETS, SPARQL_ENDPOINT } = require('../controllers/ocreController');

const PAGE = parseInt(process.argv.find(a => a.startsWith('--page='))?.split('=')[1], 10) || 500;
const LIMIT = parseInt(process.argv.find(a => a.startsWith('--limit='))?.split('=')[1], 10) || 0;
const FORCE = process.argv.includes('--force');
const DATASET_ARG = process.argv.find(a => a.startsWith('--dataset='))?.split('=')[1];
const selected = DATASET_ARG ? DATASET_ARG.split(',').map(s => s.trim()).filter(s => DATASETS[s]) : Object.keys(DATASETS);

// The triplestore indexes records under plain-http numismatics.org URIs.
// afterUri is INCLUSIVE (>=): the boundary record of a full page may have
// been cut mid-rows by LIMIT, so it is deliberately re-fetched on the next
// page and re-upserted complete — overlap is harmless, loss is not.
function pageQuery(dataset, afterUri) {
    return `PREFIX nmo: <http://nomisma.org/ontology#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?id ?title ?denom ?mat ?auth ?mint ?issuer ?manuf ?start ?end
       ?obvLegend ?obvDesc ?obvPortrait ?revLegend ?revDesc WHERE {
  ?id a nmo:TypeSeriesItem .
  FILTER(STRSTARTS(STR(?id), "http://numismatics.org/${dataset.idPath}/"))
  ${afterUri ? `FILTER(STR(?id) >= "${afterUri}")` : ''}
  OPTIONAL { ?id skos:prefLabel ?title . FILTER(lang(?title) = "en") }
  OPTIONAL { ?id nmo:hasDenomination ?denom }
  OPTIONAL { ?id nmo:hasMaterial ?mat }
  OPTIONAL { ?id nmo:hasAuthority ?auth }
  OPTIONAL { ?id nmo:hasMint ?mint }
  OPTIONAL { ?id nmo:hasIssuer ?issuer }
  OPTIONAL { ?id nmo:hasManufacture ?manuf }
  OPTIONAL { ?id nmo:hasStartDate ?start }
  OPTIONAL { ?id nmo:hasEndDate ?end }
  OPTIONAL { ?id nmo:hasObverse ?obv .
    OPTIONAL { ?obv nmo:hasLegend ?obvLegend }
    OPTIONAL { ?obv dcterms:description ?obvDesc }
    OPTIONAL { ?obv nmo:hasPortrait ?obvPortrait } }
  OPTIONAL { ?id nmo:hasReverse ?rev .
    OPTIONAL { ?rev nmo:hasLegend ?revLegend }
    OPTIONAL { ?rev dcterms:description ?revDesc } }
} ORDER BY ?id LIMIT ${PAGE + 80}`;
}

// One page fetch with patient retries — the long sweep will inevitably cross
// flaky windows, and keyset pagination makes every retry cheap.
async function fetchPage(dataset, afterUri) {
    const query = pageQuery(dataset, afterUri);
    const attempts = 3;
    for (let i = 1; i <= attempts; i++) {
        try {
            const { data } = await axios.get(SPARQL_ENDPOINT, {
                params: { query, output: 'json' },
                timeout: 60000,
            });
            return (data && data.results && data.results.bindings) || [];
        } catch (err) {
            const status = err?.response?.status;
            const isNetish = !status || status >= 500 || status === 400;
            console.log(`  page fetch failed (attempt ${i}/${attempts}, status ${status || 'network'}: ${err.message})`);
            if (!isNetish || i === attempts) throw err;
            await new Promise((r) => setTimeout(r, 5000));
        }
    }
    throw new Error('unreachable');
}

// An empty page is NOT automatically "done": under load the endpoint returns
// 200 + zero bindings while throttling (same family as the OCRE browse UI's
// rate-limited empty searches). A COUNT with the same filters separates a
// real end-of-range from a throttled response.
function countQuery(dataset, afterUri) {
    return `PREFIX nmo: <http://nomisma.org/ontology#>
SELECT (COUNT(DISTINCT ?id) AS ?n) WHERE {
  ?id a nmo:TypeSeriesItem .
  FILTER(STRSTARTS(STR(?id), "http://numismatics.org/${dataset.idPath}/"))
  ${afterUri ? `FILTER(STR(?id) >= "${afterUri}")` : ''}
}`;
}

async function remainingCount(dataset, afterUri) {
    const { data } = await axios.get(SPARQL_ENDPOINT, {
        params: { query: countQuery(dataset, afterUri), output: 'json' },
        timeout: 60000,
    });
    const v = data?.results?.bindings?.[0]?.n?.value;
    return v ? parseInt(v, 10) : 0;
}

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('MONGODB_URI is not set');
        process.exit(1);
    }
    let dbName = 'unknown';
    try { dbName = new URL(uri).pathname.replace(/^\//, '') || 'unknown'; } catch (e) { /* keep */ }
    console.log(`Nomisma type-series cache sweep -> db "${dbName}" (datasets: ${selected.join(', ')}, page ${PAGE}${LIMIT ? `, limit ${LIMIT} page(s)/dataset` : ''})`);

    const client = new MongoClient(uri);
    await client.connect();
    const coll = client.db().collection('typeSeriesCache');

    for (const key of selected) {
        const dataset = DATASETS[key];
        const prefix = `http://numismatics.org/${dataset.idPath}/`;
        let afterId = '';
        if (!FORCE) {
            const last = await coll.find({ dataset: key }, { projection: { id: 1 } })
                .sort({ id: -1 }).limit(1).toArray();
            if (last.length) afterId = prefix + last[0].id;
        }
        const cachedCount = await coll.countDocuments({ dataset: key });
        console.log(`\n[${key}] ${dataset.label} — ${cachedCount} already cached, sweeping ${afterId ? `after ${afterId}` : 'from the start'}`);

        let pages = 0;
        let total = cachedCount;
        while (true) {
            console.log(`[${key}] page ${pages + 1} starting at ${afterId || 'start'} ...`);
            let bindings;
            try {
                bindings = await fetchPage(dataset, afterId);
            } catch (err) {
                console.log(`[${key}] ABANDONED after ${pages} page(s) — rerun the script later to resume (keyset remembers). Last error: ${err.message}`);
                break;
            }
            if (!bindings.length) {
                const remaining = await remainingCount(dataset, afterId);
                if (!remaining) { console.log(`[${key}] done — no more records (verified: 0 remaining).`); break; }
                console.log(`[${key}] empty page but COUNT says ${remaining} remain — endpoint throttling; backing off 60s and retrying the same page ...`);
                await new Promise((r) => setTimeout(r, 60000));
                continue;
            }

            // Group cross-product rows (one per optional value) by record URI.
            const byUri = new Map();
            for (const b of bindings) {
                const u = b.id?.value;
                if (!u) continue;
                if (!byUri.has(u)) byUri.set(u, []);
                byUri.get(u).push(b);
            }
            const uris = [...byUri.keys()];

            // When the page hit its row limit, the LAST record's rows may have
            // been cut mid-group — drop it from this page; the next page's
            // inclusive keyset re-fetches it complete.
            const limitHit = bindings.length >= PAGE + 80;
            const writable = limitHit ? uris.slice(0, -1) : uris;
            if (limitHit && writable.length === 0) {
                // Single record spanning the whole page — cannot happen in
                // practice (max ~20 rows/record); bail out loudly instead of
                // looping forever.
                console.log(`[${key}] single-record page larger than limit — stopping dataset.`);
                break;
            }

            const ops = [];
            for (const u of writable) {
                const rows = byUri.get(u);
                const graph = buildGraphFromBindings(u, rows);
                ops.push({
                    replaceOne: {
                        filter: { dataset: key, id: u.slice(prefix.length) },
                        replacement: { dataset: key, id: u.slice(prefix.length), graph, updatedAt: new Date() },
                        upsert: true,
                    },
                });
            }
            if (ops.length) {
                const res = await coll.bulkWrite(ops, { ordered: false });
                total += ops.length;
                console.log(`[${key}] wrote ${ops.length} (total ${total})`);
            }
            pages += 1;

            if (LIMIT && pages >= LIMIT) { console.log(`[${key}] --limit ${LIMIT} reached — stopping dataset.`); break; }
            if (!limitHit) { console.log(`[${key}] done — short page (${uris.length} ids).`); break; }

            const nextAfter = uris[uris.length - 1];
            if (!nextAfter || nextAfter === afterId) { console.log(`[${key}] keyset stalled — stopping dataset.`); break; }
            afterId = nextAfter;
        }
    }

    await client.close();
    console.log('\nSweep finished.');
}

main().catch((err) => { console.error(err); process.exit(1); });
