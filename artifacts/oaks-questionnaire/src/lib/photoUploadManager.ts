/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from "react";
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import { auth, storage } from "./firebase.ts";
import { preparePhotoForUpload } from "../utils/imageCompressor.ts";
import {
  ensureCoupleAnonymousAuth,
  getActiveCoupleSession,
  getOrCreateCoupleSession,
} from "./coupleSession.ts";
import { extractShortErrorCode, logSubmissionError } from "./errorLogger.ts";
import { createBoundedWorkQueue } from "./boundedWorkQueue.ts";
import {
  clearPendingPhotosForSubmissionIdb,
  clearUploadedPhotoPreviewsForSubmissionIdb,
  deletePendingPhotoFromIdb,
  deleteUploadedPhotoPreviewFromIdb,
  getAllPendingPhotosFromIdb,
  getUploadedPhotoPreviewsFromIdb,
  isPhotoIndexedDbUnavailable,
  savePendingPhotoToIdb,
  saveUploadedPhotoPreviewToIdb,
  subscribePhotoIndexedDbStatus,
} from "./photoIndexedDb.ts";
import type { PersistedPendingPhoto } from "./photoIndexedDb.ts";
import type {
  PhotoStatusTarget,
  PhotoStatusEntry,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import {
  isLegacyNonFailurePhotoError,
  normalizeMediaPathKey,
} from "../utils/photoStatusSummary.ts";
import { getPartnerRoleLabel } from "../utils/partnerRoles.ts";

export const PENDING_PHOTO_PREFIX = "pending_photo:";
export const PHOTO_UPLOAD_TIMEOUT_MS = 60_000; // 60 seconds per attempt
export const PHOTO_UPLOAD_CONCURRENCY_LIMIT = 2;

export type PhotoUploadStatus = "uploading" | "uploaded" | "error";

export interface PhotoUploadEntry {
  localToken: string;
  submissionId?: string;
  targetStoragePath: string;
  uploadedStoragePath?: string; // Set ONLY after Firebase Storage upload succeeds
  category: string;
  fileName?: string;
  extension?: string;
  previewUrl: string;
  blob: Blob;
  contentType: string;
  preparedForUpload?: boolean;
  phase?: "preparing" | "queued" | "uploading";
  status: PhotoUploadStatus;
  waitingForAuth?: boolean;
  progress: number;
  attempts: number;
  error?: string;
  errorReason?: string;
  diagnosticMessage?: string;
  errorCode?: string;
  downloadUrl?: string;
  updatedAt: string;
}

export interface MissingPhotoSlot {
  id: string;
  category: string;
  label: string;
  stepNumber: number;
  status: "pending" | "lost" | "failed";
  errorCode?: string;
}

export interface PhotoUploadWaitState {
  total: number;
  uploaded: number;
  uploading: number;
  lost: number;
  failed: number;
  timedOut: boolean;
}

function collectPendingTokens(value: unknown, tokens = new Set<string>()): Set<string> {
  if (typeof value === "string" && isPendingPhotoToken(value)) {
    tokens.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectPendingTokens(item, tokens));
  } else if (value && typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach((item) =>
      collectPendingTokens(item, tokens)
    );
  }
  return tokens;
}

function safePhotoDiagnosticMessage(
  error: unknown,
  entry: PhotoUploadEntry
): string | undefined {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const safe = raw
    .replace(entry.fileName || "\u0000", "[filename]")
    .replace(entry.localToken, "[photo-token]")
    .replace(/pending_photo:[^\s,)]+/g, "[photo-token]")
    .replace(/submissions\/[^\s,)]+/g, "[storage-path]")
    .replace(/data:image\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=]+/g, "[image]")
    .trim()
    .slice(0, 240);
  return safe || undefined;
}

function safePhotoFailureReason(errorCode: string): string {
  if (errorCode === "storage/unauthorized" || errorCode === "firestore/permission-denied") {
    return "The upload was blocked by the current account permissions.";
  }
  if (errorCode === "storage/quota-exceeded") {
    return "Storage could not accept the photo. Try again later.";
  }
  if (errorCode === "storage/upload-timeout" || errorCode === "network/timeout") {
    return "The upload stopped making progress before it finished.";
  }
  if (errorCode === "storage/canceled") {
    return "The upload was canceled before it finished.";
  }
  if (errorCode.startsWith("photo/")) {
    return "The photo could not be prepared. Try selecting it again.";
  }
  return "The photo did not finish uploading. Check the connection and retry.";
}

function getConnectionType(): string | undefined {
  if (typeof navigator === "undefined") return undefined;
  const connection = (
    navigator as Navigator & {
      connection?: { effectiveType?: string };
    }
  ).connection;
  const value = connection?.effectiveType;
  return value && /^(slow-2g|2g|3g|4g)$/i.test(value) ? value : undefined;
}

export function createRestoredPhotoUploadEntry(
  item: PersistedPendingPhoto,
  previewUrl: string
): PhotoUploadEntry {
  const preparedForUpload = item.preparedForUpload !== false;
  return {
    localToken: item.localToken,
    submissionId: item.submissionId,
    targetStoragePath: "",
    uploadedStoragePath: undefined,
    category: item.category,
    fileName: item.fileName,
    extension: item.extension,
    previewUrl,
    blob: item.blob,
    contentType: item.contentType,
    preparedForUpload,
    phase: preparedForUpload ? "queued" : "preparing",
    status: "uploading",
    waitingForAuth: false,
    progress: 0,
    attempts: 0,
    updatedAt: item.createdAt,
  };
}

const entriesMap = new Map<string, PhotoUploadEntry>();
const activePromisesMap = new Map<string, Promise<string>>();
const initialPersistencePromisesMap = new Map<string, Promise<boolean>>();
const cachedPreviewUrlsMap = new Map<string, string>();
const inFlightPreviewFetches = new Set<string>();
const failedPreviewFetches = new Set<string>();
const photoWorkQueue = createBoundedWorkQueue(PHOTO_UPLOAD_CONCURRENCY_LIMIT);
const previewFetchQueue = createBoundedWorkQueue(4);
const listeners = new Set<() => void>();
const completionListeners = new Set<(entry: PhotoUploadEntry) => void>();

export function getPhotoCategoryLabel(
  category: string,
  answers?: Pick<QuestionnaireAnswers, "partnerRoles" | "partnerRoleLabels">
): string {
  const slug = (category || "").toLowerCase();
  const partnerARole = getPartnerRoleLabel(answers || {}, "partnerA");
  const partnerBRole = getPartnerRoleLabel(answers || {}, "partnerB");
  if (slug === "couple_photo") return "Couple Photo (Q1)";
  if (slug === "family_tree") return "Family Tree Photo (Q10)";
  if (slug.startsWith("bride_vip")) return `${partnerARole}'s Side VIP Photo (Q10)`;
  if (slug.startsWith("groom_vip")) return `${partnerBRole}'s Side VIP Photo (Q10)`;
  if (slug === "family_member") return "VIP Reference Photo (Q10)";
  if (slug.startsWith("bride_family")) return `${partnerARole}'s Side Family Photo (Q10)`;
  if (slug.startsWith("groom_family")) return `${partnerBRole}'s Side Family Photo (Q10)`;
  if (slug === "reference") return "Visual Reference (Q12)";
  if (slug === "bride_outfit") return `${partnerARole}'s Wardrobe Photo (Q13)`;
  if (slug === "groom_outfit") return `${partnerBRole}'s Wardrobe Photo (Q13)`;
  if (slug === "outfit" || slug === "wardrobe") return "Wardrobe Photo (Q13)";
  if (slug.startsWith("decor_")) {
    const rawEvent = slug.replace(/^decor_/, "").replace(/_/g, " ").trim();
    const prettyEvent = rawEvent
      ? rawEvent.replace(/\b\w/g, (c) => c.toUpperCase())
      : "Decor";
    return `${prettyEvent} Decor Photo (Q14)`;
  }
  if (slug === "decor") return "Decor Mood Board Photo (Q14)";
  if (slug === "last_thing") return "One Last Thing Photo (Q27)";
  return "Uploaded Photo";
}

