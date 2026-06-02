// ── models/firestore.js — Firestore helpers (Admin SDK) ───────────────────
const { db } = require('../firebaseAdmin');

const USERS_COLLECTION = 'users';
const CAREERS_COLLECTION = 'careers';
const ROADmaps_COLLECTION = 'roadmaps';
const INTERNSHIPS_COLLECTION = 'internships';
const TEST_ATTEMPTS_COLLECTION = 'test_attempts';
const POSTS_COLLECTION = 'posts';
const MARKET_REFRESH_LOG_COLLECTION = 'market_refresh_log';

function usersDoc(uid) {
  return db.collection(USERS_COLLECTION).doc(uid);
}

function careersCollection() {
  return db.collection(CAREERS_COLLECTION);
}

function roadmapsCollection() {
  return db.collection(ROADmaps_COLLECTION);
}

function internshipsCollection() {
  return db.collection(INTERNSHIPS_COLLECTION);
}

function testAttemptsCollection() {
  return db.collection(TEST_ATTEMPTS_COLLECTION);
}

function postsCollection() {
  return db.collection(POSTS_COLLECTION);
}

function marketRefreshLogCollection() {
  return db.collection(MARKET_REFRESH_LOG_COLLECTION);
}

function authUserFromFirestoreDoc(snap) {
  if (!snap || !snap.exists) return null;
  return { id: snap.id, ...snap.data() };
}

async function getDocOr404(colRef, docId, res) {
  const snap = await colRef.doc(docId).get();
  if (!snap.exists) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  return snap;
}

module.exports = {
  db,
  USERS_COLLECTION,
  CAREERS_COLLECTION,
  ROADmaps_COLLECTION,
  INTERNSHIPS_COLLECTION,
  TEST_ATTEMPTS_COLLECTION,
  POSTS_COLLECTION,
  MARKET_REFRESH_LOG_COLLECTION,
  usersDoc,
  careersCollection,
  roadmapsCollection,
  internshipsCollection,
  testAttemptsCollection,
  postsCollection,
  marketRefreshLogCollection,
  authUserFromFirestoreDoc,
  getDocOr404,
};

