/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test, { describe } from "node:test";
import assert from "node:assert/strict";

import type { DraftRecord, FamilyMember, QuestionnaireAnswers } from "../types/questionnaire.ts";
import { CURRENT_REQUIREMENTS_VERSION } from "../config/questionnaireRequirements.ts";
import {
  countDraftsByMissingFilter,
  describeMissingPartnersForFilter,
  getDraftMissingFlags,
  matchesDraftMissingFilter,
} from "./draftFilters.ts";

function makePeople(side: "bride" | "groom", count: number): FamilyMember[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${side}_${i}`,
    name: `${side} person ${i + 1}`,
    relationship: "Sibling",
    side,
    mustCapture: false,
    photoUrl: `photos/${side}_${i}.jpg`,
  }));
}

function makeDraft(
  overrides: Partial<DraftRecord> & { answers?: Partial<QuestionnaireAnswers> } = {}
): DraftRecord {
  const answers: QuestionnaireAnswers = {
    requirementsVersion: CURRENT_REQUIREMENTS_VERSION,
    partner1: "Maya",
    partner2: "Leo",
    weddingDate: "2027-06-12",
    phone: "+91 98765 43210",
    email: "maya@example.com",
    couplePhotoUrl: "photos/couple.jpg",
    q1_calls: { aCallsB: "Lee", bCallsA: "Mimi" },
    q2_workPassion: { partnerA: "Design", partnerB: "Music" },
    q3_firstMeet: "Coffee shop",
    q4_firstImpression: { partnerA: "", partnerB: "" },
    q5_threeWords: ["Warm", "Calm", "Fun"],
    q6_activities: { selected: ["Travel"], other: "" },
    q7_loveMost: { partnerA: "Kindness", partnerB: "Humor" },
    q8_funnyStory: "",
    q9_proposal: { choice: "", story: "" },
    q10_people: {
      familyMembers: [...makePeople("bride", 5), ...makePeople("groom", 5)],
      treeNotes: "",
    },
    q11_filmFeel: { selected: ["Candid", "Warm", "Timeless"], other: "" },
    q12_references: {
      links: ["https://pinterest.com/board/oaks"],
      images: ["photos/r1.jpg", "photos/r2.jpg", "photos/r3.jpg"],
      notes: "",
    },
    wardrobe: {
      bride: {
        notes: "",
        links: ["https://pinterest.com/bride"],
        photos: ["photos/w1.jpg", "photos/w2.jpg", "photos/w3.jpg"],
      },
      groom: {
        notes: "",
        links: ["https://pinterest.com/groom"],
        photos: ["photos/g1.jpg", "photos/g2.jpg", "photos/g3.jpg"],
      },
    },
    decorEvents: [
      {
        id: "wedding",
        name: "Wedding",
        isLocked: true,
        links: ["https://pinterest.com/wedding"],
        images: ["photos/d1.jpg", "photos/d2.jpg", "photos/d3.jpg"],
        notes: "",
      },
      {
        id: "sangeet",
        name: "Sangeet",
        isLocked: false,
        links: ["https://pinterest.com/sangeet"],
        images: ["photos/s1.jpg", "photos/s2.jpg", "photos/s3.jpg"],
        notes: "",
      },
    ],
    q13_tone: { selected: ["Natural"], other: "" },
    q14_moments: { selected: ["Vows"], other: "" },
    q15_captureAvoid: { definitelyCapture: "", pleaseAvoid: "" },
    q16_nonNegotiables: "Clear vows audio",
    q17_emotional: "",
    q18_cameraVersatility: "Comfortable",
    choosingOaks: "Loved your films",
    q19_whatMattersMost: { selected: ["Family"], other: "" },
    q20_guidanceComfort: "Gentle direction",
    q21_comfortTips: { selected: [], notes: "" },
    q22_futureFeeling: "",
    primaryContact: {
      role: "Bride",
      side: "",
      designation: "",
      gender: "",
      name: "Maya",
      phone: "+91 98765 43210",
    },
    loveStoryNarrative: "Our story",
    q23_oneLastThing: { notes: "", images: [] },
    ...(overrides.answers || {}),
  };

  return {
    id: overrides.id || "draft_1",
    submissionId: overrides.submissionId || "sub_1",
    status: "draft",
    partner1: answers.partner1,
    partner2: answers.partner2,
    weddingDate: answers.weddingDate,
    phone: answers.phone,
    email: answers.email,
    currentStep: 12,
    furthestStep: 12,
    mandatoryRemaining: overrides.mandatoryRemaining ?? 0,
    fillMode: overrides.fillMode || "together",
    answers,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
  };
}

describe("Admin unfinished draft missing-detail filters", () => {
  test("unanswered optional details do not keep a draft from being ready to recover", () => {
    const readyDraft = makeDraft({ id: "ready", mandatoryRemaining: 0 });
    const missingCouplePhoto = makeDraft({
      id: "no_photo",
      mandatoryRemaining: 1,
      answers: { couplePhotoUrl: undefined },
    });
    const missingVipAndWardrobe = makeDraft({
      id: "sep_missing",
      fillMode: "separate",
      mandatoryRemaining: 2,
      answers: {
        q10_people: {
          familyMembers: [...makePeople("bride", 5), ...makePeople("groom", 2)],
          treeNotes: "",
        },
        wardrobe: {
          bride: {
            notes: "",
            links: ["https://pinterest.com/bride"],
            photos: ["photos/w1.jpg", "photos/w2.jpg", "photos/w3.jpg"],
          },
          groom: { notes: "", links: [], photos: [] },
        },
      },
    });
    const missingRefsAndDecor = makeDraft({
      id: "refs_decor",
      mandatoryRemaining: 2,
      answers: {
        q12_references: { links: [], images: ["photos/r1.jpg"], notes: "" },
        decorEvents: [
          {
            id: "wedding",
            name: "Wedding",
            isLocked: true,
            links: ["https://pinterest.com/wedding"],
            images: ["photos/d1.jpg", "photos/d2.jpg", "photos/d3.jpg"],
            notes: "",
          },
          {
            id: "sangeet",
            name: "Sangeet",
            isLocked: false,
            links: [],
            images: [],
            notes: "",
          },
        ],
      },
    });

    const drafts = [
      readyDraft,
      missingCouplePhoto,
      missingVipAndWardrobe,
      missingRefsAndDecor,
    ];
    const counts = countDraftsByMissingFilter(drafts);

    assert.deepEqual(counts, {
      all: 4,
      ready: 1,
      couple_photo: 1,
      vip_family: 1,
      references: 1,
      wardrobe: 1,
      decor: 1,
    });

    assert.equal(matchesDraftMissingFilter(readyDraft, "ready"), true);
    assert.equal(matchesDraftMissingFilter(missingCouplePhoto, "couple_photo"), true);
    assert.equal(matchesDraftMissingFilter(missingVipAndWardrobe, "vip_family"), true);
    assert.equal(matchesDraftMissingFilter(missingVipAndWardrobe, "wardrobe"), true);
    assert.equal(matchesDraftMissingFilter(missingRefsAndDecor, "references"), true);
    assert.equal(matchesDraftMissingFilter(missingRefsAndDecor, "decor"), true);
  });

  test("unanswered partner-owned details do not block either partner", () => {
    const separateDraft = makeDraft({
      fillMode: "separate",
      mandatoryRemaining: 2,
      answers: {
        q10_people: {
          familyMembers: [...makePeople("bride", 5), ...makePeople("groom", 1)],
          treeNotes: "",
        },
        wardrobe: {
          bride: { notes: "", links: [], photos: [] },
          groom: { notes: "", links: [], photos: [] },
        },
      },
    });

    assert.equal(
      describeMissingPartnersForFilter(separateDraft, "vip_family"),
      "Optional details not added by Leo: VIP family"
    );
    assert.equal(
      describeMissingPartnersForFilter(separateDraft, "wardrobe"),
      "Optional details not added by Maya & Leo: wardrobe"
    );
    assert.equal(describeMissingPartnersForFilter(separateDraft, "decor"), null);
    assert.equal(
      describeMissingPartnersForFilter({ ...separateDraft, fillMode: "together" }, "vip_family"),
      null
    );
  });

  test("respects older version rules and never mutates draft answers", () => {
    const legacyDraft = makeDraft({
      mandatoryRemaining: 0,
      answers: {
        requirementsVersion: undefined,
        couplePhotoUrl: undefined,
        q12_references: { links: [], images: [], notes: "Warm candid style" },
        wardrobe: {
          bride: { notes: "Ivory saree", links: [], photos: [] },
          groom: { notes: "", links: [], photos: [] },
        },
        decorEvents: [
          {
            id: "wedding",
            name: "Wedding",
            isLocked: true,
            links: [],
            images: [],
            notes: "Florals",
          },
          {
            id: "sangeet",
            name: "Sangeet",
            isLocked: false,
            links: [],
            images: [],
            notes: "",
          },
        ],
      },
    });

    const before = JSON.stringify(legacyDraft);
    const flags = getDraftMissingFlags(legacyDraft);

    assert.equal(flags.couplePhoto, false);
    assert.equal(flags.vipFamily, false);
    assert.equal(flags.references, true);
    assert.equal(flags.wardrobe, true);
    assert.equal(flags.decor, true);
    assert.equal(flags.ready, false);
    assert.equal(JSON.stringify(legacyDraft), before);
  });
});
