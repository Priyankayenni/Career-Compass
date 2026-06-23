// ── routes/users.js ───────────────────────────────────────────────────────────
const router = require('express').Router();
const { db } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');

// GET /api/users/internships — filtered internships for current user
router.get('/internships', requireAuth, async (req, res, next) => {
  try {
    const userSnap = await db.collection('users').doc(req.user.id).get();
    if (!userSnap.exists) return res.status(404).json({ error: 'User not found' });

    const u = userSnap.data();
    const matchValues = [u.educationLevel, u.branchId || u.stream || ''].filter(Boolean);

    // Firestore can't OR multiple array-contains in a single query, so we filter
    // on the scalar flags server-side and apply the streams array-contains logic
    // in memory afterwards.
    const snap = await db.collection('internships')
      .where('isActive', '==', true)
      .where('isVerified', '==', true)
      .where('isPaidToApply', '==', false)
      .get();

    const internships = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(i => {
        const streams = Array.isArray(i.streams) ? i.streams : [];
        return streams.length === 0 || matchValues.some(v => streams.includes(v));
      })
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

    res.json(internships);
  } catch (err) {
    next(err);
  }
});

// GET /api/users/stats — dashboard stats for user
router.get('/stats', requireAuth, async (req, res, next) => {
  try {
    const uid = req.user.id;
    const [roadmaps, tests, posts] = await Promise.all([
      db.collection('roadmaps').where('userId', '==', uid).where('isActive', '==', true).count().get(),
      db.collection('users').doc(uid).collection('testAttempts').count().get(),
      db.collection('posts').where('userId', '==', uid).where('isActive', '==', true).count().get(),
    ]);

    res.json({
      roadmapsGenerated: roadmaps.data().count,
      testsTaken: tests.data().count,
      postsCreated: posts.data().count,
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/account — soft delete
router.delete('/account', requireAuth, async (req, res, next) => {
  try {
    await db.collection('users').doc(req.user.id).update({ isActive: false });
    res.json({ success: true, message: 'Account deactivated' });
  } catch (err) {
    next(err);
  }
});

// Firestore Timestamp | null → epoch millis (for in-memory sorting).
function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? 0 : parsed;
}

module.exports = router;
