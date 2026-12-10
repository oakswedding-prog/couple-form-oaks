import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Edit2, FileDown, Loader2, Presentation, RotateCcw, Save, X } from "lucide-react";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import { resolveMediaUrl } from "../lib/submissions.ts";
import { buildMoodboardDocument } from "./document.ts";
import { buildMoodboardScene } from "./layout.ts";
import type { MoodboardEditAuditEntry, MoodboardEditPatch, MoodboardEditState, MoodboardScene, MoodboardSection, MoodboardEditValue, SceneImage } from "./types.ts";
import { containImage } from "./geometry.ts";
import { applyFamilyIdentityCorrections, applyMoodboardDocumentPatches, findMoodboardSourceConflicts, getNonConflictingMoodboardPatches, moodboardPatchKey, removeMoodboardPatch, upsertMoodboardPatch } from "./corrections.ts";
import { createMoodboardAuditEntry, saveMoodboardEditState } from "./store.ts";
import { hasGlobalMoodboardCorrections } from "./derivedText.ts";
import { auth } from "../lib/firebase.ts";
import { MoodboardEditPanel } from "./MoodboardEditPanel.tsx";
import "./moodboard.css";

const SECTIONS: { id: MoodboardSection; label: string }[] = [
  { id: "cover", label: "Cover" },
  { id: "decor", label: "Decor" },
  { id: "wardrobe", label: "Wardrobe" },
  { id: "inspiration", label: "Inspo" },
  { id: "family", label: "Family" },
];
const FONT = { serif: "'OAKS Moodboard Serif', Georgia, serif", sans: "'OAKS Moodboard Sans', Arial, sans-serif" };

const SvgImage = ({ el }: { el: SceneImage }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [href, setHref] = useState<string | undefined>();
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setUrl(null); setDimensions(null); setFailed(false);
    resolveMediaUrl(el.src).then(async u => {
      if (!u) throw new Error("Image unavailable");
      const image = new Image();
      image.src = u;
      await image.decode();
      if (live) {
        setDimensions({ width: image.naturalWidth, height: image.naturalHeight });
        setUrl(u);
      }
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [el.src]);
  useEffect(() => {
    let live = true;
    if (!el.href) {
      setHref(undefined);
      return () => { live = false; };
    }
    resolveMediaUrl(el.href).then((resolved) => {
      if (live) setHref(resolved || undefined);
    }).catch(() => live && setHref(undefined));
    return () => { live = false; };
  }, [el.href]);
  const image = url && dimensions
    ? (() => {
        const box = containImage(el, dimensions.width, dimensions.height);
        return <image href={url} x={box.x} y={box.y} width={box.w} height={box.h} preserveAspectRatio="xMidYMid meet" onError={() => setFailed(true)}><title>{el.label}</title></image>;
      })()
    : <rect x={el.x} y={el.y} width={el.w} height={el.h} fill="#E9DFD0" className="animate-pulse" />;
  if (!url || !dimensions) return image;
  if (failed) return (
    <g>
      <rect x={el.x} y={el.y} width={el.w} height={el.h} fill="#E9DFD0" />
      <text x={el.x + el.w / 2} y={el.y + el.h / 2} textAnchor="middle" fontSize={14} fill="#8A5A44" fontFamily={FONT.sans}>Image could not be loaded</text>
    </g>
  );
  return (
    <g>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer">{image}</a> : image}
    </g>
  );
};

export const SceneSvg = ({ scene }: { scene: MoodboardScene }) => (
  <svg viewBox="0 0 1440 810" className="w-full h-auto block" role="img" aria-label="Wedding moodboard page">
    <rect width={1440} height={810} fill={scene.background} />
    {scene.elements.map((el, i) => {
      if (el.type === "rect") return <rect key={i} x={el.x} y={el.y} width={el.w} height={el.h} rx={el.radius ?? 0} fill={el.fill} stroke={el.stroke} />;
      if (el.type === "line") return <line key={i} x1={el.x} y1={el.y} x2={el.x2} y2={el.y2} stroke={el.color} strokeWidth={el.width} />;
      if (el.type === "image") return <SvgImage key={i} el={el} />;
      const anchor = el.align === "center" ? "middle" : el.align === "right" ? "end" : "start";
      const tx = el.align === "center" ? el.x + el.w / 2 : el.align === "right" ? el.x + el.w : el.x;
      const t = (
        <text x={tx} y={el.y + el.size * 0.82} fontSize={el.size} fill={el.color} textAnchor={anchor}
          fontFamily={FONT[el.font ?? "sans"]} fontWeight={400}
          textDecoration={el.href ? "underline" : undefined}>{el.text}</text>
      );
      return el.href && /^https?:\/\//i.test(el.href)
        ? <a key={i} data-testid={`link-moodboard-reference-${i}`} href={el.href} target="_blank" rel="noopener noreferrer">{t}</a>
        : <g key={i}>{t}</g>;
    })}
  </svg>
);

interface MoodboardViewProps {
  submission: SubmissionRecord;
  editState: MoodboardEditState | null;
  editLoadError?: string | null;
  onEditStateChange: (state: MoodboardEditState) => void;
  onRetryLoad: () => void;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const removeLocalDraft = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // A retained draft is revision-checked and can be discarded safely on the next visit.
  }
};

