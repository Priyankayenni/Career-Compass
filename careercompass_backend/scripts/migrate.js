// ── scripts/migrate.js — ONE-TIME PostgreSQL → Firestore data migration ───────
//
// Reads every row from the legacy PostgreSQL tables and writes them into the
// corresponding Firestore collections using the deterministic ID schemes the
// app now relies on. It is idempotent / re-runnable: re-running overwrites the
// same deterministic documents instead of creating duplicates.
//
// The `pg` connection lives ONLY in this script — the rest of the app no longer
// uses PostgreSQL. Run with:  node scripts/migrate.js
require('dotenv').config();
const { Pool } = require('pg');
const { db, auth, Timestamp } = require('../config/firebase');
const { slugify } = require('../utils/slugify');

// ── PRE-FLIGHT ────────────────────────────────────────────────────────────────
if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL is not set — needed to read the legacy Postgres data.');
  console.error('   Set it in .env, then run: node scripts/migrate.js');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ||
    /neon\.tech|supabase|railway/.test(process.env.DATABASE_URL)
    ? { rejectUnauthorized: false }
    : false,
  connectionTimeoutMillis: 10000,
});

// pg Date | null → Firestore Timestamp | null
const ts = (d) => (d ? Timestamp.fromDate(new Date(d)) : null);
const num = (v) => (v == null ? null : Number(v));
const arr = (v) => (Array.isArray(v) ? v : []);

async function rows(sql) {
  const res = await pool.query(sql);
  return res.rows;
}

// ── USERS → Firebase Auth + users/{uid} + emailMappings/{email} ───────────────
async function migrateUsers() {
  const users = await rows('SELECT * FROM users');
  console.log(`  users: ${users.length} rows`);

  // 1) Import into Firebase Auth, reusing the existing UUID as the Auth uid and
  //    carrying the bcrypt password hash over so logins keep working.
  const toImport = users
    .filter(u => u.password_hash)
    .map(u => ({
      uid: u.id,
      email: (u.email || '').toLowerCase(),
      displayName: u.name || undefined,
      passwordHash: Buffer.from(u.password_hash, 'utf8'),
    }));

  for (let i = 0; i < toImport.length; i += 1000) {
    const chunk = toImport.slice(i, i + 1000);
    const result = await auth.importUsers(chunk, { hash: { algorithm: 'BCRYPT' } });
    if (result.failureCount) {
      result.errors.forEach(e => console.warn(`    auth import failure [${e.index}]:`, e.error.message));
    }
  }

  // 2) Write the Firestore profile docs + email mappings (deterministic IDs).
  for (const u of users) {
    const uid = u.id;
    const email = (u.email || '').toLowerCase();
    await db.collection('users').doc(uid).set({
      name: u.name,
      email,
      educationLevel: u.education_level,
      city: u.city || null,
      stream: u.stream || null,
      specialization: u.specialization || null,
      branchId: u.branch_id || null,
      collegeType: u.college_type || null,
      cgpa: num(u.cgpa),
      currentProjects: u.current_projects || 0,
      hasInternship: u.has_internship || false,
      goal: u.goal || null,
      priority: u.priority || null,
      skills: arr(u.skills),
      interests: arr(u.interests),
      testResults: u.test_results || null,
      recommendedStream: u.recommended_stream || null,
      selectedCareerId: u.selected_career_id != null ? String(u.selected_career_id) : null,
      notifications: u.notifications !== false,
      language: u.language || 'en',
      isActive: u.is_active !== false,
      createdAt: ts(u.created_at),
      updatedAt: ts(u.updated_at),
      lastLoginAt: ts(u.last_login_at),
    });
    if (email) await db.collection('emailMappings').doc(email).set({ uid });
  }
}

