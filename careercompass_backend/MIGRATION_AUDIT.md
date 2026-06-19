# Postgres → Firebase/Firestore Migration Audit (Backend)

This audit is derived from the current backend source code in this repo:
- `scripts/schema.sql` (authoritative Postgres schema)
- `routes/*` (query patterns + joins/pagination)
- `services/marketRefresh.js` (cron update volume + write patterns)
- `middleware/auth.js` + `routes/auth.js` + `firebaseAdmin.js` (auth verification + user profile source)

> Scope note: There is no Supabase usage in this backend right now (no `@supabase/*` deps in `package.json`). The practical backend migration task here is **Postgres → Firestore**. Auth is already on Firebase.

---

## 0) What’s already on Firebase (auth)

The backend authenticates requests using Firebase ID tokens:
- `middleware/auth.js`
  - `admin.auth().verifyIdToken(idToken)`
  - Loads user profile from Firestore: `users/{uid}`
- `routes/auth.js`
  - `/register` uses `admin.auth().createUser` and writes profile into Firestore `users` collection
  - `/login` returns HTTP 410: login must happen on the client via Firebase Auth

Therefore:
- Firestore security rules must protect `users/{uid}` and downstream reads/writes.
- Postgres data domains should become Firestore domains after migration.

---

## 1) Postgres tables: full column list, types, FKs

Authoritative schema: `scripts/schema.sql`.

### 1.1 `users`
**PK**: `id UUID DEFAULT uuid_generate_v4()`

Columns:
- `id` (UUID, PK)
- `name` (VARCHAR(100), NOT NULL)
- `email` (VARCHAR(255), UNIQUE, NOT NULL)
- `password_hash` (VARCHAR(255), NOT NULL) — currently written/managed only if legacy flows exist
- `city` (VARCHAR(100), nullable)

Education/profile:
- `education_level` (VARCHAR(50), NOT NULL)
- `stream` (VARCHAR(50), nullable)
- `specialization` (VARCHAR(150), nullable)
- `branch_id` (VARCHAR(20), nullable)
- `college_type` (VARCHAR(20), nullable)
- `cgpa` (DECIMAL(3,2), nullable)
- `current_projects` (INTEGER DEFAULT 0)
- `has_internship` (BOOLEAN DEFAULT FALSE)

Preferences:
- `goal` (TEXT, nullable)
- `priority` (VARCHAR(50), nullable)
- `skills` (JSONB DEFAULT '[]', NOT constrained)
- `interests` (JSONB DEFAULT '[]', NOT constrained)

Test results:
- `test_results` (JSONB, nullable)
- `recommended_stream` (VARCHAR(10), nullable)
- `selected_career_id` (INTEGER, nullable)

