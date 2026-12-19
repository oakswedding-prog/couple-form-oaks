/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  runTransaction,
  deleteField,
  serverTimestamp,
  onSnapshot,
  Timestamp,
} from "firebase/firestore";
import {
  ref,
  getDownloadURL,
  listAll,
  deleteObject,
  type StorageReference,
} from "firebase/storage";
import { db, storage, auth } from "./firebase.ts";
import {
  QuestionnaireAnswers,
  SubmissionRecord,
  SubmissionStatus,
  SubmissionDeliveryState,
  SubmissionErrorRecord,
  DraftRecord,
  OrphanedStorageFolder,
  PhotoStatusEntry,
  ProductionChecklistData,
  CustomProductionEvent,
  EventSubmissionRecord,
  ChecklistItemStatus,
  FileDetailEntry,
  FillMode,
  PartnerProgressMap,
  PartnerSlot,
} from "../types/questionnaire.ts";
import {
  enrichLegacyPhotoStatusTargets,
  getPhotoValueAtTarget,
  getPhotoIssues,
  replacePhotoForIssue,
  stripUnresolvedOptionalQ10TreePhotos,
  summarizePhotoIssues,
  type PhotoIssue,
} from "../utils/photoIssues.ts";
import {
  buildCustomEventDeleteChecklistData,
  buildCustomEventUpsertChecklistData,
} from "../constants/productionChecklist.ts";
import { synthesizeEditorialBrief } from "../utils/editorialBriefGenerator.ts";
import { synthesizeInterviewQuestions } from "../utils/interviewQuestionsGenerator.ts";
import { synthesizeCheatSheet } from "../utils/cheatSheetGenerator.ts";
import {
  synthesizeCoupleLetter,
  upgradeCoupleLetterIfNeeded,
} from "../utils/coupleLetterGenerator.ts";
import {
  PENDING_PHOTO_PREFIX,
  countAllPhotosInAnswers,
  resetDraftUploadFolder,
  resumePendingUploadsFromIndexedDb,
  sanitizeAnswersForFirestore,
  subscribePhotoUploadComplete,
  waitForSelectedPhotoUploads,
} from "./photoUploadManager.ts";
import {
  clearPendingPostSubmitState,
  PendingPostSubmitState,
} from "./photoIndexedDb.ts";
import { assertNoBase64Images } from "../utils/submissionSizeGuard.ts";
import {
  buildResumeUrl,
  ensureCoupleAnonymousAuth,
  generateResumeToken,
  getOrCreateCoupleSession,
  isValidResumeToken,
  resetActiveCoupleSession,
} from "./coupleSession.ts";
import { logSubmissionError } from "./errorLogger.ts";
import { assignNumberForSubmission, checkSubmissionDeletionReady, deleteSubmissionAndRenumber, recoverDraftWithNumbering, restoreRecoveredSubmission as restoreRecoveredSubmissionWithNumbering, type SubmissionNumberChange } from "./submissionNumbering.ts";
import { buildNormalizedPhotoReport } from "../utils/photoStatusSummary.ts";
import {
  runSubmissionDeletionPlan,
  type SubmissionDeletionResult,
} from "../utils/submissionDeletion.ts";
import {
  LINK_EXPIRY_MS,
  LINK_EXPIRY_POLICY_VERSION,
} from "../config/splitMode.ts";
import {
  buildMissingSummaryForPartner,
  getPartnerDisplayName,
} from "../utils/splitModeHelpers.ts";
import {
  hydrateSubmissionsWithAdminMeta,
  loadAdminMetaForSubmission,
  mergeAdminMetaIntoSubmission,
  saveAdminMetaNotes,
  saveAdminMetaStatus,
} from "./adminMeta.ts";
import { prepareRecoveredDraftMetadata } from "../utils/draftRecovery.ts";

/**
 * In-memory + sessionStorage cache for resolved Firebase Storage download URLs
 * and deduplicated in-flight promises so identical paths never hit Storage twice.
 */
const MEDIA_URL_CACHE_KEY = "oaks_media_urls_v1";
const resolvedUrlCache = new Map<string, string>();
const inFlightUrlPromises = new Map<string, Promise<string>>();
let hasHydratedUrlCache = false;

function hydrateResolvedUrlCache() {
  if (hasHydratedUrlCache) return;
  hasHydratedUrlCache = true;
  try {
    const raw = sessionStorage.getItem(MEDIA_URL_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v.startsWith("https://")) {
          resolvedUrlCache.set(k, v);
        }
      }
    }
  } catch {
    // ignore
  }
}

function persistResolvedUrlCache() {
  try {
    const entries = Array.from(resolvedUrlCache.entries()).slice(-400);
    sessionStorage.setItem(MEDIA_URL_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore sessionStorage quota errors
  }
}

export function getCachedResolvedMediaUrl(
  pathOrUrl: string | undefined | null
): string | undefined {
  if (!pathOrUrl) return undefined;
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  hydrateResolvedUrlCache();
  return resolvedUrlCache.get(trimmed);
}

/**
 * Resolves a storage path ("submissions/...") or URI to an accessible signed download URL.
 * Signed-in admins have read permissions on Firebase Storage.
 */
export async function resolveMediaUrl(pathOrUrl: string | undefined | null): Promise<string> {
  if (!pathOrUrl) return "";
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return "";

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }

  hydrateResolvedUrlCache();

  if (resolvedUrlCache.has(trimmed)) {
    return resolvedUrlCache.get(trimmed)!;
  }

  const existing = inFlightUrlPromises.get(trimmed);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      let cleanPath = trimmed;
      if (cleanPath.startsWith("gs://")) {
        const parts = cleanPath.split("/").slice(3);
        cleanPath = parts.join("/");
      }
      const storageRef = ref(storage, cleanPath);
      const url = await getDownloadURL(storageRef);
      resolvedUrlCache.set(trimmed, url);
      persistResolvedUrlCache();
      return url;
    } catch (err) {
      console.warn(`Could not resolve storage path "${trimmed}":`, err);
      return "";
    } finally {
      inFlightUrlPromises.delete(trimmed);
    }
  })();

  inFlightUrlPromises.set(trimmed, promise);
  return promise;
}

/**
 * Collects all unique Storage paths referenced in a SubmissionRecord and resolves them
 * concurrently in one parallel batch (`Promise.all`), instead of sequentially one-by-one.
 */
export function hasUnresolvedMediaPaths(record: SubmissionRecord | null | undefined): boolean {
  if (!record?.answers) return false;
  hydrateResolvedUrlCache();
  const ans = record.answers;
  const isPending = (v?: string) =>
    Boolean(v && (v.startsWith("submissions/") || v.startsWith("gs://")) && !resolvedUrlCache.has(v.trim()));

  if (isPending(ans.couplePhotoUrl)) return true;
  if (isPending(ans.q10_people?.treePhotoUrl)) return true;
  if (ans.q10_people?.familyMembers?.some((m) => isPending(m.photoUrl))) return true;
  if (ans.q10_people?.brideSide?.photos?.some((p) => isPending(p.url))) return true;
  if (ans.q10_people?.groomSide?.photos?.some((p) => isPending(p.url))) return true;
  if (ans.q12_references?.images?.some((img) => isPending(img))) return true;
  if (ans.wardrobe?.bride?.photos?.some((img) => isPending(img))) return true;
  if (ans.wardrobe?.groom?.photos?.some((img) => isPending(img))) return true;
  if (ans.weddingOutfits?.images?.some((img) => isPending(img))) return true;
  if (ans.decorEvents?.some((ev) => ev?.images?.some((img) => isPending(img)))) return true;
  if (ans.decorMoodBoard?.images?.some((img) => isPending(img))) return true;
  if (ans.q23_oneLastThing?.images?.some((img) => isPending(img))) return true;
  if (ans.partnerAnswers?.partnerA?.q23_oneLastThing?.images?.some((img) => isPending(img))) return true;
  if (ans.partnerAnswers?.partnerB?.q23_oneLastThing?.images?.some((img) => isPending(img))) return true;
  return false;
}

async function resolveMediaListParallel(list: string[]): Promise<string[]> {
  if (!Array.isArray(list) || list.length === 0) return [];
  return Promise.all(list.map(async (item) => (await resolveMediaUrl(item)) || item));
}

/**
 * Resolves all image paths in a SubmissionRecord IN PARALLEL and auto-upgrades legacy
 * couple letters without blocking the main thread on sequential network requests.
 */
