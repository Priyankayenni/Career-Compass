// ── config/firebase.js — Firebase Admin SDK initialization ───────────────────
// Reads service-account credentials from environment variables so nothing
// sensitive is committed. FIREBASE_PRIVATE_KEY is stored with literal "\n"
// escape sequences in .env, which we convert back into real newlines here.
const admin = require('firebase-admin');

function buildCredential() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      'Missing Firebase credentials — set FIREBASE_PROJECT_ID, ' +
      'FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY in your .env'
    );
  }

  // .env stores newlines as the two-character sequence "\n"
  privateKey = privateKey.replace(/\\n/g, '\n');

  return admin.credential.cert({ projectId, clientEmail, privateKey });
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: buildCredential(),
    projectId: process.env.FIREBASE_PROJECT_ID,
  });
}

const db = admin.firestore();
const auth = admin.auth();
const { FieldValue, Timestamp } = admin.firestore;

// Lightweight connectivity check used at server startup.
async function connectDB() {
  // Listing collections requires valid credentials and reaches Firestore,
  // giving us an early, clear failure if the service account is misconfigured.
  await db.listCollections();
}

module.exports = { admin, db, auth, FieldValue, Timestamp, connectDB };
