// Rollback tool: restores documents captured by backupBeforeWrite.js.
// Replaces each captured doc verbatim (filter by _id, full $replaceWith),
// so the after-state becomes exactly the snapshot's before-state.
//
// Usage:
//   node scripts/restoreBackup.js .dbbackups/<file>.json            # dry run
//   node scripts/restoreBackup.js <file>.json --apply               # restore
//
// Always run a snapshot of the CURRENT state before restoring, so a restore
// is itself rollback-able.

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { MongoClient, ObjectId } = require('mongodb');

async function main() {
    const args = process.argv.slice(2);
    const file = args.find((a) => !a.startsWith('--'));
    const apply = args.includes('--apply');
    if (!file || !fs.existsSync(file)) {
        console.error('Give a snapshot file from backupBeforeWrite.js');
        process.exit(1);
    }

    const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('MONGODB_URI is not set');
        process.exit(1);
    }

    const client = new MongoClient(uri);
    await client.connect();
    const dbname = client.db().databaseName;
    if (snap.db && snap.db !== dbname) {
        console.error(`Snapshot is from db "${snap.db}" but MONGODB_URI points at "${dbname}" — refusing.`);
        process.exit(1);
    }
    const coins = client.db().collection('coins');

    let restored = 0;
    for (const doc of snap.docs) {
        const id = new ObjectId(doc._id);
        const cur = await coins.findOne({ _id: id });
        console.log(`${apply ? 'Restoring' : 'Would restore'} ${id} ${(cur && (cur.ocreId || cur.numistaNumber)) || ''}`);
        console.log(`  current prov: ${JSON.stringify((cur && cur.provenance) || '')}`);
        console.log(`  snapshot prov: ${JSON.stringify(doc.provenance || '')}`);
        if (apply) {
            const clean = { ...doc, _id: id };
            await coins.replaceOne({ _id: id }, clean);
            restored++;
        }
    }
    console.log(apply ? `Restored ${restored} doc(s).` : 'Dry run — rerun with --apply.');
    await client.close();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
