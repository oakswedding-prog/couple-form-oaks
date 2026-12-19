import { createHash } from "node:crypto";
import {
  cert,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import {
  FieldValue,
  getFirestore,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Transaction,
  Timestamp,
} from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

const FIREBASE_PROJECT_ID = "oaks-couple-questionnaire";
const FIREBASE_WEB_API_KEY = "AIzaSyDWpU42Owb-yd2YvrUPJyb9A5VC_UYZUtw";
const DEFAULT_STORAGE_BUCKET = "oaks-couple-questionnaire.firebasestorage.app";
const STORAGE_BUCKETS = new Set([
  DEFAULT_STORAGE_BUCKET,
  "oaks-couple-questionnaire.appspot.com",
]);
const ADMIN_EMAILS = new Set([
  "rahulratna88@gmail.com",
  "mywedding@oakswedding.com",
  "oaksoperations@gmail.com",
]);
const MAX_ATOMIC_WRITES = 500;

interface VerifiedFirebaseIdentity {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export type NumberingAction =
  | "assign"
  | "preview-renumber"
  | "check-delete"
  | "renumber"
  | "delete"
  | "recover"
  | "restore-recovered";

export interface NumberingChange {
  id: string;
  partner1: string;
  partner2: string;
  fromDisplayId: string | null;
  toDisplayId: string | null;
  fromSequenceNumber: number | null;
  toSequenceNumber: number | null;
}

interface NumberingRecord {
  id: string;
  ref: DocumentReference<DocumentData>;
  data: DocumentData;
  submittedAtMs: number | null;
  createTimeMs: number | null;
}

interface NumberingPlan {
  count: number;
  changes: NumberingChange[];
  revision: string;
  numberById: Map<string, { sequenceNumber: number; displayId: string }>;
}

export function calculateSubmissionNumbering(records: Array<{
  id: string;
  data: DocumentData;
  createTimeMs?: number | null;
}>): {
  submissionCount: number;
  revision: string;
  changes: NumberingChange[];
  numbersById: Record<string, { sequenceNumber: number; displayId: string }>;
} {
  const plan = buildNumberingPlan(
    records.map((record) => ({
      ...record,
      ref: null as unknown as DocumentReference<DocumentData>,
      submittedAtMs: parseSubmittedAt(record.data.submittedAt),
      createTimeMs: record.createTimeMs ?? null,
    }))
  );
  return {
    submissionCount: plan.count,
    revision: plan.revision,
    changes: plan.changes,
    numbersById: Object.fromEntries(plan.numberById),
  };
}

export interface NumberingRequest {
  action: NumberingAction;
  submissionId?: string;
  expectedRevision?: string;
  draftId?: string;
  sourceDraftUpdatedAt?: string;
  submission?: Record<string, unknown>;
}

export interface NumberingHttpResult {
  status: number;
  body: Record<string, unknown>;
}

export class NumberingServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly diagnostic?: string
  ) {
    super(message);
    this.name = "NumberingServiceError";
  }
}

let cachedApp: App | null = null;

function getFirebaseApp(): App {
  if (cachedApp) return cachedApp;

  const existingApp = getApps().find(
    (candidate) => candidate.name === "oaks-submission-numbering"
  );
  if (existingApp) {
    cachedApp = existingApp;
    return existingApp;
  }

  const usingEmulators =
    Boolean(process.env.FIRESTORE_EMULATOR_HOST) ||
    Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();

  if (!usingEmulators && !serviceAccountJson) {
    throw new NumberingServiceError(
      503,
      "numbering_not_configured",
      "Secure submission numbering is not configured on the server."
    );
  }

  let credentialOptions: { credential?: ReturnType<typeof cert> } = {};
  if (serviceAccountJson) {
    try {
      credentialOptions = {
        credential: cert(JSON.parse(serviceAccountJson)),
      };
    } catch {
      throw new NumberingServiceError(
        503,
        "invalid_firebase_service_account",
        "The server Firebase credential is invalid."
      );
    }
  }

  cachedApp = initializeApp(
    { projectId: FIREBASE_PROJECT_ID, ...credentialOptions },
    "oaks-submission-numbering"
  );
  return cachedApp;
}

function parseSubmittedAt(value: unknown): number | null {
  let time: number;
  if (typeof value === "string") {
    time = Date.parse(value);
  } else if (value instanceof Date) {
    time = value.getTime();
  } else if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof value.toDate === "function"
  ) {
    time = (value.toDate as () => Date)().getTime();
  } else {
    return null;
  }
  return Number.isFinite(time) && time > 0 ? time : null;
}

function currentDisplayId(sequenceNumber: number): string {
  return `#${String(sequenceNumber).padStart(3, "0")}`;
}

function currentNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function buildNumberingPlan(records: NumberingRecord[]): NumberingPlan {
  const ordered = [...records]
    .filter((record) => record.submittedAtMs !== null)
    .sort((left, right) => {
      const timeDifference = left.submittedAtMs! - right.submittedAtMs!;
      const creationTimeDifference =
        (left.createTimeMs ?? 0) - (right.createTimeMs ?? 0);
      return (
        timeDifference ||
        creationTimeDifference ||
        left.id.localeCompare(right.id)
      );
    });
  const eligibleIds = new Set(ordered.map((record) => record.id));
  const changes: NumberingChange[] = [];
  const numberById = new Map<
    string,
    { sequenceNumber: number; displayId: string }
  >();

  ordered.forEach((record, index) => {
    const sequenceNumber = index + 1;
    const displayId = currentDisplayId(sequenceNumber);
    numberById.set(record.id, { sequenceNumber, displayId });

    if (
      record.data.sequenceNumber !== sequenceNumber ||
      record.data.displayId !== displayId
    ) {
      changes.push({
        id: record.id,
        partner1: String(record.data.partner1 || "Partner 1"),
        partner2: String(record.data.partner2 || "Partner 2"),
        fromDisplayId:
          typeof record.data.displayId === "string"
            ? record.data.displayId
            : null,
        toDisplayId: displayId,
        fromSequenceNumber: currentNumber(record.data.sequenceNumber),
        toSequenceNumber: sequenceNumber,
      });
    }
  });

  for (const record of records) {
    if (eligibleIds.has(record.id)) continue;
    if (record.data.sequenceNumber == null && record.data.displayId == null) {
      continue;
    }
    changes.push({
      id: record.id,
      partner1: String(record.data.partner1 || "Partner 1"),
      partner2: String(record.data.partner2 || "Partner 2"),
      fromDisplayId:
        typeof record.data.displayId === "string" ? record.data.displayId : null,
      toDisplayId: null,
      fromSequenceNumber: currentNumber(record.data.sequenceNumber),
      toSequenceNumber: null,
    });
  }

  const revisionPayload = records
    .map((record) => ({
      id: record.id,
      submittedAtMs: record.submittedAtMs,
      createTimeMs: record.createTimeMs,
      displayId: record.data.displayId ?? null,
      sequenceNumber: record.data.sequenceNumber ?? null,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const revision = createHash("sha256")
    .update(JSON.stringify(revisionPayload))
    .digest("hex");

  return { count: ordered.length, changes, revision, numberById };
}

async function readSubmissionRecords(
  db: Firestore,
  transaction?: Transaction
): Promise<NumberingRecord[]> {
  const collection = db.collection("submissions");
  const snapshot = transaction
    ? await transaction.get(collection)
    : await collection.get();
  return snapshot.docs.map((document) => {
    const data = document.data();
    return {
      id: document.id,
      ref: document.ref,
      data,
      submittedAtMs: parseSubmittedAt(data.submittedAt),
      createTimeMs: document.createTime?.toMillis() ?? null,
    };
  });
}

async function isAdminIdentity(
  db: Firestore,
  decoded: VerifiedFirebaseIdentity
): Promise<boolean> {
  if (typeof decoded.email !== "string") return false;

  const email = decoded.email.toLowerCase();
  if (decoded.email_verified === true && ADMIN_EMAILS.has(email)) return true;

  const adminDoc = await db.collection("admins").doc(email).get();
  return adminDoc.exists && adminDoc.data()?.active !== false;
}

function readBearerToken(authorization?: string): string {
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) {
    throw new NumberingServiceError(
      401,
      "authentication_required",
      "Sign in is required for this operation."
    );
  }
  return match[1].trim();
}

async function verifyProductionIdToken(
  token: string
): Promise<VerifiedFirebaseIdentity> {
  let response: Response;
  try {
    response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: token }),
        signal: AbortSignal.timeout(8_000),
      }
    );
  } catch {
    throw new NumberingServiceError(
      503,
      "identity_verification_unavailable",
      "Sign-in verification is temporarily unavailable. Please try again."
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | {
        users?: Array<{
          localId?: string;
          email?: string;
          emailVerified?: boolean;
          disabled?: boolean;
        }>;
      }
    | null;

  if (!response.ok) {
    if (response.status === 400 || response.status === 401) {
      throw new NumberingServiceError(
        401,
        "invalid_authentication",
        "Your sign-in expired. Please sign in again."
      );
    }
    throw new NumberingServiceError(
      503,
      "identity_verification_unavailable",
      "Sign-in verification is temporarily unavailable. Please try again."
    );
  }

  const user = payload?.users?.[0];
  if (!user?.localId || user.disabled) {
    throw new NumberingServiceError(
      401,
      "invalid_authentication",
      "Your sign-in expired. Please sign in again."
    );
  }
  return {
    uid: user.localId,
    email: user.email,
    email_verified: user.emailVerified === true,
  };
}

function validateRequest(value: unknown): NumberingRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new NumberingServiceError(400, "invalid_request", "Invalid request.");
  }
  const request = value as Record<string, unknown>;
  const actions: NumberingAction[] = [
    "assign",
    "preview-renumber",
    "check-delete",
    "renumber",
    "delete",
    "recover",
    "restore-recovered",
  ];
  if (!actions.includes(request.action as NumberingAction)) {
    throw new NumberingServiceError(400, "invalid_action", "Unknown numbering action.");
  }
  if (
    (
      request.action === "assign" ||
      request.action === "delete" ||
      request.action === "check-delete" ||
      request.action === "recover" ||
      request.action === "restore-recovered"
    ) &&
    (typeof request.submissionId !== "string" ||
      request.submissionId.length === 0 ||
      request.submissionId.length > 200 ||
      request.submissionId.includes("/"))
  ) {
    throw new NumberingServiceError(
      400,
      "invalid_submission_id",
      "A valid submission ID is required."
    );
  }
  if (
    (request.action === "recover" || request.action === "restore-recovered") &&
    (typeof request.draftId !== "string" ||
      request.draftId.length < 22 ||
      request.draftId.length > 256 ||
      request.draftId.includes("/"))
  ) {
    throw new NumberingServiceError(400, "invalid_draft_id", "A valid draft ID is required.");
  }
  if (
    request.action === "recover" &&
    (!request.submission ||
      typeof request.submission !== "object" ||
      Array.isArray(request.submission))
  ) {
    throw new NumberingServiceError(400, "invalid_recovery", "Recovery details are incomplete.");
  }
  if (
    request.action === "recover" &&
    new TextEncoder().encode(JSON.stringify(request.submission)).byteLength > 900 * 1024
  ) {
    throw new NumberingServiceError(
      413,
      "recovery_too_large",
      "This recovered submission is too large to save safely. No data was changed."
    );
  }
  if (
    request.action === "renumber" &&
    (typeof request.expectedRevision !== "string" ||
      !/^[a-f0-9]{64}$/.test(request.expectedRevision))
  ) {
    throw new NumberingServiceError(
      400,
      "invalid_preview_revision",
      "Refresh the renumber preview and try again."
    );
  }
  return request as unknown as NumberingRequest;
}