// ── CAREERS → careers/{branch_slugifiedName} ──────────────────────────────────
// Returns a map of legacy integer id → new deterministic doc id, so roadmaps
// can be re-pointed and denormalized.
async function migrateCareers() {
  const careers = await rows('SELECT * FROM careers');
  console.log(`  careers: ${careers.length} rows`);

  const idMap = new Map();
  const careerById = new Map();
  for (const c of careers) {
    const id = `${c.branch}_${slugify(c.name)}`;
    idMap.set(c.id, id);
    const data = {
      branch: c.branch,
      category: c.category,
      icon: c.icon || null,
      name: c.name,
      entryRole: c.entry_role || null,
      salaryDisplay: c.salary_display || null,
      salaryMin: num(c.salary_min),
      salaryMax: num(c.salary_max),
      demand: c.demand || 'medium',
      demandScore: c.demand_score || 5,
      requiredSkills: arr(c.required_skills),
      projectsNeeded: c.projects_needed || 2,
      projectIdeas: arr(c.project_ideas),
      companiesTs: arr(c.companies_ts),
      companiesTop: arr(c.companies_top),
      growthPath: c.growth_path || null,
      isTrending: c.is_trending || false,
      isEmerging: c.is_emerging || false,
      isActive: c.is_active !== false,
      aiSummary: c.ai_summary || null,
      lastMarketUpdate: ts(c.last_market_update),
      createdAt: ts(c.created_at),
      updatedAt: ts(c.updated_at),
    };
    careerById.set(id, data);
    await db.collection('careers').doc(id).set(data, { merge: false });
  }
  return { idMap, careerById };
}

// ── INTERNSHIPS → internships/{slugifiedCompany_slugifiedRole} ────────────────
async function migrateInternships() {
  const internships = await rows('SELECT * FROM internships');
  console.log(`  internships: ${internships.length} rows`);
  for (const i of internships) {
    const id = `${slugify(i.company)}_${slugify(i.role)}`;
    await db.collection('internships').doc(id).set({
      emoji: i.emoji || null,
      company: i.company,
      role: i.role,
      duration: i.duration || null,
      stipend: i.stipend || null,
      deadline: i.deadline || null,
      streams: arr(i.streams),
      branches: arr(i.branches),
      minYear: i.min_year || 1,
      skills: arr(i.skills),
      applyUrl: i.apply_url || null,
      isVerified: i.is_verified !== false,
      isPaidToApply: i.is_paid_to_apply || false,
      isActive: i.is_active !== false,
      createdAt: ts(i.created_at),
    }, { merge: false });
  }
}

// ── ROADMAPS → roadmaps/{originalId} (+ denormalized career fields) ───────────
async function migrateRoadmaps(idMap, careerById) {
  const roadmaps = await rows('SELECT * FROM roadmaps');
  console.log(`  roadmaps: ${roadmaps.length} rows`);
  for (const r of roadmaps) {
    const careerDocId = r.career_id != null ? idMap.get(r.career_id) || null : null;
    const career = careerDocId ? careerById.get(careerDocId) : null;
    // Reuse the source UUID as the doc id → re-runnable without duplicates.
    await db.collection('roadmaps').doc(r.id).set({
      userId: r.user_id,
      careerId: careerDocId,
      roadmapType: r.roadmap_type,
      phases: r.phases,
      metadata: r.metadata || {},
      isActive: r.is_active !== false,
      generatedBy: r.generated_by || 'template',
      careerName: career ? career.name : null,
      careerIcon: career ? career.icon : null,
      entryRole: career ? career.entryRole : null,
      salaryDisplay: career ? career.salaryDisplay : null,
      companiesTs: career ? career.companiesTs : [],
      companiesTop: career ? career.companiesTop : [],
      growthPath: career ? career.growthPath : null,
      createdAt: ts(r.created_at),
      updatedAt: ts(r.updated_at),
    });
  }
}

