import type { SubmissionRecord } from "../types/questionnaire.ts";
import { synthesizeCheatSheet } from "../utils/cheatSheetGenerator.ts";
import { synthesizeEditorialBrief } from "../utils/editorialBriefGenerator.ts";
import type { MoodboardEditPatch, MoodboardEditState } from "./types.ts";
import { applyFamilyIdentityCorrections, getNonConflictingMoodboardPatches } from "./corrections.ts";

const hasGlobalIdentityCorrections = (patches: MoodboardEditPatch[]) =>
  patches.some(
    (patch) =>
      patch.scope === "global"
      && patch.target === "person"
      && ["name", "relationship", "side"].includes(patch.field),
  );

function extractBlock(
  text: string,
  start: RegExp,
  end: RegExp,
): { start: number; end: number; content: string } | null {
  const startMatch = start.exec(text);
  if (!startMatch || startMatch.index === undefined) return null;
  const endMatch = end.exec(text.slice(startMatch.index + startMatch[0].length));
  if (!endMatch || endMatch.index === undefined) return null;
  const contentStart = startMatch.index;
  const contentEnd = startMatch.index + startMatch[0].length + endMatch.index;
  return {
    start: contentStart,
    end: contentEnd,
    content: text.slice(contentStart, contentEnd),
  };
}

function replaceBlock(text: string, replacement: string, start: RegExp, end: RegExp): string {
  const current = extractBlock(text, start, end);
  const next = extractBlock(replacement, start, end);
  if (!next) return text;
  if (!current) return `${text.trim()}\n\n${next.content}`.trim();
  return `${text.slice(0, current.start)}${next.content}${text.slice(current.end)}`;
}

function correctedCheatSheet(
  existingText: string,
  correctedText: string,
): string {
  return replaceBlock(
    existingText,
    correctedText,
    /^04\s*—\s*IMPORTANT PEOPLE[^\n]*(?:\n|$)/m,
    /^05\s*—\s*PLEASE AVOID[^\n]*(?:\n|$)/m,
  );
}

function correctedEditorialBrief(
  existingText: string,
  correctedText: string,
): string {
  return replaceBlock(
    existingText,
    correctedText,
    /^Q10\.\s+[^\n]*(?:\n|$)/m,
    /^Q11\.\s+[^\n]*(?:\n|$)/m,
  );
}

export function hasGlobalMoodboardCorrections(patches: MoodboardEditPatch[]): boolean {
  return hasGlobalIdentityCorrections(patches);
}

/**
 * Creates the studio-facing view without changing the raw submission stored for the couple.
 * Only the structured family sections of existing text outputs are refreshed.
 */
export function applyGlobalMoodboardCorrections(
  rawSubmission: SubmissionRecord,
  state: MoodboardEditState,
): SubmissionRecord {
  const patches = getNonConflictingMoodboardPatches(rawSubmission, state.patches || []);
  if (!hasGlobalIdentityCorrections(patches)) return rawSubmission;

  const corrected = applyFamilyIdentityCorrections(rawSubmission, patches, ["global"]);
  const rawAnswers = rawSubmission.answers;
  const correctedAnswers = corrected.answers;
  const rawCheatSheet = state.derivedTextOverrides?.cheatSheet
    || rawSubmission.cheatSheet
    || synthesizeCheatSheet(rawAnswers);
  const rawEditorialBrief = state.derivedTextOverrides?.editorialBrief
    || rawSubmission.editorialBrief
    || synthesizeEditorialBrief(rawAnswers);

  return {
    ...corrected,
    cheatSheet: correctedCheatSheet(rawCheatSheet, synthesizeCheatSheet(correctedAnswers)),
    editorialBrief: correctedEditorialBrief(
      rawEditorialBrief,
      synthesizeEditorialBrief(correctedAnswers),
    ),
  };
}

export function createRawTextForGlobalSave(
  rawSubmission: SubmissionRecord,
  patches: MoodboardEditPatch[],
  field: "cheatSheet" | "editorialBrief",
  editedText: string,
): string {
  if (!hasGlobalIdentityCorrections(patches)) return editedText;
  const rawSection = field === "cheatSheet"
    ? synthesizeCheatSheet(rawSubmission.answers)
    : synthesizeEditorialBrief(rawSubmission.answers);
  return field === "cheatSheet"
    ? correctedCheatSheet(editedText, rawSection)
    : correctedEditorialBrief(editedText, rawSection);
}
