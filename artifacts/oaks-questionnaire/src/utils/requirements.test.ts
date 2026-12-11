/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test, { describe } from "node:test";
import assert from "node:assert/strict";

import type { FamilyMember, QuestionnaireAnswers } from "../types/questionnaire.ts";
import {
  CURRENT_REQUIREMENTS_VERSION,
  MIN_VIP_PER_SIDE,
  usesLatestRequirements,
  usesNewRequirements,
} from "../config/questionnaireRequirements.ts";
import {
  buildMissingSummaryForPartner,
  validateQuestionStepForContext,
} from "./splitModeHelpers.ts";
import { validateQuestionStep } from "./questionnaireValidation.ts";
import {
  mergeAllSplitDecorEvents,
  splitDecorEventBySide,
  mergeSplitDecorEvent,
} from "./decorEvents.ts";
import {
  checkCouplePhoto,
  checkDecorEvents,
  checkReferences,
  checkVipSide,
  checkWardrobeSide,
  isRequirementPhotoCountable,
} from "./requirements.ts";
import { createInitialAnswers, sanitizeAnswers } from "./answerSanitization.ts";
import { normalizeWebUrl } from "./webLinks.ts";
import { getPhotoIssues } from "./photoIssues.ts";

function baseAnswers(
  stamped: boolean,
  version = CURRENT_REQUIREMENTS_VERSION
): QuestionnaireAnswers {
  return {
    ...(stamped ? { requirementsVersion: version } : {}),
    partner1: "Maya",
    partner2: "Leo",
    q1_calls: { aCallsB: "Lee", bCallsA: "Mimi" },
    q10_people: { familyMembers: [], treeNotes: "" },
    q12_references: { links: [], images: [], notes: "" },
    wardrobe: {
      bride: { notes: "", links: [], photos: [] },
      groom: { notes: "", links: [], photos: [] },
    },
    decorEvents: [
      { id: "wedding", name: "Wedding", isLocked: true, links: [], images: [], notes: "" },
      { id: "sangeet", name: "Sangeet", isLocked: false, links: [], images: [], notes: "" },
    ],
  } as unknown as QuestionnaireAnswers;
}

