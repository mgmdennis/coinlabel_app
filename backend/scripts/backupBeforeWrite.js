// Snapshot tool: MUST run before ANY write to a live database so every
// outgoing change is rollback-able (Mark's rule, 2026-11-21).
//
// Dumps full documents (no field projection) for a set of coin ids or a
// mongo filter to a timestamped JSON file under .dbbackups/. Restoring is a
// plain per-document replaceMany of the captured docs.
//
// Usage:
//   node scripts/backupBeforeWrite.js <id> [<id>...]     # by _id
//   node scripts/backupBeforeWrite.js --filter '<json>'  # e.g. '{"userId":"..."}'
//   node scripts/backupBeforeWrite.js <id>... --label savoca-fix
//
// Writes: .dbbackups/<ISO timestamp>_<label>.json  (gitignored)
// Prints the file path + doc count. Abort the write if this fails.

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { MongoClient, ObjectId } = require('mongodb');

const BACKUP_DIR = path.resolve(__dirname, '../../.dbbackups');

async function main() {
    const args = process.argv.slice(2);
    const labelIdx = args.indexOf('--label');
    const label = labelIdx > -1 ? String(args[labelIdx + 1] || 'unlabeled').replace(/[^a-z0-9_-]+/gi, '_') : 'unlabeled';
    const rest = labelIdx > -1 ? args.filter((a, i) => i !== labelIdx && i !== labelIdx + 1) : args;

    let filter = {};
    const filterIdx = rest.indexOf('--filter');
    if (filterIdx > -1) {
        filter = JSON.parse(rest[filterIdx + 1], (k, v) =>
            (typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v)) ? new ObjectId(v) : v
        );
    } else {
        const ids = rest.filter((a) => !a.startsWith('--'));
        if (!ids.length) {
            console.error('Give at least one _id or --filter <json>');
            process.exit(1);
        }
        filter = { _id: { $in: ids.map((id) => new ObjectId(id)) } };
    }

    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('MONGODB_URI is not set');
        process.exit(1);
    }

    const client = new MongoClient(uri);
    await client.connect();
    const coins = client.db().collection('coins');
    const docs = await coins.find(filter).toArray();

    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_${label}.json`);
    fs.writeFileSync(file, JSON.stringify({ db: client.db().databaseName, collection: 'coins', filter, docs }, null, 2));

    console.log(`Snapshot ${docs.length} doc(s) -> ${file}`);
    for (const d of docs) {
        console.log(`  ${d._id} ${(d.ocreId || d.numistaNumber || '')} prov=${JSON.stringify(d.provenance || '')}`);
    }
    await client.close();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