export function getPhotoStepNumber(category: string): number {
  const slug = (category || "").toLowerCase();
  if (slug === "couple_photo") return 1;
  if (
    slug === "family_tree" ||
    slug === "family_member" ||
    slug.startsWith("bride_vip") ||
    slug.startsWith("groom_vip") ||
    slug.startsWith("bride_family") ||
    slug.startsWith("groom_family")
  ) {
    return 10;
  }
  if (slug === "reference") return 12;
  if (slug === "bride_outfit" || slug === "groom_outfit" || slug === "outfit" || slug === "wardrobe") {
    return 13;
  }
  if (slug === "decor" || slug.startsWith("decor_")) return 14;
  if (slug === "last_thing") return 27;
  return 1;
}

function notifyListeners() {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore
    }
  });
}

function notifyCompletion(entry: PhotoUploadEntry) {
  completionListeners.forEach((cb) => {
    try {
      cb(entry);
    } catch {
      // ignore
    }
  });
}

export function isPendingPhotoToken(value: string | undefined | null): boolean {
  return Boolean(value && value.startsWith(PENDING_PHOTO_PREFIX));
}

export function subscribePhotoUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribePhotoUploadComplete(
  listener: (entry: PhotoUploadEntry) => void
): () => void {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

export function getPhotoUploadEntry(
  tokenOrPath: string | undefined | null
): PhotoUploadEntry | undefined {
  if (!tokenOrPath) return undefined;
  const direct = entriesMap.get(tokenOrPath);
  if (direct) return direct;
  for (const entry of entriesMap.values()) {
    if (entry.uploadedStoragePath === tokenOrPath || entry.targetStoragePath === tokenOrPath) {
      return entry;
    }
  }
  return undefined;
}

export function getAllTrackedPhotoEntries(): PhotoUploadEntry[] {
  return Array.from(entriesMap.values());
}

function isStorageSubmissionPath(value: string): boolean {
  return value.startsWith("submissions/");
}

function getCouplePhotoPreviewEndpoint(): string {
  const base =
    typeof import.meta !== "undefined" &&
    typeof import.meta.env?.BASE_URL === "string"
      ? import.meta.env.BASE_URL
      : "/";
  return `${base.endsWith("/") ? base : `${base}/`}api/couple-photo-preview`;
}

function requestCouplePhotoPreview(storagePath: string): void {
  if (
    typeof window === "undefined" ||
    typeof fetch !== "function" ||
    !isStorageSubmissionPath(storagePath) ||
    cachedPreviewUrlsMap.has(storagePath) ||
    inFlightPreviewFetches.has(storagePath) ||
    failedPreviewFetches.has(storagePath)
  ) {
    return;
  }

  const session = getActiveCoupleSession();
  const resumeToken = session?.resumeToken?.trim();
  if (!resumeToken) return;

  inFlightPreviewFetches.add(storagePath);
  void previewFetchQueue
    .run(async () => {
      try {
        let user = auth.currentUser;
        if (!user) {
          try {
            await ensureCoupleAnonymousAuth();
            user = auth.currentUser;
          } catch {
            // Fall through if auth is unavailable
          }
        }
        const idToken = user ? await user.getIdToken() : "";
        if (!idToken) {
          failedPreviewFetches.add(storagePath);
          return;
        }
        const response = await fetch(getCouplePhotoPreviewEndpoint(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            source: storagePath,
            resumeToken,
          }),
        });
        if (!response.ok) {
          if (response.status === 400 || response.status === 403 || response.status === 404) {
            failedPreviewFetches.add(storagePath);
          }
          return;
        }
        const blob = await response.blob();
        if (!blob || blob.size === 0) return;
        const objectUrl = URL.createObjectURL(blob);
        cachedPreviewUrlsMap.set(storagePath, objectUrl);
        void saveUploadedPhotoPreviewToIdb({
          storagePath,
          submissionId: session?.submissionId || storagePath.split("/")[1] || "",
          contentType: blob.type || "image/jpeg",
          blob,
          savedAt: new Date().toISOString(),
        });
        notifyListeners();
      } catch {
        // Non-blocking preview fetch; fallback tile remains visible if offline
      } finally {
        inFlightPreviewFetches.delete(storagePath);
      }
    })
    .catch(() => {
      inFlightPreviewFetches.delete(storagePath);
    });
}

/**
 * Returns the fastest previewable URL during the couple's current session
 * (in-memory blob preview, IndexedDB cached preview, or resolved downloadUrl),
 * while Firestore only ever receives verified Firebase Storage paths ("submissions/...").
 */
export function getPhotoPreviewSrc(
  tokenOrPath: string | undefined | null
): string | undefined {
  if (!tokenOrPath) return undefined;
  const entry = getPhotoUploadEntry(tokenOrPath);
  if (entry) {
    return entry.downloadUrl || entry.previewUrl;
  }
  const cached = cachedPreviewUrlsMap.get(tokenOrPath);
  if (cached) {
    return cached;
  }
  if (isStorageSubmissionPath(tokenOrPath)) {
    requestCouplePhotoPreview(tokenOrPath);
  }
  return tokenOrPath;
}

export function usePhotoUploadStatus(
  tokenOrPath: string | undefined | null
): PhotoUploadEntry | undefined {
  const [, setVersion] = useState(0);

  useEffect(() => {
    return subscribePhotoUploads(() => {
      setVersion((v) => v + 1);
    });
  }, []);

  return getPhotoUploadEntry(tokenOrPath);
}

/**
 * Subscribes a component to every photo upload status update (used by ReviewScreen).
 */
export function usePhotoUploadVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    return subscribePhotoUploads(() => {
      setVersion((v) => v + 1);
    });
  }, []);
  return version;
}

/**
 * Returns true if IndexedDB failed or is unavailable in this browser session.
 */
export function usePhotoIndexedDbUnavailable(): boolean {
  const [unavailable, setUnavailable] = useState(() =>
    isPhotoIndexedDbUnavailable()
  );
  useEffect(() => {
    setUnavailable(isPhotoIndexedDbUnavailable());
    return subscribePhotoIndexedDbStatus(() => {
      setUnavailable(isPhotoIndexedDbUnavailable());
    });
  }, []);
  return unavailable;
}

/**
 * Clears in-memory tracked photo entries (and optional IndexedDB queue for a submission)
 * when starting a brand new questionnaire.
 */