Meta:
- `notifications` (BOOLEAN DEFAULT TRUE)
- `language` (VARCHAR(10) DEFAULT 'en')
- `is_active` (BOOLEAN DEFAULT TRUE)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())
- `updated_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())
- `last_login_at` (TIMESTAMP WITH TIME ZONE, nullable)

Triggers:
- `update_updated_at` before update on `users`

Indexes:
- `idx_users_email (email)`
- `idx_users_education (education_level, branch_id)`

---

### 1.2 `careers`
**PK**: `id SERIAL PRIMARY KEY`

Columns:
- `id` (SERIAL, PK)
- `branch` (VARCHAR(20), NOT NULL)
- `category` (VARCHAR(60), NOT NULL)
- `icon` (VARCHAR(10), nullable)
- `name` (VARCHAR(150), NOT NULL)
- `entry_role` (VARCHAR(200), nullable)
- `salary_display` (VARCHAR(50), nullable)

Salary numeric:
- `salary_min` (INTEGER, nullable)
- `salary_max` (INTEGER, nullable)

Demand ranking:
- `demand` (VARCHAR(10) DEFAULT 'medium')
- `demand_score` (INTEGER DEFAULT 5)

Arrays / JSON:
- `required_skills` (JSONB NOT NULL DEFAULT '[]')
- `projects_needed` (INTEGER DEFAULT 2)
- `project_ideas` (JSONB NOT NULL DEFAULT '[]')
- `companies_ts` (JSONB NOT NULL DEFAULT '[]')
- `companies_top` (JSONB NOT NULL DEFAULT '[]')

Other:
- `growth_path` (TEXT, nullable)
- `is_trending` (BOOLEAN DEFAULT FALSE)
- `is_emerging` (BOOLEAN DEFAULT FALSE)
- `is_active` (BOOLEAN DEFAULT TRUE)
- `ai_summary` (TEXT, nullable)
- `last_market_update` (TIMESTAMP WITH TIME ZONE, nullable)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())
- `updated_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_careers_branch (branch)`
- `idx_careers_demand (demand_score DESC)`
- `idx_careers_name_trgm` (GIN + trigram on `name`)
- `idx_careers_category (branch, category)`

---

### 1.3 `roadmaps`
**PK**: `id UUID DEFAULT uuid_generate_v4()`

FKs:
- `user_id` UUID REFERENCES `users(id)` ON DELETE CASCADE
- `career_id` INTEGER REFERENCES `careers(id)` ON DELETE SET NULL

Columns:
- `id` (UUID, PK)
- `user_id` (UUID, FK)
- `career_id` (INTEGER, FK nullable via ON DELETE SET NULL)
- `roadmap_type` (VARCHAR(20) NOT NULL) — 'interest' | 'test_score' | 'standard'
- `phases` (JSONB NOT NULL) — array of phase objects
- `metadata` (JSONB DEFAULT '{}')
- `is_active` (BOOLEAN DEFAULT TRUE)
- `generated_by` (VARCHAR(20) DEFAULT 'template')
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())
- `updated_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_roadmaps_user (user_id, roadmap_type)`

---

### 1.4 `roadmap_progress`
**PK**: `id SERIAL PRIMARY KEY`

FKs:
- `roadmap_id` UUID REFERENCES `roadmaps(id)` ON DELETE CASCADE
- `user_id` UUID REFERENCES `users(id)` ON DELETE CASCADE

Columns:
- `id` (SERIAL, PK)
- `roadmap_id` (UUID FK)
- `user_id` (UUID FK)
- `phase_index` (INTEGER NOT NULL)
- `task_index` (INTEGER nullable)
- `is_complete` (BOOLEAN DEFAULT FALSE)
- `notes` (TEXT nullable)
- `completed_at` (TIMESTAMP WITH TIME ZONE nullable)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_progress_roadmap (roadmap_id, phase_index)`

---

### 1.5 `test_attempts`
**PK**: `id UUID DEFAULT uuid_generate_v4()`

FKs:
- `user_id` UUID REFERENCES `users(id)` ON DELETE CASCADE

Columns:
- `id` (UUID, PK)
- `user_id` (UUID FK)
- `education_level` (VARCHAR(50), nullable)
- `questions` (JSONB NOT NULL)
- `scores` (JSONB NOT NULL)
- `recommended` (VARCHAR(10), nullable)
- `duration_secs` (INTEGER nullable)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_test_user (user_id, created_at DESC)`

---

### 1.6 `internships`
**PK**: `id SERIAL PRIMARY KEY`

Columns:
- `id` (SERIAL, PK)
- `emoji` (VARCHAR(10), nullable)
- `company` (VARCHAR(200) NOT NULL)
- `role` (VARCHAR(200) NOT NULL)
- `duration` (VARCHAR(50), nullable)
- `stipend` (VARCHAR(50), nullable)
- `deadline` (VARCHAR(50), nullable)
- `streams` (JSONB NOT NULL DEFAULT '[]')
- `branches` (JSONB NOT NULL DEFAULT '[]')
- `min_year` (INTEGER DEFAULT 1)
- `skills` (JSONB NOT NULL DEFAULT '[]')
- `apply_url` (VARCHAR(500), nullable)
- `is_verified` (BOOLEAN DEFAULT TRUE)
- `is_paid_to_apply` (BOOLEAN DEFAULT FALSE)
- `is_active` (BOOLEAN DEFAULT TRUE)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_internships_active (is_active, is_verified)`

---

### 1.7 `posts`
**PK**: `id UUID DEFAULT uuid_generate_v4()`

