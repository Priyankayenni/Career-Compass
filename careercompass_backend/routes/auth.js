// ── routes/auth.js ────────────────────────────────────────────────────────────
const router = require('express').Router();

const Joi = require('joi');
const { admin } = require('../firebaseAdmin');
const { requireAuth } = require('../middleware/auth');
const { usersDoc } = require('../models/firestore');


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

const loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().required(),
});

// NOTE: Firebase Auth best practice is to authenticate on the client and send an
// Authorization: Bearer <ID_TOKEN> header to the backend.
// This backend therefore no longer implements password-based login/register.
// Keep these endpoints for compatibility by creating the Firebase user (register)
// and issuing a custom token (client must exchange / use ID tokens).

router.post('/register', async (req, res, next) => {
  try {
    const { error, value } = registerSchema.validate(req.body);
    if (error) return res.status(400).json({ error: error.details[0].message });

    const { name, email, password, educationLevel, city, stream,
      specialization, branchId, collegeType, cgpa, currentProjects,
      hasInternship, goal, priority, skills, interests } = value;

    // Create Firebase Auth user (email/password)
    const userRecord = await admin.auth().createUser({
      email: email.toLowerCase(),
      password,
      displayName: name,
    });

    // Save profile in Firestore
    await usersDoc(userRecord.uid).set({
      name,
      email: email.toLowerCase(),
      education_level: educationLevel,
      city: city || null,
      stream: stream || null,
      specialization: specialization || null,
      branch_id: branchId || null,
      college_type: collegeType || null,
      cgpa: cgpa ?? null,
      current_projects: currentProjects ?? 0,
      has_internship: hasInternship ?? false,
      goal: goal || null,
      priority: priority || null,
      skills: skills || [],
      interests: interests || [],
      test_results: null,
      recommended_stream: null,
      notifications: true,
      language: 'en',
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_login_at: null,
    });

    // Return a custom token so the client can sign in and obtain an ID token
    const customToken = await admin.auth().createCustomToken(userRecord.uid);

    res.status(201).json({
      token: customToken,
      user: {
        id: userRecord.uid,
        name,
        email: email.toLowerCase(),
        educationLevel,
        branchId: branchId || null,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    // Password login is handled by Firebase Auth on the client.
    // This endpoint returns 410 to avoid insecure / custom flows.
    res.status(410).json({
      error: 'Use Firebase client SDK to sign in and send the Firebase ID token in Authorization header.'
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me — get current user profile

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const u = req.user;

    res.json({
      id: u.id,
      name: u.name,
      email: u.email,
      educationLevel: u.education_level,
      stream: u.stream,
      specialization: u.specialization,
      branchId: u.branch_id,
      city: u.city,
      cgpa: u.cgpa,
      currentProjects: u.current_projects,
      hasInternship: u.has_internship,
      skills: u.skills,
      interests: u.interests,
      goal: u.goal,
      priority: u.priority,
      testResults: u.test_results,
      recommendedStream: u.recommended_stream,
      notifications: u.notifications,
      language: u.language,
      createdAt: u.created_at,
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/auth/profile — update profile
router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const fieldMap = {
      name: 'name',
      city: 'city',
      cgpa: 'cgpa',
      currentProjects: 'current_projects',
      hasInternship: 'has_internship',
      goal: 'goal',
      priority: 'priority',
      skills: 'skills',
      interests: 'interests',
      notifications: 'notifications',
      language: 'language',
    };

    const updates = {};
    for (const [key, col] of Object.entries(fieldMap)) {
      if (req.body[key] !== undefined) {
        updates[col] = req.body[key];
      }
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    updates.updated_at = new Date().toISOString();

    await usersDoc(req.user.id).update(updates);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});


module.exports = router;
