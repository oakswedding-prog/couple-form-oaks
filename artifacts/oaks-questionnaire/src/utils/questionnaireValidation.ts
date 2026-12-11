/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { QuestionnaireAnswers } from "../types/questionnaire.ts";
import {
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";
import { getGroupedWardrobe } from "./wardrobe.ts";
import { getGroupedDecorEvents } from "./decorEvents.ts";
import { usesNewRequirements } from "../config/questionnaireRequirements.ts";
import {
  checkCouplePhoto,
  checkReferences,
  checkDecorEvents,
  checkVipSide,
  checkWardrobeSide,
  combineChecks,
} from "./requirements.ts";
import { isValidWebUrl } from "./webLinks.ts";

export const MANDATORY_QUESTION_STEPS: readonly number[] = [
  1, 2, 10, 11, 12, 13, 14, 15, 16, 18, 20, 21, 22, 25, 26,
];
const LEGACY_MANDATORY_QUESTION_STEPS = [
  ...MANDATORY_QUESTION_STEPS,
  3,
  6,
  7,
];

export const Q11_REQUIRED_SELECTIONS = 3;
export const Q11_MAX_SELECTIONS = 3;

export const Q15_MIN_SELECTIONS = 1;
export const Q15_MAX_SELECTIONS = 3;
export const MOMENTS_MAX_SELECTIONS = 4;

const PHASE_TWO_MANDATORY_QUESTION_STEPS = [
  ...MANDATORY_QUESTION_STEPS,
  30,
];

function getMandatorySteps(answers: QuestionnaireAnswers): readonly number[] {
  if (isLegacyQuestionnaire(answers)) return LEGACY_MANDATORY_QUESTION_STEPS;
  return isPhaseTwoQuestionnaire(answers)
    ? PHASE_TWO_MANDATORY_QUESTION_STEPS
    : MANDATORY_QUESTION_STEPS;
}

export function isQuestionMandatory(
  step: number,
  answers?: QuestionnaireAnswers,
): boolean {
  return (
    (answers ? getMandatorySteps(answers) : MANDATORY_QUESTION_STEPS).includes(step)
  );
}

export function isPrimaryContactComplete(
  pc: QuestionnaireAnswers["primaryContact"] | undefined
): boolean {
  if (!pc || !pc.role) return false;
  if (
    pc.role === "Someone else" &&
    (!pc.side || !(pc.designation?.trim() || pc.gender))
  ) {
    return false;
  }
  return pc.name.trim().length > 0 && pc.phone.trim().length > 0;
}

/**
 * Toggles an option inside a multi-select array with an upper cap.
 * Already-selected options can always be unchecked (even if an existing draft
 * exceeds `maxSelections`). New options are ignored once `current.length >= maxSelections`.
 */
export function toggleMultiSelectWithMax(
  current: string[] | undefined,
  option: string,
  maxSelections: number
): string[] {
  const list = Array.isArray(current) ? current : [];
  if (list.includes(option)) {
    return list.filter((item) => item !== option);
  }
  if (list.length >= maxSelections) {
    return list;
  }
  return [...list, option];
}

export interface StepValidationResult {
  isMandatory: boolean;
  isComplete: boolean;
  missingMessage: string | null;
  /** Optional small counter shown under Continue, e.g. "2 of 5 people added". */
  progress?: string | null;
}

export function validateQuestionStep(
  step: number,
  answers: QuestionnaireAnswers
): StepValidationResult {
  const mandatory = isQuestionMandatory(step, answers);
  if (!mandatory) {
    return { isMandatory: false, isComplete: true, missingMessage: null };
  }

  switch (step) {
    case 1: {
      const legacy = isLegacyQuestionnaire(answers);
      const nicknamesComplete = Boolean(
        answers.q1_calls?.aCallsB?.trim() &&
          answers.q1_calls?.bCallsA?.trim()
      );
      if (usesNewRequirements(answers)) {
        if (legacy && !nicknamesComplete) {
          return {
            isMandatory: true,
            isComplete: false,
            missingMessage: "Enter nicknames for both partners to continue",
          };
        }
        const photo = checkCouplePhoto(answers);
        return {
          isMandatory: true,
          isComplete: photo.complete,
          missingMessage: photo.message,
          progress: photo.progress,
        };
      }
      if (legacy) {
        return {
          isMandatory: true,
          isComplete: nicknamesComplete,
          missingMessage: nicknamesComplete
            ? null
            : "Enter nicknames for both partners to continue",
        };
      }
      return {
        isMandatory: true,
        isComplete: true,
        missingMessage: null,
      };
    }
    case 3: {
      const ok =
        !isLegacyQuestionnaire(answers) ||
        Boolean(answers.q3_firstMeet?.trim());
      return {
        isMandatory: mandatory,
        isComplete: ok,
        missingMessage: ok ? null : "Share how you first met to continue",
      };
    }
    case 6: {
      const ok =
        !isLegacyQuestionnaire(answers) ||
        (answers.q6_activities?.selected?.length || 0) > 0 ||
        Boolean(answers.q6_activities?.other?.trim());
      return {
        isMandatory: mandatory,
        isComplete: ok,
        missingMessage: ok ? null : "Select or enter an activity to continue",
      };
    }
    case 7: {
      const ok =
        !isLegacyQuestionnaire(answers) ||
        Boolean(
          answers.q7_loveMost?.partnerA?.trim() &&
            answers.q7_loveMost?.partnerB?.trim()
        );
      return {
        isMandatory: mandatory,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Fill in what you love about each other to continue",
      };
    }
    case 2: {
      const ok = Boolean(
        answers.q2_workPassion?.partnerA?.trim() &&
          answers.q2_workPassion?.partnerB?.trim()
      );
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Fill in work & passions for both partners to continue",
      };
    }
    case 10: {
      const both = combineChecks(
        checkVipSide(answers, "partnerA"),
        checkVipSide(answers, "partnerB")
      );
      return {
        isMandatory: true,
        isComplete: both.complete,
        missingMessage: both.message,
        progress: both.progress,
      };
    }
    case 11: {
      const count = answers.q11_filmFeel?.selected?.length || 0;
      const ok = count === Q11_REQUIRED_SELECTIONS;
      let missingMessage: string | null = null;
      if (count < Q11_REQUIRED_SELECTIONS) {
        missingMessage = `Select 3 styles to continue (${count}/${Q11_REQUIRED_SELECTIONS})`;
      } else if (count > Q11_MAX_SELECTIONS) {
        missingMessage = `Keep only 3 styles selected to continue (${count}/${Q11_MAX_SELECTIONS})`;
      }
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage,
      };
    }
    case 12: {
      if (usesNewRequirements(answers)) {
        const refs = checkReferences(answers);
        return {
          isMandatory: true,
          isComplete: refs.complete,
          missingMessage: refs.message,
          progress: refs.progress,
        };
      }
      const ok =
        (answers.q12_references?.links?.length || 0) > 0 ||
        (answers.q12_references?.images?.length || 0) > 0 ||
        (isLegacyQuestionnaire(answers) &&
          Boolean(answers.q12_references?.notes?.trim()));
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : isLegacyQuestionnaire(answers)
            ? "Add a reference link, photo, or note to continue"
            : "Add a reference link or image to continue",
      };
    }
    case 13: {
      if (usesNewRequirements(answers)) {
        const both = combineChecks(
          checkWardrobeSide(answers, "partnerA"),
          checkWardrobeSide(answers, "partnerB")
        );
        return {
          isMandatory: true,
          isComplete: both.complete,
          missingMessage: both.message,
          progress: both.progress,
        };
      }
      const groupedWardrobe = getGroupedWardrobe(answers);
      const ok = groupedWardrobe.hasAnyNotes;
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Add outfit notes for either partner to continue",
      };
    }
    case 14: {
      if (usesNewRequirements(answers)) {
        const decor = checkDecorEvents(answers);
        return {
          isMandatory: true,
          isComplete: decor.complete,
          missingMessage: decor.message,
          progress: decor.progress,
        };
      }
      const groupedDecor = getGroupedDecorEvents(answers);
      const ok = groupedDecor.hasAnyContent;
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Add a decor link, photo, or note to any event to continue",
      };
    }
    case 15: {
      const count = answers.q13_tone?.selected?.length || 0;
      const ok = count >= Q15_MIN_SELECTIONS && count <= Q15_MAX_SELECTIONS;
      let missingMessage: string | null = null;
      if (count < Q15_MIN_SELECTIONS) {
        missingMessage = "Select 1 to 3 tones to continue";
      } else if (count > Q15_MAX_SELECTIONS) {
        missingMessage = `Keep at most 3 tones selected to continue (${count}/${Q15_MAX_SELECTIONS})`;
      }
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage,
      };
    }
    case 16: {
      const selectedCount = answers.q14_moments?.selected?.length || 0;
      const hasAny = selectedCount > 0 || Boolean(answers.q14_moments?.other?.trim());
      const overLimit = isPhaseTwoQuestionnaire(answers) &&
        selectedCount > MOMENTS_MAX_SELECTIONS;
      const ok = hasAny && !overLimit;
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : overLimit
            ? `Choose no more than ${MOMENTS_MAX_SELECTIONS} moments to continue`
            : "Select or enter a wedding moment to continue",
      };
    }
    case 18: {
      const ok = Boolean(answers.q16_nonNegotiables?.trim());
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Share your non-negotiables to continue",
      };
    }
    case 20: {
      const ok = Boolean(answers.q18_cameraVersatility?.trim());
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok ? null : "Select an option to continue",
      };
    }
    case 21: {
      const ok = Boolean(answers.choosingOaks?.trim());
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Share what drew you to OAKS Wedding to continue",
      };
    }
    case 22: {
      const ok = Boolean(answers.q20_guidanceComfort?.trim());
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok
          ? null
          : "Select a guidance preference to continue",
      };
    }
    case 25: {
      const ok = isPrimaryContactComplete(answers.primaryContact);
      let missingMessage: string | null = null;
      if (!ok) {
        const pc = answers.primaryContact;
        missingMessage = !pc?.role
          ? "Select a primary contact to continue"
          : pc?.role === "Someone else" &&
            (!pc?.side || !(pc?.designation?.trim() || pc?.gender))
          ? "Select side, enter role designation & fill contact details"
          : "Enter contact name & phone number to continue";
      }
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage,
      };
    }
    case 26: {
      const ok = Boolean(answers.loveStoryNarrative?.trim());
      return {
        isMandatory: true,
        isComplete: ok,
        missingMessage: ok ? null : "Share your story to continue",
      };
    }
    case 30: {
      const decorator = answers.vendorForm?.weddingDecorator;
      const complete = Boolean(
        decorator?.notApplicable ||
          (decorator?.businessName?.trim() &&
            decorator?.contactNumber?.trim() &&
            decorator?.instagramUrl?.trim() &&
            isValidWebUrl(decorator.instagramUrl))
      );
      return {
        isMandatory: true,
        isComplete: complete,
        missingMessage: complete
          ? null
          : "Add the wedding decorator's details or mark Not hired yet / Not applicable",
      };
    }
    default:
      return { isMandatory: false, isComplete: true, missingMessage: null };
  }
}

export function getMissingMandatoryQuestions(
  answers: QuestionnaireAnswers
): number[] {
  const requiredSteps = getMandatorySteps(answers);
  return requiredSteps.filter(
    (step) => !validateQuestionStep(step, answers).isComplete
  );
}