function buildAuditEntries(
  previous: MoodboardEditPatch[],
  next: MoodboardEditPatch[],
  previousOverrides: MoodboardEditState["derivedTextOverrides"],
  nextOverrides: MoodboardEditState["derivedTextOverrides"],
  reset = false,
): MoodboardEditAuditEntry[] {
  const oldByKey = new Map(previous.map((patch) => [patch.key, patch]));
  const nextByKey = new Map(next.map((patch) => [patch.key, patch]));
  const audit: MoodboardEditAuditEntry[] = [];
  for (const oldPatch of previous) {
    const nextPatch = nextByKey.get(oldPatch.key);
    if (!nextPatch) {
      audit.push(createMoodboardAuditEntry({
        action: "restore",
        patchKey: oldPatch.key,
        target: oldPatch.target,
        entityId: oldPatch.entityId,
        pageId: oldPatch.pageId,
        field: oldPatch.field,
        scope: oldPatch.scope,
        originalValue: oldPatch.sourceValue,
        previousValue: oldPatch.value,
        newValue: oldPatch.sourceValue,
      }));
    } else if (!sameValue(oldPatch.value, nextPatch.value) || oldPatch.scope !== nextPatch.scope) {
      audit.push(createMoodboardAuditEntry({
        action: "edit",
        patchKey: oldPatch.key,
        target: nextPatch.target,
        entityId: nextPatch.entityId,
        pageId: nextPatch.pageId,
        field: nextPatch.field,
        scope: nextPatch.scope,
        originalValue: nextPatch.sourceValue,
        previousValue: oldPatch.value,
        newValue: nextPatch.value,
      }));
    }
  }
  for (const nextPatch of next) {
    if (oldByKey.has(nextPatch.key)) continue;
    audit.push(createMoodboardAuditEntry({
      action: "edit",
      patchKey: nextPatch.key,
      target: nextPatch.target,
      entityId: nextPatch.entityId,
      pageId: nextPatch.pageId,
      field: nextPatch.field,
      scope: nextPatch.scope,
      originalValue: nextPatch.sourceValue,
      previousValue: nextPatch.sourceValue,
      newValue: nextPatch.value,
    }));
  }
  for (const field of ["cheatSheet", "editorialBrief"] as const) {
    const previousValue = previousOverrides?.[field];
    const newValue = nextOverrides?.[field];
    if (previousValue === newValue) continue;
    audit.push(createMoodboardAuditEntry({
      action: newValue === undefined ? "restore" : "edit",
      field,
      scope: "global",
      originalValue: previousValue || "",
      previousValue: previousValue || "",
      newValue: newValue || "",
    }));
  }
  if (reset) {
    audit.push(createMoodboardAuditEntry({
      action: "reset",
      previousValue: previous.length,
      newValue: 0,
      scope: "moodboard",
    }));
  }
  return audit;
}

