// ── services/marketRefresh.js — Weekly AI-powered market data refresh ─────────
// Runs every Sunday 2AM IST — updates careers AND internships automatically
const cron = require('node-cron');
const Anthropic = require('@anthropic-ai/sdk');
const { db, FieldValue } = require('../config/firebase');
const { slugify } = require('../utils/slugify');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Deterministic IDs make every insert idempotent — re-running the refresh never
// creates duplicates, so no existence check is needed before .set().
const careerId = (branch, name) => `${branch}_${slugify(name)}`;
const internshipId = (company, role) => `${slugify(company)}_${slugify(role)}`;

async function runRefresh() {
  const logRef = await db.collection('marketRefreshLog').add({
    status: 'running',
    startedAt: FieldValue.serverTimestamp(),
    completedAt: null,
    careersUpdated: 0,
    newRolesAdded: 0,
    claudeTokensUsed: 0,
  });
  let careersUpdated = 0, newRolesAdded = 0, newInternshipsAdded = 0, expiredInternships = 0, tokensUsed = 0;

  try {
    console.log('[MarketRefresh] Starting weekly refresh...');

    // ── PART 1: Career demand + new roles ────────────────────────────────────
    const branches = ['cse', 'ece', 'mech', 'civil', 'eee', 'ca', 'bipc'];
    for (const branch of branches) {
      console.log(`[MarketRefresh] Careers: ${branch}`);
      const existingSnap = await db.collection('careers')
        .where('branch', '==', branch)
        .where('isActive', '==', true)
        .get();
      const existingByName = new Map();
      existingSnap.docs.forEach(d => existingByName.set(d.data().name, { id: d.id, ...d.data() }));
      const existingNames = [...existingByName.keys()];

      const result = await refreshBranch(branch, existingNames);
      tokensUsed += result.tokensUsed;

      for (const update of result.updates) {
        const career = existingByName.get(update.name);
        if (career && career.demand !== update.demand) {
          await db.collection('careers').doc(career.id).update({
            demand: update.demand,
            demandScore: update.demandScore,
            isTrending: update.isTrending || false,
            isEmerging: update.isEmerging || false,
            lastMarketUpdate: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          careersUpdated++;
        }
      }

      for (const newRole of result.newRoles) {
        try {
          const id = careerId(branch, newRole.name);
          // merge:false → idempotent insert keyed on the deterministic ID.
          await db.collection('careers').doc(id).set({
            branch,
            category: newRole.category,
            icon: newRole.icon || '⚡',
            name: newRole.name,
            entryRole: newRole.entry_role,
            salaryDisplay: newRole.salary_display,
            salaryMin: newRole.salary_min || 3,
            salaryMax: newRole.salary_max || 20,
            demand: newRole.demand || 'medium',
            demandScore: newRole.demand_score || 5,
            requiredSkills: newRole.required_skills || [],
            projectsNeeded: newRole.projects_needed || 2,
            projectIdeas: newRole.project_ideas || [],
            companiesTs: newRole.companies_ts || [],
            companiesTop: newRole.companies_top || [],
            growthPath: newRole.growth_path || '',
            isTrending: newRole.is_trending || false,
            isEmerging: newRole.is_emerging || false,
            isActive: true,
            aiSummary: null,
            lastMarketUpdate: FieldValue.serverTimestamp(),
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: false });
          newRolesAdded++;
        } catch (e) {
          console.error(`[MarketRefresh] Role insert failed: ${newRole.name}`, e.message);
        }
      }
      await new Promise(r => setTimeout(r, 2000));
    }

    // ── PART 2: Expire old internships ───────────────────────────────────────
    console.log('[MarketRefresh] Checking expired internships...');
    expiredInternships = await markExpiredInternships();
    console.log(`[MarketRefresh] Expired: ${expiredInternships} internships`);

    // ── PART 3: Find new internships ─────────────────────────────────────────
    const streams = [
      { stream:'cse',   label:'Computer Science / Software Engineering' },
      { stream:'ece',   label:'Electronics & Communication Engineering' },
      { stream:'mech',  label:'Mechanical Engineering' },
      { stream:'civil', label:'Civil Engineering' },
      { stream:'eee',   label:'Electrical Engineering' },
      { stream:'ca',    label:'Commerce / CA / Finance' },
      { stream:'bipc',  label:'Medical / Pharmacy / Biotech' },
    ];

    for (const { stream, label } of streams) {
      console.log(`[MarketRefresh] Internships: ${stream}`);
      const existingSnap = await db.collection('internships')
        .where('isActive', '==', true)
        .where('branches', 'array-contains', stream)
        .get();
      const existingIds = new Set(existingSnap.docs.map(d => d.id));
      const result = await refreshInternships(stream, label);
      tokensUsed += result.tokensUsed;

      for (const intern of result.newInternships) {
        const id = internshipId(intern.company, intern.role);
        const isNew = !existingIds.has(id);
        try {
          await db.collection('internships').doc(id).set({
            emoji: intern.emoji || '🏢',
            company: intern.company,
            role: intern.role,
            duration: intern.duration || '2–3 months',
            stipend: intern.stipend || 'Varies',
            deadline: intern.deadline || 'Rolling',
            streams: intern.streams || [stream],
            branches: intern.branches || [stream],
            minYear: intern.min_year || 2,
            skills: intern.skills || [],
            applyUrl: intern.apply_url || null,
            isVerified: false,
            isPaidToApply: false,
            isActive: true,
            createdAt: FieldValue.serverTimestamp(),
          }, { merge: false });
          if (isNew) {
            newInternshipsAdded++;
            console.log(`[MarketRefresh] + Internship: ${intern.company} — ${intern.role}`);
          }
        } catch (e) {
          console.error(`[MarketRefresh] Internship insert failed: ${intern.company}`, e.message);
        }
      }
      await new Promise(r => setTimeout(r, 3000));
    }

    await logRef.update({
      status: 'success',
      completedAt: FieldValue.serverTimestamp(),
      careersUpdated,
      newRolesAdded: newRolesAdded + newInternshipsAdded,
      claudeTokensUsed: tokensUsed,
    });

    console.log(`[MarketRefresh] ✅ Done`);
    console.log(`  Careers updated:     ${careersUpdated}`);
    console.log(`  New career roles:    ${newRolesAdded}`);
    console.log(`  New internships:     ${newInternshipsAdded}`);
    console.log(`  Expired internships: ${expiredInternships}`);
    console.log(`  Total tokens used:   ${tokensUsed}`);
    return { careersUpdated, newRolesAdded, newInternshipsAdded, expiredInternships, tokensUsed };

  } catch (err) {
    console.error('[MarketRefresh] ❌ Failed:', err.message);
    await logRef.update({
      status: 'failed',
      completedAt: FieldValue.serverTimestamp(),
      errorMessage: err.message,
    });
    throw err;
  }
}

// ── EXPIRE OLD INTERNSHIPS ────────────────────────────────────────────────────
async function markExpiredInternships() {
  const monthMap = {
    Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5,
    Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11
  };
  const now = new Date();
  const activeSnap = await db.collection('internships')
    .where('isActive', '==', true)
    .get();

  // Batch the inactive-marking writes so many expirations commit atomically.
  const batch = db.batch();
  let expired = 0;
  for (const doc of activeSnap.docs) {
    const i = doc.data();
    if (!i.deadline || i.deadline === 'Rolling') continue;
    try {
      const parts = i.deadline.replace(',', '').split(' ');
      if (parts.length < 2) continue;
      const month = monthMap[parts[0].substring(0, 3)];
      const day = parseInt(parts[1]);
      if (month === undefined || isNaN(day)) continue;
      const deadlineDate = new Date(now.getFullYear(), month, day);
      if (deadlineDate < now) {
        batch.update(doc.ref, { isActive: false });
        expired++;
      }
    } catch (_) {}
  }
  if (expired > 0) await batch.commit();
  return expired;
}

// ── FIND NEW INTERNSHIPS VIA CLAUDE + WEB SEARCH ─────────────────────────────
async function refreshInternships(stream, streamLabel) {
  const prompt = `You are an internship research assistant for students in Andhra Pradesh and Telangana, India.

Current date: ${new Date().toLocaleDateString('en-IN', { weekday:'long', year:'numeric', month:'long', day:'numeric' })}

Search the web RIGHT NOW for currently open internship opportunities in India for: ${streamLabel} students.

Rules — ONLY include internships that are:
1. Currently open and accepting applications today
2. Completely FREE to apply — no application fee
3. From real verified companies or government organisations in India
4. Suitable for B.Tech or B.Sc students in Year 2, 3 or 4
5. Based in India — Hyderabad / AP / Telangana preferred but pan-India is fine

Search for at least 4 internships. Verify each one is real and currently open.

Return ONLY valid JSON — no markdown, no explanation:
{
  "newInternships": [
    {
      "emoji": "single emoji for the company type",
      "company": "Exact company name",
      "role": "Exact internship title",
      "duration": "e.g. 2 months",
      "stipend": "e.g. Rs.10000/mo or Unpaid",
      "deadline": "e.g. Apr 30 or Rolling",
      "streams": ["btech"],
      "branches": ["${stream}"],
      "min_year": 2,
      "skills": ["Skill 1", "Skill 2", "Skill 3"],
      "apply_url": "https://actual-application-url.com"
    }
  ]
}

CRITICAL: Only include internships you actually found via web search.
If none found, return: {"newInternships": []}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 3000,
    tools: [{ type: 'web_search_20250305', name: 'web_search' }],
    messages: [{ role: 'user', content: prompt }],
  });

  const tokensUsed = (response.usage?.input_tokens||0) + (response.usage?.output_tokens||0);
  const text = response.content.filter(b => b.type==='text').map(b => b.text).join('');

  try {
    const cleaned = text.replace(/```json\n?|\n?```/g,'').trim();
    const parsed = JSON.parse(cleaned);
    return { newInternships: parsed.newInternships||[], tokensUsed };
  } catch (e) {
    console.error(`[MarketRefresh] Internship JSON parse error (${stream}):`, e.message);
    return { newInternships: [], tokensUsed };
  }
}

// ── BRANCH-LEVEL CAREER REFRESH ───────────────────────────────────────────────
async function refreshBranch(branch, existingNames) {
  const branchLabels = {
    cse:'Computer Science & Software Engineering',
    ece:'Electronics & Communication Engineering',
    mech:'Mechanical Engineering',
    civil:'Civil Engineering',
    eee:'Electrical & Electronics Engineering',
    ca:'Chartered Accountancy & Commerce/Finance',
    bipc:'Medicine, Pharmacy & Biotech',
  };

  const prompt = `You are a job market analyst for India, AP/Telangana region.
Current date: ${new Date().toLocaleDateString('en-IN', { month:'long', year:'numeric' })}
Field: "${branchLabels[branch]}"

Task 1 — Update demand for these existing roles: ${existingNames.slice(0,30).join(', ')}
Task 2 — Find 2-3 new roles that emerged in India in the last 6 months NOT in the list above.

Return ONLY JSON:
{
  "updates": [
    {
      "name": "exact role name from list above",
      "demand": "high|medium|low",
      "demandScore": 7,
      "isTrending": true,
      "isEmerging": false
    }
  ],
  "newRoles": [
    {
      "name": "New Role Title",
      "category": "Category",
      "icon": "emoji",
      "entry_role": "Junior Title",
      "salary_display": "Rs.X-Y LPA",
      "salary_min": 4,
      "salary_max": 20,
      "demand": "high",
      "demandScore": 7,
      "required_skills": ["s1","s2","s3","s4","s5"],
      "projects_needed": 2,
      "project_ideas": ["p1","p2"],
      "companies_ts": ["Company Hyderabad"],
      "companies_top": ["Top Company"],
      "growth_path": "Junior to Senior to Lead",
      "is_trending": true,
      "is_emerging": true
    }
  ]
}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2000,
    tools: [{ type: 'web_search_20250305', name: 'web_search' }],
    messages: [{ role: 'user', content: prompt }],
  });

  const tokensUsed = (response.usage?.input_tokens||0) + (response.usage?.output_tokens||0);
  const text = response.content.filter(b => b.type==='text').map(b => b.text).join('');

  try {
    const cleaned = text.replace(/```json\n?|\n?```/g,'').trim();
    const parsed = JSON.parse(cleaned);
    return { updates: parsed.updates||[], newRoles: parsed.newRoles||[], tokensUsed };
  } catch (e) {
    console.error(`[MarketRefresh] JSON parse error (${branch}):`, e.message);
    return { updates: [], newRoles: [], tokensUsed };
  }
}

// ── CRON SCHEDULER ────────────────────────────────────────────────────────────
function startCron() {
  const cronExpr = process.env.MARKET_REFRESH_CRON || '30 20 * * 6';
  cron.schedule(cronExpr, async () => {
    console.log(`[MarketRefresh] Cron triggered at ${new Date().toISOString()}`);
    try { await runRefresh(); }
    catch (err) { console.error('[MarketRefresh] Cron failed:', err.message); }
  }, { timezone: 'Asia/Kolkata' });
  console.log(`[MarketRefresh] ✅ Cron scheduled — Every Sunday 2AM IST`);
  console.log(`[MarketRefresh]    Updates: careers + internships`);
}

module.exports = { runRefresh, startCron };
