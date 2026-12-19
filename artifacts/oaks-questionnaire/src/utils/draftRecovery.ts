/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  DraftRecord,
  FillMode,
  PartnerProgressMap,
  QuestionnaireAnswers,
  SubmissionRecord,
} from "../types/questionnaire.ts";
import { getQuestionSteps } from "../config/questionnaireContent.ts";
import {
  buildMissingSummaryForPartner,
  getPartnerAnsweredCount,
  isQuestionAnsweredForPartner,
} from "./splitModeHelpers.ts";

/**
 * Counts how many visible questionnaire steps have any saved answer across the couple.
 * Always returns a non-negative count bounded by `totalSteps`.
 */
export function countVisibleAnsweredSteps(answers: QuestionnaireAnswers): {
  answeredCount: number;
  totalSteps: number;
} {
  const steps = getQuestionSteps(answers);
  let answeredCount = 0;
  for (const step of steps) {
    if (step === 1) {
      const hasStep1Answer = Boolean(
        answers.couplePhotoUrl?.trim() ||
          answers.coupleAddress?.trim() ||
          answers.q1_calls?.aCallsB?.trim() ||
          answers.q1_calls?.bCallsA?.trim() ||
          answers.partnerInstagrams?.partnerA?.trim() ||
          answers.partnerInstagrams?.partnerB?.trim()
      );
      if (hasStep1Answer) answeredCount++;
      continue;
    }
    if (
      isQuestionAnsweredForPartner(step, answers, "partnerA") ||
      isQuestionAnsweredForPartner(step, answers, "partnerB")
    ) {
      answeredCount++;
    }
  }
  return { answeredCount, totalSteps: steps.length };
}

/**
 * Builds a neutral completeness label for a recovered draft (never triggers Needs attention).
 * Returns undefined when every visible step has been answered.
 */
export function buildRecoveredDraftCompletenessNote(
  answers: QuestionnaireAnswers
): string | undefined {
  const { answeredCount, totalSteps } = countVisibleAnsweredSteps(answers);
  if (totalSteps <= 0 || answeredCount >= totalSteps) return undefined;
  return `Incomplete: ${answeredCount} of ${totalSteps} steps answered`;
}

/**
 * For separate-phones drafts where one partner has answered and the other has not,
 * returns the unfinished partner's stored name so "Sent without [name]'s part" is shown.
 * Never invents a name when none was stored.
 */
export function detectIncompletePartnerForRecovery(
  answers: QuestionnaireAnswers,
  fillMode: FillMode | undefined,
  partnerProgress: PartnerProgressMap | undefined
): {
  submittedIncompletePartner?: string;
  missingSummary?: string;
} {
  if (fillMode !== "separate") return {};
  const countA =
    typeof partnerProgress?.partnerA?.answeredCount === "number" &&
    partnerProgress.partnerA.answeredCount >= 0
      ? partnerProgress.partnerA.answeredCount
      : getPartnerAnsweredCount(answers, "partnerA");
  const countB =
    typeof partnerProgress?.partnerB?.answeredCount === "number" &&
    partnerProgress.partnerB.answeredCount >= 0
      ? partnerProgress.partnerB.answeredCount
      : getPartnerAnsweredCount(answers, "partnerB");
  const doneA = Boolean(partnerProgress?.partnerA?.done);
  const doneB = Boolean(partnerProgress?.partnerB?.done);

  const nameA = (answers.partner1 || "").trim();
  const nameB = (answers.partner2 || "").trim();

  if ((doneA || countA > 0) && !doneB && countB === 0 && nameB) {
    return {
      submittedIncompletePartner: nameB,
      missingSummary: buildMissingSummaryForPartner(answers, "partnerB") || undefined,
    };
  }
  if ((doneB || countB > 0) && !doneA && countA === 0 && nameA) {
    return {
      submittedIncompletePartner: nameA,
      missingSummary: buildMissingSummaryForPartner(answers, "partnerA") || undefined,
    };
  }
  return {};
}

/**
 * Returns a clean display title for a submission card without inventing placeholder names.
 */
export function formatSubmissionCoupleNames(
  partner1: string | undefined,
  partner2: string | undefined
): string {
  const p1 = (partner1 || "").trim();
  const p2 = (partner2 || "").trim();
  if (p1 && p2) return `${p1} & ${p2}`;
  if (p1) return `${p1} & Not provided`;
  if (p2) return `Not provided & ${p2}`;
  return "Not provided";
}

/**
 * Prepares the recovered submission payload from any draft, preserving all stored fields
 * as-is without inventing values or requiring completeness.
 */
export function prepareRecoveredDraftMetadata(draft: DraftRecord, answers: QuestionnaireAnswers): {
  partner1: string;
  partner2: string;
  weddingDate: string;
  phone: string;
  email: string;
  fillMode?: FillMode;
  partnerProgress?: PartnerProgressMap;
  participantUids?: string[];
  submittedIncompletePartner?: string;
  missingSummary?: string;
  recoveryCompletenessNote?: string;
} {
  const fillMode = draft.fillMode || answers.fillMode;
  const partner1 = (draft.partner1 || answers.partner1 || "").trim();
  const partner2 = (draft.partner2 || answers.partner2 || "").trim();
  const answersWithNames: QuestionnaireAnswers = {
    ...answers,
    partner1: partner1 || answers.partner1 || "",
    partner2: partner2 || answers.partner2 || "",
  };
  const separateInfo = detectIncompletePartnerForRecovery(
    answersWithNames,
    fillMode,
    draft.partnerProgress
  );
  return {
    partner1,
    partner2,
    weddingDate: (draft.weddingDate || answers.weddingDate || "").trim(),
    phone: (draft.phone || answers.phone || "").trim(),
    email: (draft.email || answers.email || "").trim(),
    ...(fillMode ? { fillMode } : {}),
    ...(draft.partnerProgress ? { partnerProgress: draft.partnerProgress } : {}),
    ...(Array.isArray(draft.participantUids) && draft.participantUids.length > 0
      ? { participantUids: draft.participantUids }
      : {}),
    ...separateInfo,
    recoveryCompletenessNote: buildRecoveredDraftCompletenessNote(answersWithNames),
  };
}

export function getSubmissionCompletenessNote(
  record: Partial<SubmissionRecord>
): string | undefined {
  if (!record.recoveredFromDraft) return undefined;
  if (typeof record.recoveryCompletenessNote === "string" && record.recoveryCompletenessNote.trim()) {
    return record.recoveryCompletenessNote.trim();
  }
  if (record.answers) {
    return buildRecoveredDraftCompletenessNote(record.answers);
  }
  return undefined;
}
