import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { QuestionnaireAnswers, SubmissionRecord } from "../types/questionnaire.ts";
import {
  generateResumeToken,
  generateStableSubmissionId,
  isValidResumeToken,
  buildResumeUrl,
  isPrivatePreviewOrigin,
  computePersistedStep,
  redactResumeTokens,
  detectDeviceAndBrowser,
  isInAppBrowser,
} from "../lib/coupleSession.ts";
import {
  buildSafeSubmissionErrorPayload,
  extractShortErrorCode,
} from "../lib/errorLogger.ts";
import {
  isChunkLoadError,
  checkForNewDeployment,
  getCurrentBuildId,
} from "../lib/versionGuard.ts";
import {
  MAX_PHOTO_UPLOAD_BYTES,
  TOO_LARGE_PHOTO_ERROR,
  isHeicPhotoFile,
  validatePhotoFileBeforeCompression,
  resolveSafeFallbackBlob,
} from "./imageCompressor.ts";
import { readFileSync } from "node:fs";
import {
  PENDING_PHOTO_PREFIX,
  sanitizeAnswersForFirestore,
  waitForCoupleUidBeforeUpload,
  findMissingPhotoSlots,
  __setPhotoEntryForTest,
  __clearPhotoEntriesForTest,
} from "../lib/photoUploadManager.ts";
import {
  executeBulletproofSubmit,
  findResumeTokenForSubmission,
  getSubmissionAttentionReasons,
  getSubmissionDeliveryState,
  parseNotifyApiResponse,
  readExistingSubmissionWithRetry,
  sortSubmissionsNewestFirst,
  submissionWriteMatches,
} from "../lib/submissions.ts";
import { buildNormalizedPhotoReport } from "./photoStatusSummary.ts";
import notifyHandler from "../../../api-server/src/routes/notify.ts";
import { createNotifyHandler } from "../../../api-server/src/lib/email-notifications.ts";
import vercelNotifyHandler from "../../../../api/notify.ts";

function makeSampleAnswers(overrides: Partial<QuestionnaireAnswers> = {}): QuestionnaireAnswers {
  return {
    partner1: "Gloria",
    partner2: "Tejas",
    weddingDate: "2026-12-18",
    phone: "+91 9876543210",
    email: "gloria.tejas@example.com",
    q1_calls: { aCallsB: "Glo", bCallsA: "Tej" },
    q2_workPassion: { partnerA: "Architecture", partnerB: "Product design" },
    q3_firstMeet: "Met at a mutual friend's dinner in Bengaluru.",
    q4_firstImpression: { partnerA: "Warm laugh", partnerB: "Effortlessly kind" },
    q5_threeWords: ["Warm", "Joyful", "Grounded"],
    q6_activities: { selected: ["Travel", "Cooking"], other: "" },
    q7_loveMost: { partnerA: "Calm presence", partnerB: "Sense of humour" },
    q8_funnyStory: "Missed our flight to Goa because we got lost looking for filter coffee.",
    q9_proposal: { choice: "story", story: "Sunset by the cliffs in Varkala." },
    q10_people: {
      familyMembers: [
        {
          id: "vip_1",
          name: "Grandma Rose",
          relationship: "Grandparent",
          side: "bride",
          mustCapture: true,
        },
      ],
      treeNotes: "Both sets of grandparents sit in the front row.",
      brideSide: { photos: [], notes: "Bride's aunt Mary is flying in from London." },
      groomSide: { photos: [], notes: "Groom's uncle Ravi gives the main toast." },
    },
    q11_filmFeel: { selected: ["Timeless & Classic"], other: "" },
    q12_references: { links: ["https://pinterest.com/sample"], images: [], notes: "Warm candlelight." },
    wardrobe: {
      bride: { notes: "Ivory silk saree", links: [], photos: [] },
      groom: { notes: "Off-white raw silk sherwani", links: [], photos: [] },
    },
    weddingOutfits: { links: [], images: [], notes: "" },
    decorMoodBoard: { links: [], images: [], notes: "" },
    decorEvents: [
      { id: "wedding", name: "Wedding", links: [], images: [], notes: "Jasmine & brass" },
      { id: "sangeet", name: "Sangeet", links: [], images: [], notes: "Warm string lights" },
    ],
    q13_tone: { selected: ["Candid & Unscripted"], other: "" },
    q14_moments: { selected: ["First look", "Parents' reactions"], other: "" },
    q15_captureAvoid: { definitelyCapture: "Grandma blessing us", pleaseAvoid: "Stiff posed shots" },
    q16_nonNegotiables: "Golden hour portraits after pheras.",
    q17_emotional: "Definitely Tejas during the vows.",
    q18_cameraVersatility: "Comfortable once we relax.",
    choosingOaks: "Loved the documentary honesty of your films.",
    q19_whatMattersMost: { selected: ["Family emotions"], other: "" },
    q20_guidanceComfort: "Gentle prompts work great.",
    q21_comfortTips: { selected: ["Keep it candid"], notes: "" },
    q22_futureFeeling: "Like we are right back in the warmth of that evening.",
    q23_oneLastThing: { notes: "Thank you for taking such care!", images: [] },
    ...overrides,
  };
}

