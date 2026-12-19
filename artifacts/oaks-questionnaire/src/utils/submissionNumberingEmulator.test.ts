/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from "node:assert/strict";
import test from "node:test";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import {
  handleSubmissionNumberingRequest,
  readAdminMoodboardImage,
} from "@workspace/submission-numbering";

const projectId = "oaks-couple-questionnaire";
const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST;
const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const storageEmulator = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
const shouldRun = Boolean(firestoreEmulator && authEmulator && storageEmulator);

async function signUpTestUser(email: string, password: string): Promise<{
  uid: string;
  idToken: string;
}> {
  const response = await fetch(
    `http://${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-test-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const result = (await response.json()) as {
    localId?: string;
    idToken?: string;
    error?: unknown;
  };
  assert.equal(response.ok, true, JSON.stringify(result));
  assert.ok(result.localId);
  assert.ok(result.idToken);
  return { uid: result.localId, idToken: result.idToken };
}

async function firestoreRestPatch(
  documentPath: string,
  idToken: string,
  fields: Record<string, { integerValue?: string; stringValue?: string }>,
  fieldPaths: string[]
): Promise<Response> {
  const query = fieldPaths
    .map((field) => `updateMask.fieldPaths=${encodeURIComponent(field)}`)
    .join("&");
  return fetch(
    `http://${firestoreEmulator}/v1/projects/${projectId}/databases/(default)/documents/${documentPath}?${query}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fields }),
    }
  );
}

