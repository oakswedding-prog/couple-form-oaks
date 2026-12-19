import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  QuestionnaireAnswers,
  SubmissionRecord,
} from "../types/questionnaire.ts";
import {
  buildFullResponseDetails,
  formatFullResponseTimestamp,
} from "./fullResponseDetails.ts";
import { CoupleDetailsBlock } from "../components/CoupleDetailsBlock.tsx";

function makeSubmission(
  answers: Partial<QuestionnaireAnswers> = {},
  overrides: Partial<SubmissionRecord> = {},
): SubmissionRecord {
  const savedAnswers = {
    partner1: "Asha",
    partner2: "Dev",
    q10_people: { familyMembers: [], treeNotes: "" },
    ...answers,
  } as QuestionnaireAnswers;
  return {
    id: "details-test",
    partner1: "Asha",
    partner2: "Dev",
    weddingDate: "2027-02-14",
    phone: "+91 90000 00000",
    email: "asha@example.test",
    submittedAt: "2026-12-19T00:00:00.000Z",
    answers: savedAnswers,
    ...overrides,
  } as SubmissionRecord;
}

test("couple details use saved fields and latest partner field-save timestamps", () => {
  const submission = makeSubmission(
    {
      fillMode: "separate",
      fieldMeta: {
        a1: { updatedBy: "partnerA", updatedAt: "2026-12-18T10:00:00.000Z" },
        a2: { updatedBy: "partnerA", updatedAt: "2026-12-18T11:30:00.000Z" },
        b1: { updatedBy: "partnerB", updatedAt: "2026-12-18T09:00:00.000Z" },
      },
    },
    {
      fillMode: "separate",
      submittedIncompletePartner: "Dev",
      partnerProgress: {
        partnerA: {
          done: true,
          doneAt: "2026-12-01T00:00:00.000Z",
          answeredCount: 20,
        },
        partnerB: {
          done: false,
          doneAt: "2026-12-02T00:00:00.000Z",
          answeredCount: 4,
        },
      },
    },
  );

  const details = buildFullResponseDetails(submission);
  const rows = Object.fromEntries(details.rows.map((row) => [row.label, row.value]));

  assert.equal(details.fillMode, "separate");
  assert.equal(rows["Filling partner"], "Asha · Bride");
  assert.equal(rows["Wedding date"], "2027-02-14");
  assert.equal(rows["Phone / WhatsApp"], "+91 90000 00000");
  assert.equal(rows["Couple email"], "asha@example.test");
  assert.deepEqual(
    details.partners.map((partner) => ({
      role: partner.role,
      name: partner.name,
      completion: partner.completion,
      lastSavedAt: partner.lastSavedAt,
    })),
    [
      {
        role: "Bride",
        name: "Asha",
        completion: "Complete",
        lastSavedAt: "2026-12-18T11:30:00.000Z",
      },
      {
        role: "Groom",
        name: "Dev",
        completion: "Incomplete",
        lastSavedAt: "2026-12-18T09:00:00.000Z",
      },
    ],
  );
});

test("legacy and recovered records show only saved details and never use completion time as last saved", () => {
  const legacy = makeSubmission(
    { questionnaireVersion: 1 } as Partial<QuestionnaireAnswers>,
    {
      weddingDate: "",
      phone: "",
      email: "",
      recoveredFromDraft: true,
      fillMode: "separate",
      partnerProgress: {
        partnerA: {
          done: true,
          doneAt: "2026-12-18T15:00:00.000Z",
          answeredCount: 27,
        },
        partnerB: { done: false, answeredCount: 0 },
      },
    },
  );

  const details = buildFullResponseDetails(legacy);
  const rows = Object.fromEntries(details.rows.map((row) => [row.label, row.value]));

  assert.equal(rows["Wedding date"], "Not provided");
  assert.equal(rows["Phone / WhatsApp"], "Not provided");
  assert.equal(rows["Couple email"], "Not provided");
  assert.equal(rows["Filling partner"], "Not provided");
  assert.equal(details.partners[0].role, "Bride");
  assert.equal(details.partners[0].lastSavedAt, null);
  assert.equal(details.partners[1].lastSavedAt, null);
});

test("together mode does not guess who filled the questionnaire", () => {
  const submission = makeSubmission(
    { fillMode: "together" },
    {
      fillMode: "together",
      submittedIncompletePartner: "Dev",
    },
  );

  const details = buildFullResponseDetails(submission);
  assert.equal(
    details.rows.find((row) => row.label === "Filling partner")?.value,
    "Not provided",
  );
  assert.equal(details.partners.length, 2);
  assert.equal(formatFullResponseTimestamp(null), "Not provided");
});

test("the full-response details block displays saved couple and partner metadata", () => {
  const submission = makeSubmission(
    {
      fillMode: "separate",
      fieldMeta: {
        a1: { updatedBy: "partnerA", updatedAt: "2026-12-18T11:30:00.000Z" },
      },
    },
    {
      fillMode: "separate",
      submittedIncompletePartner: "Dev",
      partnerProgress: {
        partnerA: { done: true, answeredCount: 24 },
        partnerB: { done: false, answeredCount: 7 },
      },
    },
  );

  const markup = renderToStaticMarkup(
    React.createElement(CoupleDetailsBlock, { submission }),
  );
  assert.match(markup, /Couple details/);
  assert.match(markup, /Asha · Bride/);
  assert.match(markup, /Wedding date/);
  assert.match(markup, /asha@example\.test/);
  assert.match(markup, /Progress: Complete/);
  assert.match(markup, /Last saved:/);
});
