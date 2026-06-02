# Firebase Migration TODO (Supabase -> Firebase / Firestore)

## Plan summary
- Replace PostgreSQL query layer with Firestore data access.
- Replace Supabase-like auth flows with Firebase Authentication + Firestore user profiles.
- Update middleware to verify Firebase ID tokens.
- Rewrite each route to read/write Firestore collections/documents.
- Update cron/market refresh service to write to Firestore.

## Steps
- [ ] Inspect remaining route files and any dependencies for SQL usage.
- [ ] Implement Firestore access layer (models/firestore.js) and remove pg Pool usage from routes.
- [ ] Implement Firebase auth middleware (verify ID token via Admin SDK).
- [ ] Rewrite `routes/auth.js` to use Firebase Admin Auth (create user / verify credentials via Firebase Auth REST if needed) and store profile in Firestore.
- [ ] Rewrite `routes/users.js`, `routes/careers.js`, `routes/roadmap.js`, `routes/community.js`, `routes/test.js` to use Firestore.
- [ ] Rewrite `services/marketRefresh.js` to update Firestore documents and logs.
- [ ] Remove/retire `models/db.js` usage (or keep it unused).
- [ ] Ensure `server.js` calls Firestore initialization (no SQL connect).
- [ ] Update `package.json` deps if required.
- [ ] Smoke test endpoints: health/auth/register/login/me/profile, careers list, roadmap generate, community posts/replies, test submit/history.

