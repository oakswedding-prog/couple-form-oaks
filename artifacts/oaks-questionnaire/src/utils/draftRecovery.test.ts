/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import type { DraftRecord, QuestionnaireAnswers } from "../types/questionnaire.ts";
import {
  buildRecoveredDraftCompletenessNote,
  countVisibleAnsweredSteps,
  detectIncompletePartnerForRecovery,
  formatSubmissionCoupleNames,
  prepareRecoveredDraftMetadata,
} from "./draftRecovery.ts";
import {
  getSubmissionAttentionReasons,
  getSubmissionDeliveryState,
} from "../lib/submissions.ts";

function makeBlankAnswers(overrides: Partial<QuestionnaireAnswers> = {}): QuestionnaireAnswers {
  return {
    partner1: "",
    partner2: "",
    weddingDate: "",
    phone: "",
    email: "",
    questionnaireVersion: 3,
    q1_calls: { aCallsB: "", bCallsA: "" },
    q2_workPassion: { partnerA: "", partnerB: "" },
    q3_firstMeet: "",
    q4_firstImpression: { partnerA: "", partnerB: "" },
    q5_threeWords: ["", "", ""],
    q6_activities: { selected: [], other: "" },
    q7_loveMost: { partnerA: "", partnerB: "" },
    q8_funnyStory: "",
    q9_proposal: { choice: "", story: "" },
    q10_people: { familyMembers: [], treeNotes: "" },
    q11_filmFeel: { selected: [], other: "" },
    q12_aesthetic: { notes: "", links: [], images: [] },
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
    q23_oneLastThing: { notes: "", images: [] },
    ...overrides,
  };
}

test("step-1 and 0/24 separate drafts recover cleanly with neutral completeness note and no invented values", () => {
  const blankDraft: DraftRecord = {
    id: "draft_token_pranav_isha_123456",
    submissionId: "sub_pranav_isha",
    ownerUid: "uid_1",
    status: "draft",
    fillMode: "separate",
    partnerProgress: {
      partnerA: { done: false, answeredCount: 0 },
      partnerB: { done: false, answeredCount: 0 },
    },
    currentStep: 1,
    furthestStep: 1,
    partner1: "Pranav",
    partner2: "Isha",
    weddingDate: "",
    phone: "",
    email: "",
    answers: makeBlankAnswers({ partner1: "Pranav", partner2: "Isha", fillMode: "separate" }),
    createdAt: "2026-11-27T04:40:55.474Z",
    updatedAt: "2026-12-19T05:05:02.827Z",
  };

  const counts = countVisibleAnsweredSteps(blankDraft.answers);
  assert.equal(counts.answeredCount, 0);
  assert.ok(counts.totalSteps > 0);

  const meta = prepareRecoveredDraftMetadata(blankDraft, blankDraft.answers);
  assert.equal(meta.partner1, "Pranav");
  assert.equal(meta.partner2, "Isha");
  assert.equal(meta.email, "");
  assert.equal(meta.phone, "");
  assert.equal(meta.weddingDate, "");
  assert.equal(meta.fillMode, "separate");
  assert.equal(
    meta.recoveryCompletenessNote,
    `Incomplete: 0 of ${counts.totalSteps} steps answered`
  );
  assert.equal(meta.submittedIncompletePartner, undefined);

  // An incomplete recovered draft with a valid number and no failed photos/emails
  // must show Submitted, NOT red Needs attention.
  const recoveredRecord = {
    id: "sub_pranav_isha",
    displayId: "#024",
    sequenceNumber: 24,
    status: "new" as const,
    recoveredFromDraft: true,
    recoveryCompletenessNote: meta.recoveryCompletenessNote,
    answers: blankDraft.answers,
    photoStatuses: {},
  };
  assert.deepEqual(getSubmissionAttentionReasons(recoveredRecord, []), []);
  assert.equal(getSubmissionDeliveryState(recoveredRecord, []), "submitted");
});

test("separate-phones recovery marks Sent without [name]'s part when only one partner answered", () => {
  const answers = makeBlankAnswers({
    partner1: "Muskan",
    partner2: "Sachin",
    fillMode: "separate",
    q3_firstMeet: "Met in college",
  });
  const result = detectIncompletePartnerForRecovery(answers, "separate", {
    partnerA: { done: false, answeredCount: 0 },
    partnerB: { done: true, answeredCount: 12 },
  });
  assert.equal(result.submittedIncompletePartner, "Muskan");
});

test("empty couple names are never invented as Partner 1 / Partner 2", () => {
  assert.equal(formatSubmissionCoupleNames("", ""), "Not provided");
  assert.equal(formatSubmissionCoupleNames("Rohit", ""), "Rohit & Not provided");
  assert.equal(formatSubmissionCoupleNames("", "Shamila"), "Not provided & Shamila");
  assert.equal(formatSubmissionCoupleNames("Rohit", "Shamila"), "Rohit & Shamila");

  const answers = makeBlankAnswers();
  const note = buildRecoveredDraftCompletenessNote(answers);
  assert.match(note || "", /^Incomplete: 0 of \d+ steps answered$/);
});