export function resetDraftUploadFolder(submissionIdToClear?: string): void {
  entriesMap.forEach((entry) => {
    try {
      URL.revokeObjectURL(entry.previewUrl);
    } catch {
      // ignore
    }
  });
  entriesMap.clear();
  cachedPreviewUrlsMap.forEach((url) => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  });
  cachedPreviewUrlsMap.clear();
  inFlightPreviewFetches.clear();
  failedPreviewFetches.clear();
  activePromisesMap.clear();
  initialPersistencePromisesMap.clear();
  if (submissionIdToClear) {
    void clearPendingPhotosForSubmissionIdb(submissionIdToClear);
    void clearUploadedPhotoPreviewsForSubmissionIdb(submissionIdToClear);
  }
  notifyListeners();
}

export function getActivePendingOrFailedCount(): {
  uploading: number;
  failed: number;
  uploaded: number;
} {
  let uploading = 0;
  let failed = 0;
  let uploaded = 0;
  entriesMap.forEach((e) => {
    if (e.status === "uploading") uploading++;
    else if (e.status === "error") failed++;
    else if (e.status === "uploaded") uploaded++;
  });
  return { uploading, failed, uploaded };
}

/**
 * Strictly waits for anonymous sign-in to complete before ANY Storage upload begins.
 * Never returns "anon_pending". If sign-in fails transiently (e.g., offline), retries
 * with backoff while keeping the photo cleanly queued instead of failing it immediately.
 */
export async function waitForCoupleUidBeforeUpload(
  authProvider: () => Promise<{ uid: string } | null> = ensureCoupleAnonymousAuth,
  retryDelaysMs: number[] = [1000, 2500, 5000, 8000]
): Promise<string | null> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      const res = await authProvider();
      if (res?.uid && res.uid !== "anon_pending") {
        return res.uid;
      }
    } catch {
      // retry below
    }
    if (attempt < retryDelaysMs.length) {
      await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
    }
  }
  return null;
}

function buildFinalStoragePath(
  submissionId: string,
  ownerUid: string,
  localToken: string,
  extension: string
): string {
  const tokenSuffix = localToken.replace(PENDING_PHOTO_PREFIX, "");
  const cleanExt = (extension || "jpg").replace(/[^a-z0-9]/gi, "").toLowerCase() || "jpg";
  return `submissions/${submissionId}/${ownerUid}/${tokenSuffix}.${cleanExt}`;
}

async function performSingleUploadWithTimeout(
  entry: PhotoUploadEntry,
  timeoutMs = PHOTO_UPLOAD_TIMEOUT_MS
): Promise<string> {
  // Strictly wait for anonymous auth BEFORE touching Firebase Storage — never upload to "anon_pending"
  const curBeforeAuth = entriesMap.get(entry.localToken);
  if (curBeforeAuth) {
    entriesMap.set(entry.localToken, {
      ...curBeforeAuth,
      status: "uploading",
      phase: "uploading",
      waitingForAuth: true,
      updatedAt: new Date().toISOString(),
    });
    notifyListeners();
  }

  const uid = await waitForCoupleUidBeforeUpload();
  if (!uid) {
    // Keep queued — do NOT upload under anon_pending!
    const curQueued = entriesMap.get(entry.localToken);
    if (curQueued) {
      entriesMap.set(entry.localToken, {
        ...curQueued,
        status: "uploading",
        waitingForAuth: true,
        error: undefined,
        errorCode: undefined,
        updatedAt: new Date().toISOString(),
      });
      notifyListeners();
    }
    const authWaitErr: any = new Error("Waiting for secure sign-in before uploading photo.");
    authWaitErr.code = "auth/waiting-for-signin";
    authWaitErr.keepQueued = true;
    throw authWaitErr;
  }

  const submissionId = entry.submissionId || getOrCreateCoupleSession().submissionId;
  const uploadPath = buildFinalStoragePath(
    submissionId,
    uid,
    entry.localToken,
    entry.extension || "jpg"
  );

  const curReady = entriesMap.get(entry.localToken);
  if (curReady) {
    entriesMap.set(entry.localToken, {
      ...curReady,
      submissionId,
      targetStoragePath: uploadPath,
      waitingForAuth: false,
      progress: Math.max(curReady.progress, 5),
      updatedAt: new Date().toISOString(),
    });
    notifyListeners();
  }

  const storageRef = ref(storage, uploadPath);

  await new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, entry.blob, {
      contentType: entry.contentType,
    });

    let settled = false;
    let lastActivityAt = Date.now();

    const timer = setInterval(() => {
      if (settled) return;
      if (Date.now() - lastActivityAt >= timeoutMs) {
        settled = true;
        clearInterval(timer);
        try {
          task.cancel();
        } catch {
          // ignore
        }
        const timeoutErr: any = new Error("Photo upload timed out.");
        timeoutErr.code = "storage/upload-timeout";
        reject(timeoutErr);
      }
    }, 3000);

    task.on(
      "state_changed",
      (snapshot) => {
        if (snapshot.bytesTransferred > 0) {
          lastActivityAt = Date.now();
        }
        if (snapshot.totalBytes > 0) {
          const pct = Math.min(
            99,
            Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100)
          );
          const current = entriesMap.get(entry.localToken);
          if (current) {
            entriesMap.set(entry.localToken, {
              ...current,
              status: "uploading",
              waitingForAuth: false,
              progress: Math.max(current.progress, pct),
              error: undefined,
              errorCode: undefined,
              updatedAt: new Date().toISOString(),
            });
            notifyListeners();
          }
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          clearInterval(timer);
          reject(err);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearInterval(timer);
          resolve();
        }
      }
    );
  });

  // Keep a local preview copy in IndexedDB keyed by storage path so revisits show the real image
  void saveUploadedPhotoPreviewToIdb({
    storagePath: uploadPath,
    submissionId,
    contentType: entry.contentType || "image/jpeg",
    blob: entry.blob,
    savedAt: new Date().toISOString(),
  });
  if (entry.previewUrl) {
    cachedPreviewUrlsMap.set(uploadPath, entry.previewUrl);
  }
  failedPreviewFetches.delete(uploadPath);

  // Upload is confirmed in Firebase Storage — safe to remove from IndexedDB queue now!
  await deletePendingPhotoFromIdb(entry.localToken);

  // Couples do not have Storage read access (admin-only), so getDownloadURL is optional
  let downloadUrl: string | undefined;
  try {
    downloadUrl = await getDownloadURL(storageRef);
  } catch {
    downloadUrl = undefined;
  }

  const latest = entriesMap.get(entry.localToken);
  if (latest) {
    const completed: PhotoUploadEntry = {
      ...latest,
      submissionId,
      targetStoragePath: uploadPath,
      uploadedStoragePath: uploadPath, // ONLY stored after Firebase Storage confirms upload!
      status: "uploaded",
      waitingForAuth: false,
      progress: 100,
      error: undefined,
      errorCode: undefined,
      downloadUrl,
      updatedAt: new Date().toISOString(),
    };
    entriesMap.set(entry.localToken, completed);
    notifyListeners();
    notifyCompletion(completed);
  }

  return uploadPath;
}

