require('dotenv').config();
const express = require('express');
const session = require('express-session');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const path = require('path');
const { triage, checkLocation, UserError } = require('./lib/address');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Optional Google login (not required to use the checker) ─────────────────

passport.use(new GoogleStrategy({
  clientID:     process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL:  `http://localhost:${PORT}/auth/google/callback`,
}, (accessToken, refreshToken, profile, done) => done(null, {
  id: profile.id, name: profile.displayName,
  email: profile.emails?.[0]?.value, picture: profile.photos?.[0]?.value,
})));
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret',
  resave: false, saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 },
}));
app.use(passport.initialize());
app.use(passport.session());

app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));
app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/?error=auth_failed' }),
  (req, res) => res.redirect('/'));
app.get('/auth/logout', (req, res) => req.logout(() => res.redirect('/')));
app.get('/api/me', (req, res) => res.json({ user: req.isAuthenticated() ? req.user : null }));

// ── Checker API ──────────────────────────────────────────────────────────────

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function sendError(res, err) {
  if (!(err instanceof UserError)) console.error(err);
  res.status(err instanceof UserError ? 400 : 500).json({ error: err.message });
}

app.post('/api/validate-address', async (req, res) => {
  const { addressLines, city, state, postalCode, order } = req.body || {};
  const lines = Array.isArray(addressLines)
    ? addressLines.filter(l => typeof l === 'string' && l.trim()).slice(0, 5).map(l => l.slice(0, 300))
    : [];
  if (!lines.length) return res.status(400).json({ error: 'Please type the address first.' });
  try {
    res.json(await triage({ lines, city: str(city, 100), state: str(state, 100), pin: str(postalCode, 20) }, { order: str(order, 40) }));
  } catch (err) { sendError(res, err); }
});

app.post('/api/check-location', async (req, res) => {
  const { lat, lng, link, flat, city } = req.body || {};
  try {
    res.json(await checkLocation({ lat, lng, link: str(link, 2000).trim(), flat: str(flat, 100), cityHint: str(city, 100) }));
  } catch (err) { sendError(res, err); }
});

// Localhost only: the checker has no login, so keep it off the network.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Avimee Address Checker running at http://localhost:${PORT}\n`);
});
