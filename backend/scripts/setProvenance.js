// Set the provenance field on a single coin (dry-run default, --apply to write).
// Usage: node scripts/setProvenance.js <id> <provenance text> [--apply]
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const { MongoClient, ObjectId } = require('mongodb');

async function main() {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const rest = args.filter((a) => a !== '--apply');
    const [id, ...valueParts] = rest;
    if (!id || !valueParts.length) {
        console.error('Usage: node scripts/setProvenance.js <id> <provenance text> [--apply]');
        process.exit(1);
    }
    const value = valueParts.join(' ');

    const uri = process.env.MONGODB_URI;
    if (!uri) { console.error('MONGODB_URI is not set'); process.exit(1); }

    const client = new MongoClient(uri);
    await client.connect();
    const coins = client.db().collection('coins');
    const doc = await coins.findOne({ _id: new ObjectId(id) });
    if (!doc) { console.error('Coin not found: ' + id); await client.close(); process.exit(1); }

    console.log(`db=${client.db().databaseName}  coin=${doc._id}`);
    console.log(`  issuer: ${doc.issuer || ''} | denom: ${doc.denomination || ''} | year: ${doc.year || ''}`);
    console.log(`  before: ${JSON.stringify(doc.provenance || '')}`);
    console.log(`  after : ${JSON.stringify(value)}`);

    if (apply) {
        const r = await coins.updateOne({ _id: doc._id }, { $set: { provenance: value } });
        console.log(`  applied: matched=${r.matchedCount} modified=${r.modifiedCount}`);
        const after = await coins.findOne({ _id: doc._id }, { projection: { provenance: 1 } });
        console.log(`  verify : ${JSON.stringify(after.provenance)}`);
    } else {
        console.log('  (dry run — no write; rerun with --apply)');
    }
    await client.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
