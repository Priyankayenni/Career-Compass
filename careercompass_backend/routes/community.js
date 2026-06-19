// ── routes/community.js ───────────────────────────────────────────────────────
const router = require('express').Router();
const { db, FieldValue } = require('../config/firebase');
const { requireAuth, optionalAuth } = require('../middleware/auth');

const toIso = (ts) => (ts && ts.toDate ? ts.toDate().toISOString() : ts || null);

// GET /api/community/posts?tag=placement&limit=20
router.get('/posts', optionalAuth, async (req, res, next) => {
  try {
    const { tag, limit = 20, offset = 0 } = req.query;

    let q = db.collection('posts').where('isActive', '==', true);
    if (tag) q = q.where('tags', 'array-contains', tag);

    const snap = await q.get();

    // Sort (pinned first, then newest) and paginate in memory — combining
    // array-contains with multi-field ordering would require composite indexes,
    // and the community feed is small enough for this to be cheap.
    const sorted = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => {
        if (!!b.isPinned !== !!a.isPinned) return (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
        return toMillis(b.createdAt) - toMillis(a.createdAt);
      })
      .slice(parseInt(offset), parseInt(offset) + parseInt(limit));

    const posts = await Promise.all(sorted.map(async (p) => {
      const repliesSnap = await db.collection('posts').doc(p.id)
        .collection('replies')
        .where('isActive', '==', true)
        .get();

      const replies = repliesSnap.docs
        .map(r => ({ ...r.data(), id: r.id }))
        .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt))
        .map(r => ({
          id: r.id,
          authorName: r.authorName,
          authorRole: r.authorRole,
          content: r.content,
          createdAt: toIso(r.createdAt),
        }));

      return {
        id: p.id,
        author_name: p.authorName,
        author_meta: p.authorMeta,
        content: p.content,
        tags: p.tags || [],
        likes: p.likes || 0,
        is_pinned: !!p.isPinned,
        created_at: toIso(p.createdAt),
        replies,
      };
    }));

    res.json(posts);
  } catch (err) {
    next(err);
  }
});

// POST /api/community/posts — works for both logged-in users and guests
router.post('/posts', optionalAuth, async (req, res, next) => {
  try {
    const { content, tags, guestName, guestMeta } = req.body;
    if (!content || content.trim().length < 10) {
      return res.status(400).json({ error: 'Post content must be at least 10 characters' });
    }

    let authorName = guestName || 'Anonymous';
    let authorMeta = guestMeta || 'Student';
    let userId = null;

    // If logged in, use real profile data
    if (req.user) {
      userId = req.user.id;
      const userSnap = await db.collection('users').doc(req.user.id).get();
      if (userSnap.exists) {
        const u = userSnap.data();
        authorName = u.name;
        authorMeta = [u.educationLevel, u.branchId, u.city].filter(Boolean).join(' · ');
      }
    }

    const docRef = await db.collection('posts').add({
      userId,
      authorName,
      authorMeta,
      content: content.trim(),
      tags: tags || [],
      likes: 0,
      replyCount: 0,
      isPinned: false,
      isActive: true,
      createdAt: FieldValue.serverTimestamp(),
    });

    const created = await docRef.get();
    const c = created.data();
    res.status(201).json({
      id: docRef.id,
      author_name: c.authorName,
      author_meta: c.authorMeta,
      content: c.content,
      tags: c.tags || [],
      likes: c.likes || 0,
      created_at: toIso(c.createdAt),
      replies: [],
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/community/posts/:id/reply — works for both logged-in and guests
router.post('/posts/:id/reply', optionalAuth, async (req, res, next) => {
  try {
    const { content, guestName, guestRole } = req.body;
    if (!content || content.trim().length < 3) {
      return res.status(400).json({ error: 'Reply too short' });
    }

    const postRef = db.collection('posts').doc(req.params.id);
    const postSnap = await postRef.get();
    if (!postSnap.exists || postSnap.data().isActive === false) {
      return res.status(404).json({ error: 'Post not found' });
    }

    let authorName = guestName || 'Anonymous';
    let authorRole = guestRole || 'Student';
    let userId = null;

    if (req.user) {
      userId = req.user.id;
      const userSnap = await db.collection('users').doc(req.user.id).get();
      if (userSnap.exists) {
        const u = userSnap.data();
        authorName = u.name;
        authorRole = [u.educationLevel, u.branchId].filter(Boolean).join(' · ');
      }
    }

    const replyRef = await postRef.collection('replies').add({
      userId,
      authorName,
      authorRole,
      content: content.trim(),
      isActive: true,
      createdAt: FieldValue.serverTimestamp(),
    });

    // Keep the denormalized reply counter on the post in sync.
    await postRef.update({ replyCount: FieldValue.increment(1) });

    const created = await replyRef.get();
    const r = created.data();
    res.status(201).json({
      id: replyRef.id,
      author_name: r.authorName,
      author_role: r.authorRole,
      content: r.content,
      created_at: toIso(r.createdAt),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/community/posts/:id/like
router.post('/posts/:id/like', optionalAuth, async (req, res, next) => {
  try {
    await db.collection('posts').doc(req.params.id)
      .update({ likes: FieldValue.increment(1) });
    res.json({ success: true });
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
