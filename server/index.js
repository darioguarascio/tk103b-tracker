const express = require('express');
const path = require('path');
const api = require('./routes/api');
const push = require('./push');
const { pool } = require('./db');
const { authMiddleware, loginHandler, checkHandler, logoutHandler, authEnabled } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json());

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

app.get('/api/health', async (_req, res) => {
  const version = process.env.APP_VERSION || 'dev';
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, version });
  } catch (err) {
    res.status(503).json({ ok: false, version, error: err.message });
  }
});

app.post('/api/auth/login', loginHandler);
app.get('/api/auth/check', checkHandler);
app.post('/api/auth/logout', logoutHandler);

app.use('/api', authMiddleware, api);

const webDist = path.join(__dirname, '../web/dist');
app.get('/sw.js', (_req, res) => {
  res.set('Cache-Control', 'no-cache, no-store');
  res.sendFile(path.join(webDist, 'sw.js'), (err) => {
    if (err) res.status(404).end();
  });
});
app.use(express.static(webDist));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  res.sendFile(path.join(webDist, 'index.html'), (err) => {
    if (err) next();
  });
});

app.listen(PORT, () => {
  console.log(`API listening on :${PORT}${authEnabled() ? ' (auth enabled)' : ''}`);
  push.start();
});