FKs:
- `user_id` UUID REFERENCES `users(id)` ON DELETE SET NULL

Columns:
- `id` (UUID, PK)
- `user_id` (UUID FK, nullable)
- `author_name` (VARCHAR(100), nullable)
- `author_meta` (VARCHAR(200), nullable)
- `content` (TEXT NOT NULL)
- `tags` (JSONB DEFAULT '[]')
- `likes` (INTEGER DEFAULT 0)
- `is_pinned` (BOOLEAN DEFAULT FALSE)
- `is_active` (BOOLEAN DEFAULT TRUE)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_posts_active (is_active, created_at DESC)`
- `idx_posts_user (user_id)`

---

### 1.8 `post_replies`
**PK**: `id UUID DEFAULT uuid_generate_v4()`

FKs:
- `post_id` UUID REFERENCES `posts(id)` ON DELETE CASCADE
- `user_id` UUID REFERENCES `users(id)` ON DELETE SET NULL

Columns:
- `id` (UUID, PK)
- `post_id` (UUID FK)
- `user_id` (UUID FK nullable)
- `author_name` (VARCHAR(100), nullable)
- `author_role` (VARCHAR(200), nullable)
- `content` (TEXT NOT NULL)
- `is_active` (BOOLEAN DEFAULT TRUE)
- `created_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())

Indexes:
- `idx_replies_post (post_id, created_at)`

---

### 1.9 `market_refresh_log`
**PK**: `id SERIAL PRIMARY KEY`

Columns:
- `id` (SERIAL, PK)
- `started_at` (TIMESTAMP WITH TIME ZONE DEFAULT NOW())
- `completed_at` (TIMESTAMP WITH TIME ZONE nullable)
- `careers_updated` (INTEGER DEFAULT 0)
- `new_roles_added` (INTEGER DEFAULT 0)
- `status` (VARCHAR(20) DEFAULT 'running') — running/success/failed
- `error_message` (TEXT nullable)
- `claude_tokens_used` (INTEGER nullable)

---

## 2) Distinct query patterns in routes/* and marketRefresh.js

This section flags constructs that don’t translate 1:1 to Firestore.

### 2.1 `routes/careers.js`

1) Dynamic filtered list with pagination:
- SQL constructs:
  - WHERE composition from optional params
  - `name ILIKE $q OR entry_role ILIKE $q` (case-insensitive search)
  - ORDER BY multiple fields: `ORDER BY demand_score DESC, name ASC`
  - LIMIT/OFFSET pagination
  - Selected subset of columns
- Firestore implication:
  - Firestore does not support SQL-style `ILIKE` out of the box.
  - OFFSET pagination is inefficient; should use cursor-based pagination.
  - Multi-field composite ordering requires indexes.

2) Category list:
- `SELECT DISTINCT category FROM careers WHERE branch = $1 AND is_active = true ORDER BY category`
- Firestore implication: distinct queries are not first-class; likely maintain derived fields or client-side distinct after fetching.

3) Count total:
- `SELECT COUNT(*) FROM careers WHERE ${where}` (completes dynamic COUNT based on filters)
- Firestore implication: Use `count()` aggregation (new, billable read). For pagination totals, consider pre-computed counts or lazy-load pattern.

---

### 2.2 `routes/roadmap.js`

1) Roadmap list with LEFT JOIN + career info:
- SQL constructs:
  - `SELECT r.*, c.name, c.icon, c.entry_role ... FROM roadmaps r LEFT JOIN careers c ON r.career_id = c.id WHERE r.user_id = $1 ORDER BY r.created_at DESC`
  - Single FK join; no aggregation
- Firestore implication: Query `roadmaps` collection by `user_id`, then fetch each career doc by ID. This is separate round-trip per roadmap (N+1 concern). Consider denormalizing career name/icon into roadmap doc.

2) Streaming AI roadmap generation:
- SQL: Save phases as JSONB, metadata as JSONB after Claude response.
- Firestore implication: Identical; store `phases` array and `metadata` map in roadmap doc. Streaming write must complete before response ends.