function safeNumberingDiagnostic(error: unknown): string {
  const raw =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error || "Unknown server error");
  return raw
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]")
    .replace(/(?:gs:\/\/|https?:\/\/)[^\s"']+/gi, "[storage reference redacted]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[identifier redacted]")
    .replace(/\s+/g, " ")
    .slice(0, 240);
}

function containsInlineImageData(value: unknown): boolean {
  if (typeof value === "string") {
    return /data:image\/[a-zA-Z0-9.+_-]+;base64,/i.test(value);
  }
  if (Array.isArray(value)) return value.some(containsInlineImageData);
  if (value && typeof value === "object") {
    return Object.values(value).some(containsInlineImageData);
  }
  return false;
}

function assertAtomicWriteLimit(writeCount: number): void {
  if (writeCount > MAX_ATOMIC_WRITES) {
    throw new NumberingServiceError(
      413,
      "too_many_submissions",
      "There are too many submission-number changes for one safe atomic update. No numbers were changed."
    );
  }
}

function applyNumberingChanges(
  transaction: Transaction,
  records: NumberingRecord[],
  plan: NumberingPlan
): void {
  const recordById = new Map(records.map((record) => [record.id, record]));
  for (const change of plan.changes) {
    const record = recordById.get(change.id);
    if (!record) continue;
    if (change.toSequenceNumber === null || change.toDisplayId === null) {
      transaction.update(record.ref, {
        sequenceNumber: FieldValue.delete(),
        displayId: FieldValue.delete(),
      });
    } else {
      transaction.update(record.ref, {
        sequenceNumber: change.toSequenceNumber,
        displayId: change.toDisplayId,
      });
    }
  }
}

async function getAuthorizedContext(authorization?: string) {
  const app = getFirebaseApp();
  const token = readBearerToken(authorization);
  let decoded: VerifiedFirebaseIdentity;
  try {
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      const { getAuth } = await import("firebase-admin/auth");
      decoded = await getAuth(app).verifyIdToken(token);
    } else {
      decoded = await verifyProductionIdToken(token);
    }
  } catch (error) {
    if (error instanceof NumberingServiceError) throw error;
    throw new NumberingServiceError(
      401,
      "invalid_authentication",
      "Your sign-in expired. Please sign in again."
    );
  }
  return { app, db: getFirestore(app), decoded };
}

export function parseFirebaseMoodboardImageSource(source: string): {
  bucket: string;
  objectPath: string;
} {
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
    }
  };
  const value = source.trim();
  let bucket = DEFAULT_STORAGE_BUCKET;
  let objectPath = value;

  if (value.startsWith("gs://")) {
    const match = value.match(/^gs:\/\/([^/]+)\/(.+)$/);
    if (!match) {
      throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
    }
    bucket = match[1];
    objectPath = match[2];
  } else if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
    }
    if (url.protocol !== "https:") {
      throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
    }
    if (url.hostname === "firebasestorage.googleapis.com") {
      const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
      if (!match) {
        throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
      }
      bucket = decode(match[1]);
      objectPath = decode(match[2]);
    } else if (url.hostname === "storage.googleapis.com") {
      const downloadMatch = url.pathname.match(/^\/download\/storage\/v1\/b\/([^/]+)\/o\/(.+)$/);
      const directMatch = url.pathname.match(/^\/([^/]+)\/(.+)$/);
      const match = downloadMatch || directMatch;
      if (!match) {
        throw new NumberingServiceError(400, "invalid_media_source", "Invalid image source.");
      }
      bucket = decode(match[1]);
      objectPath = decode(match[2]);
    } else {
      throw new NumberingServiceError(400, "invalid_media_source", "Image is not in Firebase Storage.");
    }
  }

  const segments = objectPath.split("/");
  if (
    !STORAGE_BUCKETS.has(bucket) ||
    !objectPath.startsWith("submissions/") ||
    objectPath.length > 1024 ||
    objectPath.includes("\\") ||
    segments.some((segment) => !segment || segment === "." || segment === "..") ||
    /[\u0000-\u001f]/.test(objectPath)
  ) {
    throw new NumberingServiceError(403, "media_not_allowed", "This image cannot be exported.");
  }
  return { bucket, objectPath };
}

interface StoredPhotoReference {
  bucket: string;
  objectPath: string;
}

