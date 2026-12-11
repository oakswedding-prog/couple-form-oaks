/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOW_SEND_WITH_MISSING_PHOTOS,
  CURRENT_REQUIREMENTS_VERSION,
  usesPhotoSendGate,
} from "../config/questionnaireRequirements.ts";
import {
  createInitialAnswers,
  sanitizeAnswers,
} from "./answerSanitization.ts";
import { validatePhotoFileWithDetails } from "./imageCompressor.ts";
import { checkVipSide, isVipMemberComplete } from "./requirements.ts";
import {
  enrichLegacyPhotoStatusTargets,
  getPhotoIssues,
  removePhotoForIssue,
  replacePhotoForIssue,
  stripUnresolvedOptionalQ10TreePhotos,
  summarizePhotoIssues,
} from "./photoIssues.ts";
import {
  getSubmissionAttentionReasons,
  reconcilePhotoStatusesFromStorage,
} from "../lib/submissions.ts";
import type { PhotoUploadEntry } from "../lib/photoUploadManager.ts";
import {
  __clearPhotoEntriesForTest,
  __setPhotoEntryForTest,
  sanitizeAnswersForFirestore,
  subscribePhotoLifecycleRetryEvents,
} from "../lib/photoUploadManager.ts";
import type {
  FamilyMember,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";

function makeEntry(
  localToken: string,
  status: PhotoUploadEntry["status"],
  overrides?: Partial<PhotoUploadEntry>
): PhotoUploadEntry {
  return {
    localToken,
    submissionId: "sub_test_1",
    category: "photo",
    blob: new Blob(["photo"]),
    contentType: "image/jpeg",
    fileName: "test.jpg",
    previewUrl: "blob:https://example.com/preview",
    status,
    progress: status === "uploaded" ? 100 : status === "uploading" ? 40 : 0,
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

function makeVip(
  id: string,
  name: string,
  relationship: string,
  side: "bride" | "groom",
  photoUrl: string
): FamilyMember {
  return {
    id,
    name,
    relationship,
    side,
    mustCapture: false,
    photoUrl,
  };
}

function buildHealthyNewDraft(): QuestionnaireAnswers {
  const base = createInitialAnswers();
  return {
    ...base,
    partner1: "Aisha",
    partner2: "Varun",
    couplePhotoUrl: "submissions/sub_test_1/uid1/couple.jpg",
    q10_people: {
      familyMembers: [
        makeVip("b1", "Meera", "Mother", "bride", "submissions/sub_test_1/uid1/b1.jpg"),
        makeVip("b2", "Raj", "Father", "bride", "submissions/sub_test_1/uid1/b2.jpg"),
        makeVip("b3", "Neha", "Sister", "bride", "submissions/sub_test_1/uid1/b3.jpg"),
        makeVip("b4", "Dev", "Brother", "bride", "submissions/sub_test_1/uid1/b4.jpg"),
        makeVip("b5", "Maya", "Grandmother", "bride", "submissions/sub_test_1/uid1/b5.jpg"),
        makeVip("g1", "Sunita", "Mother", "groom", "submissions/sub_test_1/uid2/g1.jpg"),
        makeVip("g2", "Anil", "Father", "groom", "submissions/sub_test_1/uid2/g2.jpg"),
        makeVip("g3", "Rohan", "Brother", "groom", "submissions/sub_test_1/uid2/g3.jpg"),
        makeVip("g4", "Priya", "Sister", "groom", "submissions/sub_test_1/uid2/g4.jpg"),
        makeVip("g5", "Kabir", "Close friend", "groom", "submissions/sub_test_1/uid2/g5.jpg"),
      ],
      treeNotes: "",
      brideSide: { photos: [], notes: "" },
      groomSide: { photos: [], notes: "" },
    },
    q12_references: {
      links: ["https://pinterest.com/board/wedding"],
      images: [
        "submissions/sub_test_1/uid1/ref1.jpg",
        "submissions/sub_test_1/uid1/ref2.jpg",
        "submissions/sub_test_1/uid1/ref3.jpg",
      ],
      notes: "",
    },
    wardrobeEvents: [{ id: "wardrobe_wedding", name: "Wedding" }],
    wardrobe: {
      bride: {
        notes: "",
        links: ["https://instagram.com/p/bride"],
        photoEvents: ["Wedding", "Wedding", "Wedding"],
        photos: [
          "submissions/sub_test_1/uid1/wb1.jpg",
          "submissions/sub_test_1/uid1/wb2.jpg",
          "submissions/sub_test_1/uid1/wb3.jpg",
        ],
      },
      groom: {
        notes: "",
        links: ["https://instagram.com/p/groom"],
        photoEvents: ["Wedding", "Wedding", "Wedding"],
        photos: [
          "submissions/sub_test_1/uid2/wg1.jpg",
          "submissions/sub_test_1/uid2/wg2.jpg",
          "submissions/sub_test_1/uid2/wg3.jpg",
        ],
      },
    },
    decorEvents: [
      {
        id: "wedding",
        name: "Wedding",
        isLocked: true,
        links: ["https://pinterest.com/wedding-decor"],
        images: [
          "submissions/sub_test_1/uid1/d1.jpg",
          "submissions/sub_test_1/uid1/d2.jpg",
          "submissions/sub_test_1/uid1/d3.jpg",
        ],
        notes: "",
      },
    ],
    q23_oneLastThing: { notes: "", images: [] },
  };
}

describe("Photo send gate (new drafts only)", () => {
  it("stamps new drafts with photoSendGate while preserving older drafts untouched", () => {
    assert.equal(ALLOW_SEND_WITH_MISSING_PHOTOS, false);

    const fresh = createInitialAnswers();
    assert.equal(fresh.requirementsVersion, CURRENT_REQUIREMENTS_VERSION);
    assert.equal(fresh.photoSendGate, true);
    assert.equal(usesPhotoSendGate(fresh), true);

    const legacyV2 = sanitizeAnswers({
      partner1: "Old",
      partner2: "Draft",
      requirementsVersion: 2,
    });
    assert.equal(legacyV2.photoSendGate, undefined);
    assert.equal(usesPhotoSendGate(legacyV2), false);

    const legacyUnstamped = sanitizeAnswers({
      partner1: "Legacy",
      partner2: "Couple",
    });
    assert.equal(legacyUnstamped.photoSendGate, undefined);
    assert.equal(usesPhotoSendGate(legacyUnstamped), false);
  });

  it("reports plain-English reasons for 22 MB file, empty file, and wrong file type", () => {
    const tooBig = validatePhotoFileWithDetails({
      name: "huge.jpg",
      type: "image/jpeg",
      size: 22 * 1024 * 1024,
    });
    assert.equal(tooBig.ok, false);
    if (!tooBig.ok) {
      assert.equal(tooBig.reasonCode, "photo/too-large");
      assert.equal(
        tooBig.message,
        "This photo is too big (22 MB). The limit is 15 MB."
      );
    }

    const wrongType = validatePhotoFileWithDetails({
      name: "notes.pdf",
      type: "application/pdf",
      size: 120_000,
    });
    assert.equal(wrongType.ok, false);
    if (!wrongType.ok) {
      assert.equal(wrongType.reasonCode, "photo/unsupported-type");
      assert.equal(
        wrongType.message,
        "We can't use this file type. Please choose a JPEG, PNG, WebP or HEIC photo."
      );
    }

    const emptyFile = validatePhotoFileWithDetails({
      name: "zero.jpg",
      type: "image/jpeg",
      size: 0,
    });
    assert.equal(emptyFile.ok, false);
    if (!emptyFile.ok) {
      assert.equal(emptyFile.reasonCode, "photo/empty-file");
    }
  });

  it("returns zero issues for a healthy draft and never flags untouched optional slots", () => {
    const answers = buildHealthyNewDraft();
    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: () => undefined,
    });
    const summary = summarizePhotoIssues(issues, answers, {
      entryLookup: () => undefined,
    });
    assert.equal(issues.length, 0);
    assert.equal(summary.canSendNow, true);
  });

  it("blocks Send on failed VIP photo and excludes it from the 5-VIP minimum", () => {
    const answers = buildHealthyNewDraft();
    const failedToken = "pending_photo:sub_test_1:bride_vip_1";
    answers.q10_people.familyMembers[0].photoUrl = failedToken;

    const entries = new Map<string, PhotoUploadEntry>([
      [
        failedToken,
        makeEntry(failedToken, "error", {
          category: "bride_vip",
          errorCode: "network/offline",
          error: "Connection dropped",
        }),
      ],
    ]);

    const statusLookup = (p: string) => entries.get(p)?.status;
    assert.equal(
      isVipMemberComplete(answers.q10_people.familyMembers[0], statusLookup),
      false
    );
    const vipCheck = checkVipSide(answers, "partnerA", statusLookup);
    assert.equal(vipCheck.complete, false);
    assert.equal(vipCheck.progress, "4 of 5 people added");

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => entries.get(t),
    });
    const failedIssue = issues.find((i) => i.type === "failed");
    assert.ok(failedIssue);
    assert.equal(failedIssue.stepNumber, 10);
    assert.equal(failedIssue.label, "Family: Meera (Mother)");
    assert.equal(failedIssue.target.memberId, "b1");
    assert.equal(failedIssue.target.side, "bride");
    assert.equal(
      failedIssue.reason,
      "This photo didn't upload. Check your connection and try again."
    );
  });

  it("blocks failed required Q12 and Q27 photos but lets failed optional Q10 tree uploads pass", () => {
    const answers = buildHealthyNewDraft();
    const failedFourth = "pending_photo:sub_test_1:reference_4";
    const failedQ27 = "pending_photo:sub_test_1:one_last_thing_1";
    const failedTree = "pending_photo:sub_test_1:bride_family_1";

    answers.q12_references.images.push(failedFourth);
    answers.q23_oneLastThing.images.push(failedQ27);
    answers.q10_people.brideSide!.photos.push({
      id: "tree_1",
      url: failedTree,
      caption: "Maternal tree",
      mustCapture: false,
    });

    const entries = new Map<string, PhotoUploadEntry>([
      [failedFourth, makeEntry(failedFourth, "error")],
      [failedQ27, makeEntry(failedQ27, "error")],
      [failedTree, makeEntry(failedTree, "error")],
    ]);

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => entries.get(t),
    });
    const summary = summarizePhotoIssues(issues, answers, {
      entryLookup: (t) => entries.get(t),
    });
    assert.equal(summary.canSendNow, false);
    assert.equal(summary.blockingFailedOrLost.length, 2);
    assert.equal(summary.optionalIssues.length, 1);
    assert.deepEqual(
      summary.blockingFailedOrLost.map((i) => i.stepNumber).sort((a, b) => a - b),
      [12, 27]
    );
  });

  it("detects photos lost on refresh (missing pending token and saved photoStatuses)", () => {
    const answers = buildHealthyNewDraft();
    const lostToken = "pending_photo:sub_test_1:decor_wedding_99";
    answers.decorEvents![0].images[1] = lostToken;

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: () => undefined,
      savedPhotoStatuses: {
        stripped_ref: {
          id: "stripped_ref",
          category: "reference",
          status: "failed",
          errorCode: "storage/retry-limit-exceeded",
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    const lostFromAnswers = issues.find((i) => i.photoValue === lostToken);
    assert.ok(lostFromAnswers);
    assert.equal(lostFromAnswers.type, "lost");
    assert.equal(
      lostFromAnswers.reason,
      "This photo is no longer available on this device. Add it again to continue."
    );
    assert.equal(lostFromAnswers.target.eventId, "wedding");

    const lostFromSaved = issues.find((i) => i.id === "saved_stripped_ref");
    assert.ok(lostFromSaved);
    assert.equal(lostFromSaved.type, "failed");
    assert.equal(lostFromSaved.stepNumber, 12);
  });

  it("lets couples submit without optional Q10 tree uploads but keeps five VIP photos required", () => {
    const answers = buildHealthyNewDraft();
    const treeToken = "pending_photo:sub_test_1:tree_failed";
    const legacyTreeToken = "pending_photo:sub_test_1:legacy_tree_failed";
    answers.q10_people.brideSide.photos = [
      { id: "tree_photo_1", url: treeToken, caption: "Family tree" },
    ];
    answers.q10_people.treePhotoUrl = legacyTreeToken;
    answers.q10_people.treeNotes = "Optional family notes";
    const entries = new Map<string, PhotoUploadEntry>([
      [treeToken, makeEntry(treeToken, "error", { category: "family_tree" })],
      [
        legacyTreeToken,
        makeEntry(legacyTreeToken, "error", { category: "family_tree" }),
      ],
    ]);
    const lookup = (value: string) => entries.get(value);

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: lookup,
    });
    const summary = summarizePhotoIssues(issues, answers, {
      entryLookup: lookup,
    });
    assert.equal(summary.optionalIssues.length, 2);
    assert.equal(summary.blockingIssues.length, 0);
    assert.equal(summary.canSendNow, true);

    const sendAnswers = stripUnresolvedOptionalQ10TreePhotos(answers, lookup);
    assert.deepEqual(sendAnswers.q10_people.brideSide.photos, []);
    assert.equal(sendAnswers.q10_people.treePhotoUrl, undefined);
    assert.equal(sendAnswers.q10_people.treeNotes, "Optional family notes");
    assert.equal(sendAnswers.q10_people.familyMembers.length, 10);

    const savedStatusAnswers = buildHealthyNewDraft();
    const savedOptionalSummary = summarizePhotoIssues(
      getPhotoIssues(savedStatusAnswers, "together", "partnerA", {
        savedPhotoStatuses: {
          legacy_tree_failure: {
            id: "pending_photo:sub_test_1:saved_tree_failure",
            category: "family_tree",
            status: "failed",
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        },
        entryLookup: () => undefined,
      }),
      savedStatusAnswers,
      { entryLookup: () => undefined }
    );
    assert.equal(savedOptionalSummary.optionalIssues.length, 1);
    assert.equal(savedOptionalSummary.canSendNow, true);

    const vipToken = "pending_photo:sub_test_1:vip_required_failed";
    answers.q10_people.familyMembers[0].photoUrl = vipToken;
    entries.set(
      vipToken,
      makeEntry(vipToken, "error", { category: "bride_vip" })
    );
    const vipSummary = summarizePhotoIssues(
      getPhotoIssues(answers, "together", "partnerA", { entryLookup: lookup }),
      answers,
      { entryLookup: lookup }
    );
    assert.equal(vipSummary.canSendNow, false);
    assert.ok(
      vipSummary.blockingIssues.some(
        (issue) => issue.target.kind === "q10_vip" && issue.type === "failed"
      )
    );
    assert.ok(vipSummary.blockingMissingRequired.length > 0);
  });

  it("blocks lost photos in older drafts without adding newer photo minimums", () => {
    const legacy = sanitizeAnswers({
      partner1: "Legacy",
      partner2: "Couple",
      requirementsVersion: 1,
      couplePhotoUrl: "pending_photo:sub_legacy:couple_lost",
    });
    delete legacy.photoSendGate;

    const issues = getPhotoIssues(legacy, "together", "partnerA", {
      entryLookup: () => undefined,
    });
    assert.equal(usesPhotoSendGate(legacy), false);
    assert.ok(issues.some((issue) => issue.type === "lost"));
    assert.equal(
      issues.some((issue) => issue.type === "missing_required"),
      false,
      "Legacy drafts keep their original minimum-photo rules"
    );

    const failedIssues = getPhotoIssues(legacy, "together", "partnerA", {
      savedPhotoStatuses: {
        old_failed: {
          id: "old_failed",
          category: "couple_photo",
          status: "failed",
          errorCode: "storage/unauthorized",
          errorReason: "The upload was blocked by the current account permissions.",
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      },
    });
    assert.ok(
      failedIssues.some(
        (issue) => issue.type === "failed" || issue.type === "lost"
      )
    );
    assert.equal(
      failedIssues.filter(
        (issue) => issue.type === "failed" || issue.type === "lost"
      ).length,
      1,
      "the saved status must not duplicate the same missing answer token"
    );
    assert.equal(failedIssues.some((issue) => issue.type === "missing_required"), false);
  });

  it("retries queued uploads when online or when the page returns to the foreground", () => {
    const windowEvents = new Map<string, () => void>();
    const documentEvents = new Map<string, () => void>();
    let visibilityState: DocumentVisibilityState = "hidden";
    let retryCount = 0;
    const windowTarget = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        windowEvents.set(type, listener as () => void);
      },
      removeEventListener: (type: string) => windowEvents.delete(type),
    } as unknown as Window;
    const documentTarget = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        documentEvents.set(type, listener as () => void);
      },
      removeEventListener: (type: string) => documentEvents.delete(type),
    } as unknown as Document;

    const unsubscribe = subscribePhotoLifecycleRetryEvents(
      windowTarget,
      documentTarget,
      () => retryCount++
    );

    windowEvents.get("online")?.();
    windowEvents.get("pageshow")?.();
    documentEvents.get("visibilitychange")?.();
    assert.equal(retryCount, 2, "A hidden page should not start a foreground retry.");

    visibilityState = "visible";
    documentEvents.get("visibilitychange")?.();
    assert.equal(retryCount, 3);

    unsubscribe();
    assert.equal(windowEvents.size, 0);
    assert.equal(documentEvents.size, 0);
  });

  it("blocks Send while uploads are still running, then allows Send once uploaded", () => {
    const answers = buildHealthyNewDraft();
    const uploadingToken = "pending_photo:sub_test_1:couple_1";
    answers.couplePhotoUrl = uploadingToken;

    const uploadingMap = new Map<string, PhotoUploadEntry>([
      [uploadingToken, makeEntry(uploadingToken, "uploading", { progress: 55 })],
    ]);

    const issuesWhileUploading = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => uploadingMap.get(t),
    });
    const summaryWhileUploading = summarizePhotoIssues(
      issuesWhileUploading,
      answers,
      { entryLookup: (t) => uploadingMap.get(t) }
    );
    assert.equal(summaryWhileUploading.canSendNow, false);
    assert.equal(summaryWhileUploading.blockingUploading.length, 1);
    assert.equal(summaryWhileUploading.blockingMissingRequired.length, 0);
    assert.equal(issuesWhileUploading[0].reason, "Still uploading...");

    // Once finished uploading, Send unlocks cleanly
    uploadingMap.set(
      uploadingToken,
      makeEntry(uploadingToken, "uploaded", {
        uploadedStoragePath: "submissions/sub_test_1/uid1/couple_done.jpg",
      })
    );
    const issuesAfterUpload = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => uploadingMap.get(t),
    });
    assert.equal(issuesAfterUpload.length, 0);
  });

  it("in Separate mode blocks only on sender's own + shared issues, showing partner issues as Waiting", () => {
    const answers = buildHealthyNewDraft();
    answers.fillMode = "separate";
    const groomFailed = "pending_photo:sub_test_1:groom_outfit_1";
    answers.wardrobe!.groom.photos[0] = groomFailed;

    const entries = new Map<string, PhotoUploadEntry>([
      [groomFailed, makeEntry(groomFailed, "error")],
    ]);

    // Partner A (Aisha) should NOT be blocked by Partner B's (Varun's) wardrobe photo
    const issuesForA = getPhotoIssues(answers, "separate", "partnerA", {
      entryLookup: (t) => entries.get(t),
    });
    const summaryForA = summarizePhotoIssues(issuesForA, answers, {
      entryLookup: (t) => entries.get(t),
    });
    assert.equal(summaryForA.canSendNow, true);
    assert.equal(summaryForA.blockingIssues.length, 0);
    assert.equal(summaryForA.partnerWaitingIssues.length >= 1, true);
    assert.equal(summaryForA.partnerWaitingIssues[0].waitingForPartnerName, "Varun");

    // Partner B (Varun) IS blocked by his own wardrobe photo
    const issuesForB = getPhotoIssues(answers, "separate", "partnerB", {
      entryLookup: (t) => entries.get(t),
    });
    const summaryForB = summarizePhotoIssues(issuesForB, answers, {
      entryLookup: (t) => entries.get(t),
    });
    assert.equal(summaryForB.canSendNow, false);
    assert.equal(summaryForB.blockingFailedOrLost.length, 1);
    assert.equal(summaryForB.blockingFailedOrLost[0].target.side, "groom");
  });

  it("never double-counts legacy mirrors (weddingOutfits / decorMoodBoard)", () => {
    const answers = buildHealthyNewDraft();
    const failedPhoto = "pending_photo:sub_test_1:shared_mirror_1";
    answers.wardrobe!.bride.photos[0] = failedPhoto;
    answers.weddingOutfits = {
      links: [],
      notes: "",
      images: [failedPhoto],
    };
    const failedDecor = "pending_photo:sub_test_1:decor_mirror_1";
    answers.decorEvents![0].images[0] = failedDecor;
    answers.decorMoodBoard = {
      links: [],
      notes: "",
      images: [failedDecor],
    };

    const entries = new Map<string, PhotoUploadEntry>([
      [failedPhoto, makeEntry(failedPhoto, "error")],
      [failedDecor, makeEntry(failedDecor, "error")],
    ]);

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => entries.get(t),
    });
    const failedOnly = issues.filter((i) => i.type === "failed");
    assert.equal(failedOnly.length, 2);
  });

  it("inline replace and remove helpers fix the exact slot without losing other answers", () => {
    const answers = buildHealthyNewDraft();
    const failedToken = "pending_photo:sub_test_1:ref_bad";
    answers.q12_references.images[1] = failedToken;
    const entries = new Map<string, PhotoUploadEntry>([
      [failedToken, makeEntry(failedToken, "error")],
    ]);

    const issues = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: (t) => entries.get(t),
    });
    const refIssue = issues.find((i) => i.photoValue === failedToken)!;

    const replaced = replacePhotoForIssue(
      answers,
      refIssue,
      "submissions/sub_test_1/uid1/ref2_fixed.jpg"
    );
    assert.equal(
      replaced.q12_references.images[1],
      "submissions/sub_test_1/uid1/ref2_fixed.jpg"
    );
    assert.equal(replaced.q12_references.images.length, 3);
    assert.equal(replaced.partner1, "Aisha");

    const removed = removePhotoForIssue(answers, refIssue);
    assert.equal(removed.q12_references.images.length, 2);
    assert.equal(removed.q12_references.images.includes(failedToken), false);
  });

  it("restores legacy Q10 failures to distinct members and clears each after replacement", () => {
    const answers = buildHealthyNewDraft();
    answers.q10_people.familyMembers[0].photoUrl = undefined;
    answers.q10_people.familyMembers[1].photoUrl = undefined;
    const statuses = enrichLegacyPhotoStatusTargets(answers, {
      failed_one: {
        id: "pending_photo:failed_one",
        category: "bride_vip",
        status: "failed",
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
      failed_two: {
        id: "pending_photo:failed_two",
        category: "bride_vip",
        status: "failed",
        updatedAt: "2026-12-09T10:00:01.000Z",
      },
    });
    assert.ok(statuses);
    assert.equal(statuses.failed_one.target?.memberId, "b1");
    assert.equal(statuses.failed_two.target?.memberId, "b2");

    const firstIssue = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: () => undefined,
      savedPhotoStatuses: statuses,
    }).find((issue) => issue.target.savedStatusKey === "failed_one");
    assert.ok(firstIssue);

    const replacementPath = "submissions/sub_test_1/uid1/replacement.jpg";
    const replaced = replacePhotoForIssue(answers, firstIssue, replacementPath);
    assert.equal(replaced.q10_people.familyMembers[0].photoUrl, replacementPath);
    assert.equal(replaced.q10_people.familyMembers[1].photoUrl, undefined);

    const remaining = getPhotoIssues(replaced, "together", "partnerA", {
      entryLookup: () => undefined,
      savedPhotoStatuses: statuses,
    });
    assert.equal(
      remaining.some((issue) => issue.target.savedStatusKey === "failed_one"),
      false,
      "the old failure must not outlive a newly confirmed value in its slot"
    );
    assert.equal(
      remaining.some((issue) => issue.target.savedStatusKey === "failed_two"),
      true
    );
  });

  it("restores legacy Q14 failures to one incomplete event instead of every event", () => {
    const answers = buildHealthyNewDraft();
    answers.decorEvents = [
      { ...answers.decorEvents![0], images: [] },
      {
        ...answers.decorEvents![0],
        id: "sangeet",
        name: "Sangeet",
        isLocked: false,
        images: [],
      },
    ];
    const statuses = enrichLegacyPhotoStatusTargets(answers, {
      failed_decor: {
        id: "pending_photo:failed_decor",
        category: "decor_wedding",
        status: "failed",
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
    });
    assert.ok(statuses);

    const issue = getPhotoIssues(answers, "together", "partnerA", {
      entryLookup: () => undefined,
      savedPhotoStatuses: statuses,
    }).find((candidate) => candidate.target.savedStatusKey === "failed_decor");
    assert.ok(issue);
    assert.equal(issue.target.eventId, "wedding");

    const replacementPath = "submissions/sub_test_1/uid1/decor-replacement.jpg";
    const replaced = replacePhotoForIssue(answers, issue, replacementPath);
    assert.deepEqual(replaced.decorEvents?.[0].images, [replacementPath]);
    assert.deepEqual(replaced.decorEvents?.[1].images, []);

    const remaining = getPhotoIssues(replaced, "together", "partnerA", {
      entryLookup: () => undefined,
      savedPhotoStatuses: statuses,
    });
    assert.equal(
      remaining.some((candidate) => candidate.target.savedStatusKey === "failed_decor"),
      false
    );
  });

  it("re-checks only exact existing Storage objects and preserves every text answer", () => {
    const answers = buildHealthyNewDraft();
    answers.q10_people.familyMembers[0].photoUrl = undefined;
    const token = "pending_photo:sub_test_1:retry-1";
    const storagePath =
      "submissions/sub_test_1/uid1/sub_test_1:retry-1.jpg";
    const result = reconcilePhotoStatusesFromStorage(
      answers,
      {
        old_failed_vip: {
          id: token,
          category: "bride_vip",
          status: "failed",
          errorCode: "storage/retry-limit-exceeded",
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      },
      [storagePath]
    );

    assert.equal(result.repairedCount, 1);
    assert.equal(result.answers.q10_people.familyMembers[0].photoUrl, storagePath);
    assert.equal(result.answers.partner1, answers.partner1);
    assert.equal(result.answers.partner2, answers.partner2);
    assert.equal(result.answers.q12_references.notes, answers.q12_references.notes);
    assert.equal(
      Object.values(result.photoStatuses).some(
        (status) => status.status === "failed" && status.id === token
      ),
      false
    );
  });

  it("persists exact Q10 and Q14 slot targets with failed photo statuses", () => {
    __clearPhotoEntriesForTest();
    const answers = buildHealthyNewDraft();
    const vipToken = "pending_photo:vip_failed";
    const decorToken = "pending_photo:decor_failed";
    answers.q10_people.familyMembers[0].photoUrl = vipToken;
    answers.decorEvents![0].images[0] = decorToken;
    __setPhotoEntryForTest(
      makeEntry(vipToken, "error", { category: "bride_vip" })
    );
    __setPhotoEntryForTest(
      makeEntry(decorToken, "error", { category: "decor_wedding" })
    );

    try {
      const sanitized = sanitizeAnswersForFirestore(answers);
      assert.equal(
        sanitized.photoStatuses[vipToken].target?.kind,
        "q10_vip"
      );
      assert.equal(
        sanitized.photoStatuses[vipToken].target?.memberId,
        "b1"
      );
      assert.equal(
        sanitized.photoStatuses[decorToken].target?.eventId,
        "wedding"
      );
    } finally {
      __clearPhotoEntriesForTest();
    }
  });

  it("surfaces blocked-send errors in existing Admin Needs-attention reasons", () => {
    const reasons = getSubmissionAttentionReasons(
      {
        id: "sub_stuck_1",
        displayId: "#010",
        sequenceNumber: 10,
        status: "new",
        emailNotificationStatus: "sent",
        answers: buildHealthyNewDraft(),
      },
      [
        {
          id: "err_1",
          step: "send_blocked_photos",
          errorCode: "photo/upload-failed",
          message: "send: Q12 photo/upload-failed",
          deviceBrowser: "iOS · Safari",
          timestamp: "2026-12-09T10:00:00.000Z",
          photoCount: 4,
          submissionId: "sub_stuck_1",
          ownerUid: "uid1",
        },
      ]
    );
    assert.ok(
      reasons.some((r) => r.includes("Blocked send: photo problem")),
      `Expected blocked send reason, got: ${JSON.stringify(reasons)}`
    );
  });
});