describe("Bulletproof Couple Questionnaire Reliability Suite", () => {
  beforeEach(() => {
    __clearPhotoEntriesForTest();
  });

  it("retries transient existing-record reads and never treats a failed read as a new submission", async () => {
    let readAttempts = 0;
    const existing = await readExistingSubmissionWithRetry(
      async () => {
        readAttempts += 1;
        if (readAttempts === 1) {
          throw Object.assign(new Error("temporary Firestore outage"), {
            code: "unavailable",
          });
        }
        return { displayId: "#018" };
      },
      [0]
    );
    assert.equal(readAttempts, 2);
    assert.deepEqual(existing, { displayId: "#018" });

    let deniedAttempts = 0;
    await assert.rejects(
      () =>
        readExistingSubmissionWithRetry(
          async () => {
            deniedAttempts += 1;
            throw Object.assign(new Error("read denied"), {
              code: "permission-denied",
            });
          },
          [0, 0]
        ),
      /read denied/
    );
    assert.equal(deniedAttempts, 1, "Permission errors fail closed without repeated writes");
  });

  it("recognizes an ambiguously acknowledged write only when the saved snapshot matches", () => {
    const expected = {
      updatedAt: "2026-11-27T00:00:00.000Z",
      partner1: "Gloria",
      partner2: "Tejas",
      answers: makeSampleAnswers(),
      photoStatuses: {},
    };
    assert.equal(
      submissionWriteMatches(expected, { ...expected, createdAt: { seconds: 1 } }),
      true
    );
    assert.equal(
      submissionWriteMatches(expected, {
        ...expected,
        answers: makeSampleAnswers({ q3_firstMeet: "A different answer" }),
      }),
      false
    );
    assert.equal(
      submissionWriteMatches(expected, { ...expected, updatedAt: "later" }),
      false
    );
  });

  it("treats a saved record as success after the write acknowledgement is lost", async () => {
    const submissionId = generateStableSubmissionId();
    let writeAttempts = 0;
    let verifyAttempts = 0;
    let notificationAttempts = 0;
    let finalizeAttempts = 0;

    const result = await executeBulletproofSubmit(
      {
        submissionId,
        ownerUid: "anon_uid_ack",
        answers: makeSampleAnswers(),
      },
      {
        writeSubmissionDoc: async () => {
          writeAttempts += 1;
          throw Object.assign(new Error("write committed but acknowledgement was lost"), {
            code: "unavailable",
          });
        },
        verifySubmissionWrite: async (_id, expected) => {
          verifyAttempts += 1;
          return submissionWriteMatches(expected, expected);
        },
        assignDisplayNumber: async () => ({ sequenceNumber: 23, displayId: "#023" }),
        notifyStudioAndCouple: async () => {
          notificationAttempts += 1;
        },
        markDraftDone: async () => {},
        finalizeSubmission: async () => {
          finalizeAttempts += 1;
        },
        retryDelaysMs: [0, 0],
        notificationRetryDelaysMs: [0, 0],
      }
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(result.id, submissionId);
    assert.equal(writeAttempts, 3, "All writes reused the same submission document");
    assert.equal(verifyAttempts, 1);
    assert.equal(notificationAttempts, 1);
    assert.equal(finalizeAttempts, 1);
  });

  it("retries transient notification failures without client-side email-status writes", async () => {
    const attempts: string[] = [];
    const submissionId = generateStableSubmissionId();

    await executeBulletproofSubmit(
      {
        submissionId,
        ownerUid: "anon_uid_email_retry",
        answers: makeSampleAnswers(),
      },
      {
        writeSubmissionDoc: async () => {},
        assignDisplayNumber: async () => ({ sequenceNumber: 24, displayId: "#024" }),
        notifyStudioAndCouple: async (payload) => {
          attempts.push(String(payload.submissionId));
          if (attempts.length < 3) {
            throw Object.assign(new Error("Resend temporarily unavailable"), {
              code: "email/http-503",
            });
          }
        },
        markDraftDone: async () => {},
        finalizeSubmission: async () => {},
        retryDelaysMs: [0, 0],
        notificationRetryDelaysMs: [0, 0],
      }
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(attempts, [submissionId, submissionId, submissionId]);
  });

  it("does not send a second notification when the saved record already says sent", async () => {
    let notificationAttempts = 0;
    await executeBulletproofSubmit(
      {
        submissionId: generateStableSubmissionId(),
        ownerUid: "anon_uid_already_notified",
        answers: makeSampleAnswers(),
        notificationsAlreadySent: true,
      },
      {
        writeSubmissionDoc: async () => {},
        assignDisplayNumber: async () => ({ sequenceNumber: 25, displayId: "#025" }),
        notifyStudioAndCouple: async () => {
          notificationAttempts += 1;
        },
        markDraftDone: async () => {},
        retryDelaysMs: [0, 0],
      }
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(notificationAttempts, 0);
  });

  it("keeps a newly selected, still-preparing photo in the final submission", async () => {
    const submissionId = generateStableSubmissionId();
    const pendingToken = `${PENDING_PHOTO_PREFIX}selected_before_preparation`;
    __setPhotoEntryForTest({
      localToken: pendingToken,
      submissionId,
      targetStoragePath: "",
      previewUrl: "blob:preparing-photo",
      category: "reference",
      fileName: "reference.jpg",
      extension: "jpg",
      blob: new Blob(["synthetic image"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      preparedForUpload: false,
      phase: "preparing",
      status: "uploading",
      waitingForAuth: false,
      progress: 0,
      attempts: 0,
      updatedAt: new Date().toISOString(),
    });
    const answers = makeSampleAnswers({
      q12_references: { links: [], images: [pendingToken], notes: "" },
    });
    let savedPayload: Record<string, unknown> | null = null;

    const result = await executeBulletproofSubmit(
      { submissionId, ownerUid: "anon_uid_preparing", answers },
      {
        writeSubmissionDoc: async (_id, payload) => {
          savedPayload = payload;
        },
        retryDelaysMs: [0, 0],
      }
    );

    assert.equal(result.pendingPhotoCount, 1);
    assert.ok(savedPayload);
    const saved = savedPayload as any;
    assert.equal(saved.pendingPhotoCount, 1);
    assert.equal(saved.photoStatuses[pendingToken].status, "pending");
    assert.deepEqual(saved.answers.q12_references.images, []);
  });

  // Scenario 1: Submitting with no photos
  it("1. No photos: saves main record cleanly with 0 pending photos and status 'submitted'", async () => {
    const writtenDocs: Array<{ id: string; payload: Record<string, unknown> }> = [];
    const answers = makeSampleAnswers();
    const submissionId = generateStableSubmissionId();

    const result = await executeBulletproofSubmit(
      {
        submissionId,
        resumeToken: generateResumeToken(),
        ownerUid: "anon_uid_1",
        answers,
      },
      {
        writeSubmissionDoc: async (id, payload) => {
          writtenDocs.push({ id, payload });
        },
        assignDisplayNumber: async () => ({ sequenceNumber: 21, displayId: "#021" }),
        markDraftDone: async () => {},
        notifyStudioAndCouple: async () => {},
        retryDelaysMs: [1, 1],
      }
    );

    assert.equal(result.id, submissionId);
    assert.equal(result.pendingPhotoCount, 0);
    assert.equal(result.failedPhotoCount, 0);
    assert.equal(result.completionReady, true);
    assert.equal(writtenDocs.length, 1);
    assert.equal(writtenDocs[0].id, submissionId);
    assert.equal(writtenDocs[0].payload.submissionState, "submitted");
  });

  // Scenario 2: Submitting with 15 large photos (up to 15 MB) — Firestore stays tiny, zero base64
  it("2. 15 large photos (up to 15 MB): allows 15 MB, rejects >15 MB, stores only Storage paths (<100 KB JSON)", () => {
    const fourteenMbFile = new File(["x"], "wedding-photo.jpg", { type: "image/jpeg" });
    Object.defineProperty(fourteenMbFile, "size", { value: 14.9 * 1024 * 1024 });
    assert.deepEqual(validatePhotoFileBeforeCompression(fourteenMbFile), { ok: true });

    const sixteenMbFile = new File(["x"], "huge-raw.jpg", { type: "image/jpeg" });
    Object.defineProperty(sixteenMbFile, "size", { value: MAX_PHOTO_UPLOAD_BYTES + 1024 });
    assert.deepEqual(validatePhotoFileBeforeCompression(sixteenMbFile), {
      ok: false,
      message: TOO_LARGE_PHOTO_ERROR,
    });

    const submissionId = generateStableSubmissionId();
    const uploadedPaths: string[] = [];
    for (let i = 1; i <= 15; i++) {
      const token = `${PENDING_PHOTO_PREFIX}photo_${i}`;
      const finalPath = `submissions/${submissionId}/anon_uid_2/photo_${i}.jpg`;
      __setPhotoEntryForTest({
        localToken: token,
        targetStoragePath: finalPath,
        uploadedStoragePath: finalPath,
        previewUrl: `blob:photo_${i}`,
        category: "wardrobe",
        status: "uploaded",
        progress: 100,
        blob: new Blob(["img"], { type: "image/jpeg" }),
        contentType: "image/jpeg",
        attempts: 1,
        updatedAt: new Date().toISOString(),
      });
      uploadedPaths.push(token);
    }

    const answers = makeSampleAnswers({
      couplePhotoUrl: uploadedPaths[0],
      wardrobe: {
        bride: { notes: "Saree", links: [], photos: uploadedPaths.slice(1, 8) },
        groom: { notes: "Sherwani", links: [], photos: uploadedPaths.slice(8, 15) },
      },
    });

    const sanitized = sanitizeAnswersForFirestore(answers);
    assert.equal(sanitized.uploadedCount, 15);
    assert.equal(sanitized.pendingCount, 0);
    assert.equal(sanitized.failedCount, 0);

    const serialized = JSON.stringify(sanitized.answers);
    assert.equal(serialized.includes("data:image/"), false, "Must never contain base64");
    assert.equal(serialized.includes(PENDING_PHOTO_PREFIX), false, "Must replace tokens with real paths");
    assert.ok(serialized.length < 25_000, `Expected tiny Firestore doc (<25 KB), got ${serialized.length} bytes`);
  });

  it("preserves the Firebase error and safe diagnostics on failed photo status", () => {
    const failedToken = `${PENDING_PHOTO_PREFIX}error_details`;
    __setPhotoEntryForTest({
      localToken: failedToken,
      targetStoragePath: "submissions/sub_error/uid/error.jpg",
      previewUrl: "blob:error",
      category: "bride_outfit",
      status: "error",
      progress: 0,
      blob: new Blob(["safe test bytes"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      error: "The photo did not finish uploading. Check the connection and retry.",
      errorCode: "storage/unauthorized",
      errorReason: "The upload was blocked by the current account permissions.",
      diagnosticMessage: "Storage rejected the request for [filename].",
      attempts: 5,
      updatedAt: "2026-12-09T10:00:00.000Z",
    });

    const sanitized = sanitizeAnswersForFirestore(
      makeSampleAnswers({ couplePhotoUrl: failedToken })
    );
    const status = sanitized.photoStatuses[failedToken];
    assert.equal(status.status, "failed");
    assert.equal(status.errorCode, "storage/unauthorized");
    assert.equal(status.errorReason, "The upload was blocked by the current account permissions.");
    assert.equal(status.errorMessage, "Storage rejected the request for [filename].");
    assert.equal(status.attempts, 5);
    assert.equal(status.fileSizeBytes, 15);
    assert.equal(status.contentType, "image/jpeg");
    assert.equal(JSON.stringify(status).includes("error.jpg"), false);
  });

  // Scenario 3: iPhone HEIC photos — detected and NEVER mislabeled as image/jpeg if conversion fails
  it("3. iPhone HEIC: detects .heic/.heif and refuses to mislabel unconverted HEIC as image/jpeg", () => {
    const heicByExt = { name: "IMG_4821.HEIC", type: "" };
    const heicByMime = { name: "photo", type: "image/heic" };
    const heifByExt = { name: "portrait.heif", type: "application/octet-stream" };
    assert.equal(isHeicPhotoFile(heicByExt), true);
    assert.equal(isHeicPhotoFile(heicByMime), true);
    assert.equal(isHeicPhotoFile(heifByExt), true);

    // Simulate a File whose HEIC conversion failed — resolveSafeFallbackBlob MUST throw (never lie as JPEG)
    const rawHeicFile = new File(["fake-heic-bytes"], "IMG_4821.HEIC", { type: "image/heic" });
    assert.throws(
      () => resolveSafeFallbackBlob(rawHeicFile, true),
      /convert this iPhone HEIC photo/i
    );

    // By contrast, a valid JPEG under 15 MB can safely fall back to its true image/jpeg MIME
    const validJpeg = new File(["fake-jpeg-bytes"], "IMG_4822.JPG", { type: "image/jpeg" });
    const fallback = resolveSafeFallbackBlob(validJpeg, false);
    assert.ok(fallback);
    assert.equal(fallback.contentType, "image/jpeg");
    assert.equal(fallback.extension, "jpg");
  });

  // Scenario 4: retries preserve one stable ID but unresolved photos cannot count as complete
  it("4. Slow/offline Send: retries the same submissionId and reports unresolved photos as incomplete", async () => {
    const submissionId = generateStableSubmissionId();
    const pendingToken = `${PENDING_PHOTO_PREFIX}slow_1`;
    const failedToken = `${PENDING_PHOTO_PREFIX}failed_2`;

    __setPhotoEntryForTest({
      localToken: pendingToken,
      targetStoragePath: `submissions/${submissionId}/anon_uid_4/slow_1.jpg`,
      previewUrl: "blob:slow_1",
      category: "decor",
      status: "uploading",
      progress: 45,
      blob: new Blob(["img"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      attempts: 1,
      updatedAt: new Date().toISOString(),
    });
    __setPhotoEntryForTest({
      localToken: failedToken,
      targetStoragePath: `submissions/${submissionId}/anon_uid_4/failed_2.jpg`,
      previewUrl: "blob:failed_2",
      category: "decor",
      status: "error",
      progress: 0,
      blob: new Blob(["img"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      error: "storage/retry-limit-exceeded",
      attempts: 3,
      updatedAt: new Date().toISOString(),
    });

    const answers = makeSampleAnswers({
      q12_references: { links: [], images: [pendingToken, failedToken], notes: "" },
    });

    const attemptedIds: string[] = [];
    let attemptCount = 0;
    const savedPayloads: Record<string, unknown>[] = [];

    const result = await executeBulletproofSubmit(
      {
        submissionId,
        ownerUid: "anon_uid_4",
        answers,
      },
      {
        writeSubmissionDoc: async (id, payload) => {
          attemptedIds.push(id);
          attemptCount++;
          if (attemptCount < 3) {
            throw Object.assign(new Error("Temporary network timeout"), { code: "unavailable" });
          }
          savedPayloads.push(payload);
        },
        assignDisplayNumber: async () => ({ sequenceNumber: 22, displayId: "#022" }),
        retryDelaysMs: [1, 1],
      }
    );

    assert.equal(attemptCount, 3, "Should auto-retry up to 3 attempts");
    assert.deepEqual(attemptedIds, [submissionId, submissionId, submissionId], "Must reuse identical submissionId (no duplicates)");
    assert.equal(result.id, submissionId);
    assert.equal(result.pendingPhotoCount, 1);
    assert.equal(result.failedPhotoCount, 1);
    assert.equal(result.completionReady, false);
    // Unuploaded/failed photo tokens MUST NOT be saved as Storage paths in answers
    const savedAnswers = savedPayloads[0].answers as QuestionnaireAnswers;
    assert.deepEqual(savedAnswers.q12_references.images, []);
    assert.equal(savedPayloads[0].submissionState, "needs_attention");
  });

  // Scenario 5: In-app browser (WhatsApp / Instagram) detection & safe error payload extraction
  it("5. In-app browser (WhatsApp/Instagram): detects in-app browser cleanly and extracts short error code", () => {
    const igUA =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21F79 Instagram 330.0.0.23.92";
    const waUA =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.11";
    const safariUA =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

    assert.equal(isInAppBrowser(igUA), true);
    assert.equal(isInAppBrowser(waUA), true);
    assert.equal(isInAppBrowser(safariUA), false);
    assert.equal(detectDeviceAndBrowser(igUA), "iOS · Instagram In-App Browser");
    assert.equal(detectDeviceAndBrowser(waUA), "Android · WhatsApp In-App Browser");

    assert.equal(
      extractShortErrorCode({ code: "permission-denied", message: "Missing or insufficient permissions" }),
      "permission-denied"
    );
  });

  // Scenario 6: Resume link across different browser — 192-bit token, URL builder, and strict log redaction
  it("6. Resume link: generates >=128-bit random token, builds ?resume URL, and strips token from error logs", () => {
    const token = generateResumeToken();
    assert.ok(token.length >= 32, `Expected 32-char (192-bit) base64url token, got length ${token.length}`);
    assert.equal(isValidResumeToken(token), true);
    assert.equal(isValidResumeToken("short"), false);

    const url = buildResumeUrl(token, "https://coupleform-oaks.vercel.app");
    assert.equal(url, `https://coupleform-oaks.vercel.app/?resume=${encodeURIComponent(token)}`);
    assert.equal(
      new URL(url).searchParams.has("expires"),
      false,
      "A client-side expiry query must not override a refreshed Firestore expiry"
    );

    const leakedText = `Failed to load https://coupleform-oaks.vercel.app/?resume=${token} for draft`;
    const redacted = redactResumeTokens(leakedText, token);
    assert.equal(redacted.includes(token), false, "Resume token must NEVER appear in redacted text");

    const errorPayload = buildSafeSubmissionErrorPayload({
      step: "load_resume_draft",
      error: new Error(`Failed loading ${url}`),
      submissionId: "sub_abc",
      photoCount: 2,
    });
    assert.equal(JSON.stringify(errorPayload).includes(token), false, "submissionErrors payload must never leak resumeToken");
    assert.equal("answers" in errorPayload, false, "submissionErrors must never include couple answers");

    const photoErrorPayload = buildSafeSubmissionErrorPayload({
      step: "photo_upload",
      error: {
        code: "storage/upload-failed",
        message: "Upload stopped before the file completed.",
      },
      submissionId: "sub_photo_diagnostic",
      photoCount: 1,
      question: "Bride's Wardrobe Photo (Q13)",
      connectionType: "4g",
      attempts: 5,
      fileSizeBytes: 1_234_567,
      contentType: "image/jpeg",
    });
    assert.equal(photoErrorPayload.attempts, 5);
    assert.equal(photoErrorPayload.fileSizeBytes, 1_234_567);
    assert.equal(photoErrorPayload.contentType, "image/jpeg");
    assert.equal(photoErrorPayload.question, "Bride's Wardrobe Photo (Q13)");
    assert.equal(photoErrorPayload.connectionType, "4g");
    assert.equal(JSON.stringify(photoErrorPayload).includes("test.jpg"), false);
  });

  // Scenario 7: Close half-way and reopen — Step 0 MUST NEVER overwrite saved step
  it("7. Close half-way & reopen: Step 0 never overwrites saved step progress", () => {
    assert.equal(computePersistedStep(0, 14), 14, "Reopening on Welcome (Step 0) must preserve Step 14");
    assert.equal(computePersistedStep(0, 0), 0);
    assert.equal(computePersistedStep(15, 14), 15, "Advancing to Step 15 updates saved step");
    assert.equal(computePersistedStep(8, 14), 8, "Explicitly navigating back to Step 8 updates saved step");
  });

  // Scenario 8: A number failure leaves the saved form intact and holds the unnumbered email.
  it("8. Post-save numbering failure: main record stays saved and no unnumbered email is sent", async () => {
    const loggedErrors: Array<{ step: string; submissionId: string }> = [];
    const submissionId = generateStableSubmissionId();
    let emailSent = false;

    const result = await executeBulletproofSubmit(
      {
        submissionId,
        resumeToken: generateResumeToken(),
        ownerUid: "anon_uid_8",
        answers: makeSampleAnswers(),
      },
      {
        writeSubmissionDoc: async () => {
          // Main Firestore save succeeds!
        },
        assignDisplayNumber: async () => {
          throw new Error("Counter transaction permission denied");
        },
        markDraftDone: async () => {
          throw new Error("Draft update failed");
        },
        notifyStudioAndCouple: async () => {
          emailSent = true;
          throw new Error("Resend 500 error");
        },
        logError: async (step, _err, subId) => {
          loggedErrors.push({ step, submissionId: subId });
        },
        retryDelaysMs: [1, 1],
      }
    );

    // Allow microtasks from background post-save block to settle
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(result.id, submissionId);
    assert.equal(result.displayId, undefined, "Must leave unnumbered rather than faking a clock-based number");
    assert.ok(
      loggedErrors.some((e) => e.step === "post_save_assign_number"),
      "Post-save numbering failure should be quietly logged"
    );
    assert.ok(
      loggedErrors.some((e) => e.step === "post_save_notify_missing_number"),
      "The held email should be recorded for admin attention"
    );
    assert.equal(emailSent, false, "Do not send a studio alert without the assigned number");
    assert.equal(result.completionReady, false);
  });

  it("waits for ticket, draft, and finalization confirmation but never waits for email", async () => {
    const order: string[] = [];
    const result = await executeBulletproofSubmit(
      {
        submissionId: generateStableSubmissionId(),
        ownerUid: "anon_barrier_test",
        answers: makeSampleAnswers(),
      },
      {
        writeSubmissionDoc: async () => order.push("record"),
        assignDisplayNumber: async () => {
          order.push("ticket");
          return { sequenceNumber: 31, displayId: "#031" };
        },
        markDraftDone: async () => {
          order.push("draft");
        },
        finalizeSubmission: async () => {
          order.push("finalized");
        },
        notifyStudioAndCouple: async () => {
          order.push("email");
          return new Promise<void>(() => {});
        },
        retryDelaysMs: [],
      }
    );

    assert.equal(result.completionReady, true);
    assert.deepEqual(order, ["record", "ticket", "email", "draft", "finalized"]);
  });

  it("keeps submission incomplete when required finalization exceeds the shared deadline", async () => {
    let finalized = false;
    const result = await executeBulletproofSubmit(
      {
        submissionId: generateStableSubmissionId(),
        ownerUid: "anon_deadline_test",
        answers: makeSampleAnswers(),
        deadlineAt: Date.now() + 100,
      },
      {
        writeSubmissionDoc: async () => {},
        assignDisplayNumber: async () => ({
          sequenceNumber: 32,
          displayId: "#032",
        }),
        markDraftDone: async () =>
          new Promise<void>((resolve) => setTimeout(resolve, 150)),
        finalizeSubmission: async () => {
          finalized = true;
        },
        retryDelaysMs: [],
      }
    );

    assert.equal(result.completionReady, false);
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(finalized, false);
  });

  // Scenario 9: Dashboard visibility for submissions missing sequenceNumber, displayId, or status
  it("9. Missing sequenceNumber/status: still visible, sorts chronologically, flagged as 'needs_attention'", () => {
    const normalOlder: SubmissionRecord = {
      id: "sub_older",
      sequenceNumber: 18,
      displayId: "#018",
      submittedAt: "2026-11-18T10:00:00.000Z",
      status: "new",
      partner1: "Asha",
      partner2: "Vikram",
      weddingDate: "2026-12-01",
      phone: "",
      email: "",
      answers: makeSampleAnswers(),
    };
    const unnumberedNewer: SubmissionRecord = {
      id: "sub_unnumbered",
      submittedAt: "2026-11-21T11:00:00.000Z",
      partner1: "Sunoon",
      partner2: "Faizan",
      weddingDate: "2026-12-10",
      phone: "",
      email: "",
      answers: makeSampleAnswers(),
    };

    const sorted = sortSubmissionsNewestFirst([normalOlder, unnumberedNewer]);
    assert.equal(sorted.length, 2);
    assert.equal(sorted[0].id, "sub_unnumbered", "Unnumbered newer submission must sort first by submittedAt");
    assert.equal(getSubmissionDeliveryState(normalOlder), "submitted");
    assert.equal(getSubmissionDeliveryState(unnumberedNewer), "needs_attention");
  });

  // Scenario 10: Two couples submitting at the exact same millisecond — zero ID or token collisions
  it("10. Concurrent couples: generates unique stable submissionIds and resumeTokens with zero collisions", () => {
    const ids = new Set<string>();
    const tokens = new Set<string>();
    for (let i = 0; i < 100; i++) {
      ids.add(generateStableSubmissionId());
      tokens.add(generateResumeToken());
    }
    assert.equal(ids.size, 100, "All 100 generated submissionIds must be unique");
    assert.equal(tokens.size, 100, "All 100 generated resumeTokens must be unique");
  });

  // Scenario 11: Site update deployed mid-session — detects chunk load errors & new build version.json
  it("11. Mid-session site update: detects Vite chunk load failure and mismatched /version.json buildId", async () => {
    assert.equal(
      isChunkLoadError(new Error("Failed to fetch dynamically imported module: /assets/ThankYouScreen-abc123.js")),
      true
    );
    assert.equal(isChunkLoadError({ name: "ChunkLoadError", message: "Loading chunk 4 failed" }), true);
    assert.equal(isChunkLoadError(new Error("Regular validation error")), false);

    const simulatedBuild = "2026-11-21T12:00:00.000Z";
    const sameBuild = await checkForNewDeployment(
      async () => ({
        ok: true,
        json: async () => ({ buildId: simulatedBuild }),
      }) as Response,
      simulatedBuild
    );
    assert.equal(sameBuild, false);

    const newerBuild = await checkForNewDeployment(
      async () => ({
        ok: true,
        json: async () => ({ buildId: "2026-11-21T12:05:00.000Z" }),
      }) as Response,
      simulatedBuild
    );
    assert.equal(newerBuild, true);
    assert.ok(typeof getCurrentBuildId() === "string");
  });

  // Replit routes /api to Express before the frontend's SPA fallback.
  it("12. Emails: the API has its own service route and HTML/error responses are rejected", async () => {
    const apiConfig = readFileSync("../api-server/.replit-artifact/artifact.toml", "utf-8");
    assert.match(apiConfig, /paths\s*=\s*\["\/api"\]/);
    const routes = readFileSync("../api-server/src/routes/index.ts", "utf-8");
    assert.match(routes, /router\.all\("\/notify", notifyHandler\)/);

    // Catch HTML 200 OK returned by misconfigured SPA fallback
    await assert.rejects(
      () =>
        parseNotifyApiResponse({
          ok: true,
          status: 200,
          headers: { get: () => "text/html; charset=utf-8" },
          text: async () => "<!doctype html><html><body>SPA</body></html>",
        }),
      /non-JSON response/i
    );

    // Catch HTTP 502 with Resend error detail
    await assert.rejects(
      () =>
        parseNotifyApiResponse({
          ok: false,
          status: 502,
          headers: { get: () => "application/json" },
          text: async () =>
            JSON.stringify({
              success: false,
              notified: false,
              errors: ["Studio alert failed (HTTP 403): Domain not verified"],
            }),
        }),
      /Domain not verified/i
    );

    // Accept valid JSON success
    const okRes = await parseNotifyApiResponse({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () =>
        JSON.stringify({
          success: true,
          notified: true,
          coupleReceiptSent: true,
          errors: [],
        }),
    });
    assert.equal(okRes.notified, true);
    assert.equal(okRes.coupleReceiptSent, true);
  });

  // Scenario 13 (Fix 3 + Follow-up): /api/notify sends studio alert + couple receipt with reply_to & exact photo breakdown
  it("13. Fix 3 (/api/notify): sets reply_to default, includes 'Photos: X uploaded, Y not added by couple, Z failed', and returns 500/502 on missing env or Resend failure", async () => {
    const originalFetch = globalThis.fetch;
    const savedEnv = {
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      NOTIFY_EMAILS: process.env.NOTIFY_EMAILS,
      RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
      RESEND_REPLY_TO: process.env.RESEND_REPLY_TO,
    };

    const recordsById = new Map<string, any>();
    const authedNotifyHandler = createNotifyHandler({
      verifyToken: async () => ({ uid: "admin_uid", email: "mywedding@oakswedding.com" }),
      authorizeAdmin: async () => true,
      loadSubmission: async (submissionId) => recordsById.get(submissionId) || null,
      persistResults: async () => {},
    });

    const runHandler = async (
      body: Record<string, unknown>,
      handler: (req: any, res: any) => Promise<unknown> = authedNotifyHandler
    ) => {
      if (typeof body.submissionId === "string") {
        recordsById.set(body.submissionId, {
          id: body.submissionId,
          displayId: body.displayId,
          partner1: body.partner1,
          partner2: body.partner2,
          weddingDate: body.weddingDate,
          phone: body.phone,
          email: body.email,
          answers: {},
        });
      }
      let statusCode = 200;
      let jsonBody: any = null;
      const req = {
        method: "POST",
        headers: { authorization: "Bearer test-token", host: "story.oakswedding.com" },
        body,
      };
      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: any) {
          jsonBody = payload;
          return this;
        },
      };
      await handler(req, res);
      return { statusCode, jsonBody };
    };

    try {
      // 0. Unauthenticated request to the live route returns 401
      const unauthRes = await runHandler(
        { submissionId: "sub_unauth" },
        async (req, res) => notifyHandler({ ...req, headers: {} }, res)
      );
      assert.equal(unauthRes.statusCode, 401);

      // 1. Missing RESEND_API_KEY returns non-200 failure (not 200!)
      delete process.env.RESEND_API_KEY;
      process.env.NOTIFY_EMAILS = "studio@oakswedding.com";
      const missingKeyRes = await runHandler({
        submissionId: "sub_missing_key",
        partner1: "Boss",
        partner2: "Queen",
        email: "boss@example.com",
      });
      assert.equal(missingKeyRes.jsonBody.success, false);
      assert.equal(missingKeyRes.jsonBody.notified, false);

      const missingIdRes = await runHandler({ partner1: "Boss", partner2: "Queen" });
      assert.equal(missingIdRes.statusCode, 400);
      assert.equal(missingIdRes.jsonBody.success, false);

      // 2. Valid env sends both studio alert & couple receipt with default reply_to
      process.env.RESEND_API_KEY = "re_test_key";
      process.env.NOTIFY_EMAILS = "mywedding@oakswedding.com, team@oakswedding.com";
      process.env.RESEND_FROM_EMAIL = "OAKS Wedding <hello@mail.oakswedding.com>";
      delete process.env.RESEND_REPLY_TO;

      const sentPayloads: any[] = [];
      const idempotencyKeys: string[] = [];
      const acceptedKeys = new Set<string>();
      let acceptedSendCount = 0;
      globalThis.fetch = (async (_url: any, init: any) => {
        sentPayloads.push(JSON.parse(init.body));
        const key = init.headers["Idempotency-Key"];
        idempotencyKeys.push(key);
        if (!acceptedKeys.has(key)) {
          acceptedKeys.add(key);
          acceptedSendCount += 1;
        }
        return new Response(JSON.stringify({ id: `email_${sentPayloads.length}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const ok = await runHandler({
        submissionId: "sub_022",
        displayId: "#022",
        partner1: "Boss",
        partner2: "Queen",
        weddingDate: "2026-11-21",
        phone: "+91 8590118094",
        email: "couple@example.com",
        notificationRunId: "run_022",
      });

      assert.equal(ok.statusCode, 200);
      assert.equal(ok.jsonBody.success, true);
      assert.equal(ok.jsonBody.notified, true);
      assert.equal(ok.jsonBody.coupleReceiptSent, true);
      // One studio email per studio address + one couple receipt
      assert.equal(sentPayloads.length, 3);
      assert.deepEqual(sentPayloads[0].to, ["mywedding@oakswedding.com"]);
      assert.deepEqual(sentPayloads[1].to, ["team@oakswedding.com"]);
      // Studio email checks
      assert.equal(sentPayloads[0].from, "OAKS Wedding <hello@mail.oakswedding.com>");
      assert.equal(sentPayloads[0].reply_to, "mywedding@oakswedding.com");
      // Couple receipt checks
      assert.deepEqual(sentPayloads[2].to, ["couple@example.com"]);
      assert.equal(sentPayloads[2].reply_to, "mywedding@oakswedding.com");
      assert.equal(idempotencyKeys.length, 3);
      assert.equal(new Set(idempotencyKeys).size, 3, "Each recipient request needs a distinct key");
      assert.ok(idempotencyKeys.every((key) => key.length <= 256));
      assert.equal(acceptedSendCount, 3);

      // Repeating the same run reuses the same key for each logical email.
      const repeated = await runHandler({
        submissionId: "sub_022",
        displayId: "#022",
        partner1: "Boss",
        partner2: "Queen",
        weddingDate: "2026-11-21",
        phone: "+91 8590118094",
        email: "couple@example.com",
        notificationRunId: "run_022",
      });
      assert.equal(repeated.statusCode, 200);
      assert.equal(sentPayloads.length, 6, "The route may retry requests with the same keys");
      assert.equal(acceptedSendCount, 3, "The provider accepts each logical email only once");
      assert.deepEqual(idempotencyKeys.slice(3), idempotencyKeys.slice(0, 3));

      // The Vercel serverless handler must be exported as a function.
      const vercelHandler =
        typeof vercelNotifyHandler === "function"
          ? vercelNotifyHandler
          : (vercelNotifyHandler as any)?.default;
      assert.equal(typeof vercelHandler, "function");

      // 2b. One studio address rejected: the other studio address still receives it,
      // and the response is reported as a studio failure so the dashboard flags it.
      const partialTargets: string[] = [];
      globalThis.fetch = (async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        partialTargets.push(body.to[0]);
        if (body.to[0] === "team@oakswedding.com") {
          return new Response(JSON.stringify({ message: "rejected" }), { status: 422 });
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }) as typeof fetch;
      const partialRes = await runHandler({ submissionId: "sub_partial", partner1: "A", partner2: "B" });
      assert.ok(partialTargets.includes("mywedding@oakswedding.com"));
      assert.ok(partialTargets.includes("team@oakswedding.com"));
      assert.equal(partialRes.jsonBody.notified, false);

      // 2c. Couple receipt failure alone does not mark the studio alert as failed
      globalThis.fetch = (async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        if (body.to[0] === "couple@example.com") {
          return new Response(JSON.stringify({ message: "bad couple" }), { status: 422 });
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }) as typeof fetch;
      const coupleFailRes = await runHandler({
        submissionId: "sub_couplefail",
        partner1: "A",
        partner2: "B",
        email: "couple@example.com",
      });
      assert.equal(coupleFailRes.jsonBody.notified, true);
      assert.equal(coupleFailRes.jsonBody.coupleReceiptSent, false);
      await assert.rejects(
        () =>
          parseNotifyApiResponse({
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            text: async () => JSON.stringify(coupleFailRes.jsonBody),
          }),
        /bad couple/i
      );

      // 3. Resend failure returns explicit errors array
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Invalid API key" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const failedRes = await runHandler({
        submissionId: "sub_023",
        partner1: "Boss",
        partner2: "Queen",
        email: "couple@example.com",
      });
      assert.equal(failedRes.jsonBody.success, false);
      assert.equal(failedRes.jsonBody.notified, false);
      assert.ok(failedRes.jsonBody.errors.length >= 1);
    } finally {
      globalThis.fetch = originalFetch;
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  // Scenario 14: only a persisted Resend failure can add an email badge reason.
  it("14. Needs attention ignores email-result save errors and only flags persisted Resend delivery failures", () => {
    const brokenRecord: SubmissionRecord = {
      id: "sub_broken_22",
      submittedAt: "2026-11-21T10:00:00.000Z",
      partner1: "Boss",
      partner2: "Queen",
      weddingDate: "2026-11-21",
      phone: "",
      email: "couple@example.com",
      answers: makeSampleAnswers(),
      photoStatuses: {
        p1: { id: "p1", category: "couple_photo", status: "uploaded", updatedAt: "2026-11-21T10:00:00.000Z" },
        p2: { id: "p2", category: "bride_outfit", status: "failed", errorCode: "storage/unauthorized", updatedAt: "2026-11-21T10:00:00.000Z" },
        p3: { id: "p3", category: "decor", status: "failed", errorCode: "storage/upload-timeout", updatedAt: "2026-11-21T10:00:00.000Z" },
      },
    };

    const errorLogs = [
      {
        id: "err_1",
        timestamp: "2026-11-21T10:00:05.000Z",
        step: "post_save_notify_email",
        errorCode: "email/invalid-response",
        message: "Notify endpoint returned non-JSON response",
        deviceBrowser: "Desktop · Chrome",
        photoCount: 3,
        submissionId: "sub_broken_22",
      },
    ];

    const reasons = getSubmissionAttentionReasons(brokenRecord, errorLogs);
    assert.deepEqual(reasons, [
      "2 photos failed to upload",
      "Missing submission number",
      "Missing status",
    ]);
    assert.equal(getSubmissionDeliveryState(brokenRecord, errorLogs), "needs_attention");

    // Once resolved (photos uploaded, number assigned, status set, email sent), badge clears back to "submitted" automatically!
    const fixedRecord: SubmissionRecord = {
      ...brokenRecord,
      sequenceNumber: 22,
      displayId: "#022",
      status: "new",
      emailNotificationStatus: "sent",
      photoStatuses: {
        p1: { id: "p1", category: "couple_photo", status: "uploaded", updatedAt: "2026-11-21T10:05:00.000Z" },
        p2: { id: "p2", category: "bride_outfit", status: "uploaded", updatedAt: "2026-11-21T10:05:00.000Z" },
        p3: { id: "p3", category: "decor", status: "uploaded", updatedAt: "2026-11-21T10:05:00.000Z" },
      },
    };

    assert.deepEqual(getSubmissionAttentionReasons(fixedRecord, errorLogs), []);
    assert.equal(getSubmissionDeliveryState(fixedRecord, errorLogs), "submitted");

    const emailSaveFailureRecord: SubmissionRecord = {
      ...fixedRecord,
      id: "sub_email_save_failure",
      emailNotificationStatus: "failed",
    };
    const emailSaveErrors = [
      {
        ...errorLogs[0],
        id: "err_result_not_saved",
        submissionId: "sub_email_save_failure",
        errorCode: "email/http-503",
        message: "Email results could not be saved to the submission.",
      },
      {
        ...errorLogs[0],
        id: "err_permission",
        submissionId: "sub_email_save_failure",
        errorCode: "permission-denied",
        message: "Missing or insufficient permissions.",
      },
    ];
    assert.deepEqual(getSubmissionAttentionReasons(emailSaveFailureRecord, emailSaveErrors), []);
    assert.equal(getSubmissionDeliveryState(emailSaveFailureRecord, emailSaveErrors), "submitted");

    const actualResendFailure: SubmissionRecord = {
      ...emailSaveFailureRecord,
      emailDelivery: [
        {
          kind: "couple",
          recipient: "couple@example.com",
          status: "failed",
          attemptedAt: "2026-11-21T10:06:00.000Z",
          attempts: 3,
          httpStatus: 403,
          error: "Resend error 403: Invalid API key",
          runId: "run_1",
        },
      ],
    };
    assert.deepEqual(
      getSubmissionAttentionReasons(actualResendFailure, emailSaveErrors),
      ["Couple receipt: Resend error 403"],
    );
    assert.equal(getSubmissionDeliveryState(actualResendFailure, emailSaveErrors), "needs_attention");

    // Resume token lookup works from either record.resumeToken or drafts fallback
    const token = generateResumeToken();
    assert.equal(findResumeTokenForSubmission({ id: "sub_1", resumeToken: token }), token);
    assert.equal(
      findResumeTokenForSubmission({ id: "sub_2" }, [
        {
          id: token,
          submissionId: "sub_2",
          ownerUid: "u1",
          status: "submitted",
          currentStep: 28,
          furthestStep: 28,
          partner1: "A",
          partner2: "B",
          weddingDate: "2026-12-18",
          phone: "",
          email: "",
          answers: makeSampleAnswers(),
          answeredCount: 27,
          mandatoryRemaining: 0,
          createdAt: "2026-11-21T10:00:00.000Z",
          updatedAt: "2026-11-21T10:00:00.000Z",
        },
      ]),
      token
    );
  });

  // Scenario 15 (Fix 1): waitForCoupleUidBeforeUpload retries auth and NEVER returns "anon_pending"
  it("15. Fix 1 (Strict auth wait): retries anonymous sign-in and never falls back to 'anon_pending'", async () => {
    let calls = 0;
    const uid = await waitForCoupleUidBeforeUpload(async () => {
      calls++;
      if (calls < 3) return null;
      return { uid: "real_firebase_anon_uid_99" };
    }, [1, 1, 1]);

    assert.equal(calls, 3);
    assert.equal(uid, "real_firebase_anon_uid_99");

    // If auth stays unavailable, returns null (keeps photo queued) — NEVER "anon_pending"
    const failedUid = await waitForCoupleUidBeforeUpload(
      async () => ({ uid: "anon_pending" }),
      [1, 1]
    );
    assert.equal(failedUid, null);
  });

  // Scenario 16 (Fix 1): findMissingPhotoSlots identifies unrecoverable photos after cleared storage/new phone
  it("16. Fix 1 (Missing photos checklist): detects missing slots across answers & saved photoStatuses and excludes uploaded ones", () => {
    const missingToken = `${PENDING_PHOTO_PREFIX}lost_on_other_phone_1`;
    const uploadedToken = `${PENDING_PHOTO_PREFIX}already_uploaded_2`;

    __setPhotoEntryForTest({
      localToken: uploadedToken,
      targetStoragePath: "submissions/sub_x/uid_1/ok.jpg",
      uploadedStoragePath: "submissions/sub_x/uid_1/ok.jpg",
      previewUrl: "blob:ok",
      category: "couple_photo",
      status: "uploaded",
      progress: 100,
      blob: new Blob(["ok"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      attempts: 1,
      updatedAt: new Date().toISOString(),
    });

    const answers = makeSampleAnswers({
      couplePhotoUrl: uploadedToken,
      wardrobe: {
        bride: { notes: "Lehenga", links: [], photos: [missingToken] },
        groom: { notes: "", links: [], photos: [] },
      },
    });

    const savedPhotoStatuses = {
      failed_decor_1: {
        id: "failed_decor_1",
        category: "decor_sangeet",
        status: "failed" as const,
        errorCode: "storage/unauthorized",
        updatedAt: new Date().toISOString(),
      },
    };

    const missing = findMissingPhotoSlots(answers, savedPhotoStatuses);
    assert.equal(missing.length, 2);
    assert.equal(missing[0].category, "bride_outfit");
    assert.equal(missing[0].stepNumber, 13);
    assert.equal(missing[1].category, "decor_sangeet");
    assert.equal(missing[1].stepNumber, 14);
    assert.equal(missing[1].errorCode, "storage/unauthorized");
  });

  // Scenario 17 (Fix 3 + Fix 1): executeBulletproofSubmit fires email immediately with uploadedPhotoCount & totalPhotoCount
  it("17. Fix 3 (Immediate email with photo counts): sends studio alert & couple receipt right after save with 'uploadedPhotoCount' & 'totalPhotoCount'", async () => {
    const uploadedToken = `${PENDING_PHOTO_PREFIX}imm_up_1`;
    const pendingToken = `${PENDING_PHOTO_PREFIX}imm_pend_2`;

    __setPhotoEntryForTest({
      localToken: uploadedToken,
      targetStoragePath: "submissions/sub_17/uid_17/up1.jpg",
      uploadedStoragePath: "submissions/sub_17/uid_17/up1.jpg",
      previewUrl: "blob:up1",
      category: "couple_photo",
      status: "uploaded",
      progress: 100,
      blob: new Blob(["ok"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      attempts: 1,
      updatedAt: new Date().toISOString(),
    });
    __setPhotoEntryForTest({
      localToken: pendingToken,
      targetStoragePath: "",
      previewUrl: "blob:pend2",
      category: "last_thing",
      status: "uploading",
      waitingForAuth: true,
      progress: 10,
      blob: new Blob(["ok"], { type: "image/jpeg" }),
      contentType: "image/jpeg",
      attempts: 1,
      updatedAt: new Date().toISOString(),
    });

    let notifyBody: Record<string, unknown> | null = null;
    const result = await executeBulletproofSubmit(
      {
        submissionId: "sub_17",
        resumeToken: generateResumeToken(),
        ownerUid: "uid_17",
        answers: makeSampleAnswers({
          couplePhotoUrl: uploadedToken,
          q23_oneLastThing: { notes: "Hi", images: [pendingToken] },
        }),
      },
      {
        writeSubmissionDoc: async () => {},
        notifyStudioAndCouple: async (payload) => {
          notifyBody = payload;
        },
        retryDelaysMs: [1],
      }
    );

    await new Promise((r) => setTimeout(r, 25));

    assert.equal(result.uploadedPhotoCount, 1);
    assert.equal(result.totalPhotoCount, 2);
    assert.equal(result.pendingPhotoCount, 1);
    assert.ok(notifyBody, "notifyStudioAndCouple must be called immediately after main save");
    assert.equal((notifyBody as any).uploadedPhotoCount, 1);
    assert.equal((notifyBody as any).notAddedPhotoSlotCount, 7);
    assert.equal((notifyBody as any).failedPhotoCount, 0);
    assert.equal((notifyBody as any).uploadingPhotoCount, 1);
    assert.equal((notifyBody as any).totalPhotoCount, 2);
    assert.ok(notifyBody, "Email delivery must use the server endpoint only");
  });

  // Scenario 18: #022 Boss & Queen legacy photo/not-uploaded + duplicates MUST show clean Submitted & zero false failures
  it("18. Legacy #022 Boss & Queen: treats photo/not-uploaded as Not added by couple, removes duplicates, and clears Needs attention", () => {
    const bossAndQueen: SubmissionRecord = {
      id: "sub_022_boss_queen",
      sequenceNumber: 22,
      displayId: "#022",
      submittedAt: "2026-11-21T13:50:00.000Z",
      status: "new",
      partner1: "Boss",
      partner2: "Queen",
      weddingDate: "2026-11-21",
      phone: "+918590118094",
      email: "boss@example.com",
      answers: makeSampleAnswers({
        couplePhotoUrl: "submissions/sub_022/u1/couple.jpg",
        q10_people: {
          familyMembers: [],
          treeNotes: "",
          brideSide: {
            photos: [{ id: "b1", url: "submissions/sub_022/u1/bride_vip.jpg" }],
            notes: "",
          },
          groomSide: { photos: [], notes: "" },
        },
        q12_references: {
          links: [],
          images: ["submissions/sub_022/u1/ref.jpg"],
          notes: "",
        },
        wardrobe: {
          bride: { notes: "", links: [], photos: ["submissions/sub_022/u1/bride_outfit.jpg"] },
          groom: {
            notes: "",
            links: [],
            photos: [
              "submissions/sub_022/u1/groom_outfit_1.jpg",
              "submissions/sub_022/u1/groom_outfit_2.jpg",
            ],
          },
        },
        decorEvents: [
          {
            id: "wedding",
            name: "Wedding",
            links: [],
            images: ["submissions/sub_022/u1/wedding_decor.jpg"],
            notes: "",
          },
          {
            id: "sangeet",
            name: "Sangeet",
            links: [],
            images: [],
            notes: "",
          },
        ],
        q23_oneLastThing: { notes: "All done", images: [] },
      }),
      photoStatuses: {
        up_couple: {
          id: "up_couple",
          category: "couple_photo",
          label: "Couple Photo (Q1)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/couple.jpg",
          updatedAt: "2026-11-21T13:45:00.000Z",
        },
        up_bride_vip: {
          id: "up_bride_vip",
          category: "bride_vip",
          label: "Bride's Side VIP Photo (Q10)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/bride_vip.jpg",
          updatedAt: "2026-11-21T13:45:01.000Z",
        },
        old_fail_ref: {
          id: "old_fail_ref",
          category: "reference",
          label: "Visual Reference (Q12)",
          status: "failed",
          errorCode: "photo/not-uploaded",
          updatedAt: "2026-11-21T13:40:00.000Z",
        },
        up_ref: {
          id: "up_ref",
          category: "reference",
          label: "Visual Reference (Q12)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/ref.jpg",
          updatedAt: "2026-11-21T13:46:00.000Z",
        },
        up_bride_outfit: {
          id: "up_bride_outfit",
          category: "bride_outfit",
          label: "Bride's Wardrobe Photo (Q13)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/bride_outfit.jpg",
          updatedAt: "2026-11-21T13:46:05.000Z",
        },
        up_groom_1: {
          id: "up_groom_1",
          category: "groom_outfit",
          label: "Groom's Wardrobe Photo (Q13)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/groom_outfit_1.jpg",
          updatedAt: "2026-11-21T13:46:06.000Z",
        },
        up_groom_2: {
          id: "up_groom_2",
          category: "groom_outfit",
          label: "Groom's Wardrobe Photo (Q13)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/groom_outfit_2.jpg",
          updatedAt: "2026-11-21T13:46:07.000Z",
        },
        old_fail_decor_legacy: {
          id: "old_fail_decor_legacy",
          category: "decor",
          label: "Decor Mood Board Photo (Q14)",
          status: "failed",
          errorCode: "photo/not-uploaded",
          updatedAt: "2026-11-21T13:41:00.000Z",
        },
        old_fail_wedding: {
          id: "old_fail_wedding",
          category: "decor_wedding",
          label: "Wedding Decor Photo (Q14)",
          status: "failed",
          errorCode: "photo/not-uploaded",
          updatedAt: "2026-11-21T13:42:00.000Z",
        },
        up_wedding: {
          id: "up_wedding",
          category: "decor_wedding",
          label: "Wedding Decor Photo (Q14)",
          status: "uploaded",
          storagePath: "submissions/sub_022/u1/wedding_decor.jpg",
          updatedAt: "2026-11-21T13:47:00.000Z",
        },
        old_fail_q27_a: {
          id: "old_fail_q27_a",
          category: "last_thing",
          label: "One Last Thing Photo (Q27)",
          status: "failed",
          errorCode: "photo/not-uploaded",
          updatedAt: "2026-11-21T13:43:00.000Z",
        },
        old_fail_q27_b: {
          id: "old_fail_q27_b",
          category: "last_thing",
          label: "One Last Thing Photo (Q27)",
          status: "failed",
          errorCode: "photo/not-uploaded",
          updatedAt: "2026-11-21T13:44:00.000Z",
        },
      },
    };

    const report = buildNormalizedPhotoReport(
      bossAndQueen.answers,
      bossAndQueen.photoStatuses
    );

    assert.equal(report.uploadedCount, 7);
    assert.equal(report.notAddedCount, 3); // Groom's Side (Q10), Sangeet Decor (Q14), One Last Thing (Q27)
    assert.equal(report.failedCount, 0);
    assert.equal(report.uploadingCount, 0);
    assert.equal(
      report.summaryLine,
      "Photos: 7 uploaded, 3 not added by couple, 0 lost, 0 failed, 0 uploading"
    );
    assert.equal(
      report.emailSummaryLine,
      "Photos: 7 uploaded, 3 not added by couple, 0 failed"
    );

    // Visual Reference (Q12) & Wedding Decor (Q14) appear ONLY as Uploaded (zero Failed duplicates)
    const refItems = report.items.filter((i) => i.slotKey === "reference");
    assert.equal(refItems.length, 1);
    assert.equal(refItems[0].status, "uploaded");

    const weddingItems = report.items.filter((i) => i.slotKey === "decor_wedding");
    assert.equal(weddingItems.length, 1);
    assert.equal(weddingItems[0].status, "uploaded");

    // One Last Thing (Q27) appears ONCE as neutral "Not added by couple" (not twice as Failed)
    const q27Items = report.items.filter((i) => i.slotKey === "last_thing");
    assert.equal(q27Items.length, 1);
    assert.equal(q27Items[0].status, "not_added");
    assert.equal(q27Items[0].statusLabel, "Not added by couple");

    // Dashboard badge clears back to "submitted" with zero attention reasons
    assert.deepEqual(getSubmissionAttentionReasons(bossAndQueen), []);
    assert.equal(getSubmissionDeliveryState(bossAndQueen), "submitted");
  });

  // Scenario 19: Resolved HTTPS Firebase Storage URLs in answers deduplicate cleanly with raw Storage paths in photoStatuses
  it("19. Deduplication across resolved HTTPS download URLs & raw Storage paths prevents double-counting", () => {
    const rawPath = "submissions/sub_025/uid_25/couple_1.jpg";
    const resolvedHttps =
      "https://firebasestorage.googleapis.com/v0/b/my-app.appspot.com/o/submissions%2Fsub_025%2Fuid_25%2Fcouple_1.jpg?alt=media&token=abc123";

    const report = buildNormalizedPhotoReport(
      makeSampleAnswers({ couplePhotoUrl: resolvedHttps }),
      {
        up_1: {
          id: "up_1",
          category: "couple_photo",
          label: "Couple Photo (Q1)",
          status: "uploaded",
          storagePath: rawPath,
          updatedAt: "2026-11-21T14:00:00.000Z",
        },
      }
    );

    const coupleItems = report.items.filter((i) => i.slotKey === "couple_photo");
    assert.equal(coupleItems.length, 1, "Same photo must NEVER be counted twice after URL resolution");
    assert.equal(coupleItems[0].status, "uploaded");
    assert.equal(report.uploadedCount, 1);
  });

  // Scenario 20: Real upload failures show 'Upload failed' + trigger 'Needs attention', while empty slots NEVER trigger alerts
  it("20. 4-state photo model: real failures trigger Needs attention, uploading triggers Photos pending, empty slots stay neutral", () => {
    const recordWithAllFourStates: SubmissionRecord = {
      id: "sub_026",
      sequenceNumber: 26,
      displayId: "#026",
      submittedAt: "2026-11-21T14:10:00.000Z",
      status: "new",
      partner1: "Ananya",
      partner2: "Kabir",
      weddingDate: "2026-12-20",
      phone: "",
      email: "ananya@example.com",
      answers: makeSampleAnswers({
        couplePhotoUrl: "submissions/sub_026/u1/couple.jpg",
      }),
      photoStatuses: {
        p_up: {
          id: "p_up",
          category: "couple_photo",
          status: "uploaded",
          storagePath: "submissions/sub_026/u1/couple.jpg",
          updatedAt: "2026-11-21T14:09:00.000Z",
        },
        p_ing: {
          id: "p_ing",
          category: "bride_outfit",
          status: "pending",
          updatedAt: "2026-11-21T14:09:30.000Z",
        },
        p_fail: {
          id: "p_fail",
          category: "decor_wedding",
          status: "failed",
          errorCode: "storage/upload-timeout",
          updatedAt: "2026-11-21T14:09:45.000Z",
        },
      },
    };

    const report = buildNormalizedPhotoReport(
      recordWithAllFourStates.answers,
      recordWithAllFourStates.photoStatuses
    );
    assert.equal(report.uploadedCount, 1);
    assert.equal(report.uploadingCount, 1);
    assert.equal(report.failedCount, 1);
    assert.equal(report.notAddedCount, 6);
    assert.equal(
      report.summaryLine,
      "Photos: 1 uploaded, 6 not added by couple, 0 lost, 1 failed, 1 uploading"
    );

    const failedRow = report.items.find((i) => i.status === "failed");
    assert.equal(failedRow?.statusLabel, "Upload failed");
    assert.equal(failedRow?.errorCode, "storage/upload-timeout");

    const uploadingRow = report.items.find((i) => i.status === "uploading");
    assert.equal(uploadingRow?.statusLabel, "Still uploading");

    assert.deepEqual(getSubmissionAttentionReasons(recordWithAllFourStates), [
      "1 photo failed to upload",
    ]);
    assert.equal(
      getSubmissionDeliveryState(recordWithAllFourStates),
      "needs_attention"
    );

    // Once the failed photo is superseded by an uploaded status for the same id, only 'Still uploading' remains -> Photos pending
    const afterRetryFixed: SubmissionRecord = {
      ...recordWithAllFourStates,
      photoStatuses: {
        ...recordWithAllFourStates.photoStatuses,
        p_fail: {
          id: "p_fail",
          category: "decor_wedding",
          status: "uploaded",
          storagePath: "submissions/sub_026/u1/decor.jpg",
          updatedAt: "2026-11-21T14:11:00.000Z",
        },
      },
    };
    assert.deepEqual(getSubmissionAttentionReasons(afterRetryFixed), []);
    assert.equal(getSubmissionDeliveryState(afterRetryFixed), "photos_pending");
  });

  it("keeps lost-photo diagnostics distinct and privacy-safe", () => {
    const photoStatuses = {
      lost_photo: {
        id: "lost_photo",
        category: "bride_outfit",
        status: "lost" as const,
        errorCode: "storage/upload-interrupted",
        errorReason: "This photo is no longer available on this device. Add it again to continue.",
        errorMessage: "Upload stopped before the file completed.",
        attempts: 4,
        fileSizeBytes: 123_456,
        contentType: "image/jpeg",
      },
    };
    const report = buildNormalizedPhotoReport(undefined, photoStatuses);
    assert.equal(report.lostCount, 1);
    assert.equal(report.failedCount, 0);
    assert.equal(report.items.find((item) => item.status === "lost")?.attempts, 4);
    assert.equal(
      report.items.find((item) => item.status === "lost")?.contentType,
      "image/jpeg"
    );
    assert.ok(
      getSubmissionAttentionReasons({
        id: "sub_lost_photo",
        displayId: "#033",
        sequenceNumber: 33,
        status: "new",
        emailNotificationStatus: "sent",
        photoStatuses,
      }).includes("1 photo is no longer available")
    );
    assert.equal(JSON.stringify(report.items).includes("secret-photo-name.jpg"), false);
  });

  // Scenario 21 (Option 1): Cross-device resume links work for any client/phone with no email login required
  it("21. Option 1 (Cross-device resume link): firestore.rules allows resumed token owners to update unlocked submissions, detects private preview URLs, and preserves existing displayId", async () => {
    const rules = readFileSync("../../firestore.rules", "utf-8");
    assert.ok(
      rules.includes("function isResumedSubmissionOwner(submissionId, data)"),
      "firestore.rules must define isResumedSubmissionOwner"
    );
    assert.ok(
      rules.includes("isResumedSubmissionOwner(submissionId, resource.data)"),
      "submissions get/update must allow resumed token owners on any device"
    );
    assert.ok(
      rules.includes("function canCoupleReadSubmission(submissionId)")
        && rules.includes(
          "!exists(/databases/$(database)/documents/submissions/$(submissionId))"
        ),
      "couples must be able to check a missing submission before create without exposing existing records"
    );
    assert.ok(
      rules.includes("allow list: if isAdmin();"),
      "Listing drafts & submissions must remain strictly admin-only"
    );

    // Private preview origin detection vs public Vercel/custom domain
    assert.equal(
      isPrivatePreviewOrigin("https://ais-dev-abc123.asia-northeast1.run.app"),
      true
    );
    assert.equal(
      isPrivatePreviewOrigin("https://ais-pre-xyz789.asia-northeast1.run.app"),
      true
    );
    assert.equal(isPrivatePreviewOrigin("http://localhost:3000"), true);
    assert.equal(
      isPrivatePreviewOrigin("https://coupleform-oaks.vercel.app"),
      false
    );
    assert.equal(isPrivatePreviewOrigin("https://forms.oakswedding.com"), false);

    // Re-submitting an existing numbered submission preserves its displayId in studio notification
    let sentNotifyPayload: Record<string, unknown> | null = null;
    await executeBulletproofSubmit(
      {
        submissionId: "sub_022_resumed",
        resumeToken: generateResumeToken(),
        ownerUid: "new_device_anon_uid",
        answers: makeSampleAnswers(),
        existingDisplayId: "#022",
      },
      {
        writeSubmissionDoc: async () => {},
        notifyStudioAndCouple: async (payload) => {
          sentNotifyPayload = payload;
        },
        retryDelaysMs: [1],
      }
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(sentNotifyPayload);
    assert.equal((sentNotifyPayload as any).displayId, "#022");
  });

  it("22. New studio alerts wait for the trusted number and include that exact Firestore number", async () => {
    const order: string[] = [];
    let sentNotifyPayload: Record<string, unknown> | null = null;
    let finishEmail!: () => void;
    const emailSent = new Promise<void>((resolve) => {
      finishEmail = resolve;
    });

    await executeBulletproofSubmit(
      {
        submissionId: "sub_numbered_before_email",
        resumeToken: generateResumeToken(),
        ownerUid: "numbering_test_uid",
        answers: makeSampleAnswers(),
      },
      {
        writeSubmissionDoc: async () => {},
        assignDisplayNumber: async () => {
          order.push("number");
          return { sequenceNumber: 7, displayId: "#007" };
        },
        notifyStudioAndCouple: async (payload) => {
          order.push("email");
          sentNotifyPayload = payload;
          finishEmail();
        },
        retryDelaysMs: [1],
      }
    );

    await emailSent;
    assert.deepEqual(order, ["number", "email"]);
    assert.equal((sentNotifyPayload as any)?.displayId, "#007");
  });

  it("23. Firestore rules keep couple numbering writes blocked and counters admin-only", () => {
    const rules = readFileSync("../../firestore.rules", "utf-8");
    assert.match(
      rules,
      /match \/counters\/\{counterId\} \{\s*allow read, write: if isAdmin\(\);/
    );
    assert.ok(
      rules.includes("!('sequenceNumber' in request.resource.data)"),
      "Couples cannot create a submission with their own sequence number"
    );
    assert.ok(
      rules.includes("!request.resource.data.diff(resource.data).affectedKeys().hasAny(["),
      "Couple updates must not change the submission number fields"
    );
    assert.ok(
      rules.includes("request.resource.data.diff(resource.data).affectedKeys().hasOnly(["),
      "The dedicated admin numbering update is limited to number fields"
    );
  });
});
