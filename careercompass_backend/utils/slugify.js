// ── utils/slugify.js — deterministic Firestore document IDs ──────────────────
// Used to build idempotent IDs for careers/internships so re-running inserts or
// migrations never creates duplicates.
function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-') // non-alphanumerics → hyphen
    .replace(/^-+|-+$/g, '')     // trim leading/trailing hyphens
    || 'unknown';
}

module.exports = { slugify };
