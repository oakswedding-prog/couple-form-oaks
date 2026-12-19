/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DraftRecord, SubmissionRecord } from "../types/questionnaire.ts";

export const RECOVERED_DRAFT_RESTORE_WINDOW_MS = 60 * 60 * 1000;

type RestoreSubmission = Pick<
  SubmissionRecord,
  "id" | "resumeToken" | "recoveredFromDraft" | "sequenceNumber" | "displayId" | "ownerUid"
>;

type RestoreDraft = Pick<
  DraftRecord,
  "id" | "submissionId" | "ownerUid" | "status"
>;

/** Guardrails for reversing an admin recovery without touching numbered or unrelated records. */
export function getRecoveredDraftRestoreError(
  submission: RestoreSubmission | null,
  draft: RestoreDraft | null
): string | null {
  if (!submission || submission.recoveredFromDraft !== true) {
    return "Only submissions recovered from a draft can be returned to unfinished.";
  }
  if (submission.sequenceNumber != null || submission.displayId) {
    return "This recovered submission has a number and cannot be returned with this action.";
  }
  if (!submission.resumeToken) {
    return "The original draft link is missing, so this submission cannot be restored.";
  }
  if (!draft) {
    return "The original draft could not be found. No changes were made.";
  }
  if (draft.id !== submission.resumeToken || draft.submissionId !== submission.id) {
    return "The linked draft does not match this submission. No changes were made.";
  }
  if (draft.status !== "submitted") {
    return "The linked draft is no longer marked as submitted. No changes were made.";
  }
  if (submission.ownerUid && draft.ownerUid && submission.ownerUid !== draft.ownerUid) {
    return "The linked draft belongs to a different account. No changes were made.";
  }
  return null;
}

function timestampToMillis(value: unknown): number | null {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    const timestamp = value as { toMillis?: () => number; seconds?: number };
    if (typeof timestamp.toMillis === "function") {
      const parsed = timestamp.toMillis();
      return Number.isFinite(parsed) ? parsed : null;
    }
    if (typeof timestamp.seconds === "number" && Number.isFinite(timestamp.seconds)) {
      return timestamp.seconds * 1000;
    }
  }
  return null;
}

/** Legacy recovered rows use updatedAt, which recovery already set to its completion time. */
export function isRecoveredDraftRestoreWindowOpen(
  submission: Pick<
    SubmissionRecord,
    "recoveredFromDraft" | "recoveredAt" | "updatedAt"
  >,
  now = Date.now()
): boolean {
  if (submission.recoveredFromDraft !== true) return false;
  const recoveredAt =
    timestampToMillis(submission.recoveredAt) ??
    timestampToMillis(submission.updatedAt);
  // Preserve the recovery option if a legacy record has no usable timestamp.
  if (recoveredAt === null) return true;
  return now < recoveredAt + RECOVERED_DRAFT_RESTORE_WINDOW_MS;
}
