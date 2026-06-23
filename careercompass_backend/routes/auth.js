// ── routes/auth.js ────────────────────────────────────────────────────────────
const router = require('express').Router();
const Joi = require('joi');
const { auth, db, FieldValue } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');

const registerSchema = Joi.object({
  name: Joi.string().min(2).max(100).required(),
  email: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
  // Onboarding profile fields
  educationLevel: Joi.string().required(),
  city: Joi.string().allow('').optional(),
  stream: Joi.string().allow('').optional(),
  specialization: Joi.string().allow('').optional(),
  branchId: Joi.string().allow('').optional(),
  collegeType: Joi.string().allow('').optional(),
  cgpa: Joi.number().min(0).max(10).allow(null).optional(),
  currentProjects: Joi.number().integer().min(0).optional(),
  hasInternship: Joi.boolean().optional(),
  goal: Joi.string().allow('').optional(),
  priority: Joi.string().allow('').optional(),
  skills: Joi.array().items(Joi.string()).optional(),
  interests: Joi.array().items(Joi.string()).optional(),
});

// Login now expects the Firebase ID token produced by the client SDK after it
// calls signInWithEmailAndPassword. We keep email/password optional in the body
// purely so older clients don't get a validation error, but the idToken is what
// the backend verifies.
const loginSchema = Joi.object({
  idToken: Joi.string().required(),
  email: Joi.string().email().optional(),
  password: Joi.string().optional(),
}).unknown(true);

// POST /api/auth/register
router.post('/register', async (req, res, next) => {
  let createdUid = null;
  try {
    const { error, value } = registerSchema.validate(req.body);
    if (error) return res.status(400).json({ error: error.details[0].message });

    const { name, email, password, educationLevel, city, stream,
            specialization, branchId, collegeType, cgpa, currentProjects,
            hasInternship, goal, priority, skills, interests } = value;

    const normalizedEmail = email.toLowerCase();

    // 1) Create the Firebase Auth user first. Auth enforces unique emails.
    let authUser;
    try {
      authUser = await auth.createUser({
        email: normalizedEmail,
        password,
        displayName: name,
      });
    } catch (authErr) {
      if (authErr.code === 'auth/email-already-exists') {
        return res.status(409).json({ error: 'Email already registered' });
      }
      throw authErr;
    }
    createdUid = authUser.uid;

    const now = FieldValue.serverTimestamp();
    const userDoc = {
      name,
      email: normalizedEmail,
      educationLevel,
      city: city || null,
      stream: stream || null,
      specialization: specialization || null,
      branchId: branchId || null,
      collegeType: collegeType || null,
      cgpa: cgpa != null ? cgpa : null,
      currentProjects: currentProjects || 0,
      hasInternship: hasInternship || false,
      goal: goal || null,
      priority: priority || null,
      skills: skills || [],
      interests: interests || [],
      testResults: null,
      recommendedStream: null,
      selectedCareerId: null,
      notifications: true,
      language: 'en',
      isActive: true,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
    };

    // 2) Atomically write the user doc + email mapping. If this fails we delete
    //    the orphaned Auth user so the system stays consistent.
    try {
      await db.runTransaction(async (tx) => {
        const userRef = db.collection('users').doc(createdUid);
        const mapRef = db.collection('emailMappings').doc(normalizedEmail);
        tx.set(userRef, userDoc);
        tx.set(mapRef, { uid: createdUid });
      });
    } catch (txErr) {
      await auth.deleteUser(createdUid).catch(() => {});
      return res.status(500).json({ error: 'Failed to create account — please try again' });
    }

    // Custom token lets the client SDK sign in (signInWithCustomToken) and obtain
    // an ID token, preserving the { token, user } response shape.
    const token = await auth.createCustomToken(createdUid);

    res.status(201).json({
      token,
      user: {
        id: createdUid,
        name,
        email: normalizedEmail,
        educationLevel,
        branchId: branchId || null,
      },
    });
  } catch (err) {
    if (createdUid) await auth.deleteUser(createdUid).catch(() => {});
    next(err);
  }
});

// POST /api/auth/login — verify the Firebase ID token from the client SDK
router.post('/login', async (req, res, next) => {
  try {
    const { error, value } = loginSchema.validate(req.body);
    if (error) return res.status(400).json({ error: error.details[0].message });

    let decoded;
    try {
      decoded = await auth.verifyIdToken(value.idToken);
    } catch (_) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const userRef = db.collection('users').doc(decoded.uid);
    const snap = await userRef.get();
    if (!snap.exists || snap.data().isActive === false) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    await userRef.update({ lastLoginAt: FieldValue.serverTimestamp() });

    const user = snap.data();
    res.json({
      token: value.idToken,
      user: {
        id: decoded.uid,
        name: user.name,
        email: user.email,
        educationLevel: user.educationLevel,
        stream: user.stream,
        specialization: user.specialization,
        branchId: user.branchId,
        city: user.city,
        cgpa: user.cgpa,
        currentProjects: user.currentProjects,
        hasInternship: user.hasInternship,
        skills: user.skills,
        interests: user.interests,
        goal: user.goal,
        priority: user.priority,
        testResults: user.testResults,
        recommendedStream: user.recommendedStream,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me — get current user profile
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('users').doc(req.user.id).get();
    if (!snap.exists) {
      return res.status(404).json({ error: 'User not found' });
    }

    const u = snap.data();
    res.json({
      id: req.user.id, name: u.name, email: u.email,
      educationLevel: u.educationLevel, stream: u.stream,
      specialization: u.specialization, branchId: u.branchId,
      city: u.city, cgpa: u.cgpa, currentProjects: u.currentProjects,
      hasInternship: u.hasInternship, skills: u.skills, interests: u.interests,
      goal: u.goal, priority: u.priority, testResults: u.testResults,
      recommendedStream: u.recommendedStream, notifications: u.notifications,
      language: u.language, createdAt: u.createdAt,
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/auth/profile — update profile
router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    // Map of accepted request keys → Firestore field names (already camelCase).
    const fieldMap = {
      name: 'name', city: 'city', cgpa: 'cgpa',
      currentProjects: 'currentProjects', hasInternship: 'hasInternship',
      goal: 'goal', priority: 'priority', skills: 'skills', interests: 'interests',
      notifications: 'notifications', language: 'language',
    };

    const updates = {};
    for (const [key, field] of Object.entries(fieldMap)) {
      if (req.body[key] !== undefined) {
        updates[field] = req.body[key];
      }
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    updates.updatedAt = FieldValue.serverTimestamp();
    await db.collection('users').doc(req.user.id).update(updates);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