function people(side: "bride" | "groom", n: number, withPhoto = true): FamilyMember[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${side}${i}`,
    name: `P${i}`,
    relationship: "Sibling",
    side,
    mustCapture: false,
    ...(withPhoto ? { photoUrl: `photos/${side}${i}.jpg` } : {}),
  }));
}

describe("New mandatory minimums (new drafts only)", () => {
  test("old, unstamped drafts keep the old rules", () => {
    const a = baseAnswers(false);
    assert.equal(usesNewRequirements(a), false);
    // Old rule: nicknames alone complete Q1, no couple photo needed.
    assert.equal(validateQuestionStep(1, a).isComplete, true);
    assert.equal(
      validateQuestionStepForContext(1, a, "separate", "partnerA").isComplete,
      true
    );
  });

  test("version 2 drafts keep their existing requirements", () => {
    const a = baseAnswers(true, 2);
    assert.equal(usesNewRequirements(a), true);
    assert.equal(usesLatestRequirements(a), false);
    a.couplePhotoUrl = "photos/couple.jpg";
    a.q12_references = { links: ["not validated in v2"], images: ["1", "2", "3"], notes: "" };
    a.wardrobe = {
      bride: { notes: "Outfit notes", links: ["legacy link"], photos: ["1", "2", "3"] },
      groom: { notes: "", links: [], photos: [] },
    };
    a.decorEvents = a.decorEvents!.map((event) =>
      event.id === "wedding"
        ? { ...event, links: ["legacy link"], images: ["1", "2", "3"] }
        : { ...event, notes: "Optional for v2" }
    );
    assert.equal(validateQuestionStep(1, a).isComplete, true);
    assert.equal(validateQuestionStep(12, a).isComplete, true);
    assert.equal(validateQuestionStepForContext(13, a, "separate", "partnerA").isComplete, true);
    assert.equal(validateQuestionStepForContext(13, a, "separate", "partnerB").isComplete, false);
    assert.equal(validateQuestionStep(14, a).isComplete, true);
  });

  test("Q1 needs the couple photo, and either partner adding it unlocks both", () => {
    const a = baseAnswers(true);
    const res = validateQuestionStep(1, a);
    assert.equal(res.isComplete, false);
    assert.equal(res.missingMessage, "Please add a photo of the two of you to continue");
    const withPhoto = { ...a, couplePhotoUrl: "photos/couple.jpg" };
    assert.equal(validateQuestionStep(1, withPhoto).isComplete, true);
    assert.equal(
      validateQuestionStepForContext(1, withPhoto, "separate", "partnerB").isComplete,
      true
    );
  });

  test("current Separate mode: Q1 only needs the shared couple photo", () => {
    const a = {
      ...baseAnswers(true),
      questionnaireVersion: 2,
      couplePhotoUrl: "photos/couple.jpg",
      q1_calls: { aCallsB: "Lee", bCallsA: "" },
    };
    assert.equal(
      validateQuestionStepForContext(1, a, "separate", "partnerA").isComplete,
      true
    );
    assert.equal(
      validateQuestionStepForContext(1, a, "separate", "partnerB").isComplete,
      true
    );
  });

  test("Q10: 5 people with photos per side; only the own side blocks in Separate mode", () => {
    const a = baseAnswers(true);
    a.q10_people = {
      ...a.q10_people,
      familyMembers: [...people("bride", MIN_VIP_PER_SIDE), ...people("groom", 2)],
    };
    assert.equal(
      validateQuestionStepForContext(10, a, "separate", "partnerA").isComplete,
      true
    );
    const b = validateQuestionStepForContext(10, a, "separate", "partnerB");
    assert.equal(b.isComplete, false);
    assert.match(b.progress ?? "", /2 of 5 people added/);
    // Together needs both sides
    assert.equal(validateQuestionStep(10, a).isComplete, false);
    a.q10_people.familyMembers = [
      ...people("bride", 5),
      ...people("groom", 5),
    ];
    assert.equal(validateQuestionStep(10, a).isComplete, true);
  });

  test("people without a photo do not count toward the 5", () => {
    const a = baseAnswers(true);
    a.q10_people = { ...a.q10_people, familyMembers: people("bride", 6, false) };
    assert.equal(checkVipSide(a, "partnerA").complete, false);
  });

  test("Q12 needs one actual web link and 3 photos", () => {
    const a = baseAnswers(true);
    a.q12_references = { links: ["not a link"], images: ["a", "b", "c"], notes: "" };
    assert.equal(validateQuestionStep(12, a).isComplete, false);
    a.q12_references.links = ["pin.it/x"];
    assert.equal(validateQuestionStep(12, a).isComplete, true);
    assert.equal(
      validateQuestionStepForContext(12, a, "separate", "partnerA").isComplete,
      true
    );
    assert.equal(
      validateQuestionStepForContext(12, a, "separate", "partnerB").isComplete,
      true
    );
    assert.equal(normalizeWebUrl("pin.it/x"), "https://pin.it/x");
    assert.equal(normalizeWebUrl("pinterest.com/pin/abc"), "https://pinterest.com/pin/abc");
    assert.equal(normalizeWebUrl("plain words"), null);
    assert.equal(normalizeWebUrl("javascript:alert(1)"), null);
  });

  test("Q13 wardrobe: notes are optional in v3; own tab only in Separate, both in Together", () => {
    const a = baseAnswers(true);
    a.wardrobe = {
      bride: { notes: "", links: ["https://x.y"], photos: ["1", "2", "3"] },
      groom: { notes: "", links: [], photos: [] },
    } as QuestionnaireAnswers["wardrobe"];
    assert.equal(
      validateQuestionStepForContext(13, a, "separate", "partnerA").isComplete,
      true
    );
    assert.equal(
      validateQuestionStepForContext(13, a, "separate", "partnerB").isComplete,
      false
    );
    assert.equal(validateQuestionStep(13, a).isComplete, false);
    assert.equal(checkWardrobeSide(a, "partnerA").complete, true);
  });

  test("Phase 2 wardrobe requires one photo per event and respects partner ownership", () => {
    const a = { ...baseAnswers(true), questionnaireVersion: 3, photoSendGate: true };
    a.wardrobeEvents = [{ id: "haldi", name: "Haldi" }];
    a.wardrobe = {
      bride: { notes: "", links: ["https://x.y"], photos: ["photos/haldi.jpg"], photoEvents: ["Haldi"] },
      groom: { notes: "", links: ["https://x.y"], photos: [] },
    };
    assert.equal(validateQuestionStepForContext(13, a, "separate", "partnerA").isComplete, true);
    assert.equal(validateQuestionStepForContext(13, a, "separate", "partnerB").isComplete, false);
    assert.equal(validateQuestionStep(13, a).isComplete, false);
    const missingWardrobe = () => getPhotoIssues(a, "separate", "partnerA", {
      entryLookup: () => undefined, previewLookup: () => undefined,
    }).filter((issue) => issue.type === "missing_required" && issue.stepNumber === 13);
    assert.equal(missingWardrobe().some((issue) => issue.owner === "partnerA"), false);

    // Extra photos for Haldi cannot satisfy a newly added Wedding event.
    a.wardrobeEvents.push({ id: "wedding", name: "Wedding" });
    a.wardrobe.bride.photos.push("photos/haldi2.jpg", "photos/haldi3.jpg");
    a.wardrobe.bride.photoEvents!.push("Haldi", "Haldi");
    assert.match(checkWardrobeSide(a, "partnerA").message!, /1 outfit photo for Wedding/);
    assert.equal(missingWardrobe().filter((issue) => issue.owner === "partnerA").length, 1);
    a.wardrobe.bride.photos.push("photos/wedding.jpg");
    a.wardrobe.bride.photoEvents!.push(" wedding ");
    assert.equal(checkWardrobeSide(a, "partnerA").complete, true);
    assert.equal(checkWardrobeSide(a, "partnerA", (p) => p === "photos/wedding.jpg" ? "error" : "uploaded").complete, false);
    a.wardrobe.groom.photos = ["photos/g-haldi.jpg", "photos/g-wedding.jpg"];
    a.wardrobe.groom.photoEvents = ["Haldi", "Wedding"];
    assert.equal(validateQuestionStep(13, a).isComplete, true);
    assert.equal(missingWardrobe().length, 0);
    a.wardrobe.bride.photos.pop();
    a.wardrobe.bride.photoEvents!.pop();
    assert.equal(validateQuestionStepForContext(13, a, "separate", "partnerA").isComplete, false);
    a.wardrobeEvents = [];
    assert.equal(checkWardrobeSide(a, "partnerA").complete, false);
  });

  test("Q14 v3: every active event is required and shared by both partners", () => {
    const a = baseAnswers(true);
    assert.equal(validateQuestionStep(14, a).isComplete, false);
    a.decorEvents = a.decorEvents!.map((ev) =>
      ev.id === "wedding"
        ? { ...ev, links: ["https://x.y"], images: ["1", "2", "3"] }
        : ev
    );
    assert.equal(validateQuestionStep(14, a).isComplete, false);
    a.decorEvents = a.decorEvents!.map((ev) =>
      ev.id === "sangeet"
        ? { ...ev, links: ["https://x.y"], images: ["4", "5", "6"] }
        : ev
    );
    assert.equal(validateQuestionStep(14, a).isComplete, true);
    assert.equal(
      validateQuestionStepForContext(14, a, "separate", "partnerA").isComplete,
      validateQuestionStepForContext(14, a, "separate", "partnerB").isComplete
    );
    const onlyWedding = { ...a, decorEvents: a.decorEvents!.filter((event) => event.id === "wedding") };
    assert.equal(checkDecorEvents(onlyWedding).complete, true);
  });

  test("Q14 v2: Wedding remains required; other events may be split and optional", () => {
    const a = baseAnswers(true, 2);
    a.decorEvents = a.decorEvents!.map((ev) =>
      ev.id === "wedding"
        ? { ...ev, links: ["https://x.y"], images: ["1", "2", "3"] }
        : { ...ev, notes: "Marigolds" }
    );
    const split = splitDecorEventBySide(
      a.decorEvents!,
      "sangeet",
      { partnerA: "Maya", partnerB: "Leo" },
      "partnerA"
    );
    const names = split.map((e) => e.name);
    assert.ok(names.includes("Maya's Sangeet") && names.includes("Leo's Sangeet"));
    assert.equal(validateQuestionStep(14, { ...a, decorEvents: split }).isComplete, true);
    const merged = mergeSplitDecorEvent(split, "sangeet", "Sangeet");
    assert.equal(merged.find((e) => e.id === "sangeet")?.notes, "Marigolds");
    assert.equal(merged.length, 2);
    const mergedAll = mergeAllSplitDecorEvents(split);
    assert.equal(mergedAll.some((event) => event.splitGroupId), false);
    assert.equal(mergedAll.find((event) => event.id === "sangeet")?.notes, "Marigolds");
  });

  test("new photo minimums count queued/uploading and uploaded items, not failed items", () => {
    const a = baseAnswers(true);
    a.q12_references = {
      links: ["pin.it/mood"],
      images: ["pending_photo:one", "pending_photo:two", "pending_photo:three"],
      notes: "",
    };
    const status = (photo: string) =>
      photo.endsWith(":three") ? "error" as const : "uploading" as const;
    assert.equal(checkReferences(a, status).complete, false);
    assert.equal(
      isRequirementPhotoCountable("pending_photo:one", () => "uploading"),
      true
    );
    assert.equal(
      isRequirementPhotoCountable("pending_photo:one", () => "uploaded"),
      true
    );
    assert.equal(
      isRequirementPhotoCountable("pending_photo:one", () => "error"),
      false
    );
    assert.equal(
      isRequirementPhotoCountable("pending_photo:unknown", () => undefined),
      false
    );
    a.q12_references.images[2] = "pending_photo:three";
    assert.equal(checkReferences(a, () => "uploaded").complete, true);
    assert.equal(checkCouplePhoto({ ...a, couplePhotoUrl: "pending_photo:couple" }, () => "error").complete, false);
  });

  test("Missing summary names the person and what is left", () => {
    const a = baseAnswers(true);
    a.couplePhotoUrl = "photos/couple.jpg";
    a.q10_people = { ...a.q10_people, familyMembers: people("groom", 2) };
    const summary = buildMissingSummaryForPartner(a, "partnerB");
    assert.ok(summary?.startsWith("Waiting for Leo:"));
    assert.match(summary!, /3 more VIP people with photos/);
    assert.match(summary!, /Leo's wardrobe:.*outfit photos/);
    assert.match(summary!, /shared references:/);
    assert.match(summary!, /shared decor:.*Wedding/);
  });

  test("brand-new drafts start at version 3 and enforce current requirements", () => {
    const fresh = createInitialAnswers();
    const fallback = sanitizeAnswers(null);
    assert.equal(fresh.requirementsVersion, CURRENT_REQUIREMENTS_VERSION);
    assert.equal(fallback.requirementsVersion, CURRENT_REQUIREMENTS_VERSION);
    assert.equal(usesNewRequirements(fresh), true);
    assert.equal(usesLatestRequirements(fresh), true);
    assert.equal(validateQuestionStep(1, { ...fresh, q1_calls: { aCallsB: "Lee", bCallsA: "Mimi" } }).isComplete, false);
  });

  test("version 2 drafts keep version 2 rules after local restore, remote resume, and re-save", () => {
    const savedV2 = {
      ...baseAnswers(true, 2),
      fillMode: "separate" as const,
      couplePhotoUrl: "photos/couple.jpg",
      q12_references: {
        links: ["pinterest board note"],
        images: ["photos/1.jpg", "photos/2.jpg", "photos/3.jpg"],
        notes: "",
      },
      wardrobe: {
        bride: {
          notes: "Ivory saree",
          links: ["designer reference"],
          photos: ["photos/w1.jpg", "photos/w2.jpg", "photos/w3.jpg"],
        },
        groom: { notes: "", links: [], photos: [] },
      },
      decorEvents: [
        {
          id: "wedding",
          name: "Wedding",
          isLocked: true,
          links: ["wedding board"],
          images: ["photos/d1.jpg", "photos/d2.jpg", "photos/d3.jpg"],
          notes: "",
        },
        {
          id: "sangeet",
          name: "Sangeet",
          isLocked: false,
          links: [],
          images: [],
          notes: "Optional in v2",
        },
      ],
    };

    // Local browser backup round-trip (localStorage JSON -> sanitizeAnswers)
    const localRestored = sanitizeAnswers(JSON.parse(JSON.stringify(savedV2)));
    assert.equal(localRestored.requirementsVersion, 2);
    assert.equal(usesNewRequirements(localRestored), true);
    assert.equal(usesLatestRequirements(localRestored), false);
    assert.equal(validateQuestionStep(12, localRestored).isComplete, true);
    assert.equal(
      validateQuestionStepForContext(13, localRestored, "separate", "partnerA").isComplete,
      true
    );
    assert.equal(validateQuestionStep(14, localRestored).isComplete, true);

    // Remote draft resume + re-save round-trip
    const remoteResumed = sanitizeAnswers({ ...localRestored, fillMode: "separate" });
    assert.equal(remoteResumed.requirementsVersion, 2);
    assert.equal(usesLatestRequirements(remoteResumed), false);
    assert.equal(validateQuestionStep(14, remoteResumed).isComplete, true);
  });

  test("older unstamped drafts stay unstamped after local restore and remote resume", () => {
    const legacy = {
      ...baseAnswers(false),
      q12_references: { links: [], images: [], notes: "Editorial film feel" },
      wardrobe: {
        bride: { notes: "Classic saree", links: [], photos: [] },
        groom: { notes: "", links: [], photos: [] },
      },
      decorEvents: [
        {
          id: "wedding",
          name: "Wedding",
          isLocked: true,
          links: [],
          images: [],
          notes: "Warm candles",
        },
      ],
    };

    const restored = sanitizeAnswers(JSON.parse(JSON.stringify(legacy)));
    assert.equal(restored.requirementsVersion, undefined);
    assert.equal(usesNewRequirements(restored), false);
    assert.equal(usesLatestRequirements(restored), false);
    assert.equal(validateQuestionStep(1, restored).isComplete, true);
    assert.equal(validateQuestionStep(12, restored).isComplete, true);
    assert.equal(validateQuestionStep(13, restored).isComplete, true);
    assert.equal(validateQuestionStep(14, restored).isComplete, true);
    // Q10 still requires 5 named people with photos per partner even on legacy drafts
    assert.equal(validateQuestionStep(10, restored).isComplete, false);
  });
});