function collectStoredPhotoReferences(value: unknown): StoredPhotoReference[] {
  const references = new Map<string, StoredPhotoReference>();
  const visit = (current: unknown): void => {
    if (typeof current === "string") {
      const trimmed = current.trim();
      const isStorageReference =
        trimmed.startsWith("submissions/") ||
        /^gs:\/\//i.test(trimmed) ||
        /^https?:\/\/(?:firebasestorage\.googleapis\.com|storage\.googleapis\.com)\//i.test(trimmed);
      if (!isStorageReference) return;
      const parsed = parseFirebaseMoodboardImageSource(trimmed);
      references.set(`${parsed.bucket}/${parsed.objectPath}`, parsed);
      return;
    }
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (current && typeof current === "object") {
      Object.values(current).forEach(visit);
    }
  };
  visit(value);
  return [...references.values()];
}

async function findUnavailableStoredPhotos(
  app: App,
  references: StoredPhotoReference[]
): Promise<string[]> {
  const results = await Promise.all(
    references.map(async ({ bucket, objectPath }) => {
      try {
        const [metadata] = await getStorage(app).bucket(bucket).file(objectPath).getMetadata();
        if (
          !metadata.contentType?.toLowerCase().startsWith("image/") ||
          Number(metadata.size || 0) <= 0
        ) {
          return objectPath.split("/").pop() || "stored photo";
        }
        return null;
      } catch (error) {
        const code = (error as { code?: number | string })?.code;
        if (code === 404 || code === "404") {
          return objectPath.split("/").pop() || "stored photo";
        }
        throw new NumberingServiceError(
          503,
          "photo_verification_unavailable",
          "Could not verify the saved photos in Storage. No records were changed.",
          safeNumberingDiagnostic(error)
        );
      }
    })
  );
  return [...new Set(results.filter((value): value is string => value !== null))];
}

function canonicalizeForFingerprint(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof value.toDate === "function"
  ) {
    return { __timestamp: (value.toDate as () => Date)().getTime() };
  }
  if (Array.isArray(value)) return value.map(canonicalizeForFingerprint);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalizeForFingerprint(record[key])])
    );
  }
  return value;
}

function firestoreDataFingerprint(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeForFingerprint(value)))
    .digest("hex");
}

function stripPhotoStatusUpdateTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPhotoStatusUpdateTimes);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "updatedAt")
        .map(([key, entry]) => [key, stripPhotoStatusUpdateTimes(entry)])
    );
  }
  return value;
}

function mergeRecoveredPhotoStatuses(
  draftStatuses: unknown,
  submissionStatuses: unknown
): Record<string, unknown> {
  const draftMap =
    draftStatuses && typeof draftStatuses === "object" && !Array.isArray(draftStatuses)
      ? (draftStatuses as Record<string, unknown>)
      : {};
  const submissionMap =
    submissionStatuses &&
    typeof submissionStatuses === "object" &&
    !Array.isArray(submissionStatuses)
      ? (submissionStatuses as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...submissionMap, ...draftMap };

  for (const [key, submissionStatus] of Object.entries(submissionMap)) {
    if (!(key in draftMap)) continue;
    if (
      firestoreDataFingerprint(stripPhotoStatusUpdateTimes(draftMap[key])) !==
      firestoreDataFingerprint(stripPhotoStatusUpdateTimes(submissionStatus))
    ) {
      throw new NumberingServiceError(
        409,
        "recovered_photo_status_conflict",
        "The draft and recovered submission contain conflicting photo records. No data was changed; review the records before restoring."
      );
    }
  }
  return merged;
}

function validateRecoveredSubmissionPair(
  submissionId: string,
  draftId: string,
  submission: DocumentData | undefined,
  draft: DocumentData | undefined
): Record<string, unknown> {
  if (!submission || submission.recoveredFromDraft !== true) {
    throw new NumberingServiceError(
      404,
      "recovered_submission_not_found",
      "This recovered submission could not be found. No data was changed."
    );
  }
  if (submission.resumeToken !== draftId) {
    throw new NumberingServiceError(
      409,
      "recovered_draft_mismatch",
      "The recovered submission does not point to this draft. No data was changed."
    );
  }
  if (
    !draft ||
    draft.submissionId !== submissionId ||
    draft.status !== "submitted" ||
    (submission.ownerUid && draft.ownerUid && submission.ownerUid !== draft.ownerUid)
  ) {
    throw new NumberingServiceError(
      409,
      "recovered_draft_mismatch",
      "The linked draft is missing or no longer matches this submission. No data was changed."
    );
  }
  if (
    !draft.answers ||
    typeof draft.answers !== "object" ||
    Array.isArray(draft.answers) ||
    !submission.answers ||
    typeof submission.answers !== "object" ||
    Array.isArray(submission.answers)
  ) {
    throw new NumberingServiceError(
      409,
      "recovered_answers_missing",
      "The linked draft or submission is missing saved answers. No data was changed."
    );
  }
  if (
    firestoreDataFingerprint(draft.answers) !==
    firestoreDataFingerprint(submission.answers)
  ) {
    throw new NumberingServiceError(
      409,
      "recovered_answers_mismatch",
      "The draft and recovered submission contain different saved answers. No data was changed; review the records before restoring."
    );
  }
  const mergedPhotoStatuses = mergeRecoveredPhotoStatuses(
    draft.photoStatuses,
    submission.photoStatuses
  );
  const recoveredAt =
    parseSubmittedAt(submission.recoveredAt) ||
    parseSubmittedAt(submission.updatedAt);
  if (
    recoveredAt !== null &&
    Date.now() > recoveredAt + 60 * 60 * 1000
  ) {
    throw new NumberingServiceError(
      410,
      "restore_window_expired",
      "The one-hour return window has expired. No data was changed."
    );
  }
  return mergedPhotoStatuses;
}

