import type {
  FieldEditMeta,
  PartnerSlot,
  SubmissionRecord,
} from "../types/questionnaire.ts";
import { getPartnerRoleLabel } from "./partnerRoles.ts";

export const NOT_PROVIDED = "Not provided";

export interface CoupleDetailRow {
  label: string;
  value: string;
}

export interface FullResponsePartnerDetail {
  slot: PartnerSlot;
  label: string;
  name: string;
  role: string;
  completion: string;
  lastSavedAt: string | null;
}

export interface FullResponseDetails {
  rows: CoupleDetailRow[];
  partners: FullResponsePartnerDetail[];
  fillMode: "together" | "separate" | null;
}

function firstSavedString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return NOT_PROVIDED;
}

function timestampIso(value: unknown): string | null {
  let date: Date | null = null;

  if (typeof value === "string" || value instanceof Date) {
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isFinite(parsed.getTime())) date = parsed;
  } else if (value && typeof value === "object") {
    const candidate = value as {
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof candidate.toDate === "function") {
      try {
        const parsed = candidate.toDate();
        if (parsed instanceof Date && Number.isFinite(parsed.getTime())) date = parsed;
      } catch {
        return null;
      }
    } else {
      const seconds = candidate.seconds ?? candidate._seconds;
      if (typeof seconds === "number" && Number.isFinite(seconds)) {
        date = new Date(seconds * 1000);
      }
    }
  }

  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function getLatestPartnerSave(
  fieldMeta: Record<string, FieldEditMeta> | undefined,
  slot: PartnerSlot,
): string | null {
  if (!fieldMeta || typeof fieldMeta !== "object") return null;
  let latest: { iso: string; time: number } | null = null;

  for (const meta of Object.values(fieldMeta)) {
    if (!meta || meta.updatedBy !== slot) continue;
    const iso = timestampIso(meta.updatedAt);
    if (!iso) continue;
    const time = new Date(iso).getTime();
    if (!latest || time > latest.time) latest = { iso, time };
  }

  return latest?.iso ?? null;
}

function findFillingPartner(
  submission: SubmissionRecord,
  fillMode: FullResponseDetails["fillMode"],
): { slot: PartnerSlot; name: string; role: string } | null {
  if (fillMode !== "separate") return null;
  const incompleteName = submission.submittedIncompletePartner?.trim();
  if (!incompleteName) return null;

  const answers = submission.answers;
  const names = {
    partnerA: firstSavedString(answers.partner1, submission.partner1),
    partnerB: firstSavedString(answers.partner2, submission.partner2),
  };
  const matches = (Object.entries(names) as [PartnerSlot, string][])
    .filter(([, name]) => name !== NOT_PROVIDED && name === incompleteName);
  if (matches.length !== 1) return null;

  const incompleteSlot = matches[0][0];
  const slot: PartnerSlot = incompleteSlot === "partnerA" ? "partnerB" : "partnerA";
  const name = names[slot];
  if (name === NOT_PROVIDED) return null;

  return {
    slot,
    name,
    role: getPartnerRoleLabel(answers, slot),
  };
}

export function buildFullResponseDetails(
  submission: SubmissionRecord,
): FullResponseDetails {
  const answers = submission.answers;
  const rawSubmission = submission as SubmissionRecord & {
    fieldMeta?: Record<string, FieldEditMeta>;
  };
  const fillMode =
    submission.fillMode === "separate" || submission.fillMode === "together"
      ? submission.fillMode
      : answers.fillMode === "separate" || answers.fillMode === "together"
        ? answers.fillMode
        : null;
  const fillModeLabel =
    fillMode === "separate"
      ? "Separate"
      : fillMode === "together"
        ? "Together"
        : NOT_PROVIDED;
  const fillingPartner = findFillingPartner(submission, fillMode);
  const fillingPartnerLabel = fillingPartner
    ? `${fillingPartner.name} · ${fillingPartner.role}`
    : NOT_PROVIDED;
  const nameA = firstSavedString(submission.partner1, answers.partner1);
  const nameB = firstSavedString(submission.partner2, answers.partner2);
  const fieldMeta = {
    ...(rawSubmission.fieldMeta || {}),
    ...(answers.fieldMeta || {}),
  };
  const answerProgress = (answers as typeof answers & {
    partnerProgress?: SubmissionRecord["partnerProgress"];
  }).partnerProgress;
  const slots: PartnerSlot[] = ["partnerA", "partnerB"];

  return {
    fillMode,
    rows: [
      { label: "Filling partner", value: fillingPartnerLabel },
      {
        label: "Wedding date",
        value: firstSavedString(submission.weddingDate, answers.weddingDate),
      },
      {
        label: "Phone / WhatsApp",
        value: firstSavedString(submission.phone, answers.phone),
      },
      {
        label: "Couple email",
        value: firstSavedString(submission.email, answers.email),
      },
      { label: "Fill mode", value: fillModeLabel },
    ],
    partners: slots.map((slot) => {
      const isPartnerA = slot === "partnerA";
      const name = isPartnerA ? nameA : nameB;
      const savedProgress =
        submission.partnerProgress?.[slot] ?? answerProgress?.[slot];
      return {
        slot,
        label: `Partner ${isPartnerA ? "A" : "B"}`,
        name,
        role: getPartnerRoleLabel(answers, slot),
        completion:
          typeof savedProgress?.done === "boolean"
            ? savedProgress.done
              ? "Complete"
              : "Incomplete"
            : NOT_PROVIDED,
        lastSavedAt: getLatestPartnerSave(fieldMeta, slot),
      };
    }),
  };
}

export function formatFullResponseTimestamp(value: string | null): string {
  if (!value) return NOT_PROVIDED;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return NOT_PROVIDED;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
