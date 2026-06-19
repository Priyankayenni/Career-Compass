# CareerCompass v4 — Full Stack Deployment Guide

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│  Frontend (careercompass_v4.html)                           │
│  Single HTML file — deploy to Vercel / Netlify / any CDN    │
│  430+ careers · Dual roadmap · Market trend badges          │
│  Progress tracking · Gamification · Achievements             │
└────────────────────────┬────────────────────────────────────┘
                         │ API calls (fetch)
                         ▼
┌─────────────────────────────────────────────────────────────┐
│  Backend (Node.js + Express)                                │
│  Deploy to Railway / Render / Fly.io                        │
│                                                             │
│  Routes:                                                    │
│  POST /api/auth/register       → Create account            │
│  POST /api/auth/login          → JWT token                  │
│  GET  /api/careers             → Browse 430+ careers        │
│  POST /api/roadmap/generate    → AI roadmap (streaming)     │
│  POST /api/test/submit         → Save test results          │
│  GET  /api/community/posts     → Community feed             │
│  POST /api/careers/refresh     → Trigger market refresh     │
│  GET  /api/users/progress     → Progress & achievements     │
│  POST /api/users/progress     → Update task completion      │
│  GET  /api/users/notifications → Notification center       │
└────────────────────────┬────────────────────────────────────┘
                         │
         ┌───────────────┴───────────────┐
         ▼                               ▼
┌─────────────────┐           ┌──────────────────────┐
│  PostgreSQL      │           │  Anthropic API        │
│  (Railway /      │           │  claude-sonnet-4-6    │
│   Supabase /     │           │  - Roadmap generation │
│   Neon)          │           │  - Market refresh     │
│                  │           │  (with web_search)    │
│  - Progress data │           │                       │
│  - Achievements  │           │                       │
│  - Notifications │           │                       │
└─────────────────┘           └──────────────────────┘
```

---

## Quick Start (Local Development)

### 1. Backend Setup
```bash
cd backend
npm install
cp .env.example .env
# Fill in DATABASE_URL and ANTHROPIC_API_KEY in .env

# Create database and run migrations
createdb careercompass
node scripts/migrate.js

# Start development server
npm run dev
# Backend running at http://localhost:3001
```

### 2. Frontend Setup
```bash
# No build step needed — open careercompass_v4.html directly
# Or serve with:
npx serve . -p 3000
```

### 3. Connect Frontend to Backend
In `careercompass_v4.html`, find the API config section and set:
```javascript
const API_BASE = 'http://localhost:3001/api';
```

---

## Production Deployment

### Option A: Railway (Recommended — simplest)

**Backend:**
```bash
# Install Railway CLI
npm install -g @railway/cli
railway login
railway init
railway add postgresql        # Creates PostgreSQL instance automatically
railway up                    # Deploys backend

# Set environment variables in Railway dashboard:
# ANTHROPIC_API_KEY, JWT_SECRET, MARKET_REFRESH_ENABLED=true
```

**Frontend:**
```bash
# Deploy to Vercel
npm install -g vercel
vercel --prod careercompass_v4.html
```

### Option B: Render + Supabase

**Database:** Create free PostgreSQL on Supabase → copy connection string

**Backend:**
1. Push backend/ to GitHub
2. Create Render Web Service → connect GitHub repo
3. Set `DATABASE_URL` from Supabase
4. Set `ANTHROPIC_API_KEY`
5. Build command: `npm install`
6. Start command: `node server.js`

**Frontend:** Deploy `careercompass_v4.html` to Netlify (drag and drop)

### Option C: Fly.io (Best for scale)
```bash
cd backend
fly launch
fly secrets set ANTHROPIC_API_KEY=sk-ant-...
fly secrets set JWT_SECRET=your-32-char-secret
fly secrets set DATABASE_URL=postgresql://...
fly deploy
```

---

## Environment Variables Reference

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `ANTHROPIC_API_KEY` | ✅ | For roadmap generation & market refresh |
| `JWT_SECRET` | ✅ | Min 32 characters, random string |
| `JWT_EXPIRES_IN` | ❌ | Default: `7d` |
| `PORT` | ❌ | Default: `3001` |
| `FRONTEND_URL` | ✅ | Your Vercel/Netlify URL for CORS |
| `MARKET_REFRESH_ENABLED` | ❌ | `true` to enable weekly cron |
| `MARKET_REFRESH_CRON` | ❌ | Cron expression (default: Sunday 2AM IST) |
| `ADMIN_EMAILS` | ❌ | Comma-separated admin emails for manual refresh |

---

## Connecting Frontend to Backend

Add this to the `<script>` section of `careercompass_v4.html`, near the top:

```javascript
// ── API CONFIGURATION ─────────────────────────────────────────────
const API_BASE = 'https://your-backend.railway.app/api'; // Change this
let authToken = localStorage.getItem('cc_token') || null;

async function apiCall(endpoint, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  
  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: { ...headers, ...options.headers },
  });
  
  if (res.status === 401) {
    authToken = null;
    localStorage.removeItem('cc_token');
    // Optionally show login modal
  }
  
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Network error' }));
    throw new Error(err.error || 'API error');
  }
  
  return res.json();
}