test(
  "trusted numbering serializes concurrent submissions, deletes atomically, and protects number fields",
  { skip: !shouldRun },
  async () => {
    const seedApp = initializeApp({ projectId }, "submission-numbering-emulator-test");
    const db = getFirestore(seedApp);
    const existing = await db.collection("submissions").get();
    const cleanupBatch = db.batch();
    existing.docs.forEach((document) => cleanupBatch.delete(document.ref));
    cleanupBatch.delete(db.collection("counters").doc("submissions"));
    await cleanupBatch.commit();

    const couple = await signUpTestUser(
      "numbering-couple@oaks.test",
      "emulator-only-password"
    );
    const admin = await signUpTestUser(
      "numbering-admin@oaks.test",
      "emulator-only-password"
    );
    await db.collection("admins").doc("numbering-admin@oaks.test").set({
      active: true,
    });
    const coupleToken = couple.idToken;
    const adminToken = admin.idToken;
    const imagePath = "submissions/numbering-image-test/admin/moodboard.png";
    const originalImageBytes = Buffer.from([137, 80, 78, 71, 0, 1, 2, 3, 255]);
    const imageFile = getStorage(seedApp)
      .bucket("oaks-couple-questionnaire.firebasestorage.app")
      .file(imagePath);
    await imageFile.save(originalImageBytes, {
      metadata: { contentType: "image/png" },
    });
    const proxiedImage = await readAdminMoodboardImage({
      authorization: `Bearer ${adminToken}`,
      source: imagePath,
    });
    assert.deepEqual(proxiedImage.bytes, originalImageBytes);
    assert.equal(proxiedImage.contentType, "image/png");
    await assert.rejects(
      readAdminMoodboardImage({
        authorization: `Bearer ${coupleToken}`,
        source: imagePath,
      }),
      (error: unknown) =>
        error instanceof Error &&
        "code" in error &&
        error.code === "admin_required"
    );
    await imageFile.delete();

    const dates = [
      "2026-11-01T10:00:00.000Z",
      "2026-11-02T10:00:00.000Z",
      "2026-11-03T10:00:00.000Z",
    ];
    for (const [index, id] of ["numbering-test-a", "numbering-test-b", "numbering-test-c"].entries()) {
      await db.collection("submissions").doc(id).set({
        partner1: `Test ${index + 1}`,
        partner2: "Couple",
        ownerUid: couple.uid,
        participantUids: [couple.uid],
        submittedAt: dates[index],
        sequenceNumber: index + 1,
        displayId: `#00${index + 1}`,
      });
    }
    await db.collection("counters").doc("submissions").set({ current: 3 });

    const numberChangesFromCouple = await firestoreRestPatch(
      "submissions/numbering-test-a",
      coupleToken,
      { sequenceNumber: { integerValue: "50" } },
      ["sequenceNumber"]
    );
    assert.equal(numberChangesFromCouple.status, 403);
    const counterWriteFromCouple = await firestoreRestPatch(
      "counters/submissions",
      coupleToken,
      { current: { integerValue: "50" } },
      ["current"]
    );
    assert.equal(counterWriteFromCouple.status, 403);

    const unauthorizedDelete = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${coupleToken}`,
      body: { action: "delete", submissionId: "numbering-test-b" },
    });
    assert.equal(unauthorizedDelete.status, 403);

    const deleted = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: { action: "delete", submissionId: "numbering-test-b" },
    });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const afterDeleteA = (await db.doc("submissions/numbering-test-a").get()).data();
    const afterDeleteC = (await db.doc("submissions/numbering-test-c").get()).data();
    assert.equal(afterDeleteA?.sequenceNumber, 1);
    assert.equal(afterDeleteC?.sequenceNumber, 2);
    assert.equal(afterDeleteC?.displayId, "#002");
    assert.equal(
      (await db.doc("counters/submissions").get()).data()?.current,
      2
    );

    const nextId = "numbering-test-d";
    await db.doc(`submissions/${nextId}`).set({
      partner1: "Next",
      partner2: "Couple",
      ownerUid: couple.uid,
      participantUids: [couple.uid],
      submittedAt: "2026-11-04T10:00:00.000Z",
    });
    const nextAssigned = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${coupleToken}`,
      body: { action: "assign", submissionId: nextId },
    });
    assert.equal(nextAssigned.status, 200, JSON.stringify(nextAssigned.body));
    assert.deepEqual(nextAssigned.body.number, {
      sequenceNumber: 3,
      displayId: "#003",
    });
    assert.equal(nextAssigned.body.changes, undefined, "A couple must not receive other couples' records");

    const concurrentIds = ["numbering-test-e", "numbering-test-f"];
    for (const [index, id] of concurrentIds.entries()) {
      await db.doc(`submissions/${id}`).set({
        partner1: `Concurrent ${index + 1}`,
        partner2: "Couple",
        ownerUid: couple.uid,
        participantUids: [couple.uid],
        submittedAt: `2026-11-0${5 + index}T10:00:00.000Z`,
      });
    }
    const concurrentResults = await Promise.all(
      concurrentIds.map((submissionId) =>
        handleSubmissionNumberingRequest({
          authorization: `Bearer ${coupleToken}`,
          body: { action: "assign", submissionId },
        })
      )
    );
    assert.ok(concurrentResults.every((result) => result.status === 200));
    const finalDocs = await db.collection("submissions").get();
    const finalNumbers = finalDocs.docs
      .map((document) => document.data().sequenceNumber)
      .sort((left, right) => left - right);
    assert.deepEqual(finalNumbers, [1, 2, 3, 4, 5]);
    assert.equal(new Set(finalNumbers).size, 5);
    assert.equal(
      (await db.doc("counters/submissions").get()).data()?.current,
      5
    );

    const adminNumberUpdate = await firestoreRestPatch(
      "submissions/numbering-test-a",
      adminToken,
      { sequenceNumber: { integerValue: "1" } },
      ["sequenceNumber"]
    );
    assert.equal(adminNumberUpdate.status, 200);

    await db.doc("submissions/numbering-test-c").update({
      displayId: "#022", sequenceNumber: 22,
    });
    const preview = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: { action: "preview-renumber" },
    });
    assert.equal(preview.status, 200);
    assert.ok((preview.body.changes as Array<{fromDisplayId: string}>).some((change) => change.fromDisplayId === "#022"));
    const repaired = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: { action: "renumber", expectedRevision: preview.body.revision },
    });
    assert.equal(repaired.status, 200);
    assert.equal((await db.doc("submissions/numbering-test-c").get()).data()?.displayId, "#002");
    const stale = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: { action: "renumber", expectedRevision: preview.body.revision },
    });
    assert.equal(stale.status, 409, "Stale previews must not write");
    assert.equal((await db.doc("submissions/numbering-test-c").get()).data()?.displayId, "#002");

    const recoveredDrafts = [
      {
        id: "resume-token-recovered-numbering-one",
        submissionId: "recovered-numbering-one",
        updatedAt: "2026-11-07T10:00:00.000Z",
        partner1: "Recovered One",
        answers: { eventPhoto: "submissions/recovered-numbering-one/photo.png" },
        submissionPhotoStatuses: {
          eventPhoto: {
            id: "eventPhoto",
            category: "wardrobe",
            status: "uploaded",
            storagePath: "submissions/recovered-numbering-one/photo.png",
            updatedAt: "2026-11-07T10:00:00.000Z",
          },
        },
      },
      {
        id: "resume-token-recovered-numbering-two",
        submissionId: "recovered-numbering-two",
        updatedAt: "2026-11-08T10:00:00.000Z",
        partner1: "Recovered Two",
        answers: { notes: "Kept on the original draft" },
      },
    ];
    const retainedImagePath =
      "submissions/recovered-numbering-one/photo.png";
    const retainedImage = getStorage(seedApp)
      .bucket("oaks-couple-questionnaire.firebasestorage.app")
      .file(retainedImagePath);
    await retainedImage.save(originalImageBytes, {
      metadata: { contentType: "image/png" },
    });

    for (const draft of recoveredDrafts) {
      await db.doc(`drafts/${draft.id}`).set({
        ownerUid: couple.uid,
        submissionId: draft.submissionId,
        status: "draft",
        updatedAt: draft.updatedAt,
        answers: draft.answers,
      });
    }

    const staleDraft = {
      id: "resume-token-recovery-stale-draft",
      submissionId: "recovered-numbering-stale-draft",
      originalUpdatedAt: "2026-11-06T10:00:00.000Z",
      liveUpdatedAt: "2026-11-06T10:05:00.000Z",
      answers: { notes: "The latest saved answer remains in this draft" },
    };
    await db.doc(`drafts/${staleDraft.id}`).set({
      ownerUid: couple.uid,
      submissionId: staleDraft.submissionId,
      status: "draft",
      updatedAt: staleDraft.liveUpdatedAt,
      answers: staleDraft.answers,
    });
    const staleRecovery = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: {
        action: "recover",
        submissionId: staleDraft.submissionId,
        draftId: staleDraft.id,
        sourceDraftUpdatedAt: staleDraft.originalUpdatedAt,
        submission: {
          id: staleDraft.submissionId,
          resumeToken: staleDraft.id,
          recoveredFromDraft: true,
          ownerUid: couple.uid,
          partner1: "Stale",
          partner2: "Draft",
          answers: staleDraft.answers,
        },
      },
    });
    assert.equal(staleRecovery.status, 409);
    assert.equal(
      (await db.doc(`submissions/${staleDraft.submissionId}`).get()).exists,
      false,
      "A rejected recovery never creates an unnumbered submission"
    );
    const stillActiveStaleDraft = (await db.doc(`drafts/${staleDraft.id}`).get()).data();
    assert.equal(stillActiveStaleDraft?.status, "draft");
    assert.equal(stillActiveStaleDraft?.updatedAt, staleDraft.liveUpdatedAt);
    assert.deepEqual(stillActiveStaleDraft?.answers, staleDraft.answers);

    const recoveryBody = (draft: (typeof recoveredDrafts)[number]) => ({
      action: "recover",
      submissionId: draft.submissionId,
      draftId: draft.id,
      sourceDraftUpdatedAt: draft.updatedAt,
      submission: {
        id: draft.submissionId,
        resumeToken: draft.id,
        recoveredFromDraft: true,
        ownerUid: couple.uid,
        partner1: draft.partner1,
        partner2: "Test Couple",
        answers: draft.answers,
        ...("submissionPhotoStatuses" in draft
          ? { photoStatuses: draft.submissionPhotoStatuses }
          : {}),
      },
    });

    const unauthorizedRecovery = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${coupleToken}`,
      body: recoveryBody(recoveredDrafts[0]),
    });
    assert.equal(unauthorizedRecovery.status, 403);
    assert.equal(
      (await db.doc(`drafts/${recoveredDrafts[0].id}`).get()).data()?.status,
      "draft"
    );

    const concurrentRecoveries = await Promise.all(
      recoveredDrafts.map((draft) =>
        handleSubmissionNumberingRequest({
          authorization: `Bearer ${adminToken}`,
          body: recoveryBody(draft),
        })
      )
    );
    assert.ok(
      concurrentRecoveries.every((result) => result.status === 200),
      JSON.stringify(concurrentRecoveries.map((result) => result.body))
    );
    const finalRecoveredNumbers = await Promise.all(
      recoveredDrafts.map(async (draft) => {
        const data = (await db.doc(`submissions/${draft.submissionId}`).get()).data();
        return { sequenceNumber: data?.sequenceNumber, displayId: data?.displayId };
      })
    );
    assert.deepEqual(
      finalRecoveredNumbers.map((number) => number.sequenceNumber).sort((a, b) => a - b),
      [6, 7],
      "Concurrent recovery transactions leave distinct consecutive numbers in Firestore"
    );
    assert.deepEqual(
      finalRecoveredNumbers.map((number) => number.displayId).sort(),
      ["#006", "#007"]
    );
    for (const draft of recoveredDrafts) {
      const recovered = (await db.doc(`submissions/${draft.submissionId}`).get()).data();
      const savedDraft = (await db.doc(`drafts/${draft.id}`).get()).data();
      assert.equal(recovered?.recoveredFromDraft, true);
      assert.equal(recovered?.resumeToken, draft.id);
      assert.equal(savedDraft?.status, "submitted");
      assert.equal(savedDraft?.linkLocked, true);
    }
    assert.equal(
      (await db.doc("counters/submissions").get()).data()?.current,
      7
    );

    const restoreNumbered = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: {
        action: "restore-recovered",
        submissionId: recoveredDrafts[0].submissionId,
        draftId: recoveredDrafts[0].id,
      },
    });
    assert.equal(restoreNumbered.status, 200, JSON.stringify(restoreNumbered.body));
    assert.equal((await db.doc(`submissions/${recoveredDrafts[0].submissionId}`).get()).exists, false);
    const restoredDraft = (await db.doc(`drafts/${recoveredDrafts[0].id}`).get()).data();
    assert.equal(restoredDraft?.status, "draft");
    assert.equal(restoredDraft?.linkLocked, false);
    assert.equal(restoredDraft?.revoked, false);
    assert.deepEqual(restoredDraft?.answers, recoveredDrafts[0].answers);
    assert.equal(
      (restoredDraft?.photoStatuses as Record<string, { storagePath?: string }>)
        ?.eventPhoto?.storagePath,
      retainedImagePath,
      "Photo status metadata on the recovered record is preserved on the draft"
    );
    assert.ok(restoredDraft?.linkExpiresAt);
    assert.equal(
      (await db.doc(`submissions/${recoveredDrafts[1].submissionId}`).get()).data()?.displayId,
      "#006",
      "Removing a numbered recovered record closes the gap atomically"
    );
    assert.equal((await retainedImage.exists())[0], true, "Restoring a draft keeps its photo in Storage");

    const missingPhotoDraft = {
      id: "resume-token-recovered-numbering-missing-photo",
      submissionId: "recovered-numbering-missing-photo",
      updatedAt: "2026-11-09T10:00:00.000Z",
      partner1: "Recovered Missing Photo",
      answers: {
        eventPhoto: "submissions/recovered-numbering-missing-photo/not-there.png",
      },
    };
    await db.doc(`drafts/${missingPhotoDraft.id}`).set({
      ownerUid: couple.uid,
      submissionId: missingPhotoDraft.submissionId,
      status: "draft",
      updatedAt: missingPhotoDraft.updatedAt,
      answers: missingPhotoDraft.answers,
    });
    const missingPhotoRecovery = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: recoveryBody(missingPhotoDraft),
    });
    assert.equal(missingPhotoRecovery.status, 200);
    assert.deepEqual(missingPhotoRecovery.body.number, {
      sequenceNumber: 7,
      displayId: "#007",
    });
    const missingPhotoRestore = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: {
        action: "restore-recovered",
        submissionId: missingPhotoDraft.submissionId,
        draftId: missingPhotoDraft.id,
      },
    });
    assert.equal(missingPhotoRestore.status, 409);
    assert.match(String(missingPhotoRestore.body.error), /not-there\.png/);
    assert.equal(
      (await db.doc(`submissions/${missingPhotoDraft.submissionId}`).get()).exists,
      true,
      "A missing photo prevents deleting the recovered submission"
    );
    assert.equal(
      (await db.doc(`drafts/${missingPhotoDraft.id}`).get()).data()?.status,
      "submitted",
      "A missing photo leaves the draft unchanged"
    );

    await db.doc(`submissions/${recoveredDrafts[1].submissionId}`).update({
      recoveredAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    });
    const expiredRestore = await handleSubmissionNumberingRequest({
      authorization: `Bearer ${adminToken}`,
      body: {
        action: "restore-recovered",
        submissionId: recoveredDrafts[1].submissionId,
        draftId: recoveredDrafts[1].id,
      },
    });
    assert.equal(expiredRestore.status, 410);
    assert.equal(
      (await db.doc(`drafts/${recoveredDrafts[1].id}`).get()).data()?.status,
      "submitted",
      "An expired restore action leaves the draft unchanged"
    );

    const recoveredCleanup = db.batch();
    for (const draft of [...recoveredDrafts, missingPhotoDraft, {
      id: staleDraft.id,
      submissionId: staleDraft.submissionId,
    }]) {
      recoveredCleanup.delete(db.doc(`drafts/${draft.id}`));
      recoveredCleanup.delete(db.doc(`submissions/${draft.submissionId}`));
    }
    for (const document of (await db.collection("submissions").get()).docs) {
      recoveredCleanup.delete(document.ref);
    }
    recoveredCleanup.delete(db.doc("counters/submissions"));
    await recoveredCleanup.commit();
    await retainedImage.delete();
  }
);
