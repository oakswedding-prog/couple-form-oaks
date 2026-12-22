/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from "node:test";
import assert from "node:assert/strict";
import { recoverDraftWithNumbering } from "@workspace/submission-numbering";
import {
  createNotifyHandler,
  persistEmailResultsWithRetry,
  sendOaksEmails,
} from "./email-notifications.js";

interface StoredDoc {
  data: Record<string, unknown>;
  createTimeMs: number;
}

function createFakeFirestore(initial: {
  submissions?: Record<string, Record<string, unknown>>;
  drafts?: Record<string, Record<string, unknown>>;
  counters?: Record<string, Record<string, unknown>>;
}) {
  const collections: Record<string, Map<string, StoredDoc>> = {
    submissions: new Map(),
    drafts: new Map(),
    counters: new Map(),
  };
  let clock = 1000;
  for (const [colName, docs] of Object.entries(initial)) {
    for (const [id, data] of Object.entries(docs || {})) {
      collections[colName].set(id, {
        data: structuredClone(data),
        createTimeMs: clock++,
      });
    }
  }

  let txQueue = Promise.resolve();

  const makeDocRef = (colName: string, id: string) => ({
    __col: colName,
    id,
  });

  const db = {
    collection(colName: string) {
      if (!collections[colName]) collections[colName] = new Map();
      return {
        __col: colName,
        doc(id: string) {
          return makeDocRef(colName, id);
        },
        async get() {
          return {
            docs: Array.from(collections[colName].entries()).map(([id, entry]) => ({
              id,
              ref: makeDocRef(colName, id),
              exists: true,
              createTime: { toMillis: () => entry.createTimeMs },
              data: () => structuredClone(entry.data),
            })),
          };
        },
      };
    },
    runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const next = txQueue.then(async () => {
        const stagedWrites: Array<() => void> = [];
        const tx = {
          async get(target: any) {
            if (target.id !== undefined) {
              const entry = collections[target.__col]?.get(target.id);
              return {
                id: target.id,
                ref: target,
                exists: Boolean(entry),
                createTime: entry ? { toMillis: () => entry.createTimeMs } : undefined,
                data: () => (entry ? structuredClone(entry.data) : undefined),
              };
            }
            const map = collections[target.__col] || new Map();
            return {
              docs: Array.from(map.entries()).map(([id, entry]) => ({
                id,
                ref: makeDocRef(target.__col, id),
                exists: true,
                createTime: { toMillis: () => entry.createTimeMs },
                data: () => structuredClone(entry.data),
              })),
            };
          },
          set(ref: any, data: Record<string, unknown>, opts?: { merge?: boolean }) {
            stagedWrites.push(() => {
              const existing = collections[ref.__col].get(ref.id);
              collections[ref.__col].set(ref.id, {
                data:
                  opts?.merge && existing
                    ? { ...existing.data, ...structuredClone(data) }
                    : structuredClone(data),
                createTimeMs: existing?.createTimeMs ?? clock++,
              });
            });
          },
          update(ref: any, data: Record<string, unknown>) {
            stagedWrites.push(() => {
              const existing = collections[ref.__col].get(ref.id);
              if (!existing) throw new Error(`Missing doc ${ref.__col}/${ref.id}`);
              collections[ref.__col].set(ref.id, {
                data: { ...existing.data, ...structuredClone(data) },
                createTimeMs: existing.createTimeMs,
              });
            });
          },
          delete(ref: any) {
            stagedWrites.push(() => {
              collections[ref.__col].delete(ref.id);
            });
          },
        };
        const result = await fn(tx);
        for (const write of stagedWrites) write();
        return result;
      });
      txQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };

  return { db: db as any, collections };
}