async function preparePendingPhotoIfNeeded(
  localToken: string
): Promise<PhotoUploadEntry | null> {
  const current = entriesMap.get(localToken);
  if (!current) return null;
  // Records from older versions were persisted only after compression.
  if (current.preparedForUpload !== false) return current;

  const sourceFile =
    typeof File !== "undefined" && current.blob instanceof File
      ? current.blob
      : new File(
          [current.blob],
          current.fileName || `photo.${current.extension || "jpg"}`,
          { type: current.contentType || current.blob.type }
        );
  const prepared = await preparePhotoForUpload(sourceFile);
  const latest = entriesMap.get(localToken);
  if (!latest) {
    try {
      URL.revokeObjectURL(prepared.previewUrl);
    } catch {
      // ignore
    }
    return null;
  }

  const updated: PhotoUploadEntry = {
    ...latest,
    blob: prepared.blob,
    previewUrl: prepared.previewUrl,
    contentType: prepared.contentType,
    extension: prepared.extension,
    preparedForUpload: true,
    phase: "queued",
    progress: 3,
    updatedAt: new Date().toISOString(),
  };
  entriesMap.set(localToken, updated);
  try {
    if (latest.previewUrl) URL.revokeObjectURL(latest.previewUrl);
  } catch {
    // ignore
  }
  notifyListeners();

  await savePendingPhotoToIdb({
    localToken: updated.localToken,
    submissionId: updated.submissionId || getOrCreateCoupleSession().submissionId,
    category: updated.category,
    fileName: updated.fileName || `photo.${prepared.extension}`,
    extension: prepared.extension,
    contentType: prepared.contentType,
    blob: prepared.blob,
    preparedForUpload: true,
    createdAt: updated.updatedAt,
  });
  return updated;
}

function markPhotoPreparationFailed(localToken: string, error: unknown): void {
  const latest = entriesMap.get(localToken);
  if (!latest) return;
  const errorCode = extractShortErrorCode(error, "photo/prepare-failed");
  entriesMap.set(localToken, {
    ...latest,
    status: "error",
    phase: "preparing",
    waitingForAuth: false,
    error: safePhotoFailureReason(errorCode),
    errorReason: safePhotoFailureReason(errorCode),
    diagnosticMessage: safePhotoDiagnosticMessage(error, latest),
    errorCode,
    updatedAt: new Date().toISOString(),
  });
  notifyListeners();
}

function runUploadWithRetries(localToken: string): Promise<string> {
  const existingPromise = activePromisesMap.get(localToken);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const initialPersist = initialPersistencePromisesMap.get(localToken);
    if (initialPersist) {
      try {
        await initialPersist;
      } finally {
        initialPersistencePromisesMap.delete(localToken);
      }
    }

    try {
      const readyEntry = await photoWorkQueue.run(() =>
        preparePendingPhotoIfNeeded(localToken)
      );
      if (!readyEntry) return "";
    } catch (err) {
      markPhotoPreparationFailed(localToken, err);
      const failedEntry = entriesMap.get(localToken);
      const errorCode = extractShortErrorCode(err, "photo/prepare-failed");
      const diagnosticMessage = failedEntry
        ? safePhotoDiagnosticMessage(err, failedEntry)
        : undefined;
      void logSubmissionError({
        step: "photo_prepare",
        question: getPhotoCategoryLabel(failedEntry?.category || "photo"),
        error: {
          code: errorCode,
          message: diagnosticMessage || safePhotoFailureReason(errorCode),
        },
        photoCount: entriesMap.size,
        submissionId: failedEntry?.submissionId,
        attempts: failedEntry?.attempts,
        fileSizeBytes: failedEntry?.blob.size,
        contentType: failedEntry?.contentType,
        connectionType: getConnectionType(),
      });
      throw err;
    }

    const backoffMs = [1500, 5000, 12000, 25000];
    let lastError: unknown;

    for (let attempt = 1; attempt <= backoffMs.length + 1; attempt++) {
      const current = entriesMap.get(localToken);
      if (!current) return "";
      if (current.status === "uploaded" && current.uploadedStoragePath) {
        return current.uploadedStoragePath;
      }

      entriesMap.set(localToken, {
        ...current,
        status: "uploading",
        phase: "queued",
        attempts: attempt,
        error: undefined,
        errorReason: undefined,
        diagnosticMessage: undefined,
        errorCode: undefined,
        updatedAt: new Date().toISOString(),
      });
      notifyListeners();

      try {
        return await photoWorkQueue.run(async () => {
          const latest = entriesMap.get(localToken);
          return latest ? performSingleUploadWithTimeout(latest) : "";
        });
      } catch (err: any) {
        lastError = err;
        if (err?.keepQueued) {
          // Sign-in wasn't available yet: keep queued in IndexedDB & retry quietly later instead of failing.
          setTimeout(() => {
            const stillQueued = entriesMap.get(localToken);
            if (
              stillQueued &&
              stillQueued.status !== "uploaded" &&
              !activePromisesMap.has(localToken)
            ) {
              void runUploadWithRetries(localToken).catch(() => {});
            }
          }, 8000);
          return "";
        }
        if (attempt <= backoffMs.length) {
          await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt - 1]));
        }
      }
    }

    const latest = entriesMap.get(localToken);
    const errorCode = extractShortErrorCode(lastError, "storage/upload-failed");
    const errorReason = safePhotoFailureReason(errorCode);
    const diagnosticMessage = latest
      ? safePhotoDiagnosticMessage(lastError, latest)
      : undefined;
    if (latest) {
      entriesMap.set(localToken, {
        ...latest,
        status: "error",
        phase: "uploading",
        waitingForAuth: false,
        error: errorReason,
        errorReason,
        diagnosticMessage,
        errorCode,
        updatedAt: new Date().toISOString(),
      });
      notifyListeners();
    }

    void logSubmissionError({
      step: "photo_upload",
      question: getPhotoCategoryLabel(latest?.category || "photo"),
      error: {
        code: errorCode,
        message: diagnosticMessage || safePhotoFailureReason(errorCode),
      },
      photoCount: entriesMap.size,
      submissionId: latest?.submissionId,
      attempts: latest?.attempts,
      fileSizeBytes: latest?.blob.size,
      contentType: latest?.contentType,
      connectionType: getConnectionType(),
    });

    throw lastError instanceof Error ? lastError : new Error(errorReason);
  })().finally(() => {
    activePromisesMap.delete(localToken);
  });

  activePromisesMap.set(localToken, promise);
  return promise;
}

/**
 * Registers the selected file immediately, persists it for refresh recovery, then
 * queues compression and Storage upload through the bounded work queue.
 */
