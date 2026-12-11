/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { QuestionnaireAnswers } from "../types/questionnaire.ts";

export const CURRENT_QUESTIONNAIRE_VERSION = 2;

/**
 * Internal step IDs remain stable because photo upload targets, saved progress,
 * and resume links still use them. These retired steps are skipped in v2.
 */
export const REMOVED_QUESTION_STEPS = [3, 4, 6, 7, 8] as const;
const REMOVED_STEP_SET = new Set<number>(REMOVED_QUESTION_STEPS);

export const LEGACY_QUESTION_STEPS = Array.from(
  { length: 27 },
  (_, index) => index + 1,
);

export const VISIBLE_QUESTION_STEPS = LEGACY_QUESTION_STEPS.filter(
  (step) => !REMOVED_STEP_SET.has(step),
);

export const TOTAL_VISIBLE_QUESTION_STEPS = VISIBLE_QUESTION_STEPS.length;

export function isLegacyQuestionnaire(
  answers: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): boolean {
  return (answers.questionnaireVersion ?? 1) < CURRENT_QUESTIONNAIRE_VERSION;
}

export function getQuestionSteps(
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): readonly number[] {
  return answers && isLegacyQuestionnaire(answers)
    ? LEGACY_QUESTION_STEPS
    : VISIBLE_QUESTION_STEPS;
}

export function getVisibleQuestionCount(
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  return getQuestionSteps(answers).length;
}

export function getVisibleQuestionNumber(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  const visibleIndex = getQuestionSteps(answers).indexOf(internalStep);
  return visibleIndex >= 0 ? visibleIndex + 1 : 0;
}

export function normalizeToVisibleQuestionStep(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  if (internalStep >= 28) return 28;
  const visibleSteps = getQuestionSteps(answers);
  return (
    visibleSteps.find((step) => step >= Math.max(1, internalStep)) ?? 28
  );
}

export function getNextVisibleQuestionStep(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  return getQuestionSteps(answers).find((step) => step > internalStep) ?? 28;
}

export function getPreviousVisibleQuestionStep(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  const visibleSteps = getQuestionSteps(answers);
  return (
    [...visibleSteps]
      .reverse()
      .find((step) => step < internalStep) ?? 0
  );
}
