const mongoose = require("mongoose");
const Schema = mongoose.Schema;

// Local mirror of Nomisma's SPARQL triplestore TypeSeries records
// (OCRE/CRRO/SCO/PELLA/PCO/AGCO — see controllers/ocreController DATASETS).
// One doc per catalogue type, storing the synthesized JSON-LD @graph exactly
// as buildGraphFromBindings produces it, so getOcreDetailsJSON's parser
// consumes cached and live-fetched graphs through one code path. Lookups hit
// this collection first (indexed findOne) — nomisma.org/query and
// numismatics.org stay as fallbacks. Populated by
// scripts/exportNomismaCache.js and by write-backs on live-lookup misses.
const TypeSeriesCacheSchema = new Schema({
    dataset: {
        type: String,
        required: true,
        trim: true,
    },
    id: {
        type: String,
        required: true,
        trim: true,
    },
    graph: {
        type: Schema.Types.Mixed,
        required: true,
    },
    updatedAt: {
        type: Date,
        default: Date.now,
    },
});

TypeSeriesCacheSchema.index({ dataset: 1, id: 1 }, { unique: true });

// Collection name pinned so the raw-driver sweep script
// (scripts/exportNomismaCache.js) and this model share one collection —
// mongoose would otherwise pluralize to "typeseriescaches".
module.exports = mongoose.models.TypeSeriesCache || mongoose.model('TypeSeriesCache', TypeSeriesCacheSchema, 'typeSeriesCache');
