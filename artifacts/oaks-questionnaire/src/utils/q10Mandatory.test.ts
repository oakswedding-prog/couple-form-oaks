import test from "node:test";
import assert from "node:assert/strict";
import { createInitialAnswers } from "./answerSanitization.ts";
import {
  getMissingMandatoryQuestions,
  validateQuestionStep,
} from "./questionnaireValidation.ts";
import {
  buildMissingSummaryForPartner,
  validateQuestionStepForContext,
} from "./splitModeHelpers.ts";
import type { QuestionnaireAnswers } from "../types/questionnaire.ts";

function emptyDraft(version: number): QuestionnaireAnswers {
  return {
    ...createInitialAnswers(),
    questionnaireVersion: version,
    requirementsVersion: version,
    partner1: "Maya",
    partner2: "Leo",
    q10_people: { familyMembers: [], treeNotes: "" },
  };
}

test("Q10 family members, relationships, notes, and photos can all be omitted", () => {
  for (const version of [1, 2, 3]) {
    const draft = emptyDraft(version);
    assert.equal(validateQuestionStep(10, draft).isComplete, true);
    assert.deepEqual(getMissingMandatoryQuestions(draft), []);
    assert.equal(buildMissingSummaryForPartner(draft, "partnerA"), null);
    assert.equal(buildMissingSummaryForPartner(draft, "partnerB"), null);
    assert.equal(
      validateQuestionStepForContext(10, draft, "separate", "partnerA").isComplete,
      true
    );
    assert.equal(
      validateQuestionStepForContext(10, draft, "separate", "partnerB").isComplete,
      true
    );
  }
});
