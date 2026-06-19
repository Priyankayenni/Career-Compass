// ── routes/careers.js ─────────────────────────────────────────────────────────
const router = require('express').Router();
const { db } = require('../config/firebase');
const { requireAuth } = require('../middleware/auth');
const marketRefresh = require('../services/marketRefresh');

const toIso = (ts) => (ts && ts.toDate ? ts.toDate().toISOString() : ts || null);

// Map a Firestore career doc → the trimmed snake_case shape the list view uses.
function mapCareerList(id, c) {
  return {
    id,
    branch: c.branch,
    category: c.category,
    icon: c.icon,
    name: c.name,
    entry_role: c.entryRole,
    salary_display: c.salaryDisplay,
    demand: c.demand,
    demand_score: c.demandScore,
    required_skills: c.requiredSkills || [],
    projects_needed: c.projectsNeeded,
    project_ideas: c.projectIdeas || [],
    companies_ts: c.companiesTs || [],
    companies_top: c.companiesTop || [],
    growth_path: c.growthPath,
    is_trending: !!c.isTrending,
    is_emerging: !!c.isEmerging,
    last_market_update: toIso(c.lastMarketUpdate),
  };
}

// Map a Firestore career doc → the full snake_case shape the detail view uses.
function mapCareerFull(id, c) {
  return {
    id,
    branch: c.branch,
    category: c.category,
    icon: c.icon,
    name: c.name,
    entry_role: c.entryRole,
    salary_display: c.salaryDisplay,
    salary_min: c.salaryMin,
    salary_max: c.salaryMax,
    demand: c.demand,
    demand_score: c.demandScore,
    required_skills: c.requiredSkills || [],
    projects_needed: c.projectsNeeded,
    project_ideas: c.projectIdeas || [],
    companies_ts: c.companiesTs || [],
    companies_top: c.companiesTop || [],
    growth_path: c.growthPath,
    is_trending: !!c.isTrending,
    is_emerging: !!c.isEmerging,
    is_active: c.isActive !== false,
    ai_summary: c.aiSummary,
    last_market_update: toIso(c.lastMarketUpdate),
    created_at: toIso(c.createdAt),
    updated_at: toIso(c.updatedAt),
  };
}

// GET /api/careers?branch=cse&category=AI/ML&demand=high&q=engineer
router.get('/', async (req, res, next) => {
  try {
    const { branch, category, demand, q, limit = 100, offset = 0 } = req.query;

    // Exact-match filters run server-side via Firestore .where().
    let query = db.collection('careers').where('isActive', '==', true);
    if (branch) query = query.where('branch', '==', branch);
    if (category) query = query.where('category', '==', category);
    if (demand) query = query.where('demand', '==', demand);

    const snap = await query.get();
    let careers = snap.docs.map(d => mapCareerList(d.id, d.data()));

    // Substring text search on name/entry_role is done in memory after fetching.
    // NOTE: this is fine for the current dataset (a few hundred careers); if
    // result sets grow large this should move to Algolia/Meilisearch.
    if (q) {
      const needle = String(q).toLowerCase();
      careers = careers.filter(c =>
        (c.name && c.name.toLowerCase().includes(needle)) ||
        (c.entry_role && c.entry_role.toLowerCase().includes(needle))
      );
    }

    const total = careers.length;

    careers.sort((a, b) =>
      (b.demand_score || 0) - (a.demand_score || 0) ||
      String(a.name).localeCompare(String(b.name))
    );

    const start = parseInt(offset);
    const paged = careers.slice(start, start + parseInt(limit));

    // Categories for this branch (distinct). Aggregated in-app for now — a
    // candidate for a precomputed stats collection later if it becomes slow.
    let categories = [];
    if (branch) {
      const catSnap = await db.collection('careers')
        .where('branch', '==', branch)
        .where('isActive', '==', true)
        .get();
      categories = [...new Set(catSnap.docs.map(d => d.data().category).filter(Boolean))].sort();
    }

    res.json({ careers: paged, total, categories });
  } catch (err) {
    next(err);
  }
});

// GET /api/careers/branches — get all branch summaries
router.get('/branches', async (req, res, next) => {
  try {
    // Aggregate branch stats in-app. NOTE: candidate for a precomputed stats
    // collection later if the careers collection grows large.
    const snap = await db.collection('careers').where('isActive', '==', true).get();

    const byBranch = new Map();
    for (const doc of snap.docs) {
      const c = doc.data();
      if (!byBranch.has(c.branch)) {
        byBranch.set(c.branch, {
          branch: c.branch,
          career_count: 0,
          trending_count: 0,
          high_demand_count: 0,
          last_updated: null,
        });
      }
      const agg = byBranch.get(c.branch);
      agg.career_count += 1;
      if (c.isTrending) agg.trending_count += 1;
      if (c.demand === 'high') agg.high_demand_count += 1;
      const lmu = toIso(c.lastMarketUpdate);
      if (lmu && (!agg.last_updated || lmu > agg.last_updated)) agg.last_updated = lmu;
    }

    const branches = [...byBranch.values()].sort((a, b) =>
      String(a.branch).localeCompare(String(b.branch))
    );
    res.json(branches);
  } catch (err) {
    next(err);
  }
});

// GET /api/careers/:id
router.get('/:id', async (req, res, next) => {
  try {
    const doc = await db.collection('careers').doc(req.params.id).get();
    if (!doc.exists || doc.data().isActive === false) {
      return res.status(404).json({ error: 'Career not found' });
    }
    res.json(mapCareerFull(doc.id, doc.data()));
  } catch (err) {
    next(err);
  }
});

// POST /api/careers/refresh — trigger manual market refresh (admin/cron only)
router.post('/refresh', requireAuth, async (req, res, next) => {
  try {
    // Simple admin check — extend with proper admin role if needed
    const adminEmails = (process.env.ADMIN_EMAILS || '').split(',');
    if (!adminEmails.includes(req.user.email)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    // Run async — don't await
    marketRefresh.runRefresh().catch(err => console.error('Manual refresh failed:', err));

    res.json({ message: 'Market refresh started — check logs for progress' });
  } catch (err) {
    next(err);
  }
});

// GET /api/careers/refresh/logs — last 5 refresh runs
router.get('/refresh/logs', requireAuth, async (req, res, next) => {
  try {
    const snap = await db.collection('marketRefreshLog')
      .orderBy('startedAt', 'desc')
      .limit(5)
      .get();

    const logs = snap.docs.map(d => {
      const l = d.data();
      return {
        id: d.id,
        started_at: toIso(l.startedAt),
        completed_at: toIso(l.completedAt),
        careers_updated: l.careersUpdated || 0,
        new_roles_added: l.newRolesAdded || 0,
        status: l.status,
        error_message: l.errorMessage || null,
        claude_tokens_used: l.claudeTokensUsed || null,
      };
    });
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
