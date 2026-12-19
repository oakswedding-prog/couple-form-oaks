/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  getRecoveredDraftRestoreError,
  isRecoveredDraftRestoreWindowOpen,
  RECOVERED_DRAFT_RESTORE_WINDOW_MS,
} from "./recoveredDraftRestore.ts";

const submission = {
  id: "sub_recovered_1",
  resumeToken: "resume-token-123",
  recoveredFromDraft: true,
  ownerUid: "owner-1",
} as const;

const draft = {
  id: "resume-token-123",
  submissionId: "sub_recovered_1",
  ownerUid: "owner-1",
  status: "submitted",
} as const;

test("allows returning the matching unnumbered recovered submission to unfinished", () => {
  assert.equal(getRecoveredDraftRestoreError(submission, draft), null);
});

test("refuses unrelated, numbered, missing, changed, or mismatched records", () => {
  assert.match(
    getRecoveredDraftRestoreError({ ...submission, recoveredFromDraft: false }, draft) || "",
    /Only submissions recovered/
  );
  assert.match(
    getRecoveredDraftRestoreError({ ...submission, displayId: "#025" }, draft) || "",
    /has a number/
  );
  assert.match(getRecoveredDraftRestoreError(submission, null) || "", /could not be found/);
  assert.match(
    getRecoveredDraftRestoreError(submission, { ...draft, status: "draft" }) || "",
    /no longer marked as submitted/
  );
  assert.match(
    getRecoveredDraftRestoreError(submission, { ...draft, submissionId: "different" }) || "",
    /does not match/
  );
});

test("keeps the restore option for one hour from recovery and then hides it", () => {
  const recoveredAt = Date.parse("2026-12-19T04:00:00.000Z");
  const row = { recoveredFromDraft: true, recoveredAt: "2026-12-19T04:00:00.000Z" };

  assert.equal(
    isRecoveredDraftRestoreWindowOpen(
      row,
      recoveredAt + RECOVERED_DRAFT_RESTORE_WINDOW_MS - 1
    ),
    true
  );
  assert.equal(
    isRecoveredDraftRestoreWindowOpen(
      row,
      recoveredAt + RECOVERED_DRAFT_RESTORE_WINDOW_MS
    ),
    false
  );
});

test("uses the old recovery update time for existing rows and preserves rows with no timestamp", () => {
  const recoveredAt = Date.parse("2026-12-19T04:00:00.000Z");

  assert.equal(
    isRecoveredDraftRestoreWindowOpen(
      { recoveredFromDraft: true, updatedAt: "2026-12-19T04:30:00.000Z" },
      recoveredAt + 60 * 60 * 1000
    ),
    true
  );
  assert.equal(
    isRecoveredDraftRestoreWindowOpen({ recoveredFromDraft: true }, recoveredAt),
    true
  );
  assert.equal(
    isRecoveredDraftRestoreWindowOpen(
      { recoveredFromDraft: false, updatedAt: "2026-12-19T04:00:00.000Z" },
      recoveredAt
    ),
    false
  );
});
