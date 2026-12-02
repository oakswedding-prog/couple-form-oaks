import assert from "node:assert/strict";

const projectId = "demo-oaks-submission-rules";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.ok(firestoreHost, "FIRESTORE_EMULATOR_HOST must be set by the runner");
assert.ok(authHost, "FIREBASE_AUTH_EMULATOR_HOST must be set by the runner");

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const ownerDocumentId = `submission-rules-owner-${suffix}`;
const privateDocumentId = `submission-rules-private-${suffix}`;
const protectedCreateId = `submission-rules-protected-${suffix}`;

async function jsonRequest(url, { method = "GET", token, body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }
  return { response, data };
}

async function signInAnonymously() {
  const { response, data } = await jsonRequest(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-test-key`,
    {
      method: "POST",
      body: { returnSecureToken: true },
    }
  );
  assert.equal(response.ok, true, `Anonymous sign-in failed: ${JSON.stringify(data)}`);
  assert.equal(typeof data.localId, "string");
  assert.equal(typeof data.idToken, "string");
  return { uid: data.localId, idToken: data.idToken };
}

function documentUrl(documentId) {
  return `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/submissions/${documentId}`;
}

async function createDocument(documentId, token, fields) {
  return jsonRequest(documentUrl(documentId), {
    method: "PATCH",
    token,
    body: { fields },
  });
}

try {
  const firstCouple = await signInAnonymously();
  const otherCouple = await signInAnonymously();

  const unauthenticatedMissingRead = await jsonRequest(documentUrl(ownerDocumentId));
  assert.equal(
    unauthenticatedMissingRead.response.status,
    403,
    "The missing-document exception must still require an authenticated couple session"
  );

  const missingRead = await jsonRequest(documentUrl(ownerDocumentId), {
    token: firstCouple.idToken,
  });
  assert.equal(
    missingRead.response.status,
    404,
    `A signed-in couple should read a missing submission as not-found, received ${missingRead.response.status}: ${JSON.stringify(missingRead.data)}`
  );

  const allowedCreate = await createDocument(ownerDocumentId, firstCouple.idToken, {
    id: { stringValue: ownerDocumentId },
    ownerUid: { stringValue: firstCouple.uid },
    finalized: { booleanValue: false },
    linkLocked: { booleanValue: false },
  });
  assert.equal(
    allowedCreate.response.status,
    200,
    `A couple should still be able to create its own submission: ${JSON.stringify(allowedCreate.data)}`
  );

  const ownerRead = await jsonRequest(documentUrl(ownerDocumentId), {
    token: firstCouple.idToken,
  });
  assert.equal(ownerRead.response.status, 200, "The creator should retain access to its unlocked record");

  const seededPrivateRecord = await createDocument(privateDocumentId, "owner", {
    id: { stringValue: privateDocumentId },
    ownerUid: { stringValue: "someone-else" },
    finalized: { booleanValue: false },
    linkLocked: { booleanValue: false },
  });
  assert.equal(seededPrivateRecord.response.status, 200);

  const deniedPrivateRead = await jsonRequest(documentUrl(privateDocumentId), {
    token: otherCouple.idToken,
  });
  assert.equal(
    deniedPrivateRead.response.status,
    403,
    "Allowing reads of missing submission paths must not allow reads of another couple's existing record"
  );

  const deniedProtectedCreate = await createDocument(protectedCreateId, firstCouple.idToken, {
    id: { stringValue: protectedCreateId },
    ownerUid: { stringValue: firstCouple.uid },
    displayId: { stringValue: "#999" },
  });
  assert.equal(
    deniedProtectedCreate.response.status,
    403,
    "The missing-document read exception must not weaken protected numbering fields"
  );

  console.log("Submission rules emulator smoke passed: missing reads are allowed, owned create/read works, and private/protected data stays denied.");
} finally {
  await Promise.all(
    [ownerDocumentId, privateDocumentId, protectedCreateId].map(async (documentId) => {
      await jsonRequest(documentUrl(documentId), { method: "DELETE", token: "owner" }).catch(() => {});
    })
  );
}
