// ── routes/roadmap.js — Dual roadmap generation via Claude API ────────────────
const router = require('express').Router();
const { db, FieldValue } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');
const Anthropic = require('@anthropic-ai/sdk');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const toIso = (ts) => (ts && ts.toDate ? ts.toDate().toISOString() : ts || null);

// Map a Firestore roadmap doc to the snake_case shape the frontend expects.
// Career fields are denormalized onto the doc, so no per-roadmap career lookup
// (N+1) is needed here. `detail` includes the extra career fields the single
// roadmap view uses.
function serializeRoadmap(id, d, detail = false) {
  const base = {
    id,
    user_id: d.userId,
    career_id: d.careerId,
    roadmap_type: d.roadmapType,
    phases: d.phases,
    metadata: d.metadata,
    is_active: d.isActive,
    generated_by: d.generatedBy,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
    career_name: d.careerName,
    career_icon: d.careerIcon,
    entry_role: d.entryRole,
  };
  if (detail) {
    base.salary_display = d.salaryDisplay;
    base.companies_ts = d.companiesTs;
    base.companies_top = d.companiesTop;
    base.growth_path = d.growthPath;
  }
  return base;
}

// GET /api/roadmap — get user's saved roadmaps
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('roadmaps')
      .where('userId', '==', req.user.id)
      .where('isActive', '==', true)
      .orderBy('createdAt', 'desc')
      .get();

    res.json(snap.docs.map(doc => serializeRoadmap(doc.id, doc.data())));
  } catch (err) {
    next(err);
  }
});