export async function readAdminMoodboardImage(input: {
  authorization?: string;
  source: string;
}): Promise<{ bytes: Buffer; contentType: string }> {
  const { app, db, decoded } = await getAuthorizedContext(input.authorization);
  if (!(await isAdminIdentity(db, decoded))) {
    throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
  }

  const { bucket, objectPath } = parseFirebaseMoodboardImageSource(input.source);
  const file = getStorage(app).bucket(bucket).file(objectPath);
  try {
    const [metadata] = await file.getMetadata();
    const contentType = metadata.contentType || "";
    if (!contentType.toLowerCase().startsWith("image/")) {
      throw new NumberingServiceError(415, "not_an_image", "The selected file is not an image.");
    }
    const [bytes] = await file.download();
    if (metadata.size && bytes.byteLength !== Number(metadata.size)) {
      throw new NumberingServiceError(502, "incomplete_image", "The original image could not be read completely.");
    }
    return { bytes, contentType };
  } catch (error) {
    if (error instanceof NumberingServiceError) throw error;
    const code = (error as { code?: number | string })?.code;
    if (code === 404 || code === "404") {
      throw new NumberingServiceError(404, "image_not_found", "The original image could not be found.");
    }
    throw new NumberingServiceError(502, "image_unavailable", "The original image could not be downloaded.");
  }
}

export async function readCoupleDraftPhotoPreview(input: {
  authorization?: string;
  resumeToken: string;
  source: string;
}): Promise<{ bytes: Buffer; contentType: string }> {
  const token = input.resumeToken.trim();
  if (!token || token.length > 256 || token.includes("/")) {
    throw new NumberingServiceError(400, "invalid_resume_token", "A valid draft token is required.");
  }

  const { app, db } = await getAuthorizedContext(input.authorization);
  const { bucket, objectPath } = parseFirebaseMoodboardImageSource(input.source);
  const segments = objectPath.split("/");
  const pathSubmissionId = segments[1];
  if (!pathSubmissionId) {
    throw new NumberingServiceError(403, "media_not_allowed", "This image cannot be loaded.");
  }

  const draftSnap = await db.collection("drafts").doc(token).get();
  if (!draftSnap.exists) {
    throw new NumberingServiceError(403, "draft_not_found", "Draft access is not available.");
  }
  const draftData = draftSnap.data() as Record<string, unknown> | undefined;
  const draftSubmissionId =
    typeof draftData?.submissionId === "string" ? draftData.submissionId : "";
  if (!draftSubmissionId || draftSubmissionId !== pathSubmissionId) {
    throw new NumberingServiceError(403, "media_not_allowed", "This image does not belong to your draft.");
  }
  if (draftData?.revoked === true) {
    throw new NumberingServiceError(403, "draft_revoked", "This draft link is no longer active.");
  }

  const file = getStorage(app).bucket(bucket).file(objectPath);
  try {
    const [metadata] = await file.getMetadata();
    const contentType = metadata.contentType || "";
    if (!contentType.toLowerCase().startsWith("image/")) {
      throw new NumberingServiceError(415, "not_an_image", "The selected file is not an image.");
    }
    const [bytes] = await file.download();
    if (metadata.size && bytes.byteLength !== Number(metadata.size)) {
      throw new NumberingServiceError(502, "incomplete_image", "The photo could not be read completely.");
    }
    return { bytes, contentType };
  } catch (error) {
    if (error instanceof NumberingServiceError) throw error;
    const code = (error as { code?: number | string })?.code;
    if (code === 404 || code === "404") {
      throw new NumberingServiceError(404, "image_not_found", "The photo could not be found.");
    }
    throw new NumberingServiceError(502, "image_unavailable", "The photo could not be downloaded.");
  }
}