test("recovers step-1, no-email, separate-phones 0/24, colliding-id, and concurrent drafts atomically with gap-free numbers", async () => {
  const { db, collections } = createFakeFirestore({
    submissions: {
      sub_existing_1: {
        id: "sub_existing_1",
        partner1: "Zaimah",
        partner2: "Dawam",
        submittedAt: "2026-11-01T10:00:00.000Z",
        sequenceNumber: 1,
        displayId: "#001",
      },
    },
    drafts: {
      draft_step1_rohit_shamila_0001: {
        id: "draft_step1_rohit_shamila_0001",
        // No submissionId, no ownerUid, no updatedAt!
        status: "draft",
        partner1: "Rohit",
        partner2: "Shamila",
        answers: { partner1: "Rohit", partner2: "Shamila" },
      },
      draft_separate_pranav_isha_002: {
        id: "draft_separate_pranav_isha_002",
        submissionId: "sub_pranav_isha",
        ownerUid: "uid_pranav",
        status: "draft",
        fillMode: "separate",
        updatedAt: "2026-12-19T05:05:02.827Z",
        partner1: "Pranav",
        partner2: "Isha",
        answers: { partner1: "Pranav", partner2: "Isha", fillMode: "separate" },
      },
      draft_collision_rahul_arathi_3: {
        id: "draft_collision_rahul_arathi_3",
        // Collides with existing submission sub_existing_1!
        submissionId: "sub_existing_1",
        ownerUid: "uid_rahul",
        status: "draft",
        updatedAt: "2026-11-24T15:18:10.892Z",
        partner1: "rahul",
        partner2: "arathi",
        answers: { partner1: "rahul", partner2: "arathi" },
      },
    },
    counters: {
      submissions: { current: 1 },
    },
  });

  // Recover all 3 drafts concurrently — including missing metadata, separate 0/24, and colliding ID!
  const [res1, res2, res3] = await Promise.all([
    recoverDraftWithNumbering(db, {
      action: "recover",
      submissionId: "rec_step1",
      draftId: "draft_step1_rohit_shamila_0001",
      submission: {
        id: "rec_step1",
        resumeToken: "draft_step1_rohit_shamila_0001",
        recoveredFromDraft: true,
        partner1: "Rohit",
        partner2: "Shamila",
        answers: { partner1: "Rohit", partner2: "Shamila" },
      },
    }),
    recoverDraftWithNumbering(db, {
      action: "recover",
      submissionId: "sub_pranav_isha",
      draftId: "draft_separate_pranav_isha_002",
      // Deliberately pass a stale updatedAt — must still succeed!
      sourceDraftUpdatedAt: "2026-11-27T04:40:55.474Z",
      submission: {
        id: "sub_pranav_isha",
        resumeToken: "draft_separate_pranav_isha_002",
        recoveredFromDraft: true,
        fillMode: "separate",
        partner1: "Pranav",
        partner2: "Isha",
        answers: { partner1: "Pranav", partner2: "Isha", fillMode: "separate" },
      },
    }),
    recoverDraftWithNumbering(db, {
      action: "recover",
      submissionId: "sub_existing_1",
      draftId: "draft_collision_rahul_arathi_3",
      submission: {
        id: "sub_existing_1",
        resumeToken: "draft_collision_rahul_arathi_3",
        recoveredFromDraft: true,
        partner1: "rahul",
        partner2: "arathi",
        answers: { partner1: "rahul", partner2: "arathi" },
      },
    }),
  ]);

  // Numbers must be strictly sequential and gap-free (#002, #003, #004) with zero duplicates
  const assigned = [
    res1.number.sequenceNumber,
    res2.number.sequenceNumber,
    res3.number.sequenceNumber,
  ].sort((a, b) => a - b);
  assert.deepEqual(assigned, [2, 3, 4]);

  // Existing submission sub_existing_1 must remain completely untouched (#001 Zaimah & Dawam)
  assert.equal(collections.submissions.get("sub_existing_1")?.data.partner1, "Zaimah");
  assert.equal(collections.submissions.get("sub_existing_1")?.data.displayId, "#001");
  // Colliding draft got its own fresh submission ID
  assert.notEqual(res3.submissionId, "sub_existing_1");
  assert.equal(collections.submissions.size, 4);

  // All 3 drafts are marked submitted and locked
  assert.equal(collections.drafts.get("draft_step1_rohit_shamila_0001")?.data.status, "submitted");
  assert.equal(collections.drafts.get("draft_separate_pranav_isha_002")?.data.status, "submitted");
  assert.equal(collections.drafts.get("draft_collision_rahul_arathi_3")?.data.status, "submitted");
});

test("failed recovery leaves draft untouched and never creates an unnumbered submission", async () => {
  const { db, collections } = createFakeFirestore({
    submissions: {},
    drafts: {
      draft_inline_base64_0000000001: {
        id: "draft_inline_base64_0000000001",
        status: "draft",
        partner1: "Test",
        partner2: "Couple",
        answers: {},
      },
    },
    counters: { submissions: { current: 0 } },
  });

  await assert.rejects(
    () =>
      recoverDraftWithNumbering(db, {
        action: "recover",
        submissionId: "sub_bad",
        draftId: "draft_inline_base64_0000000001",
        submission: {
          id: "sub_bad",
          resumeToken: "draft_inline_base64_0000000001",
          recoveredFromDraft: true,
          answers: { couplePhotoUrl: "data:image/jpeg;base64,AAAA" },
        },
      }),
    /uploaded photo references only/i
  );

  assert.equal(collections.submissions.size, 0);
  assert.equal(collections.drafts.get("draft_inline_base64_0000000001")?.data.status, "draft");
});

