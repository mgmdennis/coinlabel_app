// One-off: stamp provenance for the Savoca "Blue" 346th Weekly Auction
// (Munich, 24 Oct 2026, invoice 70970) — the 10 single lots.
//
// Format (Mark, 2026-11-21):
//   Savoca Numismatik Blue Auction 346 (lot# <lot>)
//   -24-OCT-2026 (<hammer> EUR) MGMD
//
// NOTE: lot 1134 ("lot of 5 antoniniani", €18) is deliberately NOT mapped —
// an assumed mapping to the five no-provenance antoniniani (post.59,
// tr_g.71 ×2, gall(1).18, pro.187) was WRONG and had to be reverted.
// Wait for Mark to identify the actual coins before stamping them.
//
// Safety: never overwrites an existing provenance; prints before/after.
//
// Usage:
//   node scripts/addSavocaProvenance.js           # dry run
//   node scripts/addSavocaProvenance.js --apply   # write
//
// Reads MONGODB_URI from the environment (repo .env as fallback).

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { MongoClient, ObjectId } = require('mongodb');

// _id -> { lot, price }
const MAP = {
    '6af67b47f44176046da33226': { lot: '353', price: '48.00' },  // Maximinus Thrax denarius
    '6af8832ce9d18043b8c89684': { lot: '384', price: '22.00' },  // Valerian antoninianus
    '6af8b22e0dbaa63665f99f61': { lot: '387', price: '22.00' },  // Gallienus antoninianus (Antioch, zoo/tripod)
    '6af67dedf44176046da33263': { lot: '411', price: '9.00' },   // Claudius II Gothicus antoninianus
    '6af8be170dbaa63665f99fb6': { lot: '431', price: '12.00' },  // Tetricus I, Cologne
    '6af88504e9d18043b8c89697': { lot: '432', price: '14.00' },  // Tetricus I, Treveri
    '6af678f5f44176046da33205': { lot: '454', price: '42.00' },  // Diocletian antoninianus, Antioch
    '6af8b7e10dbaa63665f99f8b': { lot: '541', price: '7.00' },   // Constantine I follis, Treveri
    '6af8a3080dbaa63665f99f0c': { lot: '564', price: '7.00' },   // Galerius radiatus, Cyzicus
    '6af8ac070dbaa63665f99f28': { lot: '607', price: '8.00' },   // Arcadius follis, Cyzicus
};

function provenanceText(entry) {
    return `Savoca Numismatik Blue Auction 346 (lot# ${entry.lot})\n-24-OCT-2026 (${entry.price} EUR) MGMD`;
}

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
        { projection: { _id: 1, issuer: 1, ocreId: 1, provenance: 1 } }
    ).toArray();

    let updated = 0, skipped = 0;
    for (const id of Object.keys(MAP)) {
        const c = docs.find((d) => d._id.toString() === id);
        if (!c) {
            console.log(`MISSING ${id} (lot ${MAP[id].lot}) — not in coins collection!`);
            continue;
        }
        if ((c.provenance || '').trim()) {
            console.log(`SKIP ${id} (lot ${MAP[id].lot}) — provenance already set: ${JSON.stringify(c.provenance)}`);
            skipped++;
            continue;
        }
        const text = provenanceText(MAP[id]);
        console.log(`${apply ? 'Setting' : 'Would set'} ${id} (lot ${MAP[id].lot}): ${JSON.stringify(text)}`);
        if (apply) {
            const r = await coins.updateOne({ _id: c._id }, { $set: { provenance: text } });
            if (r.modifiedCount) updated++;
        }
    }

    console.log(`${apply ? `Updated ${updated}, skipped ${skipped}` : 'Dry run — rerun with --apply to write'}.`);
    await client.close();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
