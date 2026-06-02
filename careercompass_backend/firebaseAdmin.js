const admin = require('firebase-admin');

// Expect either:
// 1) GOOGLE_APPLICATION_CREDENTIALS pointing to a service account JSON file, OR
// 2) FIREBASE_SERVICE_ACCOUNT_JSON containing the JSON string.
function getServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON');
  }
}

function initFirebaseAdmin() {
  if (admin.apps.length) return admin;

  const serviceAccount = getServiceAccount();

  admin.initializeApp({
    credential: serviceAccount
      ? admin.credential.cert(serviceAccount)
      : admin.credential.applicationDefault(),
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET, // optional but recommended
  });

  return admin;
}

const app = initFirebaseAdmin();

module.exports = {
  admin: app,
  auth: app.auth(),
  db: app.firestore(),
  storage: app.storage ? app.storage() : null,
};