export function startBackgroundPhotoUpload(
  file: File,
  categorySlug: string
): string {
  const session = getOrCreateCoupleSession();

  const safeSlug =
    categorySlug
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "") || "photo";
  const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const localToken = `${PENDING_PHOTO_PREFIX}${uniqueSuffix}_${safeSlug}`;
  const now = new Date().toISOString();
  let previewUrl = "";
  try {
    previewUrl = URL.createObjectURL(file);
  } catch {
    // Keep the selected file tracked even when previews are unavailable.
  }

  const extension =
    file.name.split(".").pop()?.trim().toLowerCase() || "jpg";
  const fileName = file.name || `${safeSlug}.${extension}`;
  const entry: PhotoUploadEntry = {
    localToken,
    submissionId: session.submissionId,
    targetStoragePath: "",
    uploadedStoragePath: undefined,
    category: safeSlug,
    fileName,
    extension,
    previewUrl,
    blob: file,
    contentType: file.type || "application/octet-stream",
    preparedForUpload: false,
    phase: "preparing",
    status: "uploading",
    waitingForAuth: false,
    progress: 0,
    attempts: 0,
    updatedAt: now,
  };

  entriesMap.set(localToken, entry);
  notifyListeners();

  // Persist the original file before it enters the queue; refresh can resume preprocessing.
  const initialPersist = savePendingPhotoToIdb({
    localToken,
    submissionId: session.submissionId,
    category: safeSlug,
    fileName,
    extension,
    contentType: file.type || "application/octet-stream",
    blob: file,
    preparedForUpload: false,
    createdAt: now,
  });
  initialPersistencePromisesMap.set(localToken, initialPersist);

  // Start background upload without blocking the UI
  void runUploadWithRetries(localToken).catch(() => {});

  return localToken;
}

/**
 * On page reload or when reopening a resume link, restores any queued photo blobs
 * from IndexedDB for this submission and immediately resumes uploading them.
 * Returns any missing photo slots whose files are no longer in IndexedDB (e.g., cleared
 * browser storage or opened on a different phone) so the couple can re-add only those.
 */
export async function resumePendingUploadsFromIndexedDb(
  submissionId: string,
  answers: QuestionnaireAnswers,
  savedPhotoStatuses?: Record<string, PhotoStatusEntry>
): Promise<{ resumedCount: number; missingSlots: MissingPhotoSlot[] }> {
  const [persistedItems, cachedPreviews] = await Promise.all([
    getAllPendingPhotosFromIdb(submissionId),
    getUploadedPhotoPreviewsFromIdb(submissionId),
  ]);
  let resumedCount = 0;
  let restoredPreviewCount = 0;

  for (const preview of cachedPreviews) {
    if (preview.storagePath && !cachedPreviewUrlsMap.has(preview.storagePath)) {
      try {
        cachedPreviewUrlsMap.set(preview.storagePath, URL.createObjectURL(preview.blob));
        restoredPreviewCount++;
      } catch {
        // ignore if object URL creation fails
      }
    }
  }

  for (const item of persistedItems) {
    if (entriesMap.has(item.localToken)) {
      const existing = entriesMap.get(item.localToken)!;
      if (existing.status !== "uploaded" && !activePromisesMap.has(item.localToken)) {
        void runUploadWithRetries(item.localToken).catch(() => {});
      }
      continue;
    }

    let previewUrl = "";
    try {
      previewUrl = URL.createObjectURL(item.blob);
    } catch {
      previewUrl = "";
    }

    const restoredEntry = createRestoredPhotoUploadEntry(item, previewUrl);

    entriesMap.set(item.localToken, restoredEntry);
    resumedCount++;
    void runUploadWithRetries(item.localToken).catch(() => {});
  }

  if (resumedCount > 0 || restoredPreviewCount > 0) {
    notifyListeners();
  }

  const missingSlots = findMissingPhotoSlots(answers, savedPhotoStatuses);
  return { resumedCount, missingSlots };
}

/**
 * Pure helper that finds any photo slots referenced in answers or saved photoStatuses
 * that are NOT uploaded AND NOT currently recoverable from IndexedDB/RAM.
 */
export function findMissingPhotoSlots(
  answers: QuestionnaireAnswers,
  savedPhotoStatuses?: Record<string, PhotoStatusEntry>,
  lookupEntry: (token: string) => PhotoUploadEntry | undefined = getPhotoUploadEntry
): MissingPhotoSlot[] {
  const missingById = new Map<string, MissingPhotoSlot>();

  const checkToken = (raw: string | undefined, category: string) => {
    if (!raw || !isPendingPhotoToken(raw)) return;
    const entry = lookupEntry(raw);
    if (!entry) {
      missingById.set(raw, {
        id: raw,
        category,
        label: getPhotoCategoryLabel(category),
        stepNumber: getPhotoStepNumber(category),
        status: "lost",
        errorCode: "storage/upload-interrupted",
      });
    }
  };

  checkToken(answers.couplePhotoUrl, "couple_photo");
  checkToken(answers.q10_people?.treePhotoUrl, "family_tree");
  answers.q10_people?.familyMembers?.forEach((m) => checkToken(m.photoUrl, "family_member"));
  answers.q10_people?.brideSide?.photos?.forEach((p) => checkToken(p.url, "bride_family"));
  answers.q10_people?.groomSide?.photos?.forEach((p) => checkToken(p.url, "groom_family"));
  answers.q12_references?.images?.forEach((img) => checkToken(img, "reference"));
  answers.wardrobe?.bride?.photos?.forEach((img) => checkToken(img, "bride_outfit"));
  answers.wardrobe?.groom?.photos?.forEach((img) => checkToken(img, "groom_outfit"));
  answers.weddingOutfits?.images?.forEach((img) => checkToken(img, "outfit"));
  answers.decorEvents?.forEach((ev) => {
    const slug = (ev.id || ev.name || "decor").toLowerCase().replace(/[^a-z0-9]+/g, "_");
    ev.images?.forEach((img) => checkToken(img, `decor_${slug}`));
  });
  if (answers.decorEventsMap) {
    Object.values(answers.decorEventsMap).forEach((ev) => {
      if (!ev || ev.deleted || !ev.imagesById) return;
      const slug = (ev.id || ev.name || "decor").toLowerCase().replace(/[^a-z0-9]+/g, "_");
      Object.values(ev.imagesById).forEach((img) => checkToken(img, `decor_${slug}`));
    });
  }
  answers.decorMoodBoard?.images?.forEach((img) => checkToken(img, "decor"));
  answers.q23_oneLastThing?.images?.forEach((img) => checkToken(img, "last_thing"));
  answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images?.forEach((img) =>
    checkToken(img, "last_thing")
  );
  answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images?.forEach((img) =>
    checkToken(img, "last_thing")
  );

  // Also check saved Firestore photoStatuses (for resume links opened on a different device
  // where pending/failed tokens were stripped from Firestore answers)
  if (savedPhotoStatuses) {
    for (const [key, ps] of Object.entries(savedPhotoStatuses)) {
      if (ps.status === "uploaded") continue;
      if (ps.status === "failed" && isLegacyNonFailurePhotoError(ps.errorCode)) {
        continue;
      }
      const entry = lookupEntry(ps.id || key);
      if (entry && (entry.status === "uploading" || entry.status === "uploaded")) {
        continue;
      }
      const slotId = ps.id || key;
      if (!missingById.has(slotId)) {
        missingById.set(slotId, {
          id: slotId,
          category: ps.category || "photo",
          label: ps.label || getPhotoCategoryLabel(ps.category || "photo"),
          stepNumber: getPhotoStepNumber(ps.category || "photo"),
          status:
            ps.status === "failed"
              ? "failed"
              : ps.status === "lost"
                ? "lost"
                : "pending",
          errorCode: ps.errorCode,
        });
      }
    }
  }

  return Array.from(missingById.values());
}

