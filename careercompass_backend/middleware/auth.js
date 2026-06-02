// ── middleware/auth.js — JWT authentication ───────────────────────────────────
const { admin } = require('../firebaseAdmin');
const { usersDoc } = require('../models/firestore');

// Verifies Firebase ID token and loads user profile from Firestore
async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const idToken = header.slice(7);
    const decoded = await admin.auth().verifyIdToken(idToken);

    const snap = await usersDoc(decoded.uid).get();
    if (!snap.exists) {
      return res.status(401).json({ error: 'User not found' });
    }

    const user = { id: snap.id, ...snap.data() };
    if (user.is_active === false) {
      return res.status(401).json({ error: 'User not found or deactivated' });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Optional auth — attaches user if token present, but doesn't block
async function optionalAuth(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return next();

    const idToken = header.slice(7);
    const decoded = await admin.auth().verifyIdToken(idToken);

    const snap = await usersDoc(decoded.uid).get();
    if (snap.exists) req.user = { id: snap.id, ...snap.data() };
  } catch (_) {
    // Silently ignore
  }
  next();
}

// Kept for backward compatibility: no longer used with Firebase ID tokens
function signToken() {
  throw new Error('signToken() is no longer supported. Use Firebase ID tokens instead.');
}

module.exports = { requireAuth, optionalAuth, signToken };