3) Roadmap progress upsert:
- `INSERT INTO roadmap_progress (...) VALUES (...) ON CONFLICT (roadmap_id, phase_index, task_index) DO UPDATE SET ...`
- Firestore implication: Firestore has no ON CONFLICT. Use `set(..., { merge: true })` or read-then-write pattern.
- **Important:** This should be a sub-collection or compound doc ID: `roadmaps/{roadmapId}/progress/{phaseIndex}_{taskIndex}` or store entire progress array on roadmap doc.

---

### 2.3 `routes/test.js`

1) Insert test attempt with JSONB arrays:
- `INSERT INTO test_attempts (..., questions, scores, ...) VALUES (..., JSON.stringify(questions), JSON.stringify(scores), ...)`
- Firestore implication: Store `questions` and `scores` as maps/arrays within test_attempts doc. Direct equivalent.

2) Update user's test results in same tx:
- `UPDATE users SET test_results = $1, recommended_stream = $2 WHERE id = $3`
- Firestore implication: Two separate writes: `test_attempts` doc + update `users/{uid}` doc. Not atomic unless using a transaction.

3) Get user's last 10 attempts:
- `SELECT ... FROM test_attempts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`
- Firestore implication: Query collection-group or sub-collection. Use descending timestamp index.

---

### 2.4 `routes/users.js`

1) Internship filtering with JSONB membership test:
- `streams @> $1::jsonb OR streams @> $2::jsonb` (array contains)
- Firestore implication: No direct JSONB array operator. Must:
  - Fetch all active internships and filter in-app, or
  - Denormalize `streams` into separate Firestore array-contains queries (one per stream value), or
  - Add a composite `stream_tags` array field and use `array-contains` filter (cleaner).

2) COUNT stats on three collections:
- Three parallel `COUNT(*)` queries.
- Firestore implication: Use three separate `count()` aggregations. Each is a billable read.

3) Soft delete (account deactivation):
- `UPDATE users SET is_active = false WHERE id = $1`
- Firestore implication: Direct equivalent. But note: related docs (roadmaps, progress, test_attempts, posts, post_replies) are NOT cascade-deleted. (See main findings above.)

---

### 2.5 `routes/community.js`

1) Posts list with LEFT JOIN + aggregated replies:
- SQL: `LEFT JOIN post_replies r ON r.post_id = p.id ... GROUP BY p.id ... json_agg(json_build_object(...)) FILTER (WHERE r.id IS NOT NULL)`
- Firestore implication: Query `posts` collection, then for each post, query `posts/{postId}/replies` sub-collection. Client-side aggregation required (no server-side JOIN).
- **Cost:** O(n) reads for n posts + 1 read per post for replies collection. Pagination must load n posts, each requiring additional read.

2) Insert post (guest or logged-in):
- `INSERT INTO posts (user_id, author_name, author_meta, content, tags) VALUES (...)`
- Firestore implication: Direct write. Same structure.

3) Insert reply:
- `INSERT INTO post_replies (post_id, user_id, author_name, author_role, content) VALUES (...)`
- Firestore implication: Write to `posts/{postId}/replies/{replyId}` sub-collection. Note: post existence not validated via FK; must check separately.

4) Tag filtering:
- `tags @> $1::jsonb` (JSONB array contains)
- Firestore implication: Use `array-contains` filter on tags array field.

5) Like counter increment:
- `UPDATE posts SET likes = likes + 1 WHERE id = $1`
- Firestore implication: Use `FieldValue.increment(1)` for atomic counter. No lock required (unlike SQL row lock).

---

### 2.6 `services/marketRefresh.js`

#### Write Volume & Batch Limits

Refresh runs **once weekly** (cron: Sunday 02:00 IST by default, override via `MARKET_REFRESH_CRON`).

**Per-run write profile:**

1) **Career updates loop** (7 branches):
   - For each branch: fetch existing careers (~20–50 roles/branch), call Claude API
   - Claude returns: updates to existing roles + 2–3 new roles per branch
   - Expected: ~7 branches × (10–15 updates + 2–3 inserts) = **~100–150 career writes/run**

2) **Internship expiry** (mark `is_active=false`):
   - Scan all internships, parse deadline, compare to today
   - Expected: **~10–50 writes/run** (depends on rollover rate)