export function retryBackgroundPhotoUpload(tokenOrPath: string): Promise<string> {
  const entry = getPhotoUploadEntry(tokenOrPath);
  if (!entry) {
    return Promise.resolve(tokenOrPath);
  }
  if (entry.status === "uploaded" && entry.uploadedStoragePath) {
    return Promise.resolve(entry.uploadedStoragePath);
  }
  entriesMap.set(entry.localToken, {
    ...entry,
    status: "uploading",
    progress: Math.max(5, entry.progress),
    error: undefined,
    errorReason: undefined,
    diagnosticMessage: undefined,
    errorCode: undefined,
    updatedAt: new Date().toISOString(),
  });
  notifyListeners();
  return runUploadWithRetries(entry.localToken);
}

/**
 * Kicks off background retries for any failed or auth-queued uploads without blocking the caller.
 */
export function kickOffPendingPhotoRetries(): void {
  entriesMap.forEach((entry) => {
    if (
      (entry.status === "error" || entry.status === "uploading") &&
      !activePromisesMap.has(entry.localToken)
    ) {
      void runUploadWithRetries(entry.localToken).catch(() => {});
    }
  });
}

let lifecycleRetryListenersInstalled = false;

export function subscribePhotoLifecycleRetryEvents(
  windowTarget: Pick<Window, "addEventListener" | "removeEventListener">,
  documentTarget: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">,
  retry: () => void
): () => void {
  const onRetry = () => retry();
  const onVisibilityChange = () => {
    if (documentTarget.visibilityState === "visible") retry();
  };
  windowTarget.addEventListener("online", onRetry);
  windowTarget.addEventListener("pageshow", onRetry);
  documentTarget.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    windowTarget.removeEventListener("online", onRetry);
    windowTarget.removeEventListener("pageshow", onRetry);
    documentTarget.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

function installPhotoUploadLifecycleRetries(): void {
  if (
    lifecycleRetryListenersInstalled ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  ) {
    return;
  }
  lifecycleRetryListenersInstalled = true;
  subscribePhotoLifecycleRetryEvents(window, document, kickOffPendingPhotoRetries);
}

installPhotoUploadLifecycleRetries();

export function removeBackgroundPhotoEntry(tokenOrPath: string): void {
  const entry = getPhotoUploadEntry(tokenOrPath);
  if (entry) {
    const storagePath = entry.uploadedStoragePath || entry.targetStoragePath;
    if (storagePath) {
      cachedPreviewUrlsMap.delete(storagePath);
      void deleteUploadedPhotoPreviewFromIdb(storagePath);
    }
    try {
      URL.revokeObjectURL(entry.previewUrl);
    } catch {
      // ignore
    }
    entriesMap.delete(entry.localToken);
    void deletePendingPhotoFromIdb(entry.localToken);
    notifyListeners();
  } else if (isPendingPhotoToken(tokenOrPath)) {
    void deletePendingPhotoFromIdb(tokenOrPath);
  } else if (isStorageSubmissionPath(tokenOrPath)) {
    const cachedUrl = cachedPreviewUrlsMap.get(tokenOrPath);
    if (cachedUrl) {
      try {
        URL.revokeObjectURL(cachedUrl);
      } catch {
        // ignore
      }
      cachedPreviewUrlsMap.delete(tokenOrPath);
    }
    void deleteUploadedPhotoPreviewFromIdb(tokenOrPath);
    notifyListeners();
  }
}

export async function waitForSelectedPhotoUploads(
  answers: QuestionnaireAnswers,
  deadlineAt: number,
  onProgress?: (state: PhotoUploadWaitState) => void
): Promise<PhotoUploadWaitState> {
  const tokens = Array.from(collectPendingTokens(answers));
  const wakeWaiter: { current: (() => void) | null } = { current: null };
  let timedOut = false;

  const readState = (): PhotoUploadWaitState => {
    let uploaded = 0;
    let uploading = 0;
    let lost = 0;
    let failed = 0;
    for (const token of tokens) {
      const entry = getPhotoUploadEntry(token);
      if (!entry) lost++;
      else if (entry.status === "uploaded" && entry.uploadedStoragePath) uploaded++;
      else if (entry.status === "error") failed++;
      else uploading++;
    }
    return { total: tokens.length, uploaded, uploading, lost, failed, timedOut };
  };

  const notifyProgress = () => {
    onProgress?.(readState());
    wakeWaiter.current?.();
    wakeWaiter.current = null;
  };

  const unsubscribe = subscribePhotoUploads(notifyProgress);
  try {
    tokens.forEach((token) => {
      const entry = getPhotoUploadEntry(token);
      if (entry && entry.status !== "uploaded") {
        void retryBackgroundPhotoUpload(token).catch(() => {});
      }
    });
    kickOffPendingPhotoRetries();
    notifyProgress();

    while (true) {
      const state = readState();
      onProgress?.(state);
      if (
        state.total === state.uploaded ||
        state.lost > 0 ||
        state.failed > 0
      ) {
        return state;
      }

      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        timedOut = true;
        return readState();
      }

      const active = tokens
        .map((token) => activePromisesMap.get(token))
        .filter((promise): promise is Promise<string> => Boolean(promise));
      const stateChange = new Promise<void>((resolve) => {
        wakeWaiter.current = resolve;
      });
      const latestState = readState();
      if (
        latestState.uploaded !== state.uploaded ||
        latestState.uploading !== state.uploading ||
        latestState.lost !== state.lost ||
        latestState.failed !== state.failed
      ) {
        wakeWaiter.current?.();
        wakeWaiter.current = null;
      }
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => {
        timeoutId = setTimeout(() => resolve("timeout"), remainingMs);
      });
      const waiters: Promise<unknown>[] = [stateChange, timeout];
      if (active.length > 0) {
        waiters.push(Promise.allSettled(active));
      }
      const result = await Promise.race(waiters);
      if (timeoutId) clearTimeout(timeoutId);
      if (result === "timeout") {
        timedOut = true;
        return readState();
      }
    }
  } finally {
    unsubscribe();
  }
}

/**
 * Legacy-compatible helper (non-throwing): returns the verified Storage path if uploaded,
 * or empty string if still pending/failed so submission is NEVER blocked.
 */
export async function ensureStoragePathUploaded(
  tokenOrPath: string
): Promise<string> {
  const entry = getPhotoUploadEntry(tokenOrPath);
  if (!entry) {
    return isPendingPhotoToken(tokenOrPath) ? "" : tokenOrPath;
  }
  if (entry.status === "uploaded" && entry.uploadedStoragePath) {
    return entry.uploadedStoragePath;
  }
  return "";
}

export function isPhotoPathUploadingOrFailed(tokenOrPath: string): boolean {
  const entry = getPhotoUploadEntry(tokenOrPath);
  if (!entry) return false;
  return entry.status === "uploading" || entry.status === "error";
}

export interface SanitizedFirestorePhotoResult {
  answers: QuestionnaireAnswers;
  photoStatuses: Record<string, PhotoStatusEntry>;
  uploadedCount: number;
  pendingCount: number;
  lostCount: number;
  failedCount: number;
  totalCount: number;
}

/**
 * Pure/deterministic sanitizer that prepares `QuestionnaireAnswers` for Firestore drafts
 * or final submissions:
 * - Substitutes `pending_photo:...` handles with their verified Storage path ONLY if `status === "uploaded"`.
 * - Omits unuploaded/failed photo paths from answer fields and records them in `photoStatuses`
 *   with status `"pending"` or `"failed"` so Firestore NEVER holds unuploaded paths or base64 data.
 */