export async function recoverDraftWithNumbering(
  db: Firestore,
  request: NumberingRequest
): Promise<{
  submissionId: string;
  submittedAt: string;
  number: { sequenceNumber: number; displayId: string };
  changes: NumberingChange[];
  submissionCount: number;
}> {
  const requestedSubmissionId = request.submissionId!;
  const draftId = request.draftId!;
  const suppliedRecord = request.submission!;
  const draftRef = db.collection("drafts").doc(draftId);
  const counterRef = db.collection("counters").doc("submissions");

  if (
    suppliedRecord.resumeToken !== draftId ||
    suppliedRecord.recoveredFromDraft !== true
  ) {
    throw new NumberingServiceError(
      400,
      "invalid_recovery",
      "The recovery details do not match the selected draft."
    );
  }
  if (
    !suppliedRecord.answers ||
    typeof suppliedRecord.answers !== "object" ||
    Array.isArray(suppliedRecord.answers) ||
    containsInlineImageData(suppliedRecord)
  ) {
    throw new NumberingServiceError(
      400,
      "invalid_recovery",
      "Recovery data must contain saved answers and uploaded photo references only."
    );
  }

  return db.runTransaction(async (transaction) => {
    const recoveryNowMs = Date.now();
    const recoveryNow = new Date(recoveryNowMs).toISOString();
    const initialSubmissionRef = db.collection("submissions").doc(requestedSubmissionId);
    const [records, counter, draftSnapshot, existingSubmission] = await Promise.all([
      readSubmissionRecords(db, transaction),
      transaction.get(counterRef),
      transaction.get(draftRef),
      transaction.get(initialSubmissionRef),
    ]);
    const draft = draftSnapshot.data();
    if (!draft) {
      throw new NumberingServiceError(
        404,
        "draft_not_found",
        "This draft could not be found. Refresh Missing or Unfinished and try again."
      );
    }

    // Idempotent return if this exact draft was already recovered as a numbered submission.
    if (existingSubmission.exists) {
      const existing = existingSubmission.data();
      if (
        existing?.recoveredFromDraft === true &&
        existing?.resumeToken === draftId &&
        typeof existing?.sequenceNumber === "number" &&
        typeof existing?.displayId === "string"
      ) {
        if (draft.status !== "submitted") {
          transaction.update(draftRef, {
            status: "submitted",
            linkLocked: true,
            submissionId: requestedSubmissionId,
            submittedAt: existing.submittedAt || recoveryNow,
            updatedAt: recoveryNow,
          });
        }
        return {
          submissionId: requestedSubmissionId,
          submittedAt: typeof existing.submittedAt === "string" ? existing.submittedAt : recoveryNow,
          number: {
            sequenceNumber: existing.sequenceNumber,
            displayId: existing.displayId,
          },
          changes: [],
          submissionCount: records.length,
        };
      }
    }

    if (draft.status === "submitted") {
      const alreadyRecovered = records.find(
        (record) =>
          record.data.resumeToken === draftId ||
          (typeof draft.submissionId === "string" && record.id === draft.submissionId)
      );
      if (
        alreadyRecovered &&
        typeof alreadyRecovered.data.sequenceNumber === "number" &&
        typeof alreadyRecovered.data.displayId === "string"
      ) {
        return {
          submissionId: alreadyRecovered.id,
          submittedAt:
            typeof alreadyRecovered.data.submittedAt === "string"
              ? alreadyRecovered.data.submittedAt
              : recoveryNow,
          number: {
            sequenceNumber: alreadyRecovered.data.sequenceNumber,
            displayId: alreadyRecovered.data.displayId,
          },
          changes: [],
          submissionCount: records.length,
        };
      }
      throw new NumberingServiceError(
        409,
        "draft_already_submitted",
        "This draft is already marked as submitted. Refresh the dashboard to see it."
      );
    }

    // If the draft's submissionId already belongs to another submission, allocate a fresh
    // unique submission ID instead of colliding or refusing recovery.
    const existingIds = new Set(records.map((record) => record.id));
    let targetSubmissionId =
      typeof draft.submissionId === "string" && draft.submissionId.trim().length > 0
        ? draft.submissionId.trim()
        : requestedSubmissionId;
    if (existingSubmission.exists || existingIds.has(targetSubmissionId)) {
      const safeDraftFragment = draftId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 10) || "draft";
      targetSubmissionId = `rec_${recoveryNowMs}_${safeDraftFragment}`;
      let suffix = 1;
      while (existingIds.has(targetSubmissionId)) {
        targetSubmissionId = `rec_${recoveryNowMs}_${safeDraftFragment}_${suffix++}`;
      }
    }
    const targetSubmissionRef = db.collection("submissions").doc(targetSubmissionId);

    // Ensure recovered submission gets the next gap-free number at the end of the sequence.
    const maxSubmittedAtMs = records.reduce(
      (max, record) => (record.submittedAtMs !== null && record.submittedAtMs > max ? record.submittedAtMs : max),
      0
    );
    const effectiveSubmittedAtMs = Math.max(recoveryNowMs, maxSubmittedAtMs + 1);
    const effectiveSubmittedAtIso = new Date(effectiveSubmittedAtMs).toISOString();

    const submissionData: DocumentData = { ...suppliedRecord };
    delete submissionData.sequenceNumber;
    delete submissionData.displayId;
    submissionData.id = targetSubmissionId;
    if (typeof draft.ownerUid === "string" && draft.ownerUid.trim()) {
      submissionData.ownerUid = draft.ownerUid;
    } else if (typeof submissionData.ownerUid !== "string" || !submissionData.ownerUid.trim()) {
      delete submissionData.ownerUid;
    }
    submissionData.resumeToken = draftId;
    submissionData.submittedAt = effectiveSubmittedAtIso;
    submissionData.updatedAt = recoveryNow;
    submissionData.recoveredAt = FieldValue.serverTimestamp();
    submissionData.recoveredFromDraft = true;
    submissionData.createdAt = FieldValue.serverTimestamp();
    if (typeof draft.updatedAt === "string" && draft.updatedAt.trim()) {
      submissionData.draftUpdatedAt = draft.updatedAt;
    }

    const targetRecord: NumberingRecord = {
      id: targetSubmissionId,
      ref: targetSubmissionRef,
      data: submissionData,
      submittedAtMs: effectiveSubmittedAtMs,
      createTimeMs: recoveryNowMs,
    };
    const plan = buildNumberingPlan([...records, targetRecord]);
    const number = plan.numberById.get(targetSubmissionId);
    if (!number) {
      throw new NumberingServiceError(
        409,
        "submission_timestamp_missing",
        "The draft could not be placed in the submission order. No data was changed."
      );
    }
    const counterNeedsWrite =
      !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
    assertAtomicWriteLimit(
      plan.changes.length + 2 + (counterNeedsWrite ? 1 : 0)
    );

    applyNumberingChanges(transaction, records, plan);
    transaction.set(targetSubmissionRef, {
      ...submissionData,
      ...number,
    });
    transaction.update(draftRef, {
      status: "submitted",
      linkLocked: true,
      submissionId: targetSubmissionId,
      submittedAt: effectiveSubmittedAtIso,
      updatedAt: recoveryNow,
    });
    if (counterNeedsWrite) {
      transaction.set(counterRef, { current: plan.count }, { merge: true });
    }
    return {
      submissionId: targetSubmissionId,
      submittedAt: effectiveSubmittedAtIso,
      number,
      changes: plan.changes,
      submissionCount: plan.count,
    };
  });
}

