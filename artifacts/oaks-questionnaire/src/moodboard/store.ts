import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
} from "firebase/firestore";
import { auth, db } from "../lib/firebase.ts";
import type {
  MoodboardEditAuditEntry,
  MoodboardEditPatch,
  MoodboardEditState,
  MoodboardDocument,
} from "./types.ts";
import { EMPTY_MOODBOARD_EDIT_STATE } from "./corrections.ts";

const CORRECTIONS_DOC_ID = "moodboardCorrections";

function correctionsRef(submissionId: string) {
  return doc(db, "submissions", submissionId, "adminMeta", CORRECTIONS_DOC_ID);
}

function requireAdminIdentity() {
  const user = auth.currentUser;
  if (!user?.uid) {
    throw new Error("Your studio sign-in expired. Sign in again before editing this moodboard.");
  }
  return user;
}

export async function loadMoodboardEditState(
  submissionId: string,
): Promise<MoodboardEditState> {
  requireAdminIdentity();
  const snapshot = await getDoc(correctionsRef(submissionId));
  if (!snapshot.exists()) return { ...EMPTY_MOODBOARD_EDIT_STATE };
  const data = snapshot.data();
  if (
    data.schemaVersion !== 1
    || !Number.isInteger(data.revision)
    || !Array.isArray(data.patches)
  ) {
    throw new Error("The saved moodboard edits could not be read safely. Contact the studio administrator.");
  }
  return data as MoodboardEditState;
}

export function subscribeMoodboardEditState(
  submissionId: string,
  onState: (state: MoodboardEditState) => void,
  onError: (error: Error) => void,
): () => void {
  requireAdminIdentity();
  return onSnapshot(
    correctionsRef(submissionId),
    (snapshot) => {
      if (!snapshot.exists()) {
        onState({ ...EMPTY_MOODBOARD_EDIT_STATE });
        return;
      }
      const data = snapshot.data();
      if (
        data.schemaVersion !== 1
        || !Number.isInteger(data.revision)
        || !Array.isArray(data.patches)
      ) {
        onError(new Error("The saved moodboard edits could not be read safely. Contact the studio administrator."));
        return;
      }
      onState(data as MoodboardEditState);
    },
    (error) => onError(error),
  );
}

export async function saveMoodboardEditState(
  submissionId: string,
  expectedRevision: number,
  patches: MoodboardEditPatch[],
  auditEntries: MoodboardEditAuditEntry[],
  derivedTextOverrides?: MoodboardEditState["derivedTextOverrides"],
  workingDocument?: MoodboardDocument | null,
): Promise<MoodboardEditState> {
  const user = requireAdminIdentity();
  const editRef = correctionsRef(submissionId);
  const auditRefs = auditEntries.map(() =>
    doc(collection(db, "submissions", submissionId, "adminMeta")),
  );
  const updatedAt = new Date().toISOString();

  return runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(editRef);
    const currentRevision = snapshot.exists()
      ? Number(snapshot.data().revision) || 0
      : 0;
    if (currentRevision !== expectedRevision) {
      throw new Error("This moodboard changed in another tab. Reload it before saving your edits.");
    }

    const currentData = snapshot.exists() ? snapshot.data() : {};
    const next: MoodboardEditState = {
      schemaVersion: 1,
      revision: currentRevision + 1,
      patches,
      ...(derivedTextOverrides ? { derivedTextOverrides } : {}),
      ...(workingDocument !== undefined
        ? { workingDocument }
        : currentData.workingDocument !== undefined
          ? { workingDocument: currentData.workingDocument as MoodboardDocument | null }
          : {}),
      updatedAt,
      updatedByUid: user.uid,
      ...(user.email ? { updatedByEmail: user.email } : {}),
    };
    transaction.set(editRef, next);
    auditEntries.forEach((entry, index) => {
      transaction.set(auditRefs[index], entry);
    });
    return next;
  });
}

export async function saveMoodboardDerivedText(
  submissionId: string,
  expectedRevision: number,
  patches: MoodboardEditPatch[],
  overrides: MoodboardEditState["derivedTextOverrides"],
  field: "cheatSheet" | "editorialBrief",
  value: string,
): Promise<MoodboardEditState> {
  const previousValue = overrides?.[field] || "";
  const nextOverrides = { ...overrides, [field]: value };
  return saveMoodboardEditState(
    submissionId,
    expectedRevision,
    patches,
    [createMoodboardAuditEntry({
      action: "edit",
      field,
      scope: "global",
      originalValue: previousValue,
      previousValue,
      newValue: value,
    })],
    nextOverrides,
  );
}

export function createMoodboardAuditEntry(
  entry: Omit<MoodboardEditAuditEntry, "changedAt" | "changedByUid" | "changedByEmail">,
): MoodboardEditAuditEntry {
  const user = requireAdminIdentity();
  const definedFields = Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value !== undefined),
  ) as typeof entry;
  return {
    ...definedFields,
    changedAt: new Date().toISOString(),
    changedByUid: user.uid,
    ...(user.email ? { changedByEmail: user.email } : {}),
  };
}