3) **Internship insertion loop** (7 branches):
   - For each stream: call Claude with web search
   - Claude returns: 2–5 new internships per stream
   - Expected: ~7 streams × (3–5 new) = **~21–35 new internships/run**
   - Rate limiting: **3-second delay per stream** (`await new Promise(r => setTimeout(r, 3000))`)

**Total write load: ~130–235 writes/week** (~19–33 writes/day average).
**Firestore daily limit**: 50k writes/day (free tier: sufficient).
**Batch rate limit**: Firestore has no built-in batch write limit, but Cloud Tasks + Pub/Sub allow queuing. For this volume, no batching needed.

**SQL Batch Pattern Note:**
- `INSERT ... ON CONFLICT DO NOTHING` used for duplicate safety (no upsert cost).
- Firestore equivalent: check doc exists, then `set(..., { merge: true })` or split read+write.

#### AI API Cost & Rate Limits

- **Claude API calls per run**: 7 (careers) + 7 (internships) = **14 API calls/week**
- **Expected tokens**: ~2000 input + ~1000 output per call × 14 = **~42k tokens/week**
- **Rate limit**: No hard limit for Claude API, but Claude usage is metered. Monitor via `claude_tokens_used` logged to `market_refresh_log`.

#### Error Handling & Idempotency

- Individual inserts wrapped in try-catch; parse errors logged but don't halt refresh.
- `ON CONFLICT DO NOTHING` ensures duplicate inserts are safe.
- Manual trigger endpoint (`POST /api/careers/refresh`) available for admin + async execution (no await).
- Failed refresh logged to `market_refresh_log` with `status='failed'` and error message.

---

## 3) Firestore Security Rules Draft

```firestore-rules
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    
    // ── Helper functions ───────────────────────────────────────────
    function isAuth() {
      return request.auth != null;
    }
    
    function isUser(uid) {
      return isAuth() && request.auth.uid == uid;
    }
    
    function isAdmin() {
      return isAuth() && get(/databases/$(database)/documents/admins/$(request.auth.uid)).data.role == 'admin';
    }
    
    function allowRead() {
      return true; // Public read by default; restrict per collection
    }
    
    // ── /users/{uid} ───────────────────────────────────────────────
    match /users/{uid} {
      allow read: if isAuth(); // Logged-in users can read any profile
      allow write: if isUser(uid); // User can only edit their own profile
      allow delete: if isUser(uid); // Soft delete via is_active=false, but permit hard delete
    }
    
    // ── /users/{uid}/roadmaps ──────────────────────────────────────
    // Store as: users/{uid}/roadmaps/{roadmapId}
    match /users/{uid}/roadmaps/{roadmapId} {
      allow read: if isUser(uid);
      allow create: if isUser(uid) && request.resource.data.keys().hasAll(['career_id', 'roadmap_type', 'phases']);
      allow update: if isUser(uid) && resource.data.user_id == request.auth.uid;
      allow delete: if isUser(uid);
      
      // ── /users/{uid}/roadmaps/{roadmapId}/progress ─────────────
      match /progress/{progressId} {
        allow read: if isUser(uid);
        allow write: if isUser(uid);
      }
    }
    
    // ── /users/{uid}/test_attempts ─────────────────────────────────
    match /users/{uid}/test_attempts/{attemptId} {
      allow read: if isUser(uid);
      allow create: if isUser(uid) && request.resource.data.keys().hasAll(['education_level', 'scores']);
      allow update, delete: if isUser(uid);
    }
    
    // ── /careers ───────────────────────────────────────────────────
    // Public read; admin write (via Cloud Function on marketRefresh)
    match /careers/{careerId} {
      allow read: if true;
      allow write: if isAdmin();
    }
    
    // ── /internships ───────────────────────────────────────────────
    // Public read; admin write
    match /internships/{internshipId} {
      allow read: if true;
      allow write: if isAdmin();
    }
    
    // ── /community/posts ───────────────────────────────────────────
    match /community/posts/{postId} {
      allow read: if resource.data.is_active == true;
      allow create: if request.resource.data.keys().hasAll(['content', 'author_name']) 
                      && request.resource.data.content.size() >= 10;
      allow update: if (isUser(resource.data.user_id) || isAdmin()) 
                      && request.resource.data.user_id == resource.data.user_id;
      allow delete: if (isUser(resource.data.user_id) || isAdmin());
      
      // ── /community/posts/{postId}/replies ──────────────────────
      match /replies/{replyId} {
        allow read: if get(/databases/$(database)/documents/community/posts/$(postId)).data.is_active == true;
        allow create: if request.resource.data.keys().hasAll(['content', 'author_name'])
                        && request.resource.data.content.size() >= 3
                        && get(/databases/$(database)/documents/community/posts/$(postId)).data.is_active == true;
        allow update: if (isUser(resource.data.user_id) || isAdmin())
                        && request.resource.data.user_id == resource.data.user_id;
        allow delete: if (isUser(resource.data.user_id) || isAdmin());
      }
    }
    
    // ── /market_refresh_log ────────────────────────────────────────
    // Admin read/write only; Cloud Function maintains
    match /market_refresh_log/{logId} {
      allow read: if isAdmin();
      allow write: if isAdmin();
    }
    
  }
}
```