test("recovered draft studio alert emails ONLY the studio marked 'Recovered from draft' and never emails the couple", async () => {
  const originalFetch = globalThis.fetch;
  const savedKey = process.env.RESEND_API_KEY;
  const savedNotify = process.env.NOTIFY_EMAILS;
  const sent: Array<{ to: string[]; subject: string; html: string; text: string }> = [];

  try {
    process.env.RESEND_API_KEY = "re_test_key";
    process.env.NOTIFY_EMAILS = "mywedding@oakswedding.com, team@oakswedding.com";
    globalThis.fetch = (async (_url: any, init: any) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: `msg_${sent.length}` }), { status: 200 });
    }) as typeof fetch;

    const result = await sendOaksEmails({
      runId: "recover-sub_024",
      submissionId: "sub_024",
      sendOnly: "studio",
      record: {
        id: "sub_024",
        displayId: "#024",
        partner1: "Rohit",
        partner2: "Shamila",
        email: "couple@example.com",
        recoveredFromDraft: true,
        recoveryCompletenessNote: "Incomplete: 0 of 24 steps answered",
        answers: {},
      },
    });

    assert.equal(result.notified, true);
    assert.equal(result.coupleReceiptSent, false);
    assert.deepEqual(
      sent.map((m) => m.to[0]),
      ["mywedding@oakswedding.com", "team@oakswedding.com"]
    );
    assert.ok(sent[0].subject.includes("Recovered from draft"));
    assert.ok(sent[0].html.includes("Recovered from draft"));
    assert.ok(sent[0].html.includes("Incomplete: 0 of 24 steps answered"));
    // Every returned delivery entry must be free of undefined fields so Firestore never throws
    for (const entry of result.results) {
      for (const [k, v] of Object.entries(entry)) {
        assert.notEqual(v, undefined, `EmailDeliveryResult.${k} must not be undefined`);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (savedKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = savedKey;
    if (savedNotify === undefined) delete process.env.NOTIFY_EMAILS;
    else process.env.NOTIFY_EMAILS = savedNotify;
  }
});

test("persistEmailResultsWithRetry retries transient errors and strips undefined fields", async () => {
  let attempts = 0;
  let captured: any[] = [];
  const outcome = await persistEmailResultsWithRetry(
    async (_id, results) => {
      attempts += 1;
      captured = results;
      if (attempts < 2) throw new Error("transient Firestore contention");
    },
    "sub_retry_test",
    [
      {
        kind: "studio",
        recipient: "mywedding@oakswedding.com",
        status: "sent",
        attemptedAt: "2026-12-21T10:00:00.000Z",
        attempts: 1,
        httpStatus: 200,
        messageId: "msg_1",
        error: undefined,
        runId: "run_1",
      },
    ],
    undefined,
    [0, 0],
  );
  assert.equal(outcome.saved, true);
  assert.equal(attempts, 2);
  assert.equal("error" in captured[0], false);
});

test("sent email whose receipt could not be saved returns HTTP 200 neutral warning instead of false email failure", async () => {
  let loggedSaveFailure: { submissionId: string; message: string } | null = null;
  const handler = createNotifyHandler({
    verifyToken: async () => ({ sub: "couple_uid_1" }),
    authorizeAdmin: async () => false,
    loadSubmission: async () => ({
      id: "sub_025_test",
      ownerUid: "couple_uid_1",
      partner1: "Test",
      partner2: "Couple",
      email: "couple@example.com",
    }),
    send: async () => ({
      success: true,
      notified: true,
      coupleReceiptSent: true,
      studio: { sent: true, recipients: [] },
      couple: { sent: true, recipients: [] },
      results: [
        {
          kind: "studio",
          recipient: "mywedding@oakswedding.com",
          status: "sent",
          attemptedAt: "2026-12-21T10:00:00.000Z",
          attempts: 1,
          httpStatus: 200,
          messageId: "msg_studio",
          runId: "run_2",
        },
      ],
      errors: [],
    }),
    persistResults: async () => {
      throw new Error("Firestore temporarily unavailable");
    },
    logResultSaveFailure: async (submissionId, message) => {
      loggedSaveFailure = { submissionId, message };
    },
  });

  let statusCode = 0;
  let body: any = null;
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer token", host: "coupleform-oaks.vercel.app" },
      body: { submissionId: "sub_025_test" },
    },
    {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: any) {
        body = payload;
        return this;
      },
    },
  );

  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
  assert.equal(body.notified, true);
  assert.equal(body.resultSaved, false);
  assert.match(body.resultSaveWarning || "", /delivery receipt could not be saved/i);
  assert.deepEqual(loggedSaveFailure, {
    submissionId: "sub_025_test",
    message: "Firestore temporarily unavailable",
  });
});