// ── ROADMAP PROGRESS → roadmaps/{roadmapId}/progress/{phaseIndex_taskIndex} ───
async function migrateRoadmapProgress() {
  const progress = await rows('SELECT * FROM roadmap_progress');
  console.log(`  roadmap_progress: ${progress.length} rows`);
  for (const p of progress) {
    if (!p.roadmap_id) continue;
    const id = `${p.phase_index}_${p.task_index != null ? p.task_index : 'phase'}`;
    await db.collection('roadmaps').doc(p.roadmap_id)
      .collection('progress').doc(id)
      .set({
        roadmapId: p.roadmap_id,
        userId: p.user_id,
        phaseIndex: p.phase_index,
        taskIndex: p.task_index != null ? p.task_index : null,
        isComplete: p.is_complete || false,
        notes: p.notes || null,
        completedAt: ts(p.completed_at),
      }, { merge: true });
  }
}

// ── TEST ATTEMPTS → users/{uid}/testAttempts/{originalId} ─────────────────────
async function migrateTestAttempts() {
  const attempts = await rows('SELECT * FROM test_attempts');
  console.log(`  test_attempts: ${attempts.length} rows`);
  for (const a of attempts) {
    if (!a.user_id) continue;
    await db.collection('users').doc(a.user_id)
      .collection('testAttempts').doc(a.id)
      .set({
        educationLevel: a.education_level || null,
        questions: arr(a.questions),
        scores: a.scores,
        recommended: a.recommended || null,
        durationSecs: a.duration_secs != null ? a.duration_secs : null,
        createdAt: ts(a.created_at),
      });
  }
}

// ── POSTS → posts/{originalId} (+ replyCount) and replies subcollection ───────
async function migratePosts() {
  const posts = await rows('SELECT * FROM posts');
  const replies = await rows('SELECT * FROM post_replies');
  console.log(`  posts: ${posts.length} rows, post_replies: ${replies.length} rows`);

  const replyCounts = new Map();
  for (const r of replies) {
    if (r.is_active !== false) replyCounts.set(r.post_id, (replyCounts.get(r.post_id) || 0) + 1);
  }

  for (const p of posts) {
    await db.collection('posts').doc(p.id).set({
      userId: p.user_id || null,
      authorName: p.author_name || null,
      authorMeta: p.author_meta || null,
      content: p.content,
      tags: arr(p.tags),
      likes: p.likes || 0,
      replyCount: replyCounts.get(p.id) || 0,
      isPinned: p.is_pinned || false,
      isActive: p.is_active !== false,
      createdAt: ts(p.created_at),
    });
  }

  for (const r of replies) {
    if (!r.post_id) continue;
    await db.collection('posts').doc(r.post_id)
      .collection('replies').doc(r.id)
      .set({
        userId: r.user_id || null,
        authorName: r.author_name || null,
        authorRole: r.author_role || null,
        content: r.content,
        isActive: r.is_active !== false,
        createdAt: ts(r.created_at),
      });
  }
}

// ── MARKET REFRESH LOG → marketRefreshLog/{originalId} ────────────────────────
async function migrateMarketRefreshLog() {
  const logs = await rows('SELECT * FROM market_refresh_log');
  console.log(`  market_refresh_log: ${logs.length} rows`);
  for (const l of logs) {
    await db.collection('marketRefreshLog').doc(String(l.id)).set({
      startedAt: ts(l.started_at),
      completedAt: ts(l.completed_at),
      careersUpdated: l.careers_updated || 0,
      newRolesAdded: l.new_roles_added || 0,
      status: l.status || 'success',
      errorMessage: l.error_message || null,
      claudeTokensUsed: l.claude_tokens_used != null ? l.claude_tokens_used : null,
    });
  }
}

async function migrate() {
  console.log('🔄 Migrating PostgreSQL → Firestore...\n');
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    console.error('❌ Cannot connect to PostgreSQL:', err.message);
    process.exit(1);
  }

  try {
    await migrateUsers();
    const { idMap, careerById } = await migrateCareers();
    await migrateInternships();
    await migrateRoadmaps(idMap, careerById);
    await migrateRoadmapProgress();
    await migrateTestAttempts();
    await migratePosts();
    await migrateMarketRefreshLog();
    console.log('\n✅ Migration complete.');
  } finally {
    await pool.end();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('\n❌ Migration failed:', err.message || JSON.stringify(err));
    process.exit(1);
  });