export const MoodboardView = ({
  submission,
  editState,
  editLoadError = null,
  onEditStateChange,
  onRetryLoad,
}: MoodboardViewProps) => {
  const activePatches = useMemo(
    () => editState ? editState.patches : [],
    [editState],
  );
  const [draftPatches, setDraftPatches] = useState<MoodboardEditPatch[]>([]);
  const [draftOverrides, setDraftOverrides] = useState<MoodboardEditState["derivedTextOverrides"]>();
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [staleDraft, setStaleDraft] = useState(false);
  const [recoveredDraft, setRecoveredDraft] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const saveState = isEditing ? draftPatches : activePatches;
  const previewPatches = useMemo(
    () => getNonConflictingMoodboardPatches(submission, saveState),
    [submission, saveState],
  );
  const identitySubmission = useMemo(
    () => applyFamilyIdentityCorrections(
      submission,
      previewPatches,
      ["global", "moodboard"],
    ),
    [submission, previewPatches],
  );
  const baseDoc = useMemo(() => buildMoodboardDocument(identitySubmission), [identitySubmission]);
  const doc = useMemo(
    () => applyMoodboardDocumentPatches(baseDoc, previewPatches),
    [baseDoc, previewPatches],
  );
  const total = doc.pages.length;
  const firstRoleLabel =
    doc.pages.find((item) => item.section === "family" && item.side === "bride" && item.roleLabel)?.roleLabel || "Bride";
  const secondRoleLabel =
    doc.pages.find((item) => item.section === "family" && item.side === "groom" && item.roleLabel)?.roleLabel || "Groom";
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState<null | "pdf" | "pptx">(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const currentIndex = Math.min(idx, Math.max(0, total - 1));
  const page = doc.pages[currentIndex];
  const scene = useMemo(() => page && buildMoodboardScene(page, currentIndex, total), [page, currentIndex, total]);
  const basePage = page ? baseDoc.pages.find((item) => item.id === page.id) || page : null;
  const storageKey = `oaks_moodboard_edits_${auth.currentUser?.uid || "admin"}_${submission.id}`;
  const dirty = isEditing && (
    !sameValue(draftPatches, activePatches)
    || !sameValue(draftOverrides, editState?.derivedTextOverrides)
  );

  useEffect(() => {
    setIdx(0);
    setError(null);
    setDraftError(null);
  }, [submission.id]);

  useEffect(() => {
    if (!editState) return;
    setDraftPatches(editState.patches);
    setDraftOverrides(editState.derivedTextOverrides);
    setStaleDraft(false);
    setRecoveredDraft(false);
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        revision?: number;
        patches?: MoodboardEditPatch[];
        derivedTextOverrides?: MoodboardEditState["derivedTextOverrides"];
      };
      if (!Array.isArray(saved.patches)) {
        removeLocalDraft(storageKey);
        return;
      }
      setDraftPatches(saved.patches);
      setDraftOverrides(saved.derivedTextOverrides);
      setIsEditing(true);
      setRecoveredDraft(true);
      setStaleDraft(saved.revision !== editState.revision);
    } catch {
      removeLocalDraft(storageKey);
    }
  }, [submission.id, editState?.revision, storageKey]);

  useEffect(() => {
    if (dirty) {
      try {
        localStorage.setItem(storageKey, JSON.stringify({
          revision: editState?.revision || 0,
          patches: draftPatches,
          derivedTextOverrides: draftOverrides,
        }));
      } catch {
        setDraftError("This browser could not keep a local draft. Save your changes before leaving.");
      }
    } else if (!isEditing) {
      removeLocalDraft(storageKey);
    }
  }, [dirty, isEditing, storageKey, draftPatches, draftOverrides, editState?.revision]);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirty]);

  useEffect(() => {
    setIdx((current) => Math.min(current, Math.max(0, total - 1)));
  }, [total]);

  const go = (i: number) => setIdx(Math.max(0, Math.min(total - 1, i)));
  const present = SECTIONS.filter(s => doc.pages.some(p => p.section === s.id));
  const patch = (
    target: MoodboardEditPatch["target"],
    entityId: string,
    field: string,
    sourceValue: MoodboardEditValue,
    value: MoodboardEditValue,
    pageId?: string,
  ) => {
    const key = moodboardPatchKey(target, entityId, field, pageId);
    setDraftPatches((current) => upsertMoodboardPatch(current, {
      key, target, entityId, field, scope: "moodboard", sourceValue, value, ...(pageId ? { pageId } : {}),
    }));
  };
  const restorePatch = (key: string) => setDraftPatches((current) => removeMoodboardPatch(current, key));
  const editPerson = (
    person: SubmissionRecord["answers"]["q10_people"]["familyMembers"][number],
    fields: Partial<Pick<typeof person, "name" | "relationship" | "side" | "mustCapture">>,
    scope: "global" | "moodboard",
  ) => {
    setDraftPatches((current) => {
      let next = current;
      for (const field of ["name", "relationship", "side"] as const) {
        const value = fields[field];
        if (value === undefined) continue;
        const key = moodboardPatchKey("person", person.id, field);
        const existing = next.find((item) => item.key === key);
        const sourceValue = existing?.sourceValue ?? person[field];
        next = upsertMoodboardPatch(next, {
          key, target: "person", entityId: person.id, field, scope,
          sourceValue: sourceValue as MoodboardEditValue,
          value: value as MoodboardEditValue,
        });
      }
      if (fields.mustCapture !== undefined) {
        const field = "mustCapture";
        const key = moodboardPatchKey("person", person.id, field);
        const existing = next.find((item) => item.key === key);
        next = upsertMoodboardPatch(next, {
          key, target: "person", entityId: person.id, field, scope: "moodboard",
          sourceValue: existing?.sourceValue ?? person.mustCapture,
          value: fields.mustCapture,
        });
      }
      return next;
    });
  };

  const startEditing = () => {
    setDraftPatches(activePatches);
    setDraftOverrides(editState?.derivedTextOverrides);
    setIsEditing(true);
    setStaleDraft(false);
    setRecoveredDraft(false);
    setResetPending(false);
    setDraftError(null);
  };

  const cancelEditing = () => {
    if (dirty && !window.confirm("Discard unsaved moodboard edits? The couple's saved answers will not change.")) return;
    setDraftPatches(activePatches);
    setDraftOverrides(editState?.derivedTextOverrides);
    setIsEditing(false);
    setStaleDraft(false);
    setRecoveredDraft(false);
    setResetPending(false);
    removeLocalDraft(storageKey);
  };

  const saveEditing = async (reset = false) => {
    if (!editState || !isEditing || staleDraft) return;
    setIsSaving(true);
    setDraftError(null);
    try {
      const entries = buildAuditEntries(
        activePatches,
        draftPatches,
        editState.derivedTextOverrides,
        draftOverrides,
        reset,
      );
      const saved = await saveMoodboardEditState(
        submission.id,
        editState.revision,
        draftPatches,
        entries,
        hasGlobalMoodboardCorrections(draftPatches) ? draftOverrides : undefined,
      );
      removeLocalDraft(storageKey);
      onEditStateChange(saved);
      setIsEditing(false);
      setRecoveredDraft(false);
      setStaleDraft(false);
      setResetPending(false);
    } catch (saveError) {
      setDraftError(saveError instanceof Error ? saveError.message : "The moodboard edits could not be saved.");
    } finally {
      setIsSaving(false);
    }
  };

  const resetAll = () => {
    if (!window.confirm("Reset the entire moodboard? This also undoes Fix everywhere corrections in the admin views and briefs.")) return;
    setDraftPatches([]);
    setDraftOverrides(undefined);
    setResetPending(true);
  };

  const resolveConflict = async (
    conflict: ReturnType<typeof findMoodboardSourceConflicts>[number],
    resolution: "keep-admin-edit" | "use-couple-value",
  ) => {
    if (!editState || isEditing) return;
    setIsSaving(true);
    setDraftError(null);
    try {
      const patches = resolution === "keep-admin-edit"
        ? editState.patches.map((patch) => patch.key === conflict.patch.key
          ? { ...patch, sourceValue: conflict.currentValue ?? "" }
          : patch)
        : removeMoodboardPatch(editState.patches, conflict.patch.key);
      const audit = createMoodboardAuditEntry({
        action: "conflict-resolution",
        patchKey: conflict.patch.key,
        target: conflict.patch.target,
        entityId: conflict.patch.entityId,
        field: conflict.patch.field,
        scope: conflict.patch.scope,
        originalValue: conflict.patch.sourceValue,
        previousValue: conflict.patch.value,
        newValue: resolution === "keep-admin-edit" ? conflict.patch.value : conflict.currentValue,
        resolution,
      });
      const hasGlobal = patches.some((item) => item.scope === "global" && item.target === "person" && ["name", "relationship", "side"].includes(item.field));
      const saved = await saveMoodboardEditState(
        submission.id,
        editState.revision,
        patches,
        [audit],
        hasGlobal ? editState.derivedTextOverrides : undefined,
      );
      onEditStateChange(saved);
      setDraftPatches(saved.patches);
      setDraftOverrides(saved.derivedTextOverrides);
    } catch (saveError) {
      setDraftError(saveError instanceof Error ? saveError.message : "The conflict choice could not be saved.");
    } finally {
      setIsSaving(false);
    }
  };

  const conflicts = useMemo(
    () => editState ? findMoodboardSourceConflicts(submission, editState.patches) : [],
    [submission, editState],
  );
  const removedPeople = saveState
    .filter((item) => item.target === "person" && item.field === "removed" && item.value === true)
    .map((item) => submission.answers.q10_people.familyMembers.find((person) => person.id === item.entityId))
    .filter((person): person is NonNullable<typeof person> => Boolean(person));
  const hiddenImages = saveState.flatMap((item) => {
    if (item.target !== "image" || item.field !== "visible" || item.value !== false || !item.pageId) return [];
    const source = baseDoc.pages.find((candidate) => candidate.id === item.pageId)?.images.find((image) => image.id === item.entityId);
    return source ? [{ patch: item, image: source }] : [];
  });
  const correctionLabel = (item: MoodboardEditPatch) => {
    const person = submission.answers.q10_people.familyMembers.find((entry) => entry.id === item.entityId);
    const page = baseDoc.pages.find((entry) => entry.id === (item.pageId || item.entityId));
    const image = item.pageId
      ? baseDoc.pages.find((entry) => entry.id === item.pageId)?.images.find((entry) => entry.id === item.entityId)
      : undefined;
    const subject = item.target === "person"
      ? person?.name || "Family member"
      : item.target === "image"
        ? image?.label || "Image"
        : page?.title || "Moodboard page";
    const fieldName = item.field === "mustCapture"
      ? "Must capture"
      : item.field === "photoVisible"
        ? "Portrait visibility"
        : item.field === "visible"
          ? "Image visibility"
          : item.field === "removed"
            ? "Person visibility"
            : item.field === "images" || item.field === "people"
              ? `${item.field === "images" ? "Image" : "People"} order`
              : item.field.charAt(0).toUpperCase() + item.field.slice(1);
    return `${subject} · ${fieldName}`;
  };
  const displayValue = (value: MoodboardEditValue) => {
    if (Array.isArray(value)) return `${value.length} ordered items`;
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return String(value);
  };
  const restoreDerivedText = (field: "cheatSheet" | "editorialBrief") => {
    setDraftOverrides((current) => {
      if (!current) return undefined;
      const next = { ...current };
      delete next[field];
      return Object.keys(next).length ? next : undefined;
    });
  };

  const runExport = async (format: "pdf" | "pptx") => {
    setBusy(format); setError(null); setProgress("Preparing…");
    try {
      const { exportMoodboard } = await import("./export.ts");
      await exportMoodboard(doc, format, setProgress);
      setProgress("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed. Please try again.");
    } finally { setBusy(null); }
  };

  return (
    <section className="moodboard-view space-y-6" data-testid="moodboard-view">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E5DDD2] pb-4">
        <div>
          <h2 className="font-cormorant text-3xl font-semibold text-[#1A1A1A]">Wedding Moodboard</h2>
          <p className="text-sm text-[#7A756D] mt-0.5">{total} pages · {doc.imageCount} images · {doc.personCount} people</p>
          {editState && (activePatches.length > 0 || Object.keys(editState.derivedTextOverrides || {}).length > 0) && (
            <span data-testid="status-moodboard-edited" className="inline-flex mt-2 rounded-full bg-[#F4EBDC] px-2.5 py-1 text-[11px] font-semibold text-[#765B2C]">Edited</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {!isEditing ? (
            <button type="button" data-testid="button-moodboard-edit" disabled={!editState || Boolean(editLoadError) || conflicts.length > 0} onClick={startEditing} className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium border border-[#E5DDD2] bg-white text-[#2A2420] hover:border-[#B08D57] disabled:opacity-50">
              <Edit2 className="w-4 h-4 text-[#B08D57]" /> Edit
            </button>
          ) : (
            <>
              <button type="button" data-testid="button-moodboard-save" disabled={!dirty || isSaving || staleDraft} onClick={() => void saveEditing(resetPending)} className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium bg-[#1A1A1A] text-white disabled:opacity-50">
                {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
              </button>
              <button type="button" data-testid="button-moodboard-cancel" disabled={isSaving} onClick={cancelEditing} className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium border border-[#E5DDD2] bg-white">
                <X className="w-4 h-4" /> Cancel
              </button>
              <button type="button" data-testid="button-moodboard-reset" disabled={isSaving || (!draftPatches.length && !Object.keys(draftOverrides || {}).length)} onClick={resetAll} className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium border border-[#E7D5B8] text-[#795E34] bg-[#FCF8F0] disabled:opacity-40">
                <RotateCcw className="w-4 h-4" /> Reset to original
              </button>
            </>
          )}
          {(["pdf", "pptx"] as const).map(f => (
            <button key={f} type="button" disabled={busy !== null || Boolean(editLoadError)} onClick={() => runExport(f)} data-testid={`button-export-${f}`}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-[#E5DDD2] bg-[#FBF7F0] text-[#2A2420] hover:border-[#B08D57] disabled:opacity-50 cursor-pointer">
              {busy === f ? <Loader2 className="w-4 h-4 animate-spin" /> : f === "pdf" ? <FileDown className="w-4 h-4 text-[#B08D57]" /> : <Presentation className="w-4 h-4 text-[#B08D57]" />}
              {f === "pdf" ? "PDF" : "Editable PPTX"}
            </button>
          ))}
        </div>
      </div>
      {isEditing && (
        <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
          <span data-testid={dirty ? "status-moodboard-unsaved" : "status-moodboard-saved"} className={dirty ? "font-semibold text-[#8A5A2E]" : "text-[#5D765F]"}>
            {dirty ? "Unsaved changes" : "All changes saved"}
          </span>
          {recoveredDraft && <span className="text-xs text-[#6B655D]">A local draft was restored.</span>}
        </div>
      )}
      {staleDraft && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          This browser draft was made before the saved moodboard changed. Review it before saving.
          <button type="button" data-testid="button-moodboard-discard-stale-draft" onClick={() => { setDraftPatches(activePatches); setDraftOverrides(editState?.derivedTextOverrides); setStaleDraft(false); setRecoveredDraft(false); setIsEditing(true); removeLocalDraft(storageKey); }} className="ml-3 underline font-semibold">Discard old draft</button>
        </div>
      )}
      {editLoadError && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          Admin edits could not be loaded: {editLoadError}
          <button type="button" data-testid="button-moodboard-retry" onClick={onRetryLoad} className="ml-3 font-semibold underline">Retry</button>
        </p>
      )}
      {draftError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{draftError}</p>}
      {(busy || error) && (
        <p role="status" className={`text-sm ${error ? "text-[#9B3D2E]" : "text-[#7A756D]"}`}>
          {error ? `Export failed: ${error}` : progress}
        </p>
      )}
      {!editState && !editLoadError && <p data-testid="status-moodboard-edit-history-loading" className="text-xs text-[#7A756D]">Loading admin-only edit history…</p>}

      {conflicts.length > 0 && !isEditing && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-3" aria-label="Couple changes to edited people">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-950">
            <AlertTriangle className="w-4 h-4" /> The source changed after an admin edit
          </div>
          {conflicts.map(({ patch: conflictPatch, currentValue }) => {
            const person = submission.answers.q10_people.familyMembers.find((item) => item.id === conflictPatch.entityId);
            const pageLabel = baseDoc.pages.find((item) => item.id === (conflictPatch.pageId || conflictPatch.entityId))?.title;
            const imageLabel = conflictPatch.pageId
              ? baseDoc.pages.find((item) => item.id === conflictPatch.pageId)?.images.find((item) => item.id === conflictPatch.entityId)?.label
              : undefined;
            const subject = conflictPatch.target === "person"
              ? person?.name || "A family member"
              : conflictPatch.target === "image"
                ? imageLabel || "An image"
                : pageLabel || "Moodboard content";
            const shownValue = currentValue === undefined
              ? "removed"
              : Array.isArray(currentValue)
                ? `${currentValue.length} items`
                : String(currentValue);
            return (
              <div key={conflictPatch.key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white p-3 text-sm">
                <span>{subject} · {conflictPatch.field}: <strong>{shownValue}</strong></span>
                <div className="flex gap-2">
                  <button type="button" data-testid={`button-conflict-keep-${conflictPatch.key}`} disabled={isSaving} onClick={() => void resolveConflict({ patch: conflictPatch, currentValue }, "keep-admin-edit")} className="rounded-lg bg-[#1A1A1A] px-3 py-1.5 text-xs font-medium text-white">Keep my edit</button>
                  <button type="button" data-testid={`button-conflict-use-couple-${conflictPatch.key}`} disabled={isSaving} onClick={() => void resolveConflict({ patch: conflictPatch, currentValue }, "use-couple-value")} className="rounded-lg border border-[#DED4C6] px-3 py-1.5 text-xs font-medium">Use couple&apos;s value</button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {isEditing && removedPeople.length > 0 && (
        <section className="rounded-xl border border-[#E8DFD3] bg-[#F8F3EB] p-3 space-y-2">
          <h3 className="text-xs font-semibold text-[#6B5A42]">Removed from this moodboard</h3>
          {removedPeople.map((person) => {
            const removedPatch = activePatches.find((item) => item.target === "person" && item.entityId === person.id && item.field === "removed");
            const currentPatch = draftPatches.find((item) => item.target === "person" && item.entityId === person.id && item.field === "removed");
            return (
              <div key={person.id} className="flex items-center justify-between gap-2 text-xs">
                <span>{person.name} · {person.relationship}</span>
                {currentPatch && <button type="button" data-testid={`button-restore-removed-person-${person.id}`} onClick={() => restorePatch(currentPatch.key)} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline"><RotateCcw className="w-3 h-3" /> Restore</button>}
                {!currentPatch && removedPatch && <button type="button" data-testid={`button-undo-remove-person-${person.id}`} onClick={() => patch("person", person.id, "removed", false, true)} className="text-[#8C7043] hover:underline">Undo removal</button>}
              </div>
            );
          })}
        </section>
      )}
      {isEditing && hiddenImages.length > 0 && (
        <section className="rounded-xl border border-[#E8DFD3] bg-[#F8F3EB] p-3 space-y-2">
          <h3 className="text-xs font-semibold text-[#6B5A42]">Hidden images</h3>
          {hiddenImages.map(({ patch: hiddenPatch, image }) => (
            <div key={hiddenPatch.key} className="flex items-center justify-between gap-2 text-xs">
              <span>{image.label}</span>
              <button type="button" data-testid={`button-restore-hidden-image-${hiddenPatch.entityId}`} onClick={() => restorePatch(hiddenPatch.key)} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline"><RotateCcw className="w-3 h-3" /> Show again</button>
            </div>
          ))}
        </section>
      )}
      {isEditing && (draftPatches.length > 0 || Object.keys(draftOverrides || {}).length > 0) && (
        <section className="rounded-xl border border-[#E8DFD3] bg-white p-3 space-y-2" aria-label="Current moodboard edits">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#6B5A42]">Current edits · restore any individual change</h3>
          {draftPatches.map((item) => (
            <div key={item.key} className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F0EAE1] pt-2 text-xs">
              <span className="min-w-0 flex-1">
                <strong>{correctionLabel(item)}</strong>
                <span className="text-[#766B5F]"> · {displayValue(item.sourceValue)} → {displayValue(item.value)}
                  {item.scope === "global" ? " · Fix everywhere" : " · This moodboard"}
                </span>
              </span>
          <button type="button" data-testid={`button-restore-moodboard-edit-${item.key}`} onClick={() => restorePatch(item.key)} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline">
                <RotateCcw className="w-3 h-3" /> Restore
              </button>
            </div>
          ))}
          {(["cheatSheet", "editorialBrief"] as const).map((field) => {
            const value = draftOverrides?.[field];
            if (!value) return null;
            return (
              <div key={field} className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F0EAE1] pt-2 text-xs">
                <span><strong>{field === "cheatSheet" ? "Shoot day cheat sheet text" : "Editorial brief text"}</strong><span className="text-[#766B5F]"> · Admin-only edited copy</span></span>
                <button type="button" data-testid={`button-restore-generated-${field}`} onClick={() => restoreDerivedText(field)} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline">
                  <RotateCcw className="w-3 h-3" /> Restore generated text
                </button>
              </div>
            );
          })}
        </section>
      )}

      <nav className="flex gap-1 overflow-x-auto scrollbar-none">
        {present.map(s => {
          const first = doc.pages.findIndex(p => p.section === s.id);
          const on = page?.section === s.id;
          return (
            <button key={s.id} type="button" onClick={() => go(first)} data-testid={`button-section-${s.id}`}
              className={`px-3.5 py-1.5 rounded-full text-xs tracking-[0.12em] uppercase whitespace-nowrap cursor-pointer transition-colors ${on ? "bg-[#2A2420] text-[#F7F1E7]" : "text-[#7A6E62] hover:bg-[#F2ECE4]"}`}>
              {s.label}
            </button>
          );
        })}
      </nav>
      <p className="text-xs text-[#7A756D]">
        Uses saved responses only. Family links reflect the relationships provided; shared or unknown relationships are not guessed.
        {doc.pages.length === 1 ? " No visual references or family details have been submitted yet." : ""}
      </p>

      {scene && (
        <div className="rounded-2xl bg-[#EFE8DC] p-3 sm:p-6">
          <div className="overflow-x-auto">
            <div className="min-w-[640px] shadow-[0_18px_40px_-24px_rgba(60,40,20,0.45)] rounded-sm overflow-hidden" key={page.id}>
              <SceneSvg scene={scene} />
            </div>
          </div>
          <div className="flex items-center justify-between mt-4">
            <button type="button" onClick={() => go(currentIndex - 1)} disabled={currentIndex === 0} data-testid="button-prev-page"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-[#2A2420] hover:bg-[#F7F1E7] disabled:opacity-30 cursor-pointer">
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            <span className="text-xs tracking-[0.18em] text-[#7A6E62]">{currentIndex + 1} / {total}</span>
            <button type="button" onClick={() => go(currentIndex + 1)} disabled={currentIndex >= total - 1} data-testid="button-next-page"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-[#2A2420] hover:bg-[#F7F1E7] disabled:opacity-30 cursor-pointer">
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {isEditing && page && basePage && (
        <MoodboardEditPanel
          basePage={basePage}
          page={page}
          rawPeople={submission.answers.q10_people.familyMembers || []}
          firstRoleLabel={firstRoleLabel}
          secondRoleLabel={secondRoleLabel}
          patches={draftPatches}
          onSetPatch={patch}
          onEditPerson={editPerson}
          onRestore={restorePatch}
        />
      )}

      <ol className="flex gap-2 overflow-x-auto pb-2">
        {doc.pages.map((p, i) => (
          <li key={p.id}>
            <button type="button" onClick={() => go(i)} data-testid={`button-page-${i + 1}`}
              className={`w-36 h-20 text-left p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${i === currentIndex ? "border-[#B08D57] bg-[#FBF7F0]" : "border-[#E5DDD2] bg-[#F7F1E7]/60 hover:border-[#CDBB9F]"}`}>
              <span className="block text-[10px] text-[#A9875A]">{i + 1}</span>
              <span className="block font-cormorant text-sm leading-tight text-[#2A2420] line-clamp-2">{p.title}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
};
