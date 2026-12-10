const express = require('express');
const router = express.Router();
const { getOcreDetailsJSON } = require('../controllers/ocreController');
const { resolveQuery } = require('../controllers/ocreResolve');

// Free-text lookup resolution (citations / WildWinds rows) — must be
// registered BEFORE '/:id' so "resolve" is not captured as an id.
router.get('/ocre/resolve', async (req, res) => {
    try {
        res.json(await resolveQuery(req.query.q || ''));
    } catch (e) {
        res.status(500).json({ status: 'none', message: 'Resolve failed: ' + e.message });
    }
});

router.get('/ocre/:id', async (req, res) => {
    const details = await getOcreDetailsJSON(req.params.id);
    if (details.error) {
        const status = details.status || 400;
        return res.status(status).json({ error: details.error });
    }
    res.json(details);
});

module.exports = router;
