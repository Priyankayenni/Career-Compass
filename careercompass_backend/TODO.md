# TODO — Supabase (Postgres) → Firebase (Firestore) migration

- [ ] Implement Firestore data access layer (`models/firestore.js`)
- [ ] Replace DB-based auth middleware with Firebase ID token verification (`middleware/auth.js`)
- [ ] Rewrite routes to Firestore:
  - [ ] `routes/auth.js`
  - [ ] `routes/users.js`
  - [ ] `routes/careers.js`
  - [ ] `routes/roadmap.js`
  - [ ] `routes/community.js`
  - [ ] `routes/test.js`
- [ ] Rewrite cron/service to write into Firestore (`services/marketRefresh.js`)
- [ ] Update `server.js` to remove Postgres connection
- [ ] Run smoke tests for the migrated endpoints