// POST /api/roadmap/generate — generate AI-powered roadmap
router.post('/generate', requireAuth, async (req, res, next) => {
  try {
    const { careerId, roadmapType = 'interest' } = req.body;

    if (!careerId) return res.status(400).json({ error: 'careerId required' });
    if (!['interest', 'test_score', 'standard'].includes(roadmapType)) {
      return res.status(400).json({ error: 'Invalid roadmapType' });
    }

    // Get career details
    const careerSnap = await db.collection('careers').doc(String(careerId)).get();
    if (!careerSnap.exists) return res.status(404).json({ error: 'Career not found' });
    const career = careerSnap.data();

    // Get user profile for context
    const userSnap = await db.collection('users').doc(req.user.id).get();
    const user = userSnap.data() || {};

    // Build the Claude prompt
    const systemPrompt = `You are CareerCompass, an expert career guidance AI for students in Andhra Pradesh and Telangana, India.
You create highly specific, actionable roadmaps — not generic advice.
Always include: specific resources (free ones preferred), realistic timelines, project ideas with tech stacks, and honest salary context.
Return ONLY valid JSON matching the specified schema.`;

    const userContext = `
Student Profile:
- Education: ${user.educationLevel}
- Branch/Stream: ${user.specialization || user.stream || user.branchId || 'Not specified'}
- CGPA: ${user.cgpa || 'Not specified'}
- Projects built: ${user.currentProjects || 0}
- Has internship: ${user.hasInternship ? 'Yes' : 'No'}
- Skills: ${(user.skills || []).join(', ') || 'None listed'}
- Interests: ${(user.interests || []).join(', ') || 'None listed'}
- City: ${user.city || 'Hyderabad (assumed)'}
- Goal: ${user.goal || 'Not specified'}
${roadmapType === 'test_score' && user.testResults
  ? `- Test scores: ${JSON.stringify(user.testResults)}`
  : ''}

Target Career: ${career.name}
Entry Role: ${career.entryRole}
Required Skills: ${(career.requiredSkills || []).join(', ')}
Roadmap Type: ${roadmapType === 'interest' ? 'Interest-Based (direct path to this career)' : 'Test-Score-Based (calibrated to actual skill level)'}`;

    const schema = `Return this exact JSON structure (no markdown, no explanation, just JSON):
{
  "phases": [
    {
      "phase": "Phase 1 · Now",
      "title": "Short motivating title",
      "duration": "2-3 months",
      "tasks": ["Specific task 1", "Specific task 2", "Specific task 3", "Specific task 4"],
      "skills": ["Skill 1", "Skill 2", "Skill 3"],
      "projects": [
        {
          "number": 1,
          "name": "Project Name",
          "description": "One sentence: what it does and why it matters",
          "tech": ["Tech1", "Tech2"],
          "demonstrates": "What skill/competency this proves"
        }
      ],
      "salary_context": "Only include in last phase: realistic salary info"
    }
  ],
  "summary": "2-sentence personalized summary of this roadmap for this student",
  "time_to_first_job": "e.g. 8-12 months from now",
  "key_risks": ["Risk 1 specific to this student", "Risk 2"]
}`;

    // Call Claude API with streaming
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    let fullResponse = '';

    const stream = await client.messages.stream({
      model: 'claude-sonnet-4-6',
      max_tokens: 4000,
      system: systemPrompt,
      messages: [{
        role: 'user',
        content: `${userContext}\n\n${schema}\n\nGenerate a ${roadmapType} roadmap with 4-5 phases. Be specific to this student's current situation — start from where they are RIGHT NOW, not from scratch.`,
      }],
    });

    for await (const chunk of stream) {
      if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
        const text = chunk.delta.text;
        fullResponse += text;
        res.write(`data: ${JSON.stringify({ text })}\n\n`);
      }
    }

    // Parse and save the roadmap
    try {
      const cleaned = fullResponse.replace(/```json\n?|\n?```/g, '').trim();
      const parsed = JSON.parse(cleaned);

      // Save to Firestore — denormalize career fields to avoid later N+1 lookups.
      const now = FieldValue.serverTimestamp();
      const docRef = await db.collection('roadmaps').add({
        userId: req.user.id,
        careerId: String(careerId),
        roadmapType,
        phases: parsed.phases,
        metadata: { summary: parsed.summary, timeToJob: parsed.time_to_first_job, risks: parsed.key_risks },
        isActive: true,
        generatedBy: 'claude',
        careerName: career.name || null,
        careerIcon: career.icon || null,
        entryRole: career.entryRole || null,
        salaryDisplay: career.salaryDisplay || null,
        companiesTs: career.companiesTs || [],
        companiesTop: career.companiesTop || [],
        growthPath: career.growthPath || null,
        createdAt: now,
        updatedAt: now,
      });

      res.write(`data: ${JSON.stringify({ done: true, roadmapId: docRef.id, meta: { summary: parsed.summary, timeToJob: parsed.time_to_first_job } })}\n\n`);
    } catch (parseErr) {
      res.write(`data: ${JSON.stringify({ done: true, parseError: true })}\n\n`);
    }

    res.end();
  } catch (err) {
    if (!res.headersSent) next(err);
    else res.end();
  }
});

// GET /api/roadmap/:id — get specific saved roadmap
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const doc = await db.collection('roadmaps').doc(req.params.id).get();
    if (!doc.exists || doc.data().userId !== req.user.id) {
      return res.status(404).json({ error: 'Roadmap not found' });
    }
    res.json(serializeRoadmap(doc.id, doc.data(), true));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/roadmap/:id/progress — mark phase/task complete
router.patch('/:id/progress', requireAuth, async (req, res, next) => {
  try {
    const { phaseIndex, taskIndex, isComplete, notes } = req.body;

    // Deterministic progress doc ID so repeated updates upsert the same record.
    const progressId = `${phaseIndex}_${taskIndex != null ? taskIndex : 'phase'}`;

    await db.collection('roadmaps').doc(req.params.id)
      .collection('progress').doc(progressId)
      .set({
        roadmapId: req.params.id,
        userId: req.user.id,
        phaseIndex,
        taskIndex: taskIndex != null ? taskIndex : null,
        isComplete: !!isComplete,
        notes: notes || null,
        completedAt: isComplete ? FieldValue.serverTimestamp() : null,
      }, { merge: true });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
