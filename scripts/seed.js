// Re-load the original workbook into the database (drops source tables, resets operational data).
const db = require('../server/db');
db.init({ force: true }).then(r => { console.log('Seeded original dataset', r); return db.pool.end(); })
  .catch(e => { console.error(e); process.exit(1); });
