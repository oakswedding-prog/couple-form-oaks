/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { QuestionnaireAnswers } from "../types/questionnaire.ts";

export const PHASE_ONE_QUESTIONNAIRE_VERSION = 2;
export const CURRENT_QUESTIONNAIRE_VERSION = 3;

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

export const PHASE_ONE_QUESTION_STEPS = LEGACY_QUESTION_STEPS.filter(
  (step) => !REMOVED_STEP_SET.has(step),
);

/**
 * Stable internal IDs are deliberately independent from the Phase 2 display
 * order: the story moves after the couple photo, song preferences follow film
 * feel, and the vendor form is the final question.
 */
export const VISIBLE_QUESTION_STEPS = [
  1, 26, 2, 5, 9, 10, 11, 31, 12, 13, 14, 15,
  16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27, 30,
] as const;

export const TOTAL_VISIBLE_QUESTION_STEPS = VISIBLE_QUESTION_STEPS.length;

export function isLegacyQuestionnaire(
  answers: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): boolean {
  return (answers.questionnaireVersion ?? 1) <= 1;
}

export function isPhaseTwoQuestionnaire(
  answers: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): boolean {
  return (answers.questionnaireVersion ?? 1) >= CURRENT_QUESTIONNAIRE_VERSION;
}

export function getQuestionSteps(
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): readonly number[] {
  if (!answers || isLegacyQuestionnaire(answers)) return LEGACY_QUESTION_STEPS;
  if (isPhaseTwoQuestionnaire(answers)) return VISIBLE_QUESTION_STEPS;
  return PHASE_ONE_QUESTION_STEPS;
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
  const visibleSteps = getQuestionSteps(answers);
  if (internalStep === 28 || internalStep === 29) return 28;
  if (visibleSteps.includes(internalStep)) return internalStep;
  const nextStep = [...visibleSteps]
    .filter((step) => step >= Math.max(1, internalStep))
    .sort((a, b) => a - b)[0];
  return nextStep ?? 28;
}

export function getNextVisibleQuestionStep(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  const visibleSteps = getQuestionSteps(answers);
  const index = visibleSteps.indexOf(internalStep);
  return index >= 0 && index + 1 < visibleSteps.length
    ? visibleSteps[index + 1]
    : 28;
}

export function getPreviousVisibleQuestionStep(
  internalStep: number,
  answers?: Pick<QuestionnaireAnswers, "questionnaireVersion">,
): number {
  const visibleSteps = getQuestionSteps(answers);
  if (internalStep === 28) return visibleSteps[visibleSteps.length - 1] ?? 0;
  const index = visibleSteps.indexOf(internalStep);
  return index > 0 ? visibleSteps[index - 1] : 0;
}
