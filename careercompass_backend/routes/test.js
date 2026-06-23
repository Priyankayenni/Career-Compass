// ── routes/test.js ────────────────────────────────────────────────────────────
const router = require('express').Router();
const { db, FieldValue } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');

// GET /api/test/questions?educationLevel=btech_3
router.get('/questions', async (req, res) => {
  const { educationLevel } = req.query;
  if (!educationLevel) return res.status(400).json({ error: 'educationLevel required' });

  // Return question set based on education level
  // In production these come from DB; here we return the same questions as the frontend
  const is10th = educationLevel === '10th';
  const count = is10th ? 20 : 14;

  res.json({
    educationLevel,
    questionCount: count,
    testType: is10th ? 'Subject Knowledge (AP/TS SSC)' : 'Skills Assessment',
    instructions: is10th
      ? 'Answer based on your AP/TS SSC Board syllabus only. No aptitude or general knowledge questions.'
      : 'Answer honestly — this test calibrates your roadmap to your real skill level.',
  });
});

// POST /api/test/submit — save test result
router.post('/submit', requireAuth, async (req, res, next) => {
  try {
    const { educationLevel, questions, scores, recommended, durationSecs } = req.body;

    if (!scores) return res.status(400).json({ error: 'scores required' });

    const userRef = db.collection('users').doc(req.user.id);

    // Save the attempt in the users/{uid}/testAttempts subcollection.
    const attemptRef = await userRef.collection('testAttempts').add({
      educationLevel: educationLevel || null,
      questions: questions || [],
      scores,
      recommended: recommended || null,
      durationSecs: durationSecs || null,
      createdAt: FieldValue.serverTimestamp(),
    });

    // Update the user's latest test results.
    const updates = { testResults: scores, updatedAt: FieldValue.serverTimestamp() };
    if (recommended) updates.recommendedStream = recommended;
    await userRef.update(updates);

    res.json({
      attemptId: attemptRef.id,
      scores,
      recommended: recommended || null,
      message: 'Test results saved',
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/test/history — user's past test attempts
router.get('/history', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('users').doc(req.user.id)
      .collection('testAttempts')
      .orderBy('createdAt', 'desc')
      .limit(10)
      .get();

    // Preserve the original snake_case response shape the frontend expects.
    const history = snap.docs.map(d => {
      const a = d.data();
      return {
        id: d.id,
        education_level: a.educationLevel,
        scores: a.scores,
        recommended: a.recommended,
        duration_secs: a.durationSecs,
        created_at: a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().toISOString() : a.createdAt,
      };
    });

    res.json(history);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