async function restoreRecoveredSubmission(
  app: App,
  db: Firestore,
  request: NumberingRequest
): Promise<{
  deletedDisplayId: string | null;
  deletedSequenceNumber: number | null;
  submissionCount: number;
  changes: NumberingChange[];
}> {
  const submissionId = request.submissionId!;
  const draftId = request.draftId!;
  const submissionRef = db.collection("submissions").doc(submissionId);
  const draftRef = db.collection("drafts").doc(draftId);
  const counterRef = db.collection("counters").doc("submissions");

  const [submissionSnapshot, draftSnapshot] = await Promise.all([
    submissionRef.get(),
    draftRef.get(),
  ]);
  const submission = submissionSnapshot.data();
  const draft = draftSnapshot.data();
  const verifiedPhotoStatuses = validateRecoveredSubmissionPair(
    submissionId,
    draftId,
    submission,
    draft
  );

  const references = collectStoredPhotoReferences({
    draftAnswers: draft!.answers,
    draftPhotoStatuses: draft!.photoStatuses,
    submissionAnswers: submission!.answers,
    submissionPhotoStatuses: submission!.photoStatuses,
  });
  const missingPhotos = await findUnavailableStoredPhotos(app, references);
  if (missingPhotos.length > 0) {
    throw new NumberingServiceError(
      409,
      "stored_photos_missing",
      `Restore stopped because these saved photos are missing or unreadable in Storage: ${missingPhotos.join(", ")}. No data was changed.`
    );
  }

  const draftFingerprint = firestoreDataFingerprint(draft);
  const submissionFingerprint = firestoreDataFingerprint(submission);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const linkExpiryMs = nowMs + 90 * 24 * 60 * 60 * 1000;

  return db.runTransaction(async (transaction) => {
    const [records, counter, currentSubmissionSnapshot, currentDraftSnapshot] =
      await Promise.all([
        readSubmissionRecords(db, transaction),
        transaction.get(counterRef),
        transaction.get(submissionRef),
        transaction.get(draftRef),
      ]);
    const currentSubmission = currentSubmissionSnapshot.data();
    const currentDraft = currentDraftSnapshot.data();
    const currentPhotoStatuses = validateRecoveredSubmissionPair(
      submissionId,
      draftId,
      currentSubmission,
      currentDraft
    );
    if (
      firestoreDataFingerprint(currentDraft) !== draftFingerprint ||
      firestoreDataFingerprint(currentSubmission) !== submissionFingerprint
    ) {
      throw new NumberingServiceError(
        409,
        "restore_data_changed",
        "The draft or submission changed during photo verification. Refresh and verify again; no data was changed."
      );
    }

    const remaining = records.filter((record) => record.id !== submissionId);
    const plan = buildNumberingPlan(remaining);
    const counterNeedsWrite =
      !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
    assertAtomicWriteLimit(
      plan.changes.length + 2 + (counterNeedsWrite ? 1 : 0)
    );
    applyNumberingChanges(transaction, remaining, plan);
    transaction.delete(submissionRef);
    transaction.update(draftRef, {
      status: "draft",
      linkLocked: false,
      revoked: false,
      photoStatuses:
        Object.keys(verifiedPhotoStatuses).length > 0
          ? currentPhotoStatuses
          : FieldValue.delete(),
      submittedAt: FieldValue.delete(),
      updatedAt: nowIso,
      linkExpiresAt: Timestamp.fromMillis(linkExpiryMs),
      linkExpiresAtIso: new Date(linkExpiryMs).toISOString(),
      linkExpiryPolicyVersion: 2,
    });
    if (counterNeedsWrite) {
      transaction.set(counterRef, { current: plan.count }, { merge: true });
    }
    return {
      deletedDisplayId:
        typeof currentSubmission!.displayId === "string"
          ? currentSubmission!.displayId
          : null,
      deletedSequenceNumber: currentNumber(currentSubmission!.sequenceNumber),
      submissionCount: plan.count,
      changes: plan.changes,
    };
  });
}