export function sanitizeAnswersForFirestore(
  answers: QuestionnaireAnswers,
  lookupEntry: (token: string) => PhotoUploadEntry | undefined = getPhotoUploadEntry
): SanitizedFirestorePhotoResult {
  const cloned: QuestionnaireAnswers = JSON.parse(JSON.stringify(answers));
  const photoStatuses: Record<string, PhotoStatusEntry> = {};
  let uploadedCount = 0;
  let pendingCount = 0;
  let lostCount = 0;
  let failedCount = 0;
  const now = new Date().toISOString();

  const seenUploadedPaths = new Set<string>();
  const entryDetails = (entry: PhotoUploadEntry) => ({
    attempts: entry.attempts,
    fileSizeBytes: entry.blob.size,
    contentType: entry.contentType,
    ...(entry.diagnosticMessage ? { errorMessage: entry.diagnosticMessage } : {}),
  });

  const recordUploadedStatus = (
    statusKey: string,
    category: string,
    storagePath: string,
    updatedAt: string,
    target?: PhotoStatusTarget
  ) => {
    const pathKey = normalizeMediaPathKey(storagePath);
    if (pathKey && seenUploadedPaths.has(pathKey)) {
      return;
    }
    if (pathKey) seenUploadedPaths.add(pathKey);
    uploadedCount++;
    photoStatuses[statusKey] = {
      id: statusKey,
      category,
      label: getPhotoCategoryLabel(category),
      status: "uploaded",
      ...(target ? { target } : {}),
      storagePath,
      ...(() => {
        const entry = lookupEntry(statusKey);
        return entry ? entryDetails(entry) : {};
      })(),
      updatedAt,
    };
  };

  const resolveSingle = (
    raw: string | undefined,
    category: string,
    slotKey: string,
    target?: PhotoStatusTarget
  ): string | undefined => {
    if (!raw || typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;

    // Never allow base64 or raw blob URLs into Firestore (only occurs if an actual selected photo failed to upload)
    if (trimmed.startsWith("data:image/") || trimmed.startsWith("blob:")) {
      failedCount++;
        const entry = lookupEntry(trimmed);
      photoStatuses[slotKey] = {
        id: slotKey,
        category,
        label: getPhotoCategoryLabel(category),
        status: "failed",
        ...(target ? { target } : {}),
        errorCode: "storage/upload-failed",
          errorReason: "This photo has no confirmed uploaded file. Re-add it to continue.",
          ...(entry ? entryDetails(entry) : {}),
        updatedAt: now,
      };
      return undefined;
    }

    if (isPendingPhotoToken(trimmed)) {
      const entry = lookupEntry(trimmed);
      if (entry?.status === "uploaded" && entry.uploadedStoragePath) {
        recordUploadedStatus(
          entry.localToken,
          entry.category || category,
          entry.uploadedStoragePath,
          entry.updatedAt || now,
          target
        );
        return entry.uploadedStoragePath;
      }
      if (entry?.status === "error") {
        failedCount++;
        photoStatuses[entry.localToken] = {
          id: entry.localToken,
          category: entry.category || category,
          label: getPhotoCategoryLabel(entry.category || category),
          status: "failed",
          ...(target ? { target } : {}),
          errorCode: entry.errorCode || "storage/upload-failed",
          errorReason: entry.errorReason || safePhotoFailureReason(entry.errorCode || "storage/upload-failed"),
          ...entryDetails(entry),
          updatedAt: entry.updatedAt || now,
        };
        return undefined;
      }
      if (entry?.status === "uploading") {
        // Actively uploading or queued waiting for anonymous auth/network
        pendingCount++;
        photoStatuses[trimmed] = {
          id: trimmed,
          category: entry.category || category,
          label: getPhotoCategoryLabel(entry.category || category),
          status: "pending",
          ...(target ? { target } : {}),
          ...entryDetails(entry),
          updatedAt: entry.updatedAt || now,
        };
        return undefined;
      }
      // Pending token has no active upload in RAM/IndexedDB (e.g., browser cleared before upload finished)
      lostCount++;
      photoStatuses[trimmed] = {
        id: trimmed,
        category,
        label: getPhotoCategoryLabel(category),
        status: "lost",
        ...(target ? { target } : {}),
        errorCode: "storage/upload-interrupted",
        errorReason: "This photo is no longer available on this device. Re-add it to continue.",
        updatedAt: now,
      };
      return undefined;
    }

    // Already a verified Firebase Storage path ("submissions/...") or HTTPS URL
    const tracked = lookupEntry(trimmed);
    if (tracked && tracked.status !== "uploaded") {
      if (tracked.status === "error") {
        failedCount++;
        photoStatuses[tracked.localToken] = {
          id: tracked.localToken,
          category: tracked.category || category,
          label: getPhotoCategoryLabel(tracked.category || category),
          status: "failed",
          ...(target ? { target } : {}),
          errorCode: tracked.errorCode || "storage/upload-failed",
          errorReason: tracked.errorReason || safePhotoFailureReason(tracked.errorCode || "storage/upload-failed"),
          ...entryDetails(tracked),
          updatedAt: tracked.updatedAt || now,
        };
      } else {
        pendingCount++;
        photoStatuses[tracked.localToken] = {
          id: tracked.localToken,
          category: tracked.category || category,
          label: getPhotoCategoryLabel(tracked.category || category),
          status: "pending",
          ...(target ? { target } : {}),
          ...entryDetails(tracked),
          updatedAt: tracked.updatedAt || now,
        };
      }
      return undefined;
    }

    recordUploadedStatus(slotKey, category, trimmed, now, target);
    return trimmed;
  };

  const resolveArray = (
    arr: string[] | undefined,
    category: string,
    targetForIndex?: (index: number) => PhotoStatusTarget
  ): string[] => {
    if (!Array.isArray(arr)) return [];
    const out: string[] = [];
    arr.forEach((item, idx) => {
      const resolved = resolveSingle(
        item,
        category,
        `${category}_${idx + 1}`,
        targetForIndex?.(idx)
      );
      if (resolved) out.push(resolved);
    });
    return out;
  };

  // Q1 couple photo
  if (cloned.couplePhotoUrl) {
    cloned.couplePhotoUrl = resolveSingle(
      cloned.couplePhotoUrl,
      "couple_photo",
      "couple_photo",
      { stepNumber: 1, kind: "couple_photo" }
    );
  }

  // Q10 family photos & VIP avatars
  if (cloned.q10_people) {
    if (cloned.q10_people.treePhotoUrl) {
      cloned.q10_people.treePhotoUrl = resolveSingle(
        cloned.q10_people.treePhotoUrl,
        "family_tree",
        "family_tree",
        { stepNumber: 10, kind: "q10_legacy_tree" }
      );
    }
    if (Array.isArray(cloned.q10_people.familyMembers)) {
      cloned.q10_people.familyMembers.forEach((m, idx) => {
        if (m.photoUrl) {
          const memberCat =
            m.side === "bride"
              ? "bride_vip"
              : m.side === "groom"
              ? "groom_vip"
              : "family_member";
          m.photoUrl = resolveSingle(
            m.photoUrl,
            memberCat,
            `${memberCat}_${m.id || idx + 1}`,
            {
              stepNumber: 10,
              kind: "q10_vip",
              ...(m.side === "bride" || m.side === "groom"
                ? { side: m.side }
                : {}),
              memberId: m.id,
            }
          );
        }
      });
    }
    if (Array.isArray(cloned.q10_people.brideSide?.photos)) {
      cloned.q10_people.brideSide.photos = cloned.q10_people.brideSide.photos
        .map((p, idx) => {
          const url = resolveSingle(
            p.url,
            "bride_family",
            `bride_family_${p.id || idx + 1}`,
            {
              stepNumber: 10,
              kind: "q10_side_photo",
              side: "bride",
              photoId: p.id,
              photoIndex: idx,
            }
          );
          return url ? { ...p, url } : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);
    }
    if (Array.isArray(cloned.q10_people.groomSide?.photos)) {
      cloned.q10_people.groomSide.photos = cloned.q10_people.groomSide.photos
        .map((p, idx) => {
          const url = resolveSingle(
            p.url,
            "groom_family",
            `groom_family_${p.id || idx + 1}`,
            {
              stepNumber: 10,
              kind: "q10_side_photo",
              side: "groom",
              photoId: p.id,
              photoIndex: idx,
            }
          );
          return url ? { ...p, url } : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);
    }
  }

  // Q12 visual references
  if (cloned.q12_references?.images) {
    cloned.q12_references.images = resolveArray(
      cloned.q12_references.images,
      "reference",
      (photoIndex) => ({ stepNumber: 12, kind: "q12_reference", photoIndex })
    );
  }

  // Q13 wardrobe
  if (cloned.wardrobe?.bride?.photos) {
    cloned.wardrobe.bride.photos = resolveArray(
      cloned.wardrobe.bride.photos,
      "bride_outfit",
      (photoIndex) => ({
        stepNumber: 13,
        kind: "q13_wardrobe",
        side: "bride",
        photoIndex,
      })
    );
  }
  if (cloned.wardrobe?.groom?.photos) {
    cloned.wardrobe.groom.photos = resolveArray(
      cloned.wardrobe.groom.photos,
      "groom_outfit",
      (photoIndex) => ({
        stepNumber: 13,
        kind: "q13_wardrobe",
        side: "groom",
        photoIndex,
      })
    );
  }
  if (cloned.weddingOutfits?.images) {
    cloned.weddingOutfits.images = resolveArray(
      cloned.weddingOutfits.images,
      "outfit",
      (photoIndex) => ({
        stepNumber: 13,
        kind: "q13_legacy_outfit",
        photoIndex,
      })
    );
  }

  // Q14 decor events (array + optional collaborative map)
  if (Array.isArray(cloned.decorEvents)) {
    cloned.decorEvents.forEach((ev, idx) => {
      if (Array.isArray(ev?.images)) {
        const slug =
          (ev.id || ev.name || `event_${idx + 1}`)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "") || `event_${idx + 1}`;
        ev.images = resolveArray(ev.images, `decor_${slug}`, (photoIndex) => ({
          stepNumber: 14,
          kind: "q14_decor",
          eventId: ev.id,
          photoIndex,
        }));
      }
    });
  }
  if (cloned.decorEventsMap) {
    Object.entries(cloned.decorEventsMap).forEach(([evKey, ev]) => {
      if (ev && !ev.deleted && ev.imagesById && typeof ev.imagesById === "object") {
        const slug =
          (ev.id || ev.name || evKey)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "") || evKey;
        const nextImagesById: Record<string, string> = {};
        Object.entries(ev.imagesById).forEach(([imgKey, imgVal]) => {
          const resolved = resolveArray([imgVal], `decor_${slug}`, () => ({
            stepNumber: 14,
            kind: "q14_decor",
            eventId: ev.id,
            photoId: imgKey,
          }));
          if (resolved.length > 0) {
            nextImagesById[imgKey] = resolved[0];
          }
        });
        ev.imagesById = nextImagesById;
      }
    });
  }
  if (cloned.decorMoodBoard?.images) {
    cloned.decorMoodBoard.images = resolveArray(
      cloned.decorMoodBoard.images,
      "decor",
      (photoIndex) => ({ stepNumber: 14, kind: "q14_decor", photoIndex })
    );
  }

  // Q27 one last thing (shared + optional per-partner overlay)
  if (cloned.q23_oneLastThing?.images) {
    cloned.q23_oneLastThing.images = resolveArray(
      cloned.q23_oneLastThing.images,
      "last_thing",
      (photoIndex) => ({
        stepNumber: 27,
        kind: "q27_one_last_thing",
        photoIndex,
      })
    );
  }
  if (cloned.partnerAnswers?.partnerA?.q23_oneLastThing?.images) {
    cloned.partnerAnswers.partnerA.q23_oneLastThing.images = resolveArray(
      cloned.partnerAnswers.partnerA.q23_oneLastThing.images,
      "last_thing",
      (photoIndex) => ({
        stepNumber: 27,
        kind: "q27_one_last_thing",
        partnerSlot: "partnerA",
        photoIndex,
      })
    );
  }
  if (cloned.partnerAnswers?.partnerB?.q23_oneLastThing?.images) {
    cloned.partnerAnswers.partnerB.q23_oneLastThing.images = resolveArray(
      cloned.partnerAnswers.partnerB.q23_oneLastThing.images,
      "last_thing",
      (photoIndex) => ({
        stepNumber: 27,
        kind: "q27_one_last_thing",
        partnerSlot: "partnerB",
        photoIndex,
      })
    );
  }

  return {
    answers: cloned,
    photoStatuses,
    uploadedCount,
    pendingCount,
    lostCount,
    failedCount,
    totalCount: uploadedCount + pendingCount + lostCount + failedCount,
  };
}

export function countAllPhotosInAnswers(answers: QuestionnaireAnswers): number {
  let count = 0;
  if (answers.couplePhotoUrl) count++;
  if (answers.q10_people?.treePhotoUrl) count++;
  count += answers.q10_people?.familyMembers?.filter((m) => Boolean(m.photoUrl)).length || 0;
  count += answers.q10_people?.brideSide?.photos?.length || 0;
  count += answers.q10_people?.groomSide?.photos?.length || 0;
  count += answers.q12_references?.images?.length || 0;
  count += answers.wardrobe?.bride?.photos?.length || 0;
  count += answers.wardrobe?.groom?.photos?.length || 0;
  count += answers.weddingOutfits?.images?.length || 0;
  if (Array.isArray(answers.decorEvents)) {
    for (const ev of answers.decorEvents) {
      count += ev?.images?.length || 0;
    }
  }
  count += answers.decorMoodBoard?.images?.length || 0;
  const lastThingSet = new Set<string>([
    ...(answers.q23_oneLastThing?.images || []),
    ...(answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images || []),
    ...(answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images || []),
  ]);
  count += lastThingSet.size;
  return count;
}

/**
 * Helper used in tests to register a synthetic photo entry without touching Storage.
 */
export function __setPhotoEntryForTest(entry: PhotoUploadEntry): void {
  entriesMap.set(entry.localToken, entry);
}

export function __clearPhotoEntriesForTest(): void {
  entriesMap.clear();
  activePromisesMap.clear();
  initialPersistencePromisesMap.clear();
}