---

## 4) Migration Roadmap: Key Decisions Before Work

### 4.1 Search Pattern for Careers
**Decision required:**
- **Option A (Prefix search)**: Add `name_lower` field + range queries in Firestore. Users can only search "Soft...", not "...ware". Simple, zero cost.
- **Option B (Full-text search)**: Integrate Algolia/Typesense. Index `careers`, search client-side, fetch docs by ID from Firestore. Higher infra cost (~$50–200/mo), but superior UX.

**Recommendation**: Start with Option A for MVP, migrate to Option B if search feedback is critical.

---

### 4.2 Cascading Deletes
**Decision required:**
- Postgres `ON DELETE CASCADE` (roadmaps, progress) and `ON DELETE SET NULL` (posts, replies) do **not** have Firestore equivalents.
- **Option A (Orphan data)**: Accept orphaned roadmap/progress/posts when user deletes account. Periodic cleanup job.
- **Option B (Explicit cleanup)**: Cloud Function on user document delete walks all related collections and deletes them.

**Recommendation**: Implement Option B via Cloud Function. Set `onDelete` trigger on `users/{uid}` document.

---

### 4.3 Password Hash Field
**Decision required:**
- `users.password_hash` is "currently written/managed only if legacy flows exist" (audit notes). Is anything still reading this?
- **Option A (Drop it)**: If auth is 100% Firebase Auth, don't migrate the field.
- **Option B (Migrate it)**: If any mobile app or legacy backend still has password-based auth, migrate + map to Firebase Auth in Cloud Function.

**Recommendation**: Confirm with frontend/mobile teams. If no usage, drop it.

---

### 4.4 Roadmap Progress Storage
**Decision required:**
- Schema has `roadmap_progress` as separate table (normalized). Firestore options:
  - **Option A (Sub-collection)**: `roadmaps/{roadmapId}/progress/{phaseIndex}_{taskIndex}`. Many small docs, many reads.
  - **Option B (Embedded array)**: Store `progress: [ { phase: 0, task: 0, isComplete: true }, ... ]` in roadmap doc. Simpler, but large doc if many tasks.

**Recommendation**: Use sub-collection if >100 tasks/roadmap expected; otherwise embed in roadmap doc.

---

## 5) Testing & Verification

Before cutover:
1. Migrate schema, indexes, and security rules to Firebase.
2. Run parallel Postgres + Firestore for 1 week; compare reads.
3. Load test: 100 concurrent users browsing careers + taking tests.
4. Verify `marketRefresh` Cloud Function completes within time quota.

---

## Appendix: File Locations & Next Steps

- Postgres schema: `scripts/schema.sql`
- Routes & patterns: `routes/*.js`
- Market refresh service: `services/marketRefresh.js`
- Auth middleware: `middleware/auth.js`, `routes/auth.js`
- Security rules draft: *above, section 3*

**Next: Implement decision framework for 4.1–4.4 before Cloud Function migration begins.**