export async function resolveSubmissionMedia(record: SubmissionRecord): Promise<SubmissionRecord> {
  if (!record || !record.answers) return record;

  const cloned: SubmissionRecord = JSON.parse(JSON.stringify(record));
  const ans = cloned.answers;

  await Promise.all([
    ans.couplePhotoUrl
      ? resolveMediaUrl(ans.couplePhotoUrl).then((url) => {
          ans.couplePhotoUrl = url;
        })
      : Promise.resolve(),
    ans.q10_people?.treePhotoUrl
      ? resolveMediaUrl(ans.q10_people.treePhotoUrl).then((url) => {
          ans.q10_people.treePhotoUrl = url;
        })
      : Promise.resolve(),
    Array.isArray(ans.q10_people?.familyMembers)
      ? Promise.all(
          ans.q10_people.familyMembers.map(async (m) => {
            if (m.photoUrl) m.photoUrl = await resolveMediaUrl(m.photoUrl);
          })
        )
      : Promise.resolve(),
    Array.isArray(ans.q10_people?.brideSide?.photos)
      ? Promise.all(
          ans.q10_people.brideSide!.photos.map(async (p) => {
            if (p.url) p.url = await resolveMediaUrl(p.url);
          })
        )
      : Promise.resolve(),
    Array.isArray(ans.q10_people?.groomSide?.photos)
      ? Promise.all(
          ans.q10_people.groomSide!.photos.map(async (p) => {
            if (p.url) p.url = await resolveMediaUrl(p.url);
          })
        )
      : Promise.resolve(),
    Array.isArray(ans.q12_references?.images)
      ? resolveMediaListParallel(ans.q12_references.images).then((res) => {
          ans.q12_references.images = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.wardrobe?.bride?.photos)
      ? resolveMediaListParallel(ans.wardrobe!.bride.photos).then((res) => {
          ans.wardrobe!.bride.photos = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.wardrobe?.groom?.photos)
      ? resolveMediaListParallel(ans.wardrobe!.groom.photos).then((res) => {
          ans.wardrobe!.groom.photos = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.weddingOutfits?.images)
      ? resolveMediaListParallel(ans.weddingOutfits!.images).then((res) => {
          ans.weddingOutfits!.images = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.decorEvents)
      ? Promise.all(
          ans.decorEvents.map(async (ev) => {
            if (Array.isArray(ev?.images)) {
              ev.images = await resolveMediaListParallel(ev.images);
            }
          })
        )
      : Promise.resolve(),
    Array.isArray(ans.decorMoodBoard?.images)
      ? resolveMediaListParallel(ans.decorMoodBoard!.images).then((res) => {
          ans.decorMoodBoard!.images = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.q23_oneLastThing?.images)
      ? resolveMediaListParallel(ans.q23_oneLastThing.images).then((res) => {
          ans.q23_oneLastThing.images = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.partnerAnswers?.partnerA?.q23_oneLastThing?.images)
      ? resolveMediaListParallel(ans.partnerAnswers!.partnerA!.q23_oneLastThing!.images).then((res) => {
          ans.partnerAnswers!.partnerA!.q23_oneLastThing!.images = res;
        })
      : Promise.resolve(),
    Array.isArray(ans.partnerAnswers?.partnerB?.q23_oneLastThing?.images)
      ? resolveMediaListParallel(ans.partnerAnswers!.partnerB!.q23_oneLastThing!.images).then((res) => {
          ans.partnerAnswers!.partnerB!.q23_oneLastThing!.images = res;
        })
      : Promise.resolve(),
  ]);

  // Auto-synthesize or upgrade legacy couple letter on open
  if (cloned.answers) {
    try {
      const { letter, wasUpgraded } = upgradeCoupleLetterIfNeeded(
        cloned.coupleLetter,
        cloned.answers
      );
      if (wasUpgraded) {
        cloned.coupleLetter = letter;
        if (cloned.id) {
          updateLocalCacheRecord(cloned.id, (rec) => ({ ...rec, coupleLetter: letter }));
          const submissionRef = doc(db, "submissions", cloned.id);
          updateDoc(submissionRef, { coupleLetter: letter }).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
  }

  return cloned;
}

/**
 * Prefetches Storage download URLs in parallel when hovering a couple row.
 */
export async function prefetchSubmissionMedia(record: SubmissionRecord): Promise<void> {
  if (!record || !hasUnresolvedMediaPaths(record)) return;
  try {
    const resolved = await resolveSubmissionMedia(record);
    if (resolved?.id) {
      updateLocalCacheRecord(resolved.id, () => resolved);
    }
  } catch {
    // non-blocking prefetch
  }
}

export interface SubmissionResult {
  id: string;
  displayId?: string;
  sequenceNumber?: number;
  uploadedPhotoCount: number;
  totalPhotoCount: number;
  pendingPhotoCount: number;
  lostPhotoCount: number;
  failedPhotoCount: number;
  completionReady: boolean;
}

export interface SubmitProgress {
  phase: "photos" | "record" | "finalizing";
  uploadedPhotos: number;
  totalPhotos: number;
  message: string;
}

export class SubmissionConfirmationError extends Error {
  code = "submission/confirmation-timeout";

  constructor(message = "We couldn't confirm every save within one minute.") {
    super(message);
    this.name = "SubmissionConfirmationError";
  }
}

export class SubmissionRepairUnavailableError extends Error {
  code = "submission/repair-locked";

  constructor() {
    super(
      "This submission is already finalized and locked. The photo issues remain listed above, but this resume link cannot update the locked record. Please ask the studio to reopen it."
    );
    this.name = "SubmissionRepairUnavailableError";
  }
}

/**
 * Pure helper returning every plain-English reason why a submission needs attention.
 * Returns an empty array once all issues are resolved so the badge clears back to "Submitted".
 */
export function getSubmissionAttentionReasons(
  record: Partial<SubmissionRecord>,
  submissionErrors?: SubmissionErrorRecord[]
): string[] {
  const reasons: string[] = [];
  const photoReport = buildNormalizedPhotoReport(record.answers, record.photoStatuses);

  if (photoReport.failedCount === 1) {
    reasons.push("1 photo failed to upload");
  } else if (photoReport.failedCount > 1) {
    reasons.push(`${photoReport.failedCount} photos failed to upload`);
  }
  if (photoReport.lostCount === 1) {
    reasons.push("1 photo is no longer available");
  } else if (photoReport.lostCount > 1) {
    reasons.push(`${photoReport.lostCount} photos are no longer available`);
  }

  if (!record.displayId || typeof record.sequenceNumber !== "number") {
    reasons.push("Missing submission number");
  }

  if (!record.status) {
    reasons.push("Missing status");
  }

  const hasLoggedEmailError = Boolean(
    record.id &&
      Array.isArray(submissionErrors) &&
      submissionErrors.some(
        (err) => err.submissionId === record.id && err.step === "post_save_notify_email"
      )
  );
  const clearedAt = Date.parse(record.emailWarningClearedAt || "");
  const latestEmailFailureAt = Math.max(
    Date.parse(record.emailNotificationUpdatedAt || "") || 0,
    ...(Array.isArray(submissionErrors)
      ? submissionErrors
          .filter((err) => err.submissionId === record.id && err.step === "post_save_notify_email")
          .map((err) => Date.parse(err.timestamp || "") || 0)
      : [0])
  );
  const emailWarningWasCleared =
    Number.isFinite(clearedAt) &&
    clearedAt > 0 &&
    latestEmailFailureAt <= clearedAt;
  if (
    !emailWarningWasCleared &&
    record.emailNotificationStatus !== "sent" &&
    (record.emailNotificationStatus === "failed" || hasLoggedEmailError)
  ) {
    const deliveryFailures = Array.isArray(record.emailDelivery)
      ? record.emailDelivery.filter((entry) =>
          entry.status === "failed" || entry.status === "skipped" || entry.status === "bounced"
        )
      : [];
    const detailedReasons = deliveryFailures.map((entry) => {
      const label = entry.kind === "studio" ? "Studio alert" : "Couple receipt";
      if (entry.status === "bounced") return `${label}: bounced`;
      if (entry.status === "skipped") {
        return `${label}: ${entry.error?.toLowerCase().includes("missing")
          ? "email missing"
          : "email invalid"}`;
      }
      if (entry.httpStatus) return `${label}: Resend error ${entry.httpStatus}`;
      return `${label}: ${entry.error || "send failed"}`;
    });
    const loggedReasons = Array.isArray(submissionErrors)
      ? submissionErrors
          .filter((entry) => entry.submissionId === record.id && entry.step === "post_save_notify_email")
          .map((entry) => {
            const label = entry.question || "Email";
            const message = entry.message || entry.errorCode || "send failed";
            return `${label}: ${message}`;
          })
      : [];
    const uniqueDetails = Array.from(
      new Set(detailedReasons.length > 0 ? detailedReasons : loggedReasons)
    );
    reasons.push(...(uniqueDetails.length > 0 ? uniqueDetails : ["Email not sent"]));
  }

  const blockedSendError =
    record.id && Array.isArray(submissionErrors)
      ? submissionErrors.find(
          (err) =>
            err.submissionId === record.id && err.step === "send_blocked_photos"
        )
      : undefined;
  if (blockedSendError) {
    reasons.push(
      blockedSendError.errorCode
        ? `Blocked send: photo problem (${blockedSendError.errorCode})`
        : "Blocked send: photo problem"
    );
  }

  return reasons;
}

/**
 * Pure helper computing the delivery/health label for any submission in the Admin Dashboard:
 * - "photos_pending": one or more photos are still uploading
 * - "needs_attention": one or more concrete reasons from getSubmissionAttentionReasons()
 * - "submitted": normal complete submission (auto-clears once issues are resolved)
 */
export function getSubmissionDeliveryState(
  record: Partial<SubmissionRecord>,
  submissionErrors?: SubmissionErrorRecord[]
): SubmissionDeliveryState {
  const photoReport = buildNormalizedPhotoReport(record.answers, record.photoStatuses);
  const hasPhotoStatusEntries =
    Boolean(record.photoStatuses) && Object.keys(record.photoStatuses!).length > 0;
  const hasPendingPhotos =
    photoReport.uploadingCount > 0 ||
    (!hasPhotoStatusEntries &&
      typeof record.pendingPhotoCount === "number" &&
      record.pendingPhotoCount > 0);

  const reasons = getSubmissionAttentionReasons(record, submissionErrors);
  if (reasons.length > 0) {
    return "needs_attention";
  }
  if (hasPendingPhotos) {
    return "photos_pending";
  }
  return "submitted";
}

/**
 * Finds the best resumeToken for a submission (from the submission record itself or from drafts).
 */
export function findResumeTokenForSubmission(
  record: Partial<SubmissionRecord>,
  drafts?: DraftRecord[]
): string | null {
  if (record.resumeToken && record.resumeToken.length >= 22) {
    return record.resumeToken;
  }
  if (record.id && Array.isArray(drafts)) {
    const match = drafts.find((d) => d.submissionId === record.id && d.id.length >= 22);
    if (match) return match.id;
  }
  return null;
}

/**
 * Admin-only helper: returns a working resume URL for any submission that ANY client
 * can open on ANY phone/browser with zero email login required.
 * - Always re-opens the linked draft (`status: "draft"`, synced answers & photoStatuses)
 *   and unlocks the submission (`finalized: false` + `resumeToken`) so the couple can open
 *   their saved form, edit answers or add photos on any device, and save right back into
 *   the exact same submission without creating duplicates or burning a new ticket number.
 */
export async function ensureResumeLinkForSubmission(
  record: SubmissionRecord,
  existingDrafts?: DraftRecord[]
): Promise<{ token: string; url: string }> {
  const existingToken = findResumeTokenForSubmission(record, existingDrafts);
  const now = new Date().toISOString();
  const expiresAtMs = Date.now() + LINK_EXPIRY_MS;
  const sanitized = sanitizeAnswersForFirestore(record.answers);
  const token = existingToken || generateResumeToken();
  const adminUid = auth.currentUser?.uid || "admin";

  const draftRef = doc(db, "drafts", token);
  const draftPayload = stripUndefinedDeep({
    id: token,
    submissionId: record.id,
    ownerUid: adminUid,
    participantUids: record.participantUids || [adminUid],
    status: "draft" as const,
    linkLocked: false,
    revoked: false,
    linkExpiresAtIso: new Date(expiresAtMs).toISOString(),
    linkExpiryPolicyVersion: LINK_EXPIRY_POLICY_VERSION,
    ...(record.fillMode ? { fillMode: record.fillMode } : {}),
    ...(record.partnerProgress ? { partnerProgress: record.partnerProgress } : {}),
    currentStep: 28,
    furthestStep: 28,
    partner1: record.partner1 || "",
    partner2: record.partner2 || "",
    weddingDate: record.weddingDate || "",
    phone: record.phone || "",
    email: record.email || "",
    answers: sanitized.answers,
    photoStatuses: record.photoStatuses || sanitized.photoStatuses,
    answeredCount: 27,
    mandatoryRemaining: 0,
    createdAt: record.submittedAt || now,
    updatedAt: now,
  });

  await setDoc(draftRef, {
    ...draftPayload,
    linkExpiresAt: Timestamp.fromMillis(expiresAtMs),
  });

  await updateDoc(doc(db, "submissions", record.id), {
    resumeToken: token,
    finalized: false,
    linkLocked: false,
    updatedAt: now,
  });

  updateLocalCacheRecord(record.id, (rec) => ({
    ...rec,
    resumeToken: token,
    finalized: false,
    linkLocked: false,
    updatedAt: now,
  }));

  return { token, url: buildResumeUrl(token) };
}

/**
 * Admin-only helper: Locks a submission's resume link immediately so anyone opening
 * the old link sees only "This link is no longer active. Please contact the studio."
 */
export async function lockSubmissionLinkNow(
  record: SubmissionRecord,
  existingDrafts?: DraftRecord[]
): Promise<void> {
  const now = new Date().toISOString();
  const existingToken = findResumeTokenForSubmission(record, existingDrafts);

  if (existingToken) {
    try {
      await updateDoc(doc(db, "drafts", existingToken), {
        linkLocked: true,
        updatedAt: now,
      });
    } catch {
      // draft may not exist for older records
    }
  }

  await updateDoc(doc(db, "submissions", record.id), {
    linkLocked: true,
    finalized: true,
    updatedAt: now,
  });

  updateLocalCacheRecord(record.id, (rec) => ({
    ...rec,
    linkLocked: true,
    finalized: true,
    updatedAt: now,
  }));
}

/**
 * Admin-only helper: Permanently kills the old resume link (`revoked: true, linkLocked: true`)
 * and creates a brand-new 192-bit resume link valid for 90 days.
 */
export async function resetSubmissionResumeLink(
  record: SubmissionRecord,
  existingDrafts?: DraftRecord[]
): Promise<{ token: string; url: string }> {
  const now = new Date().toISOString();
  const expiresAtMs = Date.now() + LINK_EXPIRY_MS;
  const oldToken = findResumeTokenForSubmission(record, existingDrafts);
  const newToken = generateResumeToken();
  const adminUid = auth.currentUser?.uid || "admin";
  const sanitized = sanitizeAnswersForFirestore(record.answers);

  // Create the fresh active draft first
  const newDraftPayload = stripUndefinedDeep({
    id: newToken,
    submissionId: record.id,
    ownerUid: adminUid,
    participantUids: [adminUid],
    status: "draft" as const,
    linkLocked: false,
    revoked: false,
    linkExpiresAtIso: new Date(expiresAtMs).toISOString(),
    linkExpiryPolicyVersion: LINK_EXPIRY_POLICY_VERSION,
    ...(record.fillMode ? { fillMode: record.fillMode } : {}),
    ...(record.partnerProgress ? { partnerProgress: record.partnerProgress } : {}),
    currentStep: 28,
    furthestStep: 28,
    partner1: record.partner1 || "",
    partner2: record.partner2 || "",
    weddingDate: record.weddingDate || "",
    phone: record.phone || "",
    email: record.email || "",
    answers: sanitized.answers,
    photoStatuses: record.photoStatuses || sanitized.photoStatuses,
    answeredCount: 27,
    mandatoryRemaining: 0,
    createdAt: record.submittedAt || now,
    updatedAt: now,
  });

  await setDoc(doc(db, "drafts", newToken), {
    ...newDraftPayload,
    linkExpiresAt: Timestamp.fromMillis(expiresAtMs),
  });

  // Kill the old link permanently
  if (oldToken && oldToken !== newToken) {
    try {
      await updateDoc(doc(db, "drafts", oldToken), {
        revoked: true,
        linkLocked: true,
        updatedAt: now,
      });
    } catch {
      // old draft may not exist
    }
  }

  await updateDoc(doc(db, "submissions", record.id), {
    resumeToken: newToken,
    finalized: false,
    linkLocked: false,
    updatedAt: now,
  });

  updateLocalCacheRecord(record.id, (rec) => ({
    ...rec,
    resumeToken: newToken,
    finalized: false,
    linkLocked: false,
    updatedAt: now,
  }));

  return { token: newToken, url: buildResumeUrl(newToken) };
}

/**
 * Parses and validates the response from `/api/notify`, catching HTML rewrite responses
 * and Resend API errors even if an endpoint returned HTTP 200.
 */
export async function parseNotifyApiResponse(res: {
  ok: boolean;
  status: number;
  headers?: { get?: (name: string) => string | null };
  text: () => Promise<string>;
}): Promise<{
  notified: boolean;
  coupleReceiptSent: boolean;
  success?: boolean;
  results?: Array<{
    kind: "studio" | "couple";
    recipient: string;
    status: "sent" | "delivered" | "bounced" | "failed" | "skipped";
    attemptedAt: string;
    attempts: number;
    httpStatus?: number;
    messageId?: string;
    error?: string;
    runId: string;
  }>;
  errors?: string[];
}> {
  const contentType = res.headers?.get?.("content-type") || "";
  const rawText = await res.text();

  let parsed: any = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!parsed || (!contentType.includes("application/json") && rawText.trim().startsWith("<"))) {
    const htmlErr: any = new Error(
      `Notify endpoint returned non-JSON response (HTTP ${res.status}). Check vercel.json /api rewrite.`
    );
    htmlErr.code = "email/invalid-response";
    throw htmlErr;
  }

  const errorsList: string[] = Array.isArray(parsed.errors) ? parsed.errors : [];
  const failedResult = Array.isArray(parsed.results)
    ? parsed.results.find((entry: any) =>
        entry?.status === "failed" ||
        entry?.status === "skipped" ||
        entry?.status === "bounced"
      )
    : undefined;
  const failed =
    !res.ok ||
    parsed.success === false ||
    (errorsList.length > 0 && !parsed.studio);

  if (failed) {
    const detail =
      failedResult?.error ||
      (errorsList.length > 0
        ? errorsList.join(" | ")
        : parsed.error || `Notify endpoint returned HTTP ${res.status}`);
    const errorStatus = Number(failedResult?.httpStatus || res.status);
    const resendErr: any = new Error(`${detail}`.slice(0, 500));
    resendErr.code = Number.isFinite(errorStatus) && errorStatus > 0
      ? `email/http-${errorStatus}`
      : "email/provider-failure";
    resendErr.delivery = parsed;
    throw resendErr;
  }

  return {
    notified: Boolean(parsed.notified),
    coupleReceiptSent: Boolean(parsed.coupleReceiptSent),
    success: Boolean(parsed.success),
    results: Array.isArray(parsed.results) ? parsed.results : [],
    errors: errorsList,
  };
}

function getRecordTimestampMs(record: Partial<SubmissionRecord> & { createdAt?: any }): number {
  if (record.submittedAt) {
    const t = Date.parse(record.submittedAt);
    if (!Number.isNaN(t)) return t;
  }
  if (record.updatedAt) {
    const t = Date.parse(record.updatedAt);
    if (!Number.isNaN(t)) return t;
  }
  if (record.createdAt && typeof record.createdAt.toMillis === "function") {
    return record.createdAt.toMillis();
  }
  if (typeof record.createdAt === "string") {
    const t = Date.parse(record.createdAt);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/**
 * Sorts submissions newest-first by submittedAt / updatedAt / createdAt so records
 * WITHOUT a sequenceNumber are never hidden and always sort chronologically.
 */
export function sortSubmissionsNewestFirst(
  records: SubmissionRecord[]
): SubmissionRecord[] {
  return [...records].sort((a, b) => {
    const timeDiff = getRecordTimestampMs(b) - getRecordTimestampMs(a);
    if (timeDiff !== 0) return timeDiff;
    return (b.sequenceNumber || 0) - (a.sequenceNumber || 0);
  });
}

export interface CoreSubmitDeps {
  writeSubmissionDoc: (submissionId: string, payload: Record<string, unknown>) => Promise<void>;
  verifySubmissionWrite?: (
    submissionId: string,
    expectedPayload: object
  ) => Promise<boolean>;
  assignDisplayNumber?: (submissionId: string) => Promise<{ sequenceNumber: number; displayId: string } | null>;
  markDraftDone?: (resumeToken: string | undefined, submissionId: string, submittedAt: string) => Promise<void>;
  notifyStudioAndCouple?: (payload: Record<string, unknown>) => Promise<void>;
  updateEmailStatus?: (submissionId: string, status: "sent" | "failed") => Promise<void>;
  finalizeSubmission?: (submissionId: string) => Promise<void>;
  completeSubmission?: (
    resumeToken: string | undefined,
    submissionId: string,
    submittedAt: string
  ) => Promise<void>;
  logError?: (step: string, err: unknown, submissionId: string, photoCount: number) => Promise<void>;
  retryDelaysMs?: number[];
  notificationRetryDelaysMs?: number[];
}

const activeCompletionBySubmissionId = new Map<string, Promise<boolean>>();
const confirmedCompletionBySubmissionId = new Map<string, SubmissionResult>();

export function getConfirmedSubmissionCompletion(
  submissionId: string
): SubmissionResult | null {
  return confirmedCompletionBySubmissionId.get(submissionId) || null;
}

export function getActiveSubmissionCompletion(
  submissionId: string
): Promise<boolean> | null {
  return activeCompletionBySubmissionId.get(submissionId) || null;
}

function isRetryableFirestoreReadError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code || "");
  return (
    error instanceof TypeError ||
    ["unavailable", "deadline-exceeded", "aborted", "internal", "unknown"].includes(code)
  );
}

export async function readExistingSubmissionWithRetry<T>(
  read: () => Promise<T>,
  retryDelaysMs: number[] = [350, 900],
  wait: (delayMs: number) => Promise<void> = (delayMs) =>
    new Promise((resolve) => setTimeout(resolve, delayMs))
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      return await read();
    } catch (error) {
      lastError = error;
      if (attempt >= retryDelaysMs.length || !isRetryableFirestoreReadError(error)) {
        throw error;
      }
      await wait(retryDelaysMs[attempt]);
    }
  }
  throw lastError;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function submissionWriteMatches(
  expected: object,
  actual: object
): boolean {
  const expectedRecord = expected as Record<string, unknown>;
  const actualRecord = actual as Record<string, unknown>;
  const fieldsToVerify = [
    "updatedAt",
    "partner1",
    "partner2",
    "weddingDate",
    "phone",
    "email",
    "answers",
    "photoStatuses",
    "pendingPhotoCount",
    "submissionState",
  ];
  return fieldsToVerify.every(
    (field) => stableJson(expectedRecord[field]) === stableJson(actualRecord[field])
  );
}

function isRetryableNotificationError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code || "");
  const status = Number(code.match(/^email\/http-(\d{3})$/)?.[1]);
  if (Number.isFinite(status) && status > 0) {
    return status === 408 || status === 429 || status >= 500;
  }
  return error instanceof TypeError || code === "unavailable";
}

async function awaitBeforeDeadline<T>(
  work: Promise<T>,
  deadlineAt?: number
): Promise<T> {
  if (deadlineAt === undefined) return work;
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) throw new SubmissionConfirmationError();

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new SubmissionConfirmationError()),
          remainingMs
        );
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Core save-main-record-first orchestrator (injectable for deterministic automated tests):
 * 1. Reuses ONE stable `submissionId` across up to 3 attempts (no duplicates, no burned numbers).
 * 2. Writes the main submission record to Firestore FIRST without deep-merging stale photoStatuses.
 * 3. Confirms ticket numbering, draft locking, and record finalization before returning success.
 * 4. Sends email notifications in the background; email delivery does not gate completion.
 */
export async function executeBulletproofSubmit(
  params: {
    submissionId: string;
    resumeToken?: string;
    ownerUid: string;
    answers: QuestionnaireAnswers;
    notificationsAlreadySent?: boolean;
    existingDisplayId?: string;
    fillMode?: FillMode;
    partnerProgress?: PartnerProgressMap;
    activePartner?: PartnerSlot;
    participantUids?: string[];
    submittedIncompletePartner?: string;
    deadlineAt?: number;
    onProgress?: (progress: SubmitProgress) => void;
  },
  deps: CoreSubmitDeps
): Promise<SubmissionResult> {
  const {
    submissionId,
    resumeToken,
    ownerUid,
    answers,
    notificationsAlreadySent = false,
    existingDisplayId,
    fillMode,
    partnerProgress,
    activePartner,
    participantUids,
    submittedIncompletePartner,
    deadlineAt,
    onProgress,
  } = params;
  const alreadyConfirmed = getConfirmedSubmissionCompletion(submissionId);
  if (alreadyConfirmed) return { ...alreadyConfirmed };
  const sanitized = sanitizeAnswersForFirestore(answers);
  assertNoBase64Images(sanitized.answers);

  const submittedAt = new Date().toISOString();
  const photoReport = buildNormalizedPhotoReport(sanitized.answers, sanitized.photoStatuses);
  const editorialBrief = synthesizeEditorialBrief(sanitized.answers);
  const interviewQuestions = synthesizeInterviewQuestions(sanitized.answers);
  const cheatSheet = synthesizeCheatSheet(sanitized.answers);
  const coupleLetter = synthesizeCoupleLetter(sanitized.answers);

  // Note: `privateNotes` is intentionally omitted from couple-written submission docs so
  // studio notes stay isolated in admin-only `submissions/{id}/adminMeta/main`.
  const submissionData: SubmissionRecord = stripUndefinedDeep({
    id: submissionId,
    ownerUid,
    ...(participantUids && participantUids.length > 0 ? { participantUids } : {}),
    ...(resumeToken ? { resumeToken } : {}),
    ...(fillMode ? { fillMode } : {}),
    ...(partnerProgress ? { partnerProgress } : {}),
    ...(submittedIncompletePartner ? { submittedIncompletePartner } : {}),
    ...(submittedIncompletePartner
      ? (() => {
          const slot = (["partnerA", "partnerB"] as const).find(
            (sl) =>
              getPartnerDisplayName(sanitized.answers, sl) === submittedIncompletePartner
          );
          const summary = slot
            ? buildMissingSummaryForPartner(sanitized.answers, slot)
            : null;
          return summary ? { missingSummary: summary } : {};
        })()
      : {}),
    finalized: false,
    linkLocked: false,
    submissionState:
      photoReport.failedCount > 0 || photoReport.lostCount > 0
        ? "needs_attention"
        : photoReport.uploadingCount > 0
        ? "photos_pending"
        : "submitted",
    submittedAt,
    updatedAt: submittedAt,
    status: "new",
    partner1: (answers.partner1 || "Partner 1").trim(),
    partner2: (answers.partner2 || "Partner 2").trim(),
    weddingDate: answers.weddingDate || "",
    phone: answers.phone || "",
    email: answers.email || "",
    answers: sanitized.answers,
    photoStatuses: sanitized.photoStatuses,
    pendingPhotoCount: sanitized.pendingCount,
    coupleLetter,
    editorialBrief,
    interviewQuestions,
    cheatSheet,
  });

  const retryDelays = deps.retryDelaysMs ?? [1000, 2200];
  const maxAttempts = retryDelays.length + 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      onProgress?.({
        phase: "record",
        uploadedPhotos: sanitized.uploadedCount,
        totalPhotos: sanitized.totalCount,
        message: "Saving your answers securely…",
      });
      await awaitBeforeDeadline(deps.writeSubmissionDoc(submissionId, {
        ...submissionData,
        createdAt: serverTimestamp(),
      }), deadlineAt);
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (
        attempt < maxAttempts &&
        (deadlineAt === undefined || deadlineAt - Date.now() > 0)
      ) {
        const requestedDelay = retryDelays[attempt - 1];
        const delay =
          deadlineAt === undefined
            ? requestedDelay
            : Math.min(requestedDelay, Math.max(0, deadlineAt - Date.now()));
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  if (lastError) {
    if (deps.verifySubmissionWrite) {
      try {
        if (
          await awaitBeforeDeadline(
            deps.verifySubmissionWrite(submissionId, submissionData),
            deadlineAt
          )
        ) {
          lastError = null;
        }
      } catch {
        // A failed read cannot prove the write; keep the original write error.
      }
    }
    if (lastError) {
      await deps.logError?.("send_main_save", lastError, submissionId, sanitized.totalCount);
      throw lastError;
    }
  }

  let assignedDisplayId = existingDisplayId || "";
  const photosConfirmed =
    sanitized.pendingCount === 0 &&
    sanitized.lostCount === 0 &&
    sanitized.failedCount === 0;
  let completionReady = false;
  onProgress?.({
    phase: "finalizing",
    uploadedPhotos: sanitized.uploadedCount,
    totalPhotos: sanitized.totalCount,
    message: "Confirming your submission and securing the resume link…",
  });

  const coreCompletion = (async () => {
    let numberingConfirmed = !deps.assignDisplayNumber;
    if (deps.assignDisplayNumber) {
      try {
        const assigned = await awaitBeforeDeadline(
          deps.assignDisplayNumber(submissionId),
          deadlineAt
        );
        assignedDisplayId = assigned?.displayId || "";
        numberingConfirmed = Boolean(assignedDisplayId);
        if (!numberingConfirmed) {
          await deps.logError?.(
            "post_save_assign_number",
            new Error("The numbering service returned no submission number."),
            submissionId,
            sanitized.totalCount
          );
        }
      } catch (err) {
        await deps.logError?.(
          "post_save_assign_number",
          err,
          submissionId,
          sanitized.totalCount
        );
      }
    }

    if (deps.notifyStudioAndCouple && !notificationsAlreadySent) {
      const notifyPayload = {
        submissionId,
        displayId: assignedDisplayId,
        activePartner,
        notificationRunId: `${submissionId}-${activePartner || "together"}-${submittedAt}`,
        uploadedPhotoCount: photoReport.uploadedCount,
        notAddedPhotoSlotCount: photoReport.notAddedCount,
        failedPhotoCount: photoReport.failedCount + photoReport.lostCount,
        lostPhotoCount: photoReport.lostCount,
        uploadingPhotoCount: photoReport.uploadingCount,
        totalPhotoCount: sanitized.totalCount,
        pendingPhotoCount: photoReport.uploadingCount,
      };
      const emailTask = (async () => {
        if (!numberingConfirmed) {
          const numberError = new Error(
            "Email was held because a submission number could not be assigned."
          );
          await deps.logError?.(
            "post_save_notify_missing_number",
            numberError,
            submissionId,
            sanitized.totalCount
          );
          try {
            await deps.updateEmailStatus?.(submissionId, "failed");
          } catch (statusError) {
            await deps.logError?.(
              "post_save_notify_email",
              statusError,
              submissionId,
              sanitized.totalCount
            );
          }
          return;
        }
        const notificationRetryDelays = deps.notificationRetryDelaysMs ?? [1000, 2200];
        let notificationError: unknown;
        for (let attempt = 0; attempt <= notificationRetryDelays.length; attempt++) {
          try {
            await deps.notifyStudioAndCouple!(notifyPayload);
            notificationError = null;
            try {
              await deps.updateEmailStatus?.(submissionId, "sent");
            } catch (statusError) {
              await deps.logError?.(
                "post_save_notify_email",
                statusError,
                submissionId,
                sanitized.totalCount
              );
            }
            break;
          } catch (err) {
            notificationError = err;
            if (
              attempt >= notificationRetryDelays.length ||
              !isRetryableNotificationError(err)
            ) break;
            await new Promise((resolve) =>
              setTimeout(resolve, notificationRetryDelays[attempt])
            );
          }
        }
        if (notificationError) {
          await deps.logError?.(
            "post_save_notify_email",
            notificationError,
            submissionId,
            sanitized.totalCount
          );
          try {
            await deps.updateEmailStatus?.(submissionId, "failed");
          } catch (statusError) {
            await deps.logError?.(
              "post_save_notify_email",
              statusError,
              submissionId,
              sanitized.totalCount
            );
          }
        }
      })();
      void emailTask.catch(() => {});
    }

    if (!numberingConfirmed || !photosConfirmed) return false;
    try {
      if (deps.completeSubmission) {
        await awaitBeforeDeadline(
          deps.completeSubmission(resumeToken, submissionId, submittedAt),
          deadlineAt
        );
      } else {
        await awaitBeforeDeadline(
          Promise.resolve(deps.markDraftDone?.(resumeToken, submissionId, submittedAt)),
          deadlineAt
        );
        await awaitBeforeDeadline(
          Promise.resolve(deps.finalizeSubmission?.(submissionId)),
          deadlineAt
        );
      }
    } catch (err) {
      await deps.logError?.(
        "post_save_finalize",
        err,
        submissionId,
        sanitized.totalCount
      );
      return false;
    }
    return true;
  })();

  const completionTracked = coreCompletion.then((ready) => {
    if (ready) {
      confirmedCompletionBySubmissionId.set(submissionId, {
        id: submissionId,
        ...(assignedDisplayId ? { displayId: assignedDisplayId } : {}),
        uploadedPhotoCount: sanitized.uploadedCount,
        totalPhotoCount: sanitized.totalCount,
        pendingPhotoCount: sanitized.pendingCount,
        lostPhotoCount: sanitized.lostCount,
        failedPhotoCount: sanitized.failedCount,
        completionReady: true,
      });
    }
    return ready;
  });
  activeCompletionBySubmissionId.set(submissionId, completionTracked);
  const clearActiveCompletion = () => {
    if (activeCompletionBySubmissionId.get(submissionId) === completionTracked) {
      activeCompletionBySubmissionId.delete(submissionId);
    }
  };
  void completionTracked.then(clearActiveCompletion, clearActiveCompletion);

  try {
    completionReady = await awaitBeforeDeadline(completionTracked, deadlineAt);
  } catch (err) {
    if (err instanceof SubmissionConfirmationError) {
      await deps.logError?.(
        "post_save_confirmation_timeout",
        err,
        submissionId,
        sanitized.totalCount
      );
    } else {
      await deps.logError?.(
        "post_save_confirmation",
        err,
        submissionId,
        sanitized.totalCount
      );
    }
  }

  return {
    id: submissionId,
    ...(assignedDisplayId ? { displayId: assignedDisplayId } : {}),
    uploadedPhotoCount: sanitized.uploadedCount,
    totalPhotoCount: sanitized.totalCount,
    pendingPhotoCount: sanitized.pendingCount,
    lostPhotoCount: sanitized.lostCount,
    failedPhotoCount: sanitized.failedCount,
    completionReady,
  };
}

let activePostSubmitPhotoUnsub: (() => void) | null = null;
let activePostSubmitSyncSubmissionId: string | null = null;

/**
 * Watches any photos that were still uploading/retrying when Send was tapped (or after a reload).
 * As each photo finishes in the background, replaces `answers` and `photoStatuses` cleanly
 * (no deep-merge that could leave stale "failed" keys behind). Once every photo finishes,
 * clears pending post-submit state and resets the couple session so the next submission starts fresh.
 */
export function watchPendingPhotosAfterSubmit(
  submissionId: string,
  originalAnswers: QuestionnaireAnswers,
  onSyncUpdated?: (counts: {
    uploaded: number;
    pending: number;
    lost: number;
    failed: number;
  }) => void
): void {
  if (activePostSubmitPhotoUnsub) {
    activePostSubmitPhotoUnsub();
    activePostSubmitPhotoUnsub = null;
  }
  activePostSubmitSyncSubmissionId = submissionId;

  const pushLatestSnapshotToFirestore = () => {
    const nextSanitized = sanitizeAnswersForFirestore(originalAnswers);
    const allDone =
      nextSanitized.pendingCount === 0 &&
      nextSanitized.lostCount === 0 &&
      nextSanitized.failedCount === 0;
    const now = new Date().toISOString();

    onSyncUpdated?.({
      uploaded: nextSanitized.uploadedCount,
      pending: nextSanitized.pendingCount,
      lost: nextSanitized.lostCount,
      failed: nextSanitized.failedCount,
    });

    void updateDoc(doc(db, "submissions", submissionId), {
      answers: stripUndefinedDeep(nextSanitized.answers),
      photoStatuses: stripUndefinedDeep(nextSanitized.photoStatuses),
      pendingPhotoCount: nextSanitized.pendingCount,
      submissionState:
        nextSanitized.failedCount > 0 || nextSanitized.lostCount > 0
          ? "needs_attention"
          : nextSanitized.pendingCount > 0
          ? "photos_pending"
          : "submitted",
      finalized: allDone,
      updatedAt: now,
    })
      .then(() => {
        if (allDone) {
          if (activePostSubmitPhotoUnsub) {
            activePostSubmitPhotoUnsub();
            activePostSubmitPhotoUnsub = null;
          }
          activePostSubmitSyncSubmissionId = null;
          clearPendingPostSubmitState();
          resetActiveCoupleSession();
          resetDraftUploadFolder(submissionId);
        }
      })
      .catch((err) => {
        void logSubmissionError({
          step: "post_save_pending_photo_sync",
          error: err,
          photoCount: countAllPhotosInAnswers(originalAnswers),
          submissionId,
        });
      });
  };

  activePostSubmitPhotoUnsub = subscribePhotoUploadComplete(() => {
    pushLatestSnapshotToFirestore();
  });

  // Also check immediately in case resumed IndexedDB uploads already finished
  const immediate = sanitizeAnswersForFirestore(originalAnswers);
  if (
    immediate.pendingCount === 0 &&
    immediate.lostCount === 0 &&
    immediate.failedCount === 0
  ) {
    pushLatestSnapshotToFirestore();
  }
}

/**
 * Called on app mount if the couple refreshed the page while ThankYouScreen was still uploading photos.
 * Restores blobs from IndexedDB, restarts uploads, and re-attaches the Firestore watcher so every
 * uploaded Storage path still attaches cleanly to the submitted Firestore record.
 */
export async function resumePostSubmitPhotoSync(
  state: PendingPostSubmitState
): Promise<{ resumedCount: number; missingCount: number }> {
  await ensureCoupleAnonymousAuth();
  const { resumedCount, missingSlots } = await resumePendingUploadsFromIndexedDb(
    state.submissionId,
    state.answers
  );

  if (activePostSubmitSyncSubmissionId !== state.submissionId) {
    watchPendingPhotosAfterSubmit(state.submissionId, state.answers);
  }

  return {
    resumedCount,
    missingCount: missingSlots.length,
  };
}

/**
 * Assigns the next sequential submission number (#001, #002...) inside a Firestore transaction
 * AFTER the main record has already been saved. Never falls back to a clock-based number.
 */
async function assignSequentialDisplayNumber(
  submissionId: string
): Promise<{ sequenceNumber: number; displayId: string } | null> {
  return assignNumberForSubmission(submissionId);
}

/**
 * Public entry point called by ReviewScreen when the couple taps "Send".
 * - Uses anonymous auth + stable submissionId
 * - Gives almost-finished photos a brief 2.5s window without ever blocking
 * - Saves main record first WITHOUT merging stale photoStatuses
 * - Fires studio + couple emails right away (validating full JSON response & logging Resend errors)
 * - Resets couple session once fully finished so a second submission in the same browser never reuses old IDs/photoStatuses
 */
export class PhotoSendBlockedError extends Error {
  code = "send/photos-blocked";
  issues: PhotoIssue[];

  constructor(issues: PhotoIssue[]) {
    super(
      "Some photos still need your attention before sending. Please review them on the review screen."
    );
    this.name = "PhotoSendBlockedError";
    this.issues = issues;
  }
}

export interface CreateSubmissionOptions {
  fillMode?: FillMode;
  activePartner?: PartnerSlot;
  partnerProgress?: PartnerProgressMap;
  participantUids?: string[];
  submittedIncompletePartner?: string;
  savedPhotoStatuses?: Record<string, PhotoStatusEntry> | null;
  deadlineAt?: number;
  onProgress?: (progress: SubmitProgress) => void;
}

export async function createSubmission(
  answers: QuestionnaireAnswers,
  options?: CreateSubmissionOptions
): Promise<SubmissionResult> {
  const session = getOrCreateCoupleSession();
  const clearConfirmedLocalState = (submissionId: string) => {
    clearPendingPostSubmitState();
    resetActiveCoupleSession();
    resetDraftUploadFolder(submissionId);
    confirmedCompletionBySubmissionId.delete(submissionId);
  };
  const deadlineAt = options?.deadlineAt ?? Date.now() + 60_000;
  const mode = options?.fillMode || answers.fillMode || "together";
  const activePartner = options?.activePartner || "partnerA";

  const confirmedResult = getConfirmedSubmissionCompletion(session.submissionId);
  if (confirmedResult) {
    clearConfirmedLocalState(session.submissionId);
    return { ...confirmedResult };
  }
  const priorCompletion = getActiveSubmissionCompletion(session.submissionId);
  if (priorCompletion) {
    try {
      const priorResult = await awaitBeforeDeadline(priorCompletion, deadlineAt);
      const reconciled = getConfirmedSubmissionCompletion(session.submissionId);
      if (priorResult && reconciled) {
        clearConfirmedLocalState(session.submissionId);
        return { ...reconciled };
      }
    } catch {
      throw new SubmissionConfirmationError(
        "We are still confirming the previous save. Your answers are preserved; retry shortly."
      );
    }
  }

  const authRes = await awaitBeforeDeadline(ensureCoupleAnonymousAuth(), deadlineAt);
  if (!authRes?.uid) {
    const authErr: any = new Error(
      "Could not start a secure session. Please make sure Anonymous Sign-In is enabled."
    );
    authErr.code = "auth/anonymous-disabled";
    void logSubmissionError({
      step: "send_auth",
      error: authErr,
      photoCount: countAllPhotosInAnswers(answers),
      submissionId: session.submissionId,
    });
    throw authErr;
  }

  const answersForSubmission = stripUnresolvedOptionalQ10TreePhotos(answers);
  const requiredIssues = getPhotoIssues(answersForSubmission, mode, activePartner, {
    savedPhotoStatuses: options?.savedPhotoStatuses,
  }).filter((issue) => issue.type === "missing_required" && issue.blocksActivePartner);
  if (requiredIssues.length > 0) {
    throw new PhotoSendBlockedError(requiredIssues);
  }

  const initialLostIssues = getPhotoIssues(answersForSubmission, "together", activePartner, {
    savedPhotoStatuses: options?.savedPhotoStatuses,
  }).filter((issue) => issue.type === "lost" && issue.blocksActivePartner);
  if (initialLostIssues.length > 0) {
    throw new PhotoSendBlockedError(initialLostIssues);
  }

  const photoWait = await waitForSelectedPhotoUploads(
    answersForSubmission,
    deadlineAt,
    (state) => options?.onProgress?.({
      phase: "photos",
      uploadedPhotos: state.uploaded,
      totalPhotos: state.total,
      message: "Waiting for required photos to finish uploading…",
    })
  );
  if (photoWait.timedOut || photoWait.uploading > 0) {
    throw new SubmissionConfirmationError(
      "Photo uploads are still running. Your answers are preserved; retry when the connection is stable."
    );
  }

  const allAssetIssues = getPhotoIssues(answersForSubmission, "together", activePartner, {
    savedPhotoStatuses: options?.savedPhotoStatuses,
  }).filter((issue) =>
    issue.blocksActivePartner &&
    (issue.type === "failed" || issue.type === "lost" || issue.type === "uploading")
  );
  const remainingRequiredIssues = getPhotoIssues(answersForSubmission, mode, activePartner, {
    savedPhotoStatuses: options?.savedPhotoStatuses,
  }).filter((issue) => issue.type === "missing_required" && issue.blocksActivePartner);
  const remainingIssues = [...allAssetIssues, ...remainingRequiredIssues];
  if (photoWait.failed > 0 || photoWait.lost > 0 || remainingIssues.length > 0) {
    throw new PhotoSendBlockedError(remainingIssues);
  }

  const sanitizedPreview = sanitizeAnswersForFirestore(answersForSubmission);
  if (
    sanitizedPreview.pendingCount > 0 ||
    sanitizedPreview.lostCount > 0 ||
    sanitizedPreview.failedCount > 0
  ) {
    throw new SubmissionConfirmationError(
      "A selected photo could not be confirmed. Re-add any photo marked as lost or failed, then retry."
    );
  }

  // Check if this submission already exists (e.g., couple reopened resume link OR partner just auto-sent at the same second)
  const docRef = doc(db, "submissions", session.submissionId);
  let existingSubmissionData: Partial<SubmissionRecord> | null;
  try {
    existingSubmissionData = await awaitBeforeDeadline(
      readExistingSubmissionWithRetry(async () => {
        const existingDocSnap = await getDoc(docRef);
        return existingDocSnap.exists()
          ? (existingDocSnap.data() as Partial<SubmissionRecord>)
          : null;
      }),
      deadlineAt
    );
  } catch (err) {
    void logSubmissionError({
      step: "send_existing_read",
      error: err,
      photoCount: countAllPhotosInAnswers(answers),
      submissionId: session.submissionId,
    });
    throw err;
  }
  if (existingSubmissionData?.finalized && existingSubmissionData?.linkLocked) {
    const unresolvedPhotoIssues = getPhotoIssues(answersForSubmission, "together", activePartner, {
      savedPhotoStatuses: options?.savedPhotoStatuses,
    }).filter((issue) =>
      issue.blocksActivePartner &&
      (issue.type === "failed" || issue.type === "lost" || issue.type === "uploading")
    );
    if (unresolvedPhotoIssues.length > 0) {
      throw new SubmissionRepairUnavailableError();
    }
    const alreadySaved = sanitizeAnswersForFirestore(answersForSubmission);
    clearConfirmedLocalState(session.submissionId);
    return {
      id: session.submissionId,
      ...(existingSubmissionData.displayId
        ? { displayId: existingSubmissionData.displayId }
        : {}),
      ...(existingSubmissionData.sequenceNumber
        ? { sequenceNumber: existingSubmissionData.sequenceNumber }
        : {}),
      uploadedPhotoCount: alreadySaved.uploadedCount,
      totalPhotoCount: alreadySaved.totalCount,
      pendingPhotoCount: alreadySaved.pendingCount,
      lostPhotoCount: alreadySaved.lostCount,
      failedPhotoCount: alreadySaved.failedCount,
      completionReady: true,
    };
  }
  const mergedParticipants = Array.from(
    new Set([
      ...(existingSubmissionData?.participantUids || []),
      ...(options?.participantUids || []),
      authRes.uid,
    ].filter(Boolean))
  ).slice(0, 4);

  const result = await executeBulletproofSubmit(
    {
      submissionId: session.submissionId,
      resumeToken: session.resumeToken,
      ownerUid: existingSubmissionData?.ownerUid || authRes.uid,
      answers: answersForSubmission,
      notificationsAlreadySent:
        existingSubmissionData?.emailNotificationStatus === "sent" &&
        (mode !== "separate" ||
          existingSubmissionData?.emailNotificationPartnerSlot === activePartner),
      existingDisplayId: existingSubmissionData?.displayId,
      fillMode: options?.fillMode || answersForSubmission.fillMode,
      partnerProgress: options?.partnerProgress,
      activePartner,
      participantUids: mergedParticipants,
      submittedIncompletePartner: options?.submittedIncompletePartner,
      deadlineAt,
      onProgress: options?.onProgress,
    },
    {
      writeSubmissionDoc: async (id, payload) => {
        const targetRef = doc(db, "submissions", id);
        if (existingSubmissionData) {
          // Explicitly replace answers & photoStatuses via updateDoc so stale "failed" entries are wiped cleanly,
          // while preserving admin-managed fields (displayId, sequenceNumber, status, privateNotes, original submittedAt).
          const { createdAt: _ignoredCreatedAt, privateNotes: _ignoredNotes, ...updateFields } = payload;
          await updateDoc(targetRef, {
            ...updateFields,
            ...(existingSubmissionData.status
              ? { status: existingSubmissionData.status }
              : {}),
            ...(existingSubmissionData.submittedAt
              ? { submittedAt: existingSubmissionData.submittedAt }
              : {}),
            ...(existingSubmissionData.resumeToken
              ? { resumeToken: existingSubmissionData.resumeToken }
              : {}),
            finalized: Boolean(existingSubmissionData.finalized),
            linkLocked: Boolean(existingSubmissionData.linkLocked),
          });
        } else {
          // Brand new document — full overwrite (NO { merge: true } that could inherit old photoStatuses)
          await setDoc(targetRef, payload);
        }
      },
      verifySubmissionWrite: async (id, expectedPayload) => {
        const saved = await getDoc(doc(db, "submissions", id));
        return saved.exists() &&
          submissionWriteMatches(
            expectedPayload,
            saved.data() as Record<string, unknown>
          );
      },
      assignDisplayNumber: async (id) => {
        // Read the current trusted number even on a partner's later submission:
        // another admin may have deleted and renumbered an earlier record.
        if (existingSubmissionData) return assignNumberForSubmission(id);
        return assignSequentialDisplayNumber(id);
      },
      // Every submission (together, or each partner separately) alerts the studio.
      notifyStudioAndCouple: async (body) => {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          throw Object.assign(new Error("A verified sign-in is required to send email."), {
            code: "email/auth-required",
          });
        }
        const res = await fetch(`${import.meta.env.BASE_URL}api/notify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(body),
        });
        await parseNotifyApiResponse(res);
      },
      updateEmailStatus: async (id, emailNotificationStatus) => {
        const statusRef = doc(db, "submissions", id);
        await runTransaction(db, async (transaction) => {
          const current = await transaction.get(statusRef);
          if (!current.exists()) return;
          transaction.update(statusRef, {
            emailNotificationStatus,
            emailNotificationUpdatedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        });
      },
      completeSubmission: async (token, id, submittedAt) => {
        const submissionRef = doc(db, "submissions", id);
        const draftRef = isValidResumeToken(token)
          ? doc(db, "drafts", token)
          : null;
        try {
          await runTransaction(db, async (transaction) => {
            const submissionSnap = await transaction.get(submissionRef);
            if (!submissionSnap.exists()) {
              throw new Error("The saved submission could not be found.");
            }
            const draftSnap = draftRef ? await transaction.get(draftRef) : null;
            const submission = submissionSnap.data() as Partial<SubmissionRecord>;

            if (
              draftSnap?.exists() &&
              !(draftSnap.data().status === "submitted" &&
                draftSnap.data().linkLocked === true)
            ) {
              if (draftSnap.data().submissionId !== id) {
                throw new Error("The linked draft belongs to a different submission.");
              }
              transaction.update(draftRef!, {
                status: "submitted",
                linkLocked: true,
                submissionId: id,
                submittedAt,
                updatedAt: submittedAt,
              });
            }

            if (!(submission.finalized === true && submission.linkLocked === true)) {
              transaction.update(submissionRef, {
                finalized: true,
                linkLocked: true,
                updatedAt: submittedAt,
              });
            }
          });
        } catch (error) {
          const code = String((error as { code?: unknown })?.code || "");
          if (!draftRef || !code.includes("permission-denied")) throw error;
          // Legacy photo repairs can point at a draft already locked by the prior submit flow.
          // The couple-owned submission remains independently writable while unfinalized; closing
          // it here preserves that existing draft lock without weakening either Firestore rule.
          await updateDoc(submissionRef, {
            finalized: true,
            linkLocked: true,
            updatedAt: submittedAt,
          });
        }
      },
      logError: async (step, err, id, photoCount) => {
        await logSubmissionError({ step, error: err, submissionId: id, photoCount });
      },
    }
  );

  if (result.completionReady) {
    // Fully complete: clear pending sync, IndexedDB queue, and reset session so the next
    // submission in this browser ALWAYS gets a brand new submissionId & resumeToken.
    clearConfirmedLocalState(session.submissionId);
  }

  return result;
}

const SESSION_CACHE_KEY = "oaks_submissions_cache_v1";
let memorySubmissionsCache: SubmissionRecord[] | null = null;

export function cacheSubmissionNumberChanges(changes: SubmissionNumberChange[]): void {
  const cached = memorySubmissionsCache ?? loadFromSessionCache();
  if (!cached) return;
  const byId = new Map(changes.map((change) => [change.id, change]));
  memorySubmissionsCache = cached.map((record) => {
    const change = byId.get(record.id);
    if (!change) return record;
    const next = { ...record };
    if (change.toDisplayId === null || change.toSequenceNumber === null) {
      delete next.displayId;
      delete next.sequenceNumber;
    } else {
      next.displayId = change.toDisplayId;
      next.sequenceNumber = change.toSequenceNumber;
    }
    return next;
  });
  saveToSessionCache(memorySubmissionsCache);
}

function saveToSessionCache(records: SubmissionRecord[]) {
  try {
    sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(records));
  } catch {
    // sessionStorage quota or disabled
  }
}

function loadFromSessionCache(): SubmissionRecord[] | null {
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // ignore
  }
  return null;
}

function updateLocalCacheRecord(id: string, updater: (record: SubmissionRecord) => SubmissionRecord) {
  if (memorySubmissionsCache) {
    memorySubmissionsCache = memorySubmissionsCache.map((rec) => (rec.id === id ? updater(rec) : rec));
    saveToSessionCache(memorySubmissionsCache);
  }
}

function removeFromLocalCache(id: string) {
  const cached = memorySubmissionsCache ?? loadFromSessionCache();
  if (!cached) return;
  memorySubmissionsCache = cached.filter((rec) => rec.id !== id);
  saveToSessionCache(memorySubmissionsCache);
}

/**
 * Fetches EVERY submission document in Firestore WITHOUT `orderBy("sequenceNumber")`
 * so no submission missing `sequenceNumber` or `status` is ever silently hidden.
 */
async function fetchSubmissionsFromServer(): Promise<SubmissionRecord[]> {
  const submissionsRef = collection(db, "submissions");
  const snapshot = await getDocs(submissionsRef);

  const results: SubmissionRecord[] = [];
  snapshot.forEach((docSnapshot) => {
    const data = docSnapshot.data() as SubmissionRecord;
    results.push({
      ...data,
      id: docSnapshot.id,
    });
  });
  const hydrated = await hydrateSubmissionsWithAdminMeta(results);
  return sortSubmissionsNewestFirst(hydrated);
}

/**
 * Synchronous cache getter so AdminDashboard & AdminWeddingChecklist can render at 0ms
 * with zero skeleton flash when navigating between admin routes.
 */
export function getCachedSubmissions(): SubmissionRecord[] | null {
  if (memorySubmissionsCache && memorySubmissionsCache.length > 0) {
    return memorySubmissionsCache;
  }
  const sessionData = loadFromSessionCache();
  if (sessionData && sessionData.length > 0) {
    memorySubmissionsCache = sessionData;
    return sessionData;
  }
  return null;
}

/**
 * Synchronous single-couple cache lookup so AdminCoupleDetail opens at 0ms from Dashboard.
 */
export function getCachedSubmissionById(id: string): SubmissionRecord | null {
  if (!id) return null;
  const cachedList = getCachedSubmissions();
  if (cachedList) {
    return cachedList.find((r) => r.id === id) ?? null;
  }
  return null;
}

/**
 * Admin: Fetch all submissions ordered by newest timestamp first.
 * Employs SWR (Stale-While-Revalidate) with in-memory & sessionStorage caching
 * so repeat visits and back navigation appear in 0ms without blank screens.
 */
export async function getSubmissions(
  forceRefresh = false,
  onRevalidated?: (fresh: SubmissionRecord[]) => void
): Promise<SubmissionRecord[]> {
  // 1. In-memory cache hit (fastest, 0ms)
  if (!forceRefresh && memorySubmissionsCache && memorySubmissionsCache.length > 0) {
    fetchSubmissionsFromServer()
      .then((fresh) => {
        memorySubmissionsCache = fresh;
        saveToSessionCache(fresh);
        onRevalidated?.(fresh);
      })
      .catch(() => {});
    return memorySubmissionsCache;
  }

  // 2. SessionStorage cache hit (preserves data across page reloads/tab navigation)
  if (!forceRefresh && !memorySubmissionsCache) {
    const sessionData = loadFromSessionCache();
    if (sessionData && sessionData.length > 0) {
      memorySubmissionsCache = sessionData;
      fetchSubmissionsFromServer()
        .then((fresh) => {
          memorySubmissionsCache = fresh;
          saveToSessionCache(fresh);
          onRevalidated?.(fresh);
        })
        .catch(() => {});
      return sessionData;
    }
  }

  // 3. Network fetch
  const fresh = await fetchSubmissionsFromServer();
  memorySubmissionsCache = fresh;
  saveToSessionCache(fresh);
  return fresh;
}

/**
 * Admin: Lists orphaned Firebase Storage folders under `submissions/` that do not
 * have a matching Firestore submission document (e.g. failed submits whose photos uploaded).
 */
export async function listOrphanedStorageFolders(
  existingSubmissions: SubmissionRecord[]
): Promise<OrphanedStorageFolder[]> {
  const knownIds = new Set(existingSubmissions.map((s) => s.id));
  const referencedFolders = new Set<string>();

  // Also collect any Storage folder names referenced inside existing submission answers
  for (const sub of existingSubmissions) {
    const rawJson = JSON.stringify(sub.answers || {});
    const matches = rawJson.matchAll(/submissions\/([^/"\\]+)\//g);
    for (const m of matches) {
      if (m[1]) referencedFolders.add(m[1]);
    }
  }

  const rootRef = ref(storage, "submissions");
  const rootListing = await listAll(rootRef);
  const orphaned: OrphanedStorageFolder[] = [];

  await Promise.all(
    rootListing.prefixes.map(async (folderRef) => {
      const folderName = folderRef.name;
      // A submission is kept until every photo has been removed. Therefore a
      // partially failed intentional deletion stays linked here and can never
      // appear as a recoverable orphan. On success, the folder is empty/gone.
      if (knownIds.has(folderName) || referencedFolders.has(folderName)) {
        return;
      }

      const photoPaths: string[] = [];
      try {
        const level1 = await listAll(folderRef);
        level1.items.forEach((item) => photoPaths.push(item.fullPath));
        // Also check one nested level for `submissions/{submissionId}/{ownerUid}/{file}`
        await Promise.all(
          level1.prefixes.map(async (subPrefix) => {
            try {
              const level2 = await listAll(subPrefix);
              level2.items.forEach((item) => photoPaths.push(item.fullPath));
            } catch {
              // ignore subfolder listing error
            }
          })
        );
      } catch {
        // ignore folder listing error
      }

      // Extract estimated timestamp from folder name (e.g. sub_010_1794830537946 or draft_179...)
      let estimatedDate: string | undefined;
      const tsMatch = folderName.match(/(\d{13})/);
      if (tsMatch) {
        const ms = Number(tsMatch[1]);
        if (!Number.isNaN(ms) && ms > 1_600_000_000_000) {
          estimatedDate = new Date(ms).toISOString();
        }
      }

      orphaned.push({
        folderName,
        fullPath: folderRef.fullPath,
        photoPaths,
        estimatedDate,
      });
    })
  );

  return orphaned.sort((a, b) =>
    (b.estimatedDate || b.folderName).localeCompare(a.estimatedDate || a.folderName)
  );
}

/**
 * Admin: One-time recovery action that creates a visible Firestore submission record
 * from an orphaned Firebase Storage folder so the studio can inspect and download its photos.
 */
export async function recoverOrphanedStorageFolder(
  folder: OrphanedStorageFolder,
  partner1 = "Recovered Couple",
  partner2 = "(Photos Only)"
): Promise<SubmissionRecord> {
  const now = new Date().toISOString();
  const submissionId = folder.folderName;
  const answers: QuestionnaireAnswers = {
    partner1: partner1.trim() || "Recovered Couple",
    partner2: partner2.trim() || "(Photos Only)",
    weddingDate: "",
    phone: "",
    email: "",
    q1_calls: { aCallsB: "", bCallsA: "" },
    q2_workPassion: { partnerA: "", partnerB: "" },
    q3_firstMeet: "",
    q4_firstImpression: { partnerA: "", partnerB: "" },
    q5_threeWords: ["", "", ""],
    q6_activities: { selected: [], other: "" },
    q7_loveMost: { partnerA: "", partnerB: "" },
    q8_funnyStory: "",
    q9_proposal: { choice: "", story: "" },
    q10_people: {
      familyMembers: [],
      treeNotes: "",
      brideSide: { photos: [], notes: "" },
      groomSide: { photos: [], notes: "" },
    },
    q11_filmFeel: { selected: [], other: "" },
    q12_references: { links: [], images: [], notes: "" },
    wardrobe: {
      bride: { notes: "", links: [], photos: [] },
      groom: { notes: "", links: [], photos: [] },
    },
    weddingOutfits: { links: [], images: [], notes: "" },
    decorMoodBoard: { links: [], images: [], notes: "" },
    q13_tone: { selected: [], other: "" },
    q14_moments: { selected: [], other: "" },
    q15_captureAvoid: { definitelyCapture: "", pleaseAvoid: "" },
    q16_nonNegotiables: "",
    q17_emotional: "",
    q18_cameraVersatility: "",
    choosingOaks: "",
    q19_whatMattersMost: { selected: [], other: "" },
    q20_guidanceComfort: "",
    q21_comfortTips: { selected: [], notes: "" },
    q22_futureFeeling: "",
    q23_oneLastThing: {
      notes: `Recovered ${folder.photoPaths.length} photo(s) from orphaned Storage folder "${folder.folderName}".`,
      images: folder.photoPaths,
    },
  };

  const photoStatuses: Record<string, PhotoStatusEntry> = {};
  folder.photoPaths.forEach((p, idx) => {
    photoStatuses[`recovered_${idx + 1}`] = {
      id: `recovered_${idx + 1}`,
      category: "recovered",
      status: "uploaded",
      storagePath: p,
      updatedAt: now,
    };
  });

  const record: SubmissionRecord = stripUndefinedDeep({
    id: submissionId,
    submittedAt: folder.estimatedDate || now,
    updatedAt: now,
    status: "new",
    submissionState: "needs_attention",
    recoveredFromStorage: true,
    finalized: true,
    partner1: answers.partner1,
    partner2: answers.partner2,
    weddingDate: "",
    phone: "",
    email: "",
    answers,
    photoStatuses,
    pendingPhotoCount: 0,
    privateNotes: `Recovered from orphaned Firebase Storage folder: ${folder.folderName}`,
  });

  await setDoc(doc(db, "submissions", submissionId), {
    ...record,
    createdAt: serverTimestamp(),
  });

  if (memorySubmissionsCache) {
    memorySubmissionsCache = sortSubmissionsNewestFirst([record, ...memorySubmissionsCache]);
    saveToSessionCache(memorySubmissionsCache);
  }
  return record;
}

/**
 * Admin: resend selected email notification(s) for a submission.
 */
export async function resendSubmissionEmails(
  submissionId: string,
  resendType: "studio" | "couple" | "both"
): Promise<{
  notified: boolean;
  coupleReceiptSent: boolean;
  success?: boolean;
  results?: Array<{
    kind: "studio" | "couple";
    recipient: string;
    status: "sent" | "delivered" | "bounced" | "failed" | "skipped";
    attemptedAt: string;
    attempts: number;
    httpStatus?: number;
    messageId?: string;
    error?: string;
    runId: string;
  }>;
  errors?: string[];
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error("A signed-in studio admin session is required to resend emails.");
  }
  const res = await fetch(`${import.meta.env.BASE_URL}api/notify`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      submissionId,
      resendType,
      notificationRunId: `resend-${resendType}-${submissionId}-${Date.now()}`,
    }),
  });
  return parseNotifyApiResponse(res);
}

/**
 * Admin: atomically converts ANY unfinished online draft into a numbered
 * SubmissionRecord through the trusted numbering service, without requiring
 * completeness and without auto-emailing the couple.
 */
export async function recoverDraftAsSubmission(
  draft: DraftRecord
): Promise<{
  submission: SubmissionRecord;
  changes: SubmissionNumberChange[];
  studioEmailWarning?: string;
}> {
  const now = new Date().toISOString();
  const initialSubmissionId =
    (typeof draft.submissionId === "string" && draft.submissionId.trim()) ||
    `rec_${Date.now()}_${draft.id.slice(0, 8)}`;

  let record: SubmissionRecord;
  let numbering: Awaited<ReturnType<typeof recoverDraftWithNumbering>>;

  try {
    const rawAnswers = (draft.answers && typeof draft.answers === "object"
      ? draft.answers
      : {}) as QuestionnaireAnswers;
    const sanitized = sanitizeAnswersForFirestore(rawAnswers);
    assertNoBase64Images(sanitized.answers);

    const meta = prepareRecoveredDraftMetadata(draft, sanitized.answers);
    const editorialBrief = synthesizeEditorialBrief(sanitized.answers);
    const interviewQuestions = synthesizeInterviewQuestions(sanitized.answers);
    const cheatSheet = synthesizeCheatSheet(sanitized.answers);
    const coupleLetter = synthesizeCoupleLetter(sanitized.answers);
    const photoStatuses = draft.photoStatuses || sanitized.photoStatuses;
    const photoReport = buildNormalizedPhotoReport(sanitized.answers, photoStatuses);
    const hasPhotoProblems = photoReport.failedCount > 0 || photoReport.lostCount > 0;

    record = stripUndefinedDeep({
      id: initialSubmissionId,
      ...(draft.ownerUid ? { ownerUid: draft.ownerUid } : {}),
      ...(meta.participantUids ? { participantUids: meta.participantUids } : {}),
      resumeToken: draft.id,
      submittedAt: now,
      ...(typeof draft.updatedAt === "string" && draft.updatedAt
        ? { draftUpdatedAt: draft.updatedAt }
        : {}),
      updatedAt: now,
      status: "new",
      submissionState: hasPhotoProblems ? "needs_attention" : "submitted",
      recoveredFromDraft: true,
      recoveredAt: now,
      ...(meta.recoveryCompletenessNote
        ? { recoveryCompletenessNote: meta.recoveryCompletenessNote }
        : {}),
      ...(meta.fillMode ? { fillMode: meta.fillMode } : {}),
      ...(meta.partnerProgress ? { partnerProgress: meta.partnerProgress } : {}),
      ...(meta.submittedIncompletePartner
        ? { submittedIncompletePartner: meta.submittedIncompletePartner }
        : {}),
      ...(meta.missingSummary ? { missingSummary: meta.missingSummary } : {}),
      finalized: true,
      partner1: meta.partner1,
      partner2: meta.partner2,
      weddingDate: meta.weddingDate,
      phone: meta.phone,
      email: meta.email,
      answers: sanitized.answers,
      photoStatuses,
      pendingPhotoCount: 0,
      coupleLetter,
      editorialBrief,
      interviewQuestions,
      cheatSheet,
      privateNotes: "Recovered from unfinished online draft by studio admin.",
    });

    numbering = await recoverDraftWithNumbering(
      initialSubmissionId,
      draft.id,
      typeof draft.updatedAt === "string" ? draft.updatedAt : undefined,
      record as unknown as Record<string, unknown>
    );
  } catch (error) {
    const diagnostic =
      error && typeof error === "object" && "diagnostic" in error
        ? String((error as { diagnostic?: unknown }).diagnostic || "")
        : "";
    await logSubmissionError({
      step: "draft_recovery_numbering",
      error,
      submissionId: initialSubmissionId,
      extraMessage: [
        error instanceof Error
          ? error.message
          : "The trusted numbering service rejected draft recovery.",
        diagnostic,
      ]
        .filter(Boolean)
        .join(" — "),
    });
    throw error;
  }

  const finalSubmissionId = numbering.submissionId || initialSubmissionId;
  const finalSubmittedAt = numbering.submittedAt || now;
  const numberedSubmission: SubmissionRecord = {
    ...record,
    id: finalSubmissionId,
    submittedAt: finalSubmittedAt,
    sequenceNumber: numbering.number.sequenceNumber,
    displayId: numbering.number.displayId,
  };

  // Send ONLY the studio alert marked "Recovered from draft" — never email the couple automatically.
  let studioEmailWarning: string | undefined;
  try {
    await resendSubmissionEmails(finalSubmissionId, "studio");
    numberedSubmission.emailNotificationStatus = "sent";
  } catch (emailErr) {
    studioEmailWarning =
      emailErr instanceof Error ? emailErr.message : "Studio alert email could not be sent.";
    numberedSubmission.emailNotificationStatus = "failed";
    await logSubmissionError({
      step: "post_save_notify_email",
      error: emailErr,
      submissionId: finalSubmissionId,
      extraMessage: `Recovered draft studio alert failed: ${studioEmailWarning}`,
    });
  }

  const cached = memorySubmissionsCache ?? getCachedSubmissions() ?? [];
  memorySubmissionsCache = sortSubmissionsNewestFirst([
    numberedSubmission,
    ...cached.filter((existing) => existing.id !== finalSubmissionId),
  ]);
  cacheSubmissionNumberChanges(numbering.changes);
  saveToSessionCache(memorySubmissionsCache);

  return {
    submission: numberedSubmission,
    changes: numbering.changes,
    ...(studioEmailWarning ? { studioEmailWarning } : {}),
  };
}

/**
 * Admin: restores the linked draft through the trusted service after verifying
 * the answers and Storage photos; numbering changes commit atomically.
 */
export async function returnRecoveredSubmissionToDraft(
  submission: SubmissionRecord
): Promise<{
  deletedDisplayId: string | null;
  deletedSequenceNumber: number | null;
  submissionCount: number;
  changes: SubmissionNumberChange[];
}> {
  if (!submission.resumeToken) {
    throw new Error("The original draft link is missing, so this submission cannot be restored.");
  }
  try {
    const result = await restoreRecoveredSubmissionWithNumbering(
      submission.id,
      submission.resumeToken
    );
    removeFromLocalCache(submission.id);
    cacheSubmissionNumberChanges(result.changes);
    return result;
  } catch (error) {
    const diagnostic =
      error && typeof error === "object" && "diagnostic" in error
        ? String((error as { diagnostic?: unknown }).diagnostic || "")
        : "";
    await logSubmissionError({
      step: "recovered_draft_restore",
      error,
      submissionId: submission.id,
      extraMessage: [
        error instanceof Error
          ? error.message
          : "The recovered draft could not be restored safely.",
        diagnostic,
      ]
        .filter(Boolean)
        .join(" — "),
    });
    throw error;
  }
}

/**
 * Fast single-couple loader: returns cached or Firestore record immediately WITHOUT
 * blocking on Firebase Storage getDownloadURL requests.
 */
export async function getSubmissionRecordFast(id: string): Promise<SubmissionRecord | null> {
  const cached = getCachedSubmissionById(id);
  if (cached) return cached;

  const submissionRef = doc(db, "submissions", id);
  const snapshot = await getDoc(submissionRef);
  if (!snapshot.exists()) return null;

  const rawRecord = { ...(snapshot.data() as SubmissionRecord), id: snapshot.id };
  const adminMeta = await loadAdminMetaForSubmission(id);
  const record = mergeAdminMetaIntoSubmission(rawRecord, adminMeta);

  if (memorySubmissionsCache) {
    const idx = memorySubmissionsCache.findIndex((r) => r.id === id);
    if (idx >= 0) memorySubmissionsCache[idx] = record;
    else memorySubmissionsCache.push(record);
    saveToSessionCache(memorySubmissionsCache);
  }
  return record;
}

/**
 * Admin: Fetch a single couple submission by ID with parallel media resolution.
 */
export async function getSubmissionById(id: string): Promise<SubmissionRecord | null> {
  const raw = await getSubmissionRecordFast(id);
  if (!raw) return null;
  const resolved = await resolveSubmissionMedia(raw);
  updateLocalCacheRecord(id, () => resolved);
  return resolved;
}

/**
 * Admin: Update submission review status ('new' | 'reviewed' | 'shared').
 * Stored in admin-only subcollection `submissions/{id}/adminMeta/main` so link holders
 * can never read or modify internal status.
 */
export async function updateSubmissionStatus(
  id: string,
  status: SubmissionStatus
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, status }));
  await saveAdminMetaStatus(id, status);
}

/**
 * Admin: Update private team notes for a couple.
 * Stored exclusively in admin-only subcollection `submissions/{id}/adminMeta/main` so
 * couples and resume-link holders can NEVER read private team notes.
 */
export async function updateSubmissionNotes(
  id: string,
  privateNotes: string
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, privateNotes }));
  await saveAdminMetaNotes(id, privateNotes);
}

/**
 * Admin: Update or save newly generated editorial brief for a couple.
 */
export async function updateSubmissionEditorialBrief(
  id: string,
  editorialBrief: string
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, editorialBrief }));
  const submissionRef = doc(db, "submissions", id);
  await updateDoc(submissionRef, { editorialBrief });
}

/**
 * Admin: Update or save newly generated interview questions for a couple.
 */
export async function updateSubmissionInterviewQuestions(
  id: string,
  interviewQuestions: string
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, interviewQuestions }));
  const submissionRef = doc(db, "submissions", id);
  await updateDoc(submissionRef, { interviewQuestions });
}

/**
 * Admin: Update or save newly generated couple letter for a couple.
 */
export async function updateSubmissionCoupleLetter(
  id: string,
  coupleLetter: string
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, coupleLetter }));
  const submissionRef = doc(db, "submissions", id);
  await updateDoc(submissionRef, { coupleLetter });
}

/**
 * Admin: Update or save newly generated shoot day cheat sheet for a couple.
 */
export async function updateSubmissionCheatSheet(
  id: string,
  cheatSheet: string
): Promise<void> {
  updateLocalCacheRecord(id, (rec) => ({ ...rec, cheatSheet }));
  const submissionRef = doc(db, "submissions", id);
  await updateDoc(submissionRef, { cheatSheet });
}

async function listStorageFilesRecursive(
  folderRef: StorageReference
): Promise<StorageReference[]> {
  const listing = await listAll(folderRef);
  const nestedFiles = await Promise.all(
    listing.prefixes.map((prefix) => listStorageFilesRecursive(prefix))
  );
  return [...listing.items, ...nestedFiles.flat()];
}

export interface PhotoStorageRecheckResult {
  repairedCount: number;
  clearedStaleCount: number;
  remainingIssueCount: number;
}

/**
 * Pure repair step shared by the admin Storage re-check and its tests.
 * It only links an object when its filename exactly matches the original upload token.
 */
export function reconcilePhotoStatusesFromStorage(
  answers: QuestionnaireAnswers,
  rawStatuses: Record<string, PhotoStatusEntry> | null | undefined,
  availableStoragePaths: string[]
): {
  answers: QuestionnaireAnswers;
  photoStatuses: Record<string, PhotoStatusEntry>;
  repairedCount: number;
  clearedStaleCount: number;
  remainingIssueCount: number;
} {
  const statuses = enrichLegacyPhotoStatusTargets(answers, rawStatuses) || {};
  let nextAnswers = answers;
  const resolvedKeys = new Set<string>();
  const matchedPaths = new Set<string>();
  let repairedCount = 0;

  for (const [key, status] of Object.entries(statuses)) {
    if (!status || status.status === "uploaded") continue;

    const statusIssue = getPhotoIssues(
      nextAnswers,
      "together",
      "partnerA",
      { savedPhotoStatuses: { [key]: status }, entryLookup: () => undefined }
    ).find((issue) => issue.target.savedStatusKey === key);
    if (!statusIssue) {
      resolvedKeys.add(key);
      continue;
    }

    const token = status.id || key;
    const tokenSuffix = token.startsWith(PENDING_PHOTO_PREFIX)
      ? token.slice(PENDING_PHOTO_PREFIX.length)
      : "";
    if (!tokenSuffix) continue;
    const matchedPath = availableStoragePaths.find((path) => {
      if (matchedPaths.has(path)) return false;
      const filename = path.split("/").pop() || "";
      const extensionAt = filename.lastIndexOf(".");
      return extensionAt > 0 && filename.slice(0, extensionAt) === tokenSuffix;
    });
    if (!matchedPath) continue;

    const repairedIssue: PhotoIssue = {
      ...statusIssue,
      target: {
        ...statusIssue.target,
        photoValue: token,
        savedStatusKey: key,
      },
      photoValue: token,
    };
    const repairedAnswers = replacePhotoForIssue(
      nextAnswers,
      repairedIssue,
      matchedPath
    );
    if (getPhotoValueAtTarget(repairedAnswers, repairedIssue.target) !== matchedPath) {
      continue;
    }

    nextAnswers = repairedAnswers;
    matchedPaths.add(matchedPath);
    resolvedKeys.add(key);
    repairedCount += 1;
  }

  const candidateStatuses = Object.fromEntries(
    Object.entries(statuses).filter(
      ([key, status]) => status?.status !== "uploaded" && !resolvedKeys.has(key)
    )
  );
  const remainingIssues = getPhotoIssues(
    nextAnswers,
    "together",
    "partnerA",
    { savedPhotoStatuses: candidateStatuses, entryLookup: () => undefined }
  );
  const remainingKeys = new Set(
    remainingIssues
      .map((issue) => issue.target.savedStatusKey)
      .filter((key): key is string => Boolean(key))
  );
  const photoStatuses = Object.fromEntries(
    Object.entries(candidateStatuses).filter(([key]) => remainingKeys.has(key))
  );
  const sanitized = sanitizeAnswersForFirestore(nextAnswers);
  const nextPhotoStatuses = {
    ...sanitized.photoStatuses,
    ...photoStatuses,
  };
  const report = buildNormalizedPhotoReport(
    sanitized.answers,
    nextPhotoStatuses
  );
  const previousUnresolvedCount = Object.values(statuses).filter(
    (status) => status && status.status !== "uploaded"
  ).length;

  return {
    answers: sanitized.answers,
    photoStatuses: nextPhotoStatuses,
    repairedCount,
    clearedStaleCount: Math.max(
      0,
      previousUnresolvedCount - Object.keys(photoStatuses).length - repairedCount
    ),
    remainingIssueCount:
      report.failedCount + report.lostCount + report.uploadingCount,
  };
}

function comparableUpdatedAt(value: unknown): string {
  if (
    value &&
    typeof value === "object" &&
    "toMillis" in value &&
    typeof (value as { toMillis?: unknown }).toMillis === "function"
  ) {
    return `timestamp:${(value as { toMillis: () => number }).toMillis()}`;
  }
  return String(value ?? "");
}

/**
 * Admin-only Storage re-check. It only repairs files whose stored filename is
 * an exact match for the failed upload token and aborts if either document changed
 * while Storage was being checked. Text answers are never edited.
 */
export async function recheckSubmissionPhotos(
  submissionId: string
): Promise<PhotoStorageRecheckResult> {
  const submissionRef = doc(db, "submissions", submissionId);
  const submissionSnap = await getDoc(submissionRef);
  if (!submissionSnap.exists()) throw new Error("Submission not found.");

  const originalSubmission = submissionSnap.data() as SubmissionRecord;
  const originalAnswers = originalSubmission.answers;
  const originalPhotoStatuses = originalSubmission.photoStatuses || {};
  const submissionVersion = comparableUpdatedAt(originalSubmission.updatedAt);
  const token = originalSubmission.resumeToken;
  const draftRef = isValidResumeToken(token) ? doc(db, "drafts", token) : null;
  const draftSnap = draftRef ? await getDoc(draftRef) : null;
  const linkedDraft =
    draftSnap?.exists() && draftSnap.data().submissionId === submissionId;
  const originalDraft = linkedDraft ? (draftSnap!.data() as DraftRecord) : null;
  const draftVersion = comparableUpdatedAt(originalDraft?.updatedAt);

  const files = await listStorageFilesRecursive(
    ref(storage, `submissions/${submissionId}`)
  );
  const paths = files.map((file) => file.fullPath);
  const submissionResult = reconcilePhotoStatusesFromStorage(
    originalAnswers,
    originalPhotoStatuses,
    paths
  );
  const draftResult = originalDraft
    ? reconcilePhotoStatusesFromStorage(
        originalDraft.answers,
        originalDraft.photoStatuses,
        paths
      )
    : null;
  const changed =
    submissionResult.repairedCount > 0 ||
    submissionResult.clearedStaleCount > 0 ||
    Boolean(
      draftResult &&
        (draftResult.repairedCount > 0 || draftResult.clearedStaleCount > 0)
    );

  if (changed) {
    const now = new Date().toISOString();
    const report = buildNormalizedPhotoReport(
      submissionResult.answers,
      submissionResult.photoStatuses
    );
    const submissionState =
      report.failedCount > 0 || report.lostCount > 0
        ? "needs_attention"
        : report.uploadingCount > 0
        ? "photos_pending"
        : "submitted";

    await runTransaction(db, async (transaction) => {
      const currentSubmissionSnap = await transaction.get(submissionRef);
      if (!currentSubmissionSnap.exists()) {
        throw new Error("Submission was removed while Storage was checked.");
      }
      if (
        comparableUpdatedAt(currentSubmissionSnap.data().updatedAt) !==
        submissionVersion
      ) {
        throw new Error(
          "This submission changed during the Storage check. Refresh and try again."
        );
      }

      let currentDraftSnap = null;
      if (draftRef && originalDraft) {
        currentDraftSnap = await transaction.get(draftRef);
        if (
          !currentDraftSnap.exists() ||
          currentDraftSnap.data().submissionId !== submissionId ||
          comparableUpdatedAt(currentDraftSnap.data().updatedAt) !== draftVersion
        ) {
          throw new Error(
            "The resume draft changed during the Storage check. Refresh and try again."
          );
        }
      }

      transaction.update(submissionRef, {
        answers: submissionResult.answers,
        photoStatuses: submissionResult.photoStatuses,
        pendingPhotoCount: report.uploadingCount,
        submissionState,
        updatedAt: now,
      });

      if (draftRef && originalDraft && currentDraftSnap?.exists() && draftResult) {
        transaction.update(draftRef, {
          answers: draftResult.answers,
          photoStatuses: draftResult.photoStatuses,
          updatedAt: now,
        });
      }
    });

    updateLocalCacheRecord(submissionId, (record) => ({
      ...record,
      answers: submissionResult.answers,
      photoStatuses: submissionResult.photoStatuses,
      pendingPhotoCount: report.uploadingCount,
      submissionState,
      updatedAt: now,
    }));
  }

  return {
    repairedCount:
      submissionResult.repairedCount + (draftResult?.repairedCount || 0),
    clearedStaleCount:
      submissionResult.clearedStaleCount +
      (draftResult?.clearedStaleCount || 0),
    remainingIssueCount: submissionResult.remainingIssueCount,
  };
}

async function deleteStorageFilesForSubmission(
  submissionId: string
): Promise<number> {
  const files = await listStorageFilesRecursive(
    ref(storage, `submissions/${submissionId}`)
  );
  let deletedCount = 0;
  const failures: string[] = [];

  // Keep concurrent Storage mutations bounded for submissions with many photos.
  for (let start = 0; start < files.length; start += 20) {
    const batch = files.slice(start, start + 20);
    const results = await Promise.allSettled(
      batch.map((fileRef) => deleteObject(fileRef))
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        deletedCount += 1;
        return;
      }
      const error = result.reason as { code?: string; message?: string };
      // A retry or another admin may already have removed the object.
      if (error?.code === "storage/object-not-found") {
        deletedCount += 1;
        return;
      }
      failures.push(
        `${batch[index].fullPath}: ${error?.message || error?.code || "delete failed"}`
      );
    });
  }

  if (failures.length > 0) {
    throw new Error(
      `${deletedCount} of ${files.length} files removed; ${failures.length} still failed. ${failures
        .slice(0, 3)
        .join("; ")}`
    );
  }
  return deletedCount;
}

async function deleteDocumentReferences(
  documentRefs: Array<{ id: string; ref: ReturnType<typeof doc> }>,
  label: string
): Promise<number> {
  let deletedCount = 0;
  const failures: string[] = [];
  for (let start = 0; start < documentRefs.length; start += 100) {
    const batch = documentRefs.slice(start, start + 100);
    const results = await Promise.allSettled(
      batch.map((document) => deleteDoc(document.ref))
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        deletedCount += 1;
      } else {
        failures.push(
          `${label}/${batch[index].id}: ${
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason)
          }`
        );
      }
    });
  }
  if (failures.length > 0) {
    throw new Error(
      `${deletedCount} of ${documentRefs.length} ${label} documents removed; ${failures.length} failed. ${failures
        .slice(0, 3)
        .join("; ")}`
    );
  }
  return deletedCount;
}

/**
 * Admin: Permanently remove a couple's submission and all linked data.
 * Dependencies are cleaned first; the main record is always deleted last so
 * partial failures remain visible and can be retried from the dashboard.
 */
export async function deleteSubmission(
  id: string,
  knownRecord?: Partial<SubmissionRecord>
): Promise<SubmissionDeletionResult> {
  // Fail before removing any photos or linked records if the trusted numbering
  // service is unconfigured, unavailable, unauthorized, or over its atomic limit.
  await checkSubmissionDeletionReady(id);
  const submissionRef = doc(db, "submissions", id);
  let submissionData: Partial<SubmissionRecord> = knownRecord || {};
  try {
    const snapshot = await getDoc(submissionRef);
    if (snapshot.exists()) {
      submissionData = {
        ...knownRecord,
        ...(snapshot.data() as Partial<SubmissionRecord>),
        id,
      };
    } else if (!knownRecord) {
      throw new Error("Submission record no longer exists.");
    }
  } catch (error) {
    if (!knownRecord) {
      throw new Error(
        `Could not verify the submission before cleanup: ${
          error instanceof Error ? error.message : String(error)
        }. No data was deleted.`
      );
    }
  }

  const result = await runSubmissionDeletionPlan({
    deleteStorageFiles: () => deleteStorageFilesForSubmission(id),
    deleteDrafts: async () => {
      const matchingDrafts = await getDocs(
        query(collection(db, "drafts"), where("submissionId", "==", id))
      );
      const draftRefs = new Map(
        matchingDrafts.docs.map((draft) => [draft.id, { id: draft.id, ref: draft.ref }])
      );

      const resumeToken = submissionData.resumeToken;
      if (resumeToken && !draftRefs.has(resumeToken)) {
        const tokenRef = doc(db, "drafts", resumeToken);
        const tokenSnapshot = await getDoc(tokenRef);
        if (tokenSnapshot.exists()) {
          draftRefs.set(resumeToken, { id: resumeToken, ref: tokenRef });
        }
      }
      return deleteDocumentReferences([...draftRefs.values()], "drafts");
    },
    deleteSubmissionErrors: async () => {
      const matchingErrors = await getDocs(
        query(collection(db, "submissionErrors"), where("submissionId", "==", id))
      );
      return deleteDocumentReferences(
        matchingErrors.docs.map((error) => ({ id: error.id, ref: error.ref })),
        "submissionErrors"
      );
    },
    deleteRelatedDocuments: async () => {
      let deletedCount = 0;
      for (const collectionName of [
        "adminMeta",
        "productionEvents",
        "eventSubmissions",
      ]) {
        const related = await getDocs(
          collection(db, "submissions", id, collectionName)
        );
        deletedCount += await deleteDocumentReferences(
          related.docs.map((relatedDoc) => ({
            id: relatedDoc.id,
            ref: relatedDoc.ref,
          })),
          `submissions/${id}/${collectionName}`
        );
      }
      return deletedCount;
    },
    deleteSubmissionRecord: () => deleteSubmissionAndRenumber(id),
  });

  cacheSubmissionNumberChanges(result.renumberedSubmissions);
  removeFromLocalCache(id);
  return result;
}

function stripUndefinedDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function logAndThrowFirestoreError(
  error: unknown,
  operationType: "create" | "update" | "delete" | "get" | "write",
  path: string,
  fallbackMessage: string
): never {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
    },
  };
  console.error("Firestore Error:", JSON.stringify(errInfo));
  throw new Error(error instanceof Error ? error.message : fallbackMessage);
}

function isPermissionDeniedError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "permission-denied") return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("missing or insufficient permissions");
}

async function canFallbackToMainChecklistCustomEvents(
  submissionId: string,
  eventId: string
): Promise<boolean> {
  try {
    const snap = await getDoc(
      doc(db, "submissions", submissionId, "productionEvents", eventId)
    );
    // If subcollection read succeeds and doc exists, subcollection rules ARE deployed.
    // Never fall back if the subcollection doc is already locked.
    if (snap.exists()) {
      const data = snap.data() as Partial<CustomProductionEvent> | undefined;
      if (data?.submitted || data?.submission) {
        return false;
      }
    }
    return !snap.exists();
  } catch (readErr) {
    // Subcollection read itself denied -> subcollection rules are not yet published
    return isPermissionDeniedError(readErr);
  }
}

/**
 * Admin: Save updated Wedding Production Checklist status map for a couple.
 */
export async function updateSubmissionChecklist(
  id: string,
  productionChecklist: ProductionChecklistData
): Promise<void> {
  const cleanChecklist = stripUndefinedDeep(productionChecklist);
  updateLocalCacheRecord(id, (rec) => ({ ...rec, productionChecklist: cleanChecklist }));
  const path = `submissions/${id}`;
  try {
    const submissionRef = doc(db, "submissions", id);
    await updateDoc(submissionRef, { productionChecklist: cleanChecklist });
  } catch (error) {
    logAndThrowFirestoreError(
      error,
      "update",
      path,
      "Failed to save checklist changes to Firestore."
    );
  }
}

/**
 * Admin: Submit and permanently lock a standard production event
 * ('sangeet' | 'wedding' | 'reception').
 * Writes the lock & complete submission metadata onto the primary couple submission
 * document first so submission succeeds immediately under live admin rules, then
 * mirrors a write-once archival copy to eventSubmissions when subcollection rules allow.
 */
export async function submitStandardChecklistEvent(
  id: string,
  nextChecklist: ProductionChecklistData,
  submissionRecord: EventSubmissionRecord
): Promise<void> {
  const cleanChecklist = stripUndefinedDeep(nextChecklist);
  const cleanRecord = stripUndefinedDeep(submissionRecord);
  const path = `submissions/${id}`;

  try {
    await updateDoc(doc(db, "submissions", id), {
      productionChecklist: cleanChecklist,
    });
    updateLocalCacheRecord(id, (rec) => ({
      ...rec,
      productionChecklist: cleanChecklist,
    }));
  } catch (error) {
    logAndThrowFirestoreError(
      error,
      "update",
      path,
      "Failed to submit and lock event in Firestore."
    );
  }

  // Secondary write-once archive mirror (non-blocking if subcollection rules are pending deployment)
  try {
    await setDoc(
      doc(db, "submissions", id, "eventSubmissions", submissionRecord.eventId),
      cleanRecord
    );
  } catch (archiveErr) {
    if (!isPermissionDeniedError(archiveErr)) {
      console.warn("Non-blocking eventSubmissions archive write failed:", archiveErr);
    }
  }
}

/**
 * Admin: Subscribe to real-time updates for a couple's production checklist.
 */
export function subscribeSubmissionChecklist(
  id: string,
  onUpdate: (checklist: ProductionChecklistData | undefined) => void,
  onError: (err: Error) => void
): () => void {
  const path = `submissions/${id}`;
  const submissionRef = doc(db, "submissions", id);
  return onSnapshot(
    submissionRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const data = snapshot.data() as SubmissionRecord;
      updateLocalCacheRecord(id, (rec) => ({
        ...rec,
        productionChecklist: data.productionChecklist,
      }));
      onUpdate(data.productionChecklist);
    },
    (error) => {
      const errInfo = {
        error: error instanceof Error ? error.message : String(error),
        operationType: "get",
        path,
        authInfo: {
          userId: auth.currentUser?.uid ?? null,
          email: auth.currentUser?.email ?? null,
          emailVerified: auth.currentUser?.emailVerified ?? null,
        },
      };
      console.error("Firestore Listener Error:", JSON.stringify(errInfo));
      onError(
        error instanceof Error
          ? error
          : new Error("Failed to sync checklist updates.")
      );
    }
  );
}

/**
 * Admin: Subscribe to custom production events created for a couple.
 * Gracefully degrades to empty list if subcollection rules are not yet deployed.
 */
export function subscribeCustomProductionEvents(
  submissionId: string,
  onUpdate: (events: CustomProductionEvent[]) => void,
  onError: (err: Error) => void
): () => void {
  const path = `submissions/${submissionId}/productionEvents`;
  const q = query(
    collection(db, "submissions", submissionId, "productionEvents"),
    orderBy("createdAt", "asc")
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: CustomProductionEvent[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ ...(docSnap.data() as CustomProductionEvent), id: docSnap.id });
      });
      onUpdate(list);
    },
    (error) => {
      if (isPermissionDeniedError(error)) {
        onUpdate([]);
        return;
      }
      console.error("Firestore Custom Events Listener Error:", path, error);
      onError(
        error instanceof Error
          ? error
          : new Error("Failed to sync custom wedding events.")
      );
    }
  );
}

/**
 * Admin: Subscribe to immutable archived event submission receipts.
 * Gracefully degrades to empty map if subcollection rules are not yet deployed.
 */
export function subscribeEventSubmissions(
  submissionId: string,
  onUpdate: (archivedByEventId: Record<string, EventSubmissionRecord>) => void,
  onError: (err: Error) => void
): () => void {
  const path = `submissions/${submissionId}/eventSubmissions`;
  return onSnapshot(
    collection(db, "submissions", submissionId, "eventSubmissions"),
    (snapshot) => {
      const map: Record<string, EventSubmissionRecord> = {};
      snapshot.forEach((docSnap) => {
        map[docSnap.id] = docSnap.data() as EventSubmissionRecord;
      });
      onUpdate(map);
    },
    (error) => {
      if (isPermissionDeniedError(error)) {
        onUpdate({});
        return;
      }
      console.error("Firestore Event Submissions Listener Error:", path, error);
      onError(
        error instanceof Error
          ? error
          : new Error("Failed to sync submitted event records.")
      );
    }
  );
}

/**
 * Admin: Create a new unsubmitted custom production event for a couple.
 */
export async function createCustomProductionEvent(
  submissionId: string,
  eventId: string,
  name: string,
  createdBy: string,
  previousChecklist?: ProductionChecklistData
): Promise<{ event: CustomProductionEvent; fallbackChecklist?: ProductionChecklistData }> {
  const now = new Date().toISOString();
  const payload: CustomProductionEvent = stripUndefinedDeep({
    id: eventId,
    name: name.trim(),
    isCustom: true,
    items: {},
    fileDetails: [],
    submitted: false,
    createdAt: now,
    createdBy,
    updatedAt: now,
    updatedBy: createdBy,
  });
  const path = `submissions/${submissionId}/productionEvents/${eventId}`;
  try {
    await setDoc(doc(db, "submissions", submissionId, "productionEvents", eventId), payload);
    return { event: payload };
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      const fallbackChecklist = stripUndefinedDeep(
        buildCustomEventUpsertChecklistData(previousChecklist, payload, createdBy)
      );
      await updateSubmissionChecklist(submissionId, fallbackChecklist);
      return { event: payload, fallbackChecklist };
    }
    logAndThrowFirestoreError(error, "create", path, "Failed to create custom event.");
  }
}

/**
 * Admin: Update an unsubmitted custom event's checklist items and/or file details.
 * Firestore security rules reject this automatically once submitted == true.
 */
export async function updateCustomProductionEvent(
  submissionId: string,
  event: CustomProductionEvent,
  updates: {
    items?: Record<string, ChecklistItemStatus>;
    fileDetails?: FileDetailEntry[];
    updatedBy?: string;
  },
  previousChecklist?: ProductionChecklistData
): Promise<{ fallbackChecklist?: ProductionChecklistData }> {
  const now = new Date().toISOString();
  const cleanUpdates = stripUndefinedDeep({
    ...updates,
    updatedAt: now,
  });
  const path = `submissions/${submissionId}/productionEvents/${event.id}`;

  if (previousChecklist?.customEvents?.[event.id]) {
    const updatedEvent: CustomProductionEvent = stripUndefinedDeep({
      ...event,
      ...cleanUpdates,
    });
    const fallbackChecklist = stripUndefinedDeep(
      buildCustomEventUpsertChecklistData(
        previousChecklist,
        updatedEvent,
        updates.updatedBy || "Admin"
      )
    );
    await updateSubmissionChecklist(submissionId, fallbackChecklist);
    return { fallbackChecklist };
  }

  try {
    await updateDoc(
      doc(db, "submissions", submissionId, "productionEvents", event.id),
      cleanUpdates
    );
    return {};
  } catch (error) {
    if (
      isPermissionDeniedError(error) &&
      (await canFallbackToMainChecklistCustomEvents(submissionId, event.id))
    ) {
      const updatedEvent: CustomProductionEvent = stripUndefinedDeep({
        ...event,
        ...cleanUpdates,
      });
      const fallbackChecklist = stripUndefinedDeep(
        buildCustomEventUpsertChecklistData(
          previousChecklist,
          updatedEvent,
          updates.updatedBy || "Admin"
        )
      );
      await updateSubmissionChecklist(submissionId, fallbackChecklist);
      return { fallbackChecklist };
    }
    logAndThrowFirestoreError(
      error,
      "update",
      path,
      "Failed to update custom event. Submitted events cannot be modified."
    );
  }
}

/**
 * Admin: Submit and permanently lock a custom event and mirror its immutable archive doc.
 */
export async function submitCustomProductionEvent(
  submissionId: string,
  nextCustomEvent: CustomProductionEvent,
  submissionRecord: EventSubmissionRecord,
  previousChecklist?: ProductionChecklistData
): Promise<{ fallbackChecklist?: ProductionChecklistData }> {
  const cleanEvent = stripUndefinedDeep(nextCustomEvent);
  const cleanRecord = stripUndefinedDeep(submissionRecord);
  const path = `submissions/${submissionId}/productionEvents/${nextCustomEvent.id}`;
  let fallbackChecklistResult: ProductionChecklistData | undefined;

  if (previousChecklist?.customEvents?.[nextCustomEvent.id]) {
    const fallbackChecklist = stripUndefinedDeep(
      buildCustomEventUpsertChecklistData(
        previousChecklist,
        cleanEvent,
        cleanEvent.updatedBy || cleanRecord.submittedBy
      )
    );
    await updateSubmissionChecklist(submissionId, fallbackChecklist);
    fallbackChecklistResult = fallbackChecklist;
  } else {
    try {
      await updateDoc(
        doc(db, "submissions", submissionId, "productionEvents", nextCustomEvent.id),
        {
          items: cleanEvent.items,
          fileDetails: cleanEvent.fileDetails,
          submitted: true,
          submission: cleanRecord,
          updatedAt: cleanRecord.submittedAt,
          updatedBy: cleanEvent.updatedBy || cleanRecord.submittedBy,
        }
      );
    } catch (error) {
      if (
        isPermissionDeniedError(error) &&
        (await canFallbackToMainChecklistCustomEvents(submissionId, nextCustomEvent.id))
      ) {
        const fallbackChecklist = stripUndefinedDeep(
          buildCustomEventUpsertChecklistData(
            previousChecklist,
            cleanEvent,
            cleanEvent.updatedBy || cleanRecord.submittedBy
          )
        );
        await updateSubmissionChecklist(submissionId, fallbackChecklist);
        fallbackChecklistResult = fallbackChecklist;
      } else {
        logAndThrowFirestoreError(
          error,
          "write",
          path,
          "Failed to submit and permanently lock custom event."
        );
      }
    }
  }

  // Secondary write-once archive mirror (non-blocking if subcollection rules are pending)
  try {
    await setDoc(
      doc(db, "submissions", submissionId, "eventSubmissions", nextCustomEvent.id),
      cleanRecord
    );
  } catch (archiveErr) {
    if (!isPermissionDeniedError(archiveErr)) {
      console.warn("Non-blocking eventSubmissions archive write failed:", archiveErr);
    }
  }

  return { fallbackChecklist: fallbackChecklistResult };
}

/**
 * Admin: Delete an unsubmitted custom event. Submitted or standard events cannot be deleted.
 */
export async function deleteCustomProductionEvent(
  submissionId: string,
  eventId: string,
  updatedBy: string = "Admin",
  previousChecklist?: ProductionChecklistData
): Promise<{ fallbackChecklist?: ProductionChecklistData }> {
  const path = `submissions/${submissionId}/productionEvents/${eventId}`;

  if (previousChecklist?.customEvents?.[eventId]) {
    const fallbackChecklist = stripUndefinedDeep(
      buildCustomEventDeleteChecklistData(previousChecklist, eventId, updatedBy)
    );
    await updateSubmissionChecklist(submissionId, fallbackChecklist);
    return { fallbackChecklist };
  }

  try {
    await deleteDoc(doc(db, "submissions", submissionId, "productionEvents", eventId));
    return {};
  } catch (error) {
    if (
      isPermissionDeniedError(error) &&
      (await canFallbackToMainChecklistCustomEvents(submissionId, eventId))
    ) {
      const fallbackChecklist = stripUndefinedDeep(
        buildCustomEventDeleteChecklistData(previousChecklist, eventId, updatedBy)
      );
      await updateSubmissionChecklist(submissionId, fallbackChecklist);
      return { fallbackChecklist };
    }
    logAndThrowFirestoreError(
      error,
      "delete",
      path,
      "Failed to delete custom event. Submitted events cannot be deleted."
    );
  }
}