// Use in launchApp() — save profile to backend
async function syncProfileToBackend() {
  if (!authToken) return; // Not logged in — local-only mode
  try {
    await apiCall('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify({
        currentProjects: S.currentProjects,
        cgpa: S.cgpa,
        skills: S.skills,
        interests: S.interests,
        goal: S.goal,
      }),
    });
  } catch (e) {
    console.warn('Profile sync failed:', e.message);
  }
}

// Use in setCareerForRoadmap — generate AI roadmap from backend
async function generateAIRoadmap(career) {
  if (!authToken || !career.id) return null;
  
  const response = await fetch(`${API_BASE}/roadmap/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`,
    },
    body: JSON.stringify({ careerId: career.id, roadmapType: S.roadmapMode }),
  });
  
  // Handle SSE streaming
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let phases = null;
  
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = decoder.decode(value).split('\n');
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = JSON.parse(line.slice(6));
        if (data.done && data.roadmapId) {
          return data;
        }
      }
    }
  }
  return null;
}
```

---

## API Endpoints Reference

### Auth
```
POST /api/auth/register   Body: {name, email, password, educationLevel, ...profile}
POST /api/auth/login      Body: {email, password}
GET  /api/auth/me         Header: Authorization: Bearer <token>
PUT  /api/auth/profile    Header: Authorization: Bearer <token>
```

### Careers
```
GET  /api/careers?branch=cse&q=engineer&demand=high
GET  /api/careers/branches
GET  /api/careers/:id
POST /api/careers/refresh   (admin only)
```

### Roadmap
```
GET  /api/roadmap              (saved roadmaps)
POST /api/roadmap/generate     Body: {careerId, roadmapType}  → SSE stream
GET  /api/roadmap/:id
PATCH /api/roadmap/:id/progress
```

### Test
```
GET  /api/test/questions?educationLevel=btech_3
POST /api/test/submit    Body: {educationLevel, scores, recommended}
GET  /api/test/history
```

### Community
```
GET  /api/community/posts?tag=placement
POST /api/community/posts    Body: {content, tags}
POST /api/community/posts/:id/reply
POST /api/community/posts/:id/like
```

---

## Market Refresh System

The weekly cron job:
1. Runs every Sunday at 2:00 AM IST
2. Calls Claude API with `web_search` tool for each branch
3. Claude searches current Indian job market trends
4. Updates demand scores for existing roles
5. Inserts 2-4 new emerging roles per branch
6. Logs everything to `market_refresh_log` table

**Manual trigger:**
```bash
curl -X POST https://your-api.railway.app/api/careers/refresh \
  -H "Authorization: Bearer <admin-token>"
```

---

## Cost Estimates (Monthly)

| Service | Free Tier | Paid |
|---------|-----------|------|
| Railway Backend | 500 hrs/mo free | $5/mo |
| Railway PostgreSQL | 1GB free | $5/mo |
| Vercel Frontend | Unlimited free | Free |
| Anthropic API | Pay per use | ~$2-5/mo (100 roadmaps + weekly refresh) |
| **Total** | **Free** | **~$12-15/mo** |

---

## Database Indexes for Performance

All critical indexes are included in `schema.sql`:
- `idx_careers_branch` — fast branch filtering
- `idx_careers_name_trgm` — fuzzy career name search
- `idx_users_email` — unique email lookup
- `idx_roadmaps_user` — user roadmap history
- `idx_posts_active` — community feed

---

## Progress Tracking & Gamification (New Feature)

### Overview
The enhanced progress tracking system includes:
- **XP & Leveling System**: Earn XP for completing tasks, gain levels
- **Achievement Badges**: 15+ achievements for milestones, streaks, skills
- **Daily Streaks**: Track consecutive learning days
- **Smart Notifications**: Daily reminders and weekly progress summaries
- **Analytics Dashboard**: Learning velocity, skill acquisition metrics

### Setup Commands

```bash
# Seed achievement badges into database
npm run seed-achievements

# Enable notifications (set in .env)
NOTIFICATIONS_ENABLED=true
```

### New API Endpoints

```
GET  /api/users/progress          → Get user progress, XP, achievements
POST /api/users/progress          → Update task completion, earn XP
GET  /api/users/notifications    → Get notification center
PUT  /api/users/notifications/:id → Mark notification as read
```

### Frontend Integration

The progress dashboard automatically appears on the home page for logged-in users, showing:
- Current XP, level, and progress to next level
- Daily streak with longest streak record
- Recent achievement badges
- Roadmap completion percentage
- Learning velocity (tasks per day)

### Achievement Categories

**Milestones**: First Step (1 task), Getting Started (10 tasks), Half Century (50 tasks), Century Maker (100 tasks)

**Streaks**: On Fire (3-day), Week Warrior (7-day), Monthly Master (30-day)

**Skills**: Skill Seeker (1 skill), Skill Builder (5 skills), Skill Master (10 skills)

**Secret**: Night Owl (task after midnight), Early Bird (task before 6 AM)

---

*CareerCompass v4 — Built for AP & Telangana students*
*430+ career paths · Dual AI roadmap · Weekly market refresh · Progress tracking & gamification*
