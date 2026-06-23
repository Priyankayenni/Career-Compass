// ── middleware/auth.js — Firebase Auth token verification ─────────────────────
const { auth, db } = require('../config/firebase');

// Verifies the Firebase ID token sent by the client and attaches the resolved
// user (uid + Firestore profile fields) to req.user.
async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const token = header.slice(7);

    let decoded;
    try {
      decoded = await auth.verifyIdToken(token);
    } catch (err) {
      if (err.code === 'auth/id-token-expired') {
        return res.status(401).json({ error: 'Token expired — please log in again' });
      }
      return res.status(401).json({ error: 'Invalid token' });
    }

    const snap = await db.collection('users').doc(decoded.uid).get();
    if (!snap.exists || snap.data().isActive === false) {
      return res.status(401).json({ error: 'User not found or deactivated' });
    }

    const data = snap.data();
    // Keep the shape the routes expect (id === uid).
    req.user = {
      id: decoded.uid,
      uid: decoded.uid,
      name: data.name,
      email: data.email,
      educationLevel: data.educationLevel,
      branchId: data.branchId,
      isActive: data.isActive,
    };
    next();
  } catch (err) {
    next(err);
  }
}

// Optional auth — attaches user if a valid token is present, but never blocks.
async function optionalAuth(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return next();

    const token = header.slice(7);
    const decoded = await auth.verifyIdToken(token);
    const snap = await db.collection('users').doc(decoded.uid).get();
    if (snap.exists && snap.data().isActive !== false) {
      const data = snap.data();
      req.user = {
        id: decoded.uid,
        uid: decoded.uid,
        name: data.name,
        email: data.email,
      };
    }
  } catch (_) {
    // Silently ignore — optional auth.
  }
  next();
}

module.exports = { requireAuth, optionalAuth };
