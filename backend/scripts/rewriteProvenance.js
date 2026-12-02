// One-off (2026-11-21): rewrite ALL provenance entries into Mark's unified
// format with YYYY-MON-DD dates:
//   Acq'd <YYYY-MON-D> (<price> <CURR>) by Mark Dennis from <source> [lot]
//
// Safety (Mark's hard rules):
//   - dry-run default; --apply to write
//   - run scripts/backupBeforeWrite.js with the same ids BEFORE --apply
//   - a record is only updated if its current provenance still equals the
//     expected "from" value (guards against edits made since this map was
//     written); mismatches are reported and skipped.
//
// Reads MONGODB_URI from the environment (repo .env as fallback).

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { MongoClient, ObjectId } = require('mongodb');

const SV = 'Savoca Numismatik, 346th Weekly Blue Auction, lot ';

// _id -> { from: exact current value required, to: new value }
const MAP = {
    // eBay purchases
    '6a70f48af6625226a5422fff': { // Domitian ric.2_1(2).dom.689
        from: 'cbeachfan (eBay) - 12-JUN-2012 (18.60 USD)',
        to: "Acq'd 2012-JUN-12 (18.60 USD) by Mark Dennis from cbeachfan (eBay)",
    },
    '6a73e1720c11aa0755e7918f': { // Marcus Aurelius ric.3.m_aur.441
        from: 'moneywebshop (eBay:  270976842906) \n - 25-MAY-2012 (41.27 USD) MGMD',
        to: "Acq'd 2012-MAY-25 (41.27 USD) by Mark Dennis from moneywebshop (eBay: 270976842906)",
    },
    '6a8b96bc9cca173d0030e4be': { // Postumus ric.5.post.59
        from: 'failla_numismatics_inc (ebay: 330896000353)\n- 01-APR-2013 (52.00 USD) - MGMD',
        to: "Acq'd 2013-APR-1 (52.00 USD) by Mark Dennis from Failla Numismatics Inc (eBay: 330896000353)",
    },
    '6ac111bc63db5d54438129a3': { // Hadrian ric.2_3(2).hdn.855
        from: 'moneywebshop (eBay: 110879437012) \n 25-MAY-2012 (66.50 USD)',
        to: "Acq'd 2012-MAY-25 (66.50 USD) by Mark Dennis from moneywebshop (eBay: 110879437012)",
    },
    '6ac113ef63db5d54438129ba': { // Gordian III ric.4.gor_iii.92
        from: 'rslall (eBay) - 14-JUL-2012 (32.99 USD)',
        to: "Acq'd 2012-JUL-14 (32.99 USD) by Mark Dennis from rslall (eBay)",
    },
    '6ac116de63db5d54438129c7': { // Septimius Severus ric.4.ss.560_denarius
        from: 'zaobdog (eBay) - 14-JUL-2012 (23.51 USD)',
        to: "Acq'd 2012-JUL-14 (23.51 USD) by Mark Dennis from zaobdog (eBay)",
    },
    '6ac1420963db5d54438129e3': { // Severus Alexander ric.4.sa.48
        from: 'moneywebshop (eBay: 110879405451)\n- 25-MAY-2012 (33.27 USD)',
        to: "Acq'd 2012-MAY-25 (33.27 USD) by Mark Dennis from moneywebshop (eBay: 110879405451)",
    },
    // Dealers
    '6a7a7dd6a43e4ebb1eb60b03': { // Commodus ric.3.com.169
        from: 'Oleksandr Oliynyk (dealer) - 11-JUL-2026 (26.00 USD)',
        to: "Acq'd 2026-JUL-11 (26.00 USD) by Mark Dennis from Oleksandr Oliynyk (dealer)",
    },
    '6ab83262ce0eeae0590d4573': { // Saloninus ric.5.sals.36
        from: 'SC Ancients (SKU: 1014) by Mark Dennis\n- 4-AUG-2026 (100.00 CAD)',
        to: "Acq'd 2026-AUG-4 (100.00 CAD) by Mark Dennis from SC Ancients (dealer, SKU 1014)",
    },
    '6ab9739275043516ef94feee': { // Philip I ric.4.ph_i.53
        from: 'SC Ancients (SKU: 239) by Mark Dennis\n- 4-AUG-2026 (55.00 CAD)',
        to: "Acq'd 2026-AUG-4 (55.00 CAD) by Mark Dennis from SC Ancients (dealer, SKU 239)",
    },
    '6abd8317ca80e3c0c1c3beae': { // Philip I ric.4.ph_i.8
        from: 'SC Ancients (SKU: 194) by Mark Dennis\n- 4-AUG-2026 (65.00 CAD)',
        to: "Acq'd 2026-AUG-4 (65.00 CAD) by Mark Dennis from SC Ancients (dealer, SKU 194)",
    },
    '6acbf4708b0f17b86b2ab75d': { // Gallienus ric.5.gall(1).18
        from: "Acq'd 11-OCT-2026 (60.00 CAD) by Mark Dennis from Damien Belanger (dealer)",
        to: "Acq'd 2026-OCT-11 (60.00 CAD) by Mark Dennis from Damien Belanger (dealer)",
    },
    // Savoca 346th Weekly Blue Auction, Munich 2026-OCT-24
    '6af67b47f44176046da33226': { from: 'Savoca Numismatik Blue Auction 346 (lot# 353)\n-24-OCT-2026 (48.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (48.00 EUR) by Mark Dennis from " + SV + '353' },
    '6af8832ce9d18043b8c89684': { from: 'Savoca Numismatik Blue Auction 346 (lot# 384)\n-24-OCT-2026 (22.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (22.00 EUR) by Mark Dennis from " + SV + '384' },
    '6af8b22e0dbaa63665f99f61': { from: 'Savoca Numismatik Blue Auction 346 (lot# 387)\n-24-OCT-2026 (22.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (22.00 EUR) by Mark Dennis from " + SV + '387' },
    '6af67dedf44176046da33263': { from: 'Savoca Numismatik Blue Auction 346 (lot# 411)\n-24-OCT-2026 (9.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (9.00 EUR) by Mark Dennis from " + SV + '411' },
    '6af8be170dbaa63665f99fb6': { from: 'Savoca Numismatik Blue Auction 346 (lot# 431)\n-24-OCT-2026 (12.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (12.00 EUR) by Mark Dennis from " + SV + '431' },
    '6af88504e9d18043b8c89697': { from: 'Savoca Numismatik Blue Auction 346 (lot# 432)\n-24-OCT-2026 (14.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (14.00 EUR) by Mark Dennis from " + SV + '432' },
    '6af678f5f44176046da33205': { from: 'Savoca Numismatik Blue Auction 346 (lot# 454)\n-24-OCT-2026 (42.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (42.00 EUR) by Mark Dennis from " + SV + '454' },
    '6af8b7e10dbaa63665f99f8b': { from: 'Savoca Numismatik Blue Auction 346 (lot# 541)\n-24-OCT-2026 (7.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (7.00 EUR) by Mark Dennis from " + SV + '541' },
    '6af8a3080dbaa63665f99f0c': { from: 'Savoca Numismatik Blue Auction 346 (lot# 564)\n-24-OCT-2026 (7.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (7.00 EUR) by Mark Dennis from " + SV + '564' },
    '6af8ac070dbaa63665f99f28': { from: 'Savoca Numismatik Blue Auction 346 (lot# 607)\n-24-OCT-2026 (8.00 EUR) MGMD', to: "Acq'd 2026-OCT-24 (8.00 EUR) by Mark Dennis from " + SV + '607' },
};

async function main() {
    const apply = process.argv.includes('--apply');
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('MONGODB_URI is not set');
        process.exit(1);
    }

    const client = new MongoClient(uri);
    await client.connect();
    const coins = client.db().collection('coins');
    const ids = Object.keys(MAP).map((id) => new ObjectId(id));
    const docs = await coins.find(
        { _id: { $in: ids } },
        { projection: { _id: 1, ocreId: 1, provenance: 1 } }
    ).toArray();

    let changed = 0, mismatched = 0;
    for (const id of Object.keys(MAP)) {
        const { from, to } = MAP[id];
        const c = docs.find((d) => d._id.toString() === id);
        if (!c) {
            console.log(`MISSING ${id} — not in coins collection!`);
            mismatched++;
            continue;
        }
        if (c.provenance === to) {
            console.log(`ALREADY ${id} (${c.ocreId}) — target text already in place`);
            continue;
        }
        if (c.provenance !== from) {
            console.log(`MISMATCH ${id} (${c.ocreId}) — current is ${JSON.stringify(c.provenance)}, expected ${JSON.stringify(from)}; SKIPPED`);
            mismatched++;
            continue;
        }
        console.log(`${apply ? 'Setting' : 'Would set'} ${id} (${c.ocreId})`);
        console.log(`  from: ${JSON.stringify(c.provenance)}`);
        console.log(`  to:   ${JSON.stringify(to)}`);
        if (apply) {
            const r = await coins.updateOne({ _id: c._id }, { $set: { provenance: to } });
            if (r.modifiedCount) changed++;
        }
    }
    console.log(apply ? `Updated ${changed}, skipped ${mismatched}.` : `Dry run: ${Object.keys(MAP).length - mismatched} would change, ${mismatched} skipped/missing. Rerun with --apply after snapshot.`);
    await client.close();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
