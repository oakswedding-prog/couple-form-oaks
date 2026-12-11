/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test, { describe } from "node:test";
import assert from "node:assert/strict";
import type { QuestionnaireAnswers } from "../types/questionnaire.ts";
import {
  CURRENT_QUESTIONNAIRE_VERSION,
  PHASE_ONE_QUESTIONNAIRE_VERSION,
  getNextVisibleQuestionStep,
  getPreviousVisibleQuestionStep,
  getQuestionSteps,
  getVisibleQuestionCount,
  getVisibleQuestionNumber,
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";
import { CURRENT_REQUIREMENTS_VERSION } from "../config/questionnaireRequirements.ts";
import {
  MOMENTS_MAX_SELECTIONS,
  isQuestionMandatory,
  validateQuestionStep,
} from "./questionnaireValidation.ts";
import {
  getOverlayFieldKeyForStep,
  isQuestionAnsweredForPartner,
} from "./splitModeHelpers.ts";
import { createInitialAnswers, sanitizeAnswers } from "./answerSanitization.ts";
import { synthesizeEditorialBrief } from "./editorialBriefGenerator.ts";
import {
  parseCheatSheetDocument,
  synthesizeCheatSheet,
} from "./cheatSheetGenerator.ts";

function createPhaseTwoSampleAnswers(
  overrides: Partial<QuestionnaireAnswers> = {}
): QuestionnaireAnswers {
  return {
    ...createInitialAnswers(),
    questionnaireVersion: CURRENT_QUESTIONNAIRE_VERSION,
    requirementsVersion: CURRENT_REQUIREMENTS_VERSION,
    partner1: "Ananya",
    partner2: "Kabir",
    weddingDate: "2027-02-14",
    phone: "+91 98765 43210",
    email: "ananya.kabir@example.com",
    couplePhotoUrl: "photos/couple.jpg",
    coupleAddress: "42 Indiranagar 100ft Road, Bengaluru",
    partnerInstagrams: {
      partnerA: "https://instagram.com/ananya.studio",
      partnerB: "https://instagram.com/kabir.creates",
    },
    loveStoryNarrative: "Met during a monsoon pottery workshop in Goa.",
    q12_references: {
      links: ["https://pinterest.com/oaks/board"],
      videoLinks: ["https://vimeo.com/123456789"],
      images: ["photos/r1.jpg", "photos/r2.jpg", "photos/r3.jpg"],
      notes: "",
    },
    filmSongPreferences: "Warm acoustic indie and classic Malayalam melodies.",
    wardrobeEvents: [
      {
        id: "wardrobe_wedding",
        name: "Wedding",
        partnerA: {
          designerName: "Raw Mango",
          designerInstagramUrl: "https://instagram.com/raw_mango",
          storeName: "Raw Mango Bengaluru",
          storeInstagramUrl: "https://instagram.com/raw_mango_blr",
        },
        partnerB: {
          designerName: "Anita Dongre",
          designerInstagramUrl: "https://instagram.com/anitadongre",
          storeName: "",
          storeInstagramUrl: "",
        },
      },
    ],
    q14_moments: {
      selected: ["Vows", "First look", "Parents' reactions", "Reception entry"],
      other: "",
    },
    q15_avoidShooting: "Avoid harsh posed group shots during dinner.",
    vendorForm: {
      weddingDecorator: {
        businessName: "Marigold & Fern",
        instagramUrl: "https://instagram.com/marigoldandfern",
        contactNumber: "+91 98000 11223",
        notApplicable: false,
      },
      makeupArtist: {
        businessName: "Glow by Tara",
        instagramUrl: "https://instagram.com/glowbytara",
        contactNumber: "+91 98000 44556",
        notApplicable: false,
      },
    },
    ...overrides,
  };
}

describe("Phase 2 (v3) questionnaire flow and backward compatibility", () => {
  test("v3 has 24 visible steps with story after Q1, songs after film feel, and vendor form last", () => {
    const v3 = createPhaseTwoSampleAnswers();
    const v2 = createPhaseTwoSampleAnswers({
      questionnaireVersion: PHASE_ONE_QUESTIONNAIRE_VERSION,
    });
    const v1 = createPhaseTwoSampleAnswers({ questionnaireVersion: 1 });

    assert.equal(isPhaseTwoQuestionnaire(v3), true);
    assert.equal(isPhaseTwoQuestionnaire(v2), false);
    assert.equal(isLegacyQuestionnaire(v1), true);

    assert.equal(getVisibleQuestionCount(v3), 24);
    assert.equal(getVisibleQuestionCount(v2), 22);
    assert.equal(getVisibleQuestionCount(v1), 27);

    // Story (step 26) is Q2 right after Couple photo (step 1)
    assert.equal(getVisibleQuestionNumber(1, v3), 1);
    assert.equal(getVisibleQuestionNumber(26, v3), 2);
    assert.equal(getNextVisibleQuestionStep(1, v3), 26);
    assert.equal(getPreviousVisibleQuestionStep(26, v3), 1);

    // Song preferences (step 31) follows Film feel (step 11)
    assert.equal(getNextVisibleQuestionStep(11, v3), 31);
    assert.equal(getNextVisibleQuestionStep(31, v3), 12);

    // Vendor form (step 30) is the final question (Q24)
    assert.equal(getVisibleQuestionNumber(30, v3), 24);
    assert.equal(getQuestionSteps(v3).at(-1), 30);
    assert.equal(getNextVisibleQuestionStep(27, v3), 30);
    assert.equal(getNextVisibleQuestionStep(30, v3), 28);
  });

  test("v3 enforces 4-moment cap on step 16 and required decorator on step 30 without affecting v2/v1", () => {
    const v3TooManyMoments = createPhaseTwoSampleAnswers({
      q14_moments: {
        selected: ["A", "B", "C", "D", "E"],
        other: "",
      },
    });
    assert.equal(MOMENTS_MAX_SELECTIONS, 4);
    assert.equal(validateQuestionStep(16, v3TooManyMoments).isComplete, false);

    const v3FourMoments = createPhaseTwoSampleAnswers();
    assert.equal(validateQuestionStep(16, v3FourMoments).isComplete, true);

    // v2 does not enforce the 4-moment cap or vendor form requirement
    const v2Draft = createPhaseTwoSampleAnswers({
      questionnaireVersion: PHASE_ONE_QUESTIONNAIRE_VERSION,
      q14_moments: { selected: ["A", "B", "C", "D", "E"], other: "" },
      vendorForm: {},
    });
    assert.equal(validateQuestionStep(16, v2Draft).isComplete, true);
    assert.equal(isQuestionMandatory(30, v2Draft), false);
    assert.equal(validateQuestionStep(30, v2Draft).isComplete, true);

    // v3 requires decorator details or Not Applicable
    const v3MissingDecorator = createPhaseTwoSampleAnswers({ vendorForm: {} });
    assert.equal(isQuestionMandatory(30, v3MissingDecorator), true);
    assert.equal(validateQuestionStep(30, v3MissingDecorator).isComplete, false);

    const v3NotApplicableDecorator = createPhaseTwoSampleAnswers({
      vendorForm: {
        weddingDecorator: {
          businessName: "",
          instagramUrl: "",
          contactNumber: "",
          notApplicable: true,
        },
      },
    });
    assert.equal(validateQuestionStep(30, v3NotApplicableDecorator).isComplete, true);

    const v3CompleteDecorator = createPhaseTwoSampleAnswers();
    assert.equal(validateQuestionStep(30, v3CompleteDecorator).isComplete, true);
  });

  test("step 17 uses avoid-only field in v3 and preserves legacy capture/avoid in v1/v2", () => {
    const v3 = createPhaseTwoSampleAnswers({
      q15_captureAvoid: { definitelyCapture: "", pleaseAvoid: "" },
      q15_avoidShooting: "Skip crowded table shots.",
    });
    assert.equal(getOverlayFieldKeyForStep(17, v3), "q15_avoidShooting");
    assert.equal(isQuestionAnsweredForPartner(17, v3, "partnerA"), true);
    assert.equal(isQuestionAnsweredForPartner(31, v3, "partnerA"), true);

    const v2 = createPhaseTwoSampleAnswers({
      questionnaireVersion: PHASE_ONE_QUESTIONNAIRE_VERSION,
      q15_captureAvoid: {
        definitelyCapture: "Grandmother's blessing",
        pleaseAvoid: "",
      },
      q15_avoidShooting: "",
    });
    assert.equal(getOverlayFieldKeyForStep(17, v2), "q15_captureAvoid");
    assert.equal(isQuestionAnsweredForPartner(17, v2, "partnerA"), true);
    assert.equal(isQuestionAnsweredForPartner(31, v2, "partnerA"), false);
  });

  test("sanitizeAnswers preserves v3 fields and never silently upgrades legacy or v2 versions", () => {
    const legacySanitized = sanitizeAnswers({ partner1: "A", partner2: "B" });
    assert.equal(legacySanitized.questionnaireVersion, 1);

    const v2Sanitized = sanitizeAnswers({
      partner1: "A",
      partner2: "B",
      questionnaireVersion: 2,
    });
    assert.equal(v2Sanitized.questionnaireVersion, 2);

    const v3Sanitized = sanitizeAnswers(createPhaseTwoSampleAnswers());
    assert.equal(v3Sanitized.questionnaireVersion, 3);
    assert.equal(v3Sanitized.coupleAddress, "42 Indiranagar 100ft Road, Bengaluru");
    assert.equal(
      v3Sanitized.partnerInstagrams?.partnerA,
      "https://instagram.com/ananya.studio"
    );
    assert.deepEqual(v3Sanitized.q12_references.videoLinks, [
      "https://vimeo.com/123456789",
    ]);
    assert.equal(v3Sanitized.wardrobeEvents?.length, 1);
    assert.equal(
      v3Sanitized.q15_avoidShooting,
      "Avoid harsh posed group shots during dinner."
    );
    assert.equal(
      v3Sanitized.filmSongPreferences,
      "Warm acoustic indie and classic Malayalam melodies."
    );
    assert.equal(v3Sanitized.vendorForm?.weddingDecorator?.businessName, "Marigold & Fern");
  });

  test("Editorial Brief and Shoot Day Cheat Sheet include all Phase 2 details for v3 submissions", () => {
    const v3 = createPhaseTwoSampleAnswers();
    const brief = synthesizeEditorialBrief(v3);

    assert.ok(brief.includes("EDITORIAL CREATIVE BRIEF — ALL 24 QUESTIONS"));
    assert.ok(brief.includes("42 Indiranagar 100ft Road, Bengaluru"));
    assert.ok(brief.includes("https://instagram.com/ananya.studio"));
    assert.ok(brief.includes("https://vimeo.com/123456789"));
    assert.ok(brief.includes("Warm acoustic indie and classic Malayalam melodies"));
    assert.ok(brief.includes("Raw Mango"));
    assert.ok(brief.includes("Avoid harsh posed group shots during dinner"));
    assert.ok(brief.includes("Marigold & Fern"));
    assert.ok(brief.includes("Glow by Tara"));

    const cheatSheet = synthesizeCheatSheet(v3);
    assert.ok(cheatSheet.includes("07 — COUPLE CONTACTS & VENDORS"));
    assert.ok(cheatSheet.includes("42 Indiranagar 100ft Road, Bengaluru"));
    assert.ok(cheatSheet.includes("Marigold & Fern"));
    assert.ok(cheatSheet.includes("Avoid harsh posed group shots during dinner"));

    const parsed = parseCheatSheetDocument(cheatSheet, v3.partner1, v3.partner2, v3);
    assert.ok(
      parsed.coupleContacts.some((line) => line.includes("42 Indiranagar 100ft Road"))
    );
    assert.ok(
      parsed.vendorContacts.some((line) => line.includes("Marigold & Fern"))
    );
  });
});