export async function handleSubmissionNumberingRequest(input: {
  authorization?: string;
  body: unknown;
}): Promise<NumberingHttpResult> {
  try {
    const request = validateRequest(input.body);
    const { app, db, decoded } = await getAuthorizedContext(input.authorization);
    const admin = await isAdminIdentity(db, decoded);
    const collection = db.collection("submissions");
    const counterRef = db.collection("counters").doc("submissions");

    if (request.action === "recover") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const result = await recoverDraftWithNumbering(db, request);
      return {
        status: 200,
        body: {
          success: true,
          action: request.action,
          submissionId: result.submissionId,
          submittedAt: result.submittedAt,
          number: result.number,
          changes: result.changes,
          submissionCount: result.submissionCount,
        },
      };
    }

    if (request.action === "restore-recovered") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const result = await restoreRecoveredSubmission(app, db, request);
      return {
        status: 200,
        body: {
          success: true,
          action: request.action,
          ...result,
        },
      };
    }

    if (request.action === "check-delete") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const [records, counter] = await Promise.all([
        readSubmissionRecords(db),
        counterRef.get(),
      ]);
      if (!records.some((record) => record.id === request.submissionId)) {
        throw new NumberingServiceError(404, "submission_not_found", "Submission not found.");
      }
      const plan = buildNumberingPlan(
        records.filter((record) => record.id !== request.submissionId)
      );
      const counterNeedsWrite =
        !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
      assertAtomicWriteLimit(plan.changes.length + 1 + (counterNeedsWrite ? 1 : 0));
      return { status: 200, body: { success: true, action: request.action } };
    }

    if (request.action === "preview-renumber") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const records = await readSubmissionRecords(db);
      const plan = buildNumberingPlan(records);
      return {
        status: 200,
        body: {
          success: true,
          action: request.action,
          revision: plan.revision,
          submissionCount: plan.count,
          changes: plan.changes,
        },
      };
    }

    if (request.action === "renumber") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const result = await db.runTransaction(async (transaction) => {
        const [records, counter] = await Promise.all([
          readSubmissionRecords(db, transaction),
          transaction.get(counterRef),
        ]);
        const plan = buildNumberingPlan(records);
        if (plan.revision !== request.expectedRevision) {
          throw new NumberingServiceError(
            409,
            "preview_outdated",
            "The submissions changed after the preview. Refresh the preview and confirm again."
          );
        }
        const counterNeedsWrite =
          !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
        assertAtomicWriteLimit(plan.changes.length + (counterNeedsWrite ? 1 : 0));
        applyNumberingChanges(transaction, records, plan);
        if (counterNeedsWrite) {
          transaction.set(counterRef, { current: plan.count }, { merge: true });
        }
        return { submissionCount: plan.count, changes: plan.changes };
      });
      return {
        status: 200,
        body: {
          success: true,
          action: request.action,
          submissionCount: result.submissionCount,
          changes: result.changes,
        },
      };
    }

    if (request.action === "delete") {
      if (!admin) {
        throw new NumberingServiceError(403, "admin_required", "Admin access is required.");
      }
      const targetRef = collection.doc(request.submissionId!);
      const result = await db.runTransaction(async (transaction) => {
        const [records, target, counter] = await Promise.all([
          readSubmissionRecords(db, transaction),
          transaction.get(targetRef),
          transaction.get(counterRef),
        ]);
        if (!target.exists) {
          throw new NumberingServiceError(404, "submission_not_found", "Submission not found.");
        }
        const remaining = records.filter((record) => record.id !== targetRef.id);
        const plan = buildNumberingPlan(remaining);
        const counterNeedsWrite =
          !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
        assertAtomicWriteLimit(
          plan.changes.length + 1 + (counterNeedsWrite ? 1 : 0)
        );
        applyNumberingChanges(transaction, remaining, plan);
        transaction.delete(targetRef);
        if (counterNeedsWrite) {
          transaction.set(counterRef, { current: plan.count }, { merge: true });
        }
        return {
          deletedDisplayId:
            typeof target.data()?.displayId === "string"
              ? target.data()!.displayId
              : null,
          deletedSequenceNumber: currentNumber(target.data()?.sequenceNumber),
          submissionCount: plan.count,
          changes: plan.changes,
        };
      });
      return {
        status: 200,
        body: {
          success: true,
          action: request.action,
          ...result,
        },
      };
    }

    const targetRef = collection.doc(request.submissionId!);
    const result = await db.runTransaction(async (transaction) => {
      const [records, counter] = await Promise.all([
        readSubmissionRecords(db, transaction),
        transaction.get(counterRef),
      ]);
      const target = records.find((record) => record.id === targetRef.id);
      if (!target) {
        throw new NumberingServiceError(404, "submission_not_found", "Submission not found.");
      }
      if (
        !admin &&
        target.data.ownerUid !== decoded.uid &&
        !(Array.isArray(target.data.participantUids) &&
          target.data.participantUids.includes(decoded.uid))
      ) {
        throw new NumberingServiceError(
          403,
          "submission_access_denied",
          "You can only number your own submitted form."
        );
      }
      if (target.submittedAtMs === null) {
        throw new NumberingServiceError(
          409,
          "submission_timestamp_missing",
          "This submission has no valid submission time, so it cannot be numbered."
        );
      }

      const plan = buildNumberingPlan(records);
      const counterNeedsWrite =
        !counter.exists || Number(counter.data()?.current || 0) !== plan.count;
      assertAtomicWriteLimit(
        plan.changes.length + (counterNeedsWrite ? 1 : 0)
      );
      applyNumberingChanges(transaction, records, plan);
      if (counterNeedsWrite) {
        transaction.set(counterRef, { current: plan.count }, { merge: true });
      }
      return {
        number: plan.numberById.get(target.id)!,
        submissionCount: plan.count,
        changes: plan.changes,
      };
    });
    return {
      status: 200,
      body: {
        success: true,
        action: request.action,
        number: result.number,
      },
    };
  } catch (error) {
    if (error instanceof NumberingServiceError) {
      return {
        status: error.status,
        body: {
          success: false,
          code: error.code,
          error: error.message,
          ...(error.diagnostic ? { diagnostic: error.diagnostic } : {}),
        },
      };
    }
    const diagnostic = safeNumberingDiagnostic(error);
    console.error("Trusted submission numbering failed:", diagnostic);
    return {
      status: 500,
      body: {
        success: false,
        code: "numbering_failed",
        error: "Could not safely update submission numbers. Nothing was changed; please try again.",
        diagnostic,
      },
    };
  }
}
