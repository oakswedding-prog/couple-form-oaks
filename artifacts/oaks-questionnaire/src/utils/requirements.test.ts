import test from "node:test";
import assert from "node:assert/strict";
import { QUESTION_CONFIG } from "../config/splitMode.ts";
import { createInitialAnswers } from "./answerSanitization.ts";
import {
  getMissingMandatoryQuestions,
  isQuestionMandatory,
  MANDATORY_QUESTION_STEPS,
  toggleMultiSelectWithMax,
  validateQuestionStep,
} from "./questionnaireValidation.ts";
import {
  buildMissingSummaryForPartner,
  validateQuestionStepForContext,
} from "./splitModeHelpers.ts";
import { getPhotoIssues, summarizePhotoIssues } from "./photoIssues.ts";
import type { QuestionnaireAnswers } from "../types/questionnaire.ts";

const steps = Array.from({ length: 30 }, (_, index) => index + 1);

function answers(version: number): QuestionnaireAnswers {
  return {
    ...createInitialAnswers(),
    questionnaireVersion: version,
    requirementsVersion: version,
    partner1: "Maya",
    partner2: "Leo",
  };
}

test("all questionnaire questions are optional across legacy, v2, and v3 drafts", () => {
  assert.deepEqual(MANDATORY_QUESTION_STEPS, []);
  assert.equal(QUESTION_CONFIG.some((question) => question.mandatory), false);

  for (const version of [1, 2, 3]) {
    const draft = answers(version);
    assert.deepEqual(getMissingMandatoryQuestions(draft), []);
    for (const step of steps) {
      assert.equal(isQuestionMandatory(step, draft), false, `step ${step}, v${version}`);
      assert.equal(
        validateQuestionStep(step, draft).isComplete,
        true,
        `step ${step}, v${version}`
      );
      assert.equal(
        validateQuestionStepForContext(step, draft, "separate", "partnerA").isComplete,
        true,
        `partner A step ${step}, v${version}`
      );
      assert.equal(
        validateQuestionStepForContext(step, draft, "separate", "partnerB").isComplete,
        true,
        `partner B step ${step}, v${version}`
      );
    }
    assert.equal(buildMissingSummaryForPartner(draft, "partnerA"), null);
    assert.equal(buildMissingSummaryForPartner(draft, "partnerB"), null);
  }
});

test("empty answers and empty optional photo sections can proceed to Send", () => {
  for (const version of [1, 2, 3]) {
    const draft = answers(version);
    const issues = getPhotoIssues(draft, "together", "partnerA", {
      entryLookup: () => undefined,
    });
    const summary = summarizePhotoIssues(issues, draft, {
      entryLookup: () => undefined,
    });
    assert.deepEqual(issues, []);
    assert.equal(summary.canSendNow, true);
    assert.equal(summary.blockingMissingRequired.length, 0);
  }
});

test("optional multi-select questions retain their maximum selection limits", () => {
  assert.deepEqual(toggleMultiSelectWithMax([], "one", 3), ["one"]);
  assert.deepEqual(toggleMultiSelectWithMax(["one", "two", "three"], "four", 3), [
    "one",
    "two",
    "three",
  ]);
  assert.equal(validateQuestionStep(11, answers(3)).isComplete, true);
  assert.equal(validateQuestionStep(15, answers(3)).isComplete, true);
});
