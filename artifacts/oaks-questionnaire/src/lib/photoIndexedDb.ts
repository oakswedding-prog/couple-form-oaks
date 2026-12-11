/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { QuestionnaireAnswers } from "../types/questionnaire.ts";

const IDB_NAME = "oaks_photo_upload_queue_v1";
const IDB_VERSION = 2;
const STORE_NAME = "pending_photos";
const PREVIEW_STORE_NAME = "uploaded_photo_previews";

export const PENDING_POST_SUBMIT_KEY = "oaks_pending_post_submit_v1";

export interface PersistedUploadedPreview {
  storagePath: string;
  submissionId: string;
  contentType: string;
  blob: Blob;
  savedAt: string;
}

export interface PersistedPendingPhoto {
  localToken: string;
  submissionId: string;
  category: string;
  fileName: string;
  extension: string;
  contentType: string;
  blob: Blob;
  /** False only for newly selected, not-yet-compressed photos; absent means legacy compressed data. */
  preparedForUpload?: boolean;
  createdAt: string;
}

export interface PendingPostSubmitState {
  submissionId: string;
  resumeToken?: string;
  answers: QuestionnaireAnswers;
  submittedAt: string;
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbUnavailableFlag = false;
const idbStatusListeners = new Set<() => void>();

function markIndexedDbUnavailable(): void {
  if (idbUnavailableFlag) return;
  idbUnavailableFlag = true;
  idbStatusListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

export function isPhotoIndexedDbUnavailable(): boolean {
  return idbUnavailableFlag || !isIndexedDbAvailable();
}

export function subscribePhotoIndexedDbStatus(listener: () => void): () => void {
  idbStatusListeners.add(listener);
  return () => {
    idbStatusListeners.delete(listener);
  };
}

export function __resetPhotoIndexedDbStatusForTest(): void {
  idbUnavailableFlag = false;
}

function openPhotoQueueDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) {
    markIndexedDbUnavailable();
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "localToken" });
          store.createIndex("by_submissionId", "submissionId", { unique: false });
        }
        if (!db.objectStoreNames.contains(PREVIEW_STORE_NAME)) {
          const previewStore = db.createObjectStore(PREVIEW_STORE_NAME, {
            keyPath: "storagePath",
          });
          previewStore.createIndex("by_submissionId", "submissionId", {
            unique: false,
          });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        markIndexedDbUnavailable();
        resolve(null);
      };
    } catch {
      dbPromise = null;
      markIndexedDbUnavailable();
      resolve(null);
    }
  });

  return dbPromise;
}

/**
 * Stores the selected photo Blob + upload metadata in IndexedDB so it survives
 * page reloads or tab crashes until Firebase Storage confirms the upload.
 */
export async function savePendingPhotoToIdb(
  record: PersistedPendingPhoto
): Promise<boolean> {
  const db = await openPhotoQueueDb();
  if (!db) {
    markIndexedDbUnavailable();
    return false;
  }

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => {
        markIndexedDbUnavailable();
        resolve(false);
      };
      tx.onabort = () => {
        markIndexedDbUnavailable();
        resolve(false);
      };
    } catch {
      markIndexedDbUnavailable();
      resolve(false);
    }
  });
}

/**
 * Deletes a queued photo from IndexedDB ONLY after Firebase Storage confirms the upload
 * (or the user explicitly removes the photo).
 */
export async function deletePendingPhotoFromIdb(localToken: string): Promise<void> {
  if (!localToken) return;
  const db = await openPhotoQueueDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(localToken);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Loads all queued photo records from IndexedDB (optionally filtered by submissionId).
 */
export async function getAllPendingPhotosFromIdb(
  submissionId?: string
): Promise<PersistedPendingPhoto[]> {
  const db = await openPhotoQueueDb();
  if (!db) return [];

  return new Promise<PersistedPendingPhoto[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = submissionId
        ? store.index("by_submissionId").getAll(IDBKeyRange.only(submissionId))
        : store.getAll();
      req.onsuccess = () => {
        const result = Array.isArray(req.result) ? req.result : [];
        resolve(result as PersistedPendingPhoto[]);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Clears all queued IndexedDB photos belonging to a specific submissionId.
 */
export async function clearPendingPhotosForSubmissionIdb(
  submissionId: string
): Promise<void> {
  if (!submissionId) return;
  const existing = await getAllPendingPhotosFromIdb(submissionId);
  await Promise.all(existing.map((item) => deletePendingPhotoFromIdb(item.localToken)));
}

/**
 * Caches an uploaded photo Blob in IndexedDB keyed by its Firebase Storage path
 * so the couple still sees the actual thumbnail when revisiting questions after a reload.
 */
export async function saveUploadedPhotoPreviewToIdb(
  record: PersistedUploadedPreview
): Promise<boolean> {
  if (!record.storagePath) return false;
  const db = await openPhotoQueueDb();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(PREVIEW_STORE_NAME, "readwrite");
      tx.objectStore(PREVIEW_STORE_NAME).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getUploadedPhotoPreviewsFromIdb(
  submissionId?: string
): Promise<PersistedUploadedPreview[]> {
  const db = await openPhotoQueueDb();
  if (!db) return [];

  return new Promise<PersistedUploadedPreview[]>((resolve) => {
    try {
      const tx = db.transaction(PREVIEW_STORE_NAME, "readonly");
      const store = tx.objectStore(PREVIEW_STORE_NAME);
      const req = submissionId
        ? store.index("by_submissionId").getAll(IDBKeyRange.only(submissionId))
        : store.getAll();
      req.onsuccess = () => {
        const result = Array.isArray(req.result) ? req.result : [];
        resolve(result as PersistedUploadedPreview[]);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function deleteUploadedPhotoPreviewFromIdb(
  storagePath: string
): Promise<void> {
  if (!storagePath) return;
  const db = await openPhotoQueueDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PREVIEW_STORE_NAME, "readwrite");
      tx.objectStore(PREVIEW_STORE_NAME).delete(storagePath);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearUploadedPhotoPreviewsForSubmissionIdb(
  submissionId: string
): Promise<void> {
  if (!submissionId) return;
  const existing = await getUploadedPhotoPreviewsFromIdb(submissionId);
  await Promise.all(
    existing.map((item) => deleteUploadedPhotoPreviewFromIdb(item.storagePath))
  );
}

/**
 * Persists lightweight post-submit sync metadata in localStorage so if the couple refreshes
 * on the Thank You screen while photos are still uploading, the app automatically resumes
 * uploads from IndexedDB and patches the uploaded Storage paths into Firestore.
 */
export function savePendingPostSubmitState(state: PendingPostSubmitState): void {
  try {
    localStorage.setItem(PENDING_POST_SUBMIT_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota / private mode
  }
}

export function loadPendingPostSubmitState(): PendingPostSubmitState | null {
  try {
    const raw = localStorage.getItem(PENDING_POST_SUBMIT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPostSubmitState>;
    if (parsed && typeof parsed.submissionId === "string" && parsed.answers) {
      return {
        submissionId: parsed.submissionId,
        resumeToken: parsed.resumeToken,
        answers: parsed.answers,
        submittedAt: parsed.submittedAt || new Date().toISOString(),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearPendingPostSubmitState(): void {
  try {
    localStorage.removeItem(PENDING_POST_SUBMIT_KEY);
  } catch {
    // ignore
  }
}
