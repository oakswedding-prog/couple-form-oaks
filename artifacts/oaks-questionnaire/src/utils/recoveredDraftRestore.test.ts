/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import { getRecoveredDraftRestoreError } from "./recoveredDraftRestore.ts";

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
