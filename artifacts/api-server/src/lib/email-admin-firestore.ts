import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

const PROJECT_ID = "oaks-couple-questionnaire";
const APP_NAME = "oaks-email-delivery";

let cachedDb: Firestore | null = null;

export function getEmailAdminFirestore(): Firestore {
  if (cachedDb) return cachedDb;

  const existingApp = getApps().find((candidate) => candidate.name === APP_NAME);
  if (existingApp) {
    cachedDb = getFirestore(existingApp);
    return cachedDb;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!serviceAccountJson) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured on the server.");
  }

  let serviceAccount: Record<string, unknown>;
  try {
    serviceAccount = JSON.parse(serviceAccountJson) as Record<string, unknown>;
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is invalid.");
  }

  const app = initializeApp(
    {
      credential: cert(serviceAccount as Parameters<typeof cert>[0]),
      projectId: PROJECT_ID,
    },
    APP_NAME,
  );
  cachedDb = getFirestore(app);
  return cachedDb;
}
