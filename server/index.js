const { app, ensureReady } = require('./app');
const port = Number(process.env.PORT || 3000);
ensureReady().then(r => console.log('Database ready', r || '')).catch(e => console.error('DB init failed (will retry on first request):', e.message));
app.listen(port, () => console.log(`CampusFest Growth Center on http://localhost:${port}`));
