import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Edit2, FileDown, Loader2, Presentation, X } from "lucide-react";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import { auth } from "../lib/firebase.ts";
import { buildMoodboardDocument } from "./document.ts";
import { buildMoodboardScene } from "./layout.ts";
import type { MoodboardDocument, MoodboardEditAuditEntry, MoodboardEditState, MoodboardSection } from "./types.ts";
import { SceneSvg } from "./MoodboardView.tsx";
import { applyFamilyIdentityCorrections, applyMoodboardDocumentPatches, getNonConflictingMoodboardPatches } from "./corrections.ts";
import { createMoodboardAuditEntry, saveMoodboardEditState } from "./store.ts";
import { MoodboardDocumentEditor } from "./MoodboardDocumentEditor.tsx";
import { addMoodboardImageWithContinuation, cloneMoodboardDocument, getMoodboardPageVisualLimit, isMoodboardDocumentOriginal, normalizeMoodboardDocument, validateMoodboardDocument, isSupportedVideoLink } from "./editableDocument.ts";
import { uploadMoodboardImage, uploadMoodboardVideo, uploadMoodboardVideoPoster } from "./media.ts";
import "./moodboard.css";

const SECTIONS: { id: MoodboardSection; label: string }[] = [
  { id: "cover", label: "Cover" },
  { id: "decor", label: "Decor" },
  { id: "wardrobe", label: "Wardrobe" },
  { id: "inspiration", label: "Inspo" },
  { id: "family", label: "Family" },
];

const sameDocument = (left: MoodboardDocument, right: MoodboardDocument) =>
  JSON.stringify(normalizeMoodboardDocument(left)) === JSON.stringify(normalizeMoodboardDocument(right));

interface EditableMoodboardViewProps {
  submission: SubmissionRecord;
  editState: MoodboardEditState | null;
  editLoadError?: string | null;
  onEditStateChange: (state: MoodboardEditState) => void;
  onRetryLoad: () => void;
}

export function EditableMoodboardView({
  submission,
  editState,
  editLoadError = null,
  onEditStateChange,
  onRetryLoad,
}: EditableMoodboardViewProps) {
  const originalDocument = useMemo(
    () => normalizeMoodboardDocument(buildMoodboardDocument(submission)),
    [submission],
  );
  const legacyDocument = useMemo(() => {
    const patches = editState ? getNonConflictingMoodboardPatches(submission, editState.patches) : [];
    const identitySubmission = applyFamilyIdentityCorrections(submission, patches, ["global", "moodboard"]);
    return normalizeMoodboardDocument(
      applyMoodboardDocumentPatches(buildMoodboardDocument(identitySubmission), patches),
    );
  }, [submission, editState?.patches]);
  const savedDocumentResult = useMemo(() => {
    if (!editState?.workingDocument) return { document: legacyDocument, error: null };
    try {
      const document = normalizeMoodboardDocument(editState.workingDocument);
      validateMoodboardDocument(document);
      return { document, error: null };
    } catch {
      return {
        document: legacyDocument,
        error: "The saved editable copy could not be read safely. Reset it to the couple’s original to continue.",
      };
    }
  }, [editState?.workingDocument, legacyDocument]);
  const serverDocument = savedDocumentResult.document;

  const [document, setDocument] = useState<MoodboardDocument>(serverDocument);
  const [isEditing, setIsEditing] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error" | "conflict">("saved");
  const [saveMessage, setSaveMessage] = useState<string>();
  const [exportBusy, setExportBusy] = useState<null | "pdf" | "pptx">(null);
  const [exportMessage, setExportMessage] = useState("");
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaProgress, setMediaProgress] = useState("");
  const [selectedPageId, setSelectedPageId] = useState(serverDocument.pages[0]?.id || "");
  const [undoStack, setUndoStack] = useState<MoodboardDocument[]>([]);
  const [redoStack, setRedoStack] = useState<MoodboardDocument[]>([]);
  const [lastAction, setLastAction] = useState("Edit moodboard");
  const [recoveredDraft, setRecoveredDraft] = useState(false);
  const [remoteDocument, setRemoteDocument] = useState<MoodboardDocument | null>(null);

  const documentRef = useRef(document);
  const editStateRef = useRef(editState);
  const dirtyRef = useRef(isDirty);
  const latestRevisionRef = useRef(editState?.revision ?? 0);
  const lastObservedRevisionRef = useRef(editState?.revision ?? 0);
  const queueRef = useRef<Promise<MoodboardEditState | null>>(Promise.resolve(null));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localDraftKey = `oaks_moodboard_document_v2_${auth.currentUser?.uid || "admin"}_${submission.id}`;
  const fingerprint = useMemo(() => JSON.stringify(serverDocument), [serverDocument]);

  useEffect(() => { documentRef.current = document; }, [document]);
  useEffect(() => { editStateRef.current = editState; }, [editState]);
  useEffect(() => { dirtyRef.current = isDirty; }, [isDirty]);

  useEffect(() => {
    setDocument(serverDocument);
    documentRef.current = serverDocument;
    setIsDirty(false);
    dirtyRef.current = false;
    setUndoStack([]);
    setRedoStack([]);
    setRemoteDocument(null);
    setSaveStatus("saved");
    setSaveMessage(undefined);
    setSelectedPageId(serverDocument.pages[0]?.id || "");
    latestRevisionRef.current = editState?.revision ?? 0;
    lastObservedRevisionRef.current = editState?.revision ?? 0;
  // A submission change must not carry the prior couple's editor session forward.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submission.id]);

  useEffect(() => {
    if (dirtyRef.current) return;
    setDocument(serverDocument);
    documentRef.current = serverDocument;
    setSelectedPageId((current) => serverDocument.pages.some((page) => page.id === current) ? current : serverDocument.pages[0]?.id || "");
    latestRevisionRef.current = editState?.revision ?? 0;
    lastObservedRevisionRef.current = editState?.revision ?? 0;
  }, [fingerprint, editState?.revision, serverDocument]);

  useEffect(() => {
    if (!editState || editState.revision <= lastObservedRevisionRef.current) return;
    lastObservedRevisionRef.current = editState.revision;
    latestRevisionRef.current = editState.revision;
    const incoming = savedDocumentResult.document;
    if (dirtyRef.current && !sameDocument(incoming, documentRef.current)) {
      setRemoteDocument(incoming);
      setSaveStatus("conflict");
      setSaveMessage("Another admin saved a newer moodboard. Choose which version to keep before continuing.");
      return;
    }
    if (!dirtyRef.current) {
      setDocument(incoming);
      documentRef.current = incoming;
      setRemoteDocument(null);
      setSaveStatus("saved");
      setSaveMessage(undefined);
    }
  }, [editState?.revision, savedDocumentResult]);

  const commitDocument = useCallback((nextDocument: MoodboardDocument, label: string) => {
    try {
      const normalized = normalizeMoodboardDocument(nextDocument);
      validateMoodboardDocument(normalized);
      const previous = documentRef.current;
      if (sameDocument(previous, normalized)) return;
      setUndoStack((items) => [...items.slice(-49), cloneMoodboardDocument(previous)]);
      setRedoStack([]);
      setDocument(normalized);
      documentRef.current = normalized;
      setIsDirty(true);
      dirtyRef.current = true;
      setLastAction(label);
      setSaveStatus("saving");
      setSaveMessage(undefined);
      setIsEditing(true);
    } catch (error) {
      setSaveStatus("error");
      setSaveMessage(error instanceof Error ? error.message : "This moodboard change is not valid.");
    }
  }, []);

  const persistDocument = useCallback((targetDocument: MoodboardDocument, label: string, reset = false) => {
    const saveTask = queueRef.current.catch(() => null).then(async () => {
      const state = editStateRef.current;
      if (!state) throw new Error("Admin edit history has not loaded yet. Retry after it finishes loading.");
      const normalized = normalizeMoodboardDocument(targetDocument);
      validateMoodboardDocument(normalized);
      const entry: MoodboardEditAuditEntry = createMoodboardAuditEntry({
        action: reset ? "reset" : "edit",
        target: "page",
        entityId: selectedPageId || "document",
        field: "workingDocument",
        scope: "moodboard",
        previousValue: label,
        newValue: reset ? "Couple-submitted original" : label,
      });
      setSaveStatus("saving");
      setSaveMessage(undefined);
      const saved = await saveMoodboardEditState(
        submission.id,
        state.revision,
        state.patches,
        [entry],
        state.derivedTextOverrides,
        normalized,
      );
      editStateRef.current = saved;
      latestRevisionRef.current = saved.revision;
      lastObservedRevisionRef.current = saved.revision;
      onEditStateChange(saved);
      if (sameDocument(documentRef.current, normalized)) {
        setIsDirty(false);
        dirtyRef.current = false;
        setSaveStatus("saved");
        setSaveMessage(undefined);
        setRemoteDocument(null);
        setRecoveredDraft(false);
        try { localStorage.removeItem(localDraftKey); } catch { /* The database copy is saved. */ }
      }
      return saved;
    }).catch((error) => {
      const message = error instanceof Error ? error.message : "The moodboard could not be saved.";
      setSaveStatus(message.includes("changed in another tab") ? "conflict" : "error");
      setSaveMessage(message);
      throw error;
    });
    queueRef.current = saveTask;
    return saveTask;
  }, [localDraftKey, onEditStateChange, selectedPageId, submission.id]);

  useEffect(() => {
    if (!isEditing || !isDirty || saveStatus === "conflict") return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveStatus("saving");
    timerRef.current = setTimeout(() => {
      void persistDocument(documentRef.current, lastAction).catch(() => undefined);
    }, 650);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [document, isDirty, isEditing, lastAction, persistDocument, saveStatus]);

  useEffect(() => {
    if (!isDirty) return;
    try {
      localStorage.setItem(localDraftKey, JSON.stringify({
        revision: latestRevisionRef.current,
        document,
      }));
    } catch {
      setSaveMessage("Browser recovery is unavailable. Keep this page open until the save finishes.");
    }
  }, [document, isDirty, localDraftKey]);

  useEffect(() => {
    if (!isDirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [isDirty]);

  useEffect(() => {
    if (!editState) return;
    try {
      const raw = localStorage.getItem(localDraftKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { revision?: number; document?: MoodboardDocument };
      if (parsed.revision !== editState.revision || !parsed.document) {
        localStorage.removeItem(localDraftKey);
        return;
      }
      const recovered = normalizeMoodboardDocument(parsed.document);
      validateMoodboardDocument(recovered);
      if (!sameDocument(recovered, serverDocument)) {
        setDocument(recovered);
        documentRef.current = recovered;
        setIsDirty(true);
        dirtyRef.current = true;
        setIsEditing(true);
        setRecoveredDraft(true);
      }
    } catch {
      try { localStorage.removeItem(localDraftKey); } catch { /* Ignore unavailable browser storage. */ }
    }
  // Recover once for each submission and server revision.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submission.id, editState?.revision]);

  const undo = () => {
    setUndoStack((items) => {
      if (!items.length) return items;
      const previous = items[items.length - 1];
      setRedoStack((redo) => [...redo, cloneMoodboardDocument(documentRef.current)]);
      setDocument(previous);
      documentRef.current = previous;
      setIsDirty(true);
      dirtyRef.current = true;
      setLastAction("Undo moodboard change");
      return items.slice(0, -1);
    });
  };

  const redo = () => {
    setRedoStack((items) => {
      if (!items.length) return items;
      const next = items[items.length - 1];
      setUndoStack((undoItems) => [...undoItems, cloneMoodboardDocument(documentRef.current)]);
      setDocument(next);
      documentRef.current = next;
      setIsDirty(true);
      dirtyRef.current = true;
      setLastAction("Redo moodboard change");
      return items.slice(0, -1);
    });
  };

  const resetPage = (pageId: string) => {
    const original = originalDocument.pages.find((page) => page.id === pageId);
    if (!original) return;
    commitDocument({
      ...documentRef.current,
      pages: documentRef.current.pages.map((page) => page.id === pageId ? original : page),
    }, "Reset page to couple-submitted original");
  };

  const resetAll = () => {
    setUndoStack((items) => [...items.slice(-49), cloneMoodboardDocument(documentRef.current)]);
    setRedoStack([]);
    const original = cloneMoodboardDocument(originalDocument);
    setDocument(original);
    documentRef.current = original;
    setIsDirty(true);
    dirtyRef.current = true;
    setLastAction("Reset entire moodboard");
    setSaveStatus("saving");
    setIsEditing(true);
    void persistDocument(original, "Reset entire moodboard", true).catch(() => undefined);
  };

  const addPageContentImage = async (
    pageId: string,
    files: File[],
    replaceImageId?: string,
  ): Promise<{ message: string; warning?: string }> => {
    if (!files.length) throw new Error("Choose at least one image to add.");
    if (replaceImageId && files.length !== 1) throw new Error("Choose one image when replacing an existing reference.");
    if (!documentRef.current.pages.some((item) => item.id === pageId)) {
      throw new Error("This page is no longer available.");
    }
    setMediaBusy(true);
    try {
      if (replaceImageId) {
        const file = files[0];
        if (!file) throw new Error("Choose an image to replace this reference.");
        setMediaProgress("Preparing replacement image");
        const uploaded = await uploadMoodboardImage(
          submission.id,
          file,
          file.name,
          (percent) => setMediaProgress(`Uploading replacement · ${percent}%`),
        );
        const current = documentRef.current;
        const target = current.pages.find((item) => item.id === pageId);
        const existing = target?.images.find((image) => image.id === replaceImageId);
        if (!target || !existing) {
          throw new Error("This image changed during upload. The uploaded file is retained with the submission for safety.");
        }
        const images = target.images.map((image) =>
          image.id === replaceImageId ? { ...uploaded, id: image.id, label: image.label } : image,
        );
        const nextDocument = {
          ...current,
          pages: current.pages.map((item) => item.id === pageId ? { ...target, images } : item),
        };
        validateMoodboardDocument(nextDocument);
        commitDocument(nextDocument, "Replace moodboard image");
        return { message: "Image replaced." };
      }

      const uploadedImages = [];
      const failures: string[] = [];
      for (const [index, file] of files.entries()) {
        try {
          setMediaProgress(`Preparing image ${index + 1} of ${files.length}`);
          uploadedImages.push(await uploadMoodboardImage(
            submission.id,
            file,
            file.name,
            (percent) => setMediaProgress(`Uploading image ${index + 1} of ${files.length} · ${percent}%`),
          ));
        } catch (error) {
          const reason = error instanceof Error ? error.message : "upload failed";
          failures.push(`${file.name || `Image ${index + 1}`}: ${reason}`);
        }
      }

      if (!uploadedImages.length) {
        const details = failures.slice(0, 3).join("; ");
        const remaining = failures.length > 3 ? `; and ${failures.length - 3} more failed` : "";
        throw new Error(`No images were added. ${details}${remaining}`);
      }

      let nextDocument = documentRef.current;
      const addedByPage = new Map<string, number>();
      const createdPageIds = new Set<string>();
      let lastPageId = pageId;
      for (const image of uploadedImages) {
        const placed = addMoodboardImageWithContinuation(nextDocument, pageId, image);
        nextDocument = placed.document;
        lastPageId = placed.page.id;
        addedByPage.set(placed.page.id, (addedByPage.get(placed.page.id) || 0) + 1);
        if (placed.createdPage) createdPageIds.add(placed.page.id);
      }
      validateMoodboardDocument(nextDocument);
      commitDocument(nextDocument, `Add ${uploadedImages.length} moodboard image${uploadedImages.length === 1 ? "" : "s"}`);
      setSelectedPageId(lastPageId);

      const additions = Array.from(addedByPage.entries()).map(([targetPageId, count]) => {
        const target = nextDocument.pages.find((page) => page.id === targetPageId);
        const location = targetPageId === pageId
          ? "here"
          : createdPageIds.has(targetPageId)
            ? `to a new page: ${target?.title || "Untitled page"}`
            : `to ${target?.title || "another page"}`;
        return `${count} ${count === 1 ? "image" : "images"} added ${location}`;
      });
      const warning = failures.length
        ? `${failures.length} image${failures.length === 1 ? "" : "s"} could not be added: ${failures.slice(0, 3).join("; ")}${failures.length > 3 ? `; and ${failures.length - 3} more` : ""}`
        : undefined;
      return { message: additions.join(", ") + ".", ...(warning ? { warning } : {}) };
    } finally {
      setMediaBusy(false);
      setMediaProgress("");
    }
  };

  const addPersonPortrait = async (pageId: string, personId: string, file: File) => {
    const page = documentRef.current.pages.find((item) => item.id === pageId);
    if (!page?.people.some((person) => person.id === personId)) throw new Error("This person is no longer on the page.");
    setMediaBusy(true);
    setMediaProgress("Preparing portrait");
    try {
      const uploaded = await uploadMoodboardImage(submission.id, file, "Person portrait", (percent) => setMediaProgress(`Uploading portrait · ${percent}%`));
      const current = documentRef.current;
      commitDocument({
        ...current,
        pages: current.pages.map((item) => item.id === pageId
          ? { ...item, people: item.people.map((person) => person.id === personId ? { ...person, photoUrl: uploaded.src } : person) }
          : item),
      }, "Upload moodboard portrait");
    } finally {
      setMediaBusy(false);
      setMediaProgress("");
    }
  };

  const addVideoLink = async (pageId: string, url: string, label: string, posterFile?: File) => {
    if (!isSupportedVideoLink(url)) throw new Error("Use a secure YouTube, Vimeo, Google Drive, or Instagram link.");
    const page = documentRef.current.pages.find((item) => item.id === pageId);
    const limit = page ? getMoodboardPageVisualLimit(page.kind) : 0;
    if (!page || page.images.length + page.videos.length >= limit) throw new Error(`This page already has ${limit} visual references. Add another page for more.`);
    setMediaBusy(true);
    setMediaProgress(posterFile ? "Preparing video poster" : "Adding video link");
    try {
      const poster = posterFile
        ? await uploadMoodboardVideoPoster(submission.id, posterFile, `${label} poster`, (percent) => setMediaProgress(`Uploading poster · ${percent}%`))
        : null;
      const video = {
        id: `admin-video-${crypto.randomUUID()}`,
        label: label.trim(),
        sourceType: "link" as const,
        src: new URL(url).href,
        ...(poster ? { posterSrc: poster.src, posterAdminUploaded: true } : {}),
      };
      const current = documentRef.current;
      commitDocument({
        ...current,
        pages: current.pages.map((item) => item.id === pageId ? { ...item, videos: [...item.videos, video] } : item),
      }, "Add moodboard video link");
    } finally {
      setMediaBusy(false);
      setMediaProgress("");
    }
  };

  const uploadVideo = async (pageId: string, file: File, label: string) => {
    const page = documentRef.current.pages.find((item) => item.id === pageId);
    const limit = page ? getMoodboardPageVisualLimit(page.kind) : 0;
    if (!page || page.images.length + page.videos.length >= limit) throw new Error(`This page already has ${limit} visual references. Add another page for more.`);
    setMediaBusy(true);
    setMediaProgress("Preparing video");
    try {
      const video = await uploadMoodboardVideo(submission.id, file, label, setMediaProgress);
      const current = documentRef.current;
      commitDocument({
        ...current,
        pages: current.pages.map((item) => item.id === pageId ? { ...item, videos: [...item.videos, video] } : item),
      }, "Upload moodboard video");
    } finally {
      setMediaBusy(false);
      setMediaProgress("");
    }
  };

  const keepRemoteVersion = () => {
    if (!remoteDocument) return;
    setDocument(remoteDocument);
    documentRef.current = remoteDocument;
    setRemoteDocument(null);
    setIsDirty(false);
    dirtyRef.current = false;
    setUndoStack([]);
    setRedoStack([]);
    setSaveStatus("saved");
    setSaveMessage(undefined);
  };

  const overwriteRemoteVersion = async () => {
    if (!remoteDocument || !window.confirm("Replace the newer saved version with your current moodboard edits?")) return;
    const latest = editStateRef.current;
    if (!latest) return;
    latestRevisionRef.current = latest.revision;
    lastObservedRevisionRef.current = latest.revision;
    setRemoteDocument(null);
    await persistDocument(documentRef.current, lastAction).catch(() => undefined);
  };

  const runExport = async (format: "pdf" | "pptx") => {
    setExportBusy(format);
    setExportMessage("Preparing export…");
    try {
      if (isDirty) await persistDocument(documentRef.current, lastAction);
      const { exportMoodboard } = await import("./export.ts");
      await exportMoodboard(documentRef.current, format, setExportMessage);
      setExportMessage("");
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : "Export failed. Please try again.");
    } finally {
      setExportBusy(null);
    }
  };

  const finishEditing = async () => {
    if (isDirty) {
      if (timerRef.current) clearTimeout(timerRef.current);
      try {
        await persistDocument(documentRef.current, lastAction);
      } catch {
        return;
      }
    }
    setIsEditing(false);
  };

  const visibleDocument = document;
  const pageIndex = Math.max(0, visibleDocument.pages.findIndex((page) => page.id === selectedPageId));
  const currentPage = visibleDocument.pages[pageIndex];
  const scene = currentPage ? buildMoodboardScene(currentPage, pageIndex, visibleDocument.pages.length) : null;
  const presentSections = SECTIONS.filter((section) => visibleDocument.pages.some((page) => page.section === section.id));
  const isEdited = !isMoodboardDocumentOriginal(visibleDocument, originalDocument);

  const goTo = (index: number) => {
    const page = visibleDocument.pages[Math.max(0, Math.min(visibleDocument.pages.length - 1, index))];
    if (page) setSelectedPageId(page.id);
  };
  const goToSection = (section: MoodboardSection) => {
    const index = visibleDocument.pages.findIndex((page) => page.section === section);
    if (index >= 0) goTo(index);
  };

  return (
    <section className="moodboard-view space-y-5" data-testid="editable-moodboard-view">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E5DDD2] pb-4">
        <div>
          <h2 className="font-cormorant text-3xl font-semibold text-[#1A1A1A]">Wedding Moodboard</h2>
          <p className="mt-0.5 text-sm text-[#7A756D]">{visibleDocument.pages.length} pages · {visibleDocument.imageCount} images · {visibleDocument.videoCount} videos · {visibleDocument.personCount} people</p>
          {isEdited && <span data-testid="status-moodboard-edited" className="mt-2 inline-flex rounded-full bg-[#F4EBDC] px-2.5 py-1 text-[11px] font-semibold text-[#765B2C]">Edited for moodboard</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {!isEditing ? (
            <button type="button" data-testid="button-moodboard-edit" disabled={!editState || Boolean(editLoadError) || Boolean(savedDocumentResult.error)} onClick={() => setIsEditing(true)} className="inline-flex items-center gap-2 rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-sm font-medium text-[#2A2420] hover:border-[#B08D57] disabled:opacity-50">
              <Edit2 className="h-4 w-4 text-[#B08D57]" /> Edit moodboard
            </button>
          ) : (
            <button type="button" data-testid="button-moodboard-done" onClick={() => void finishEditing()} className="inline-flex items-center gap-2 rounded-xl bg-[#1A1A1A] px-3.5 py-2.5 text-sm font-medium text-white disabled:opacity-50">
              <Check className="h-4 w-4" /> Done
            </button>
          )}
          {(["pdf", "pptx"] as const).map((format) => (
            <button key={format} type="button" data-testid={`button-export-${format}`} disabled={Boolean(editLoadError) || Boolean(savedDocumentResult.error) || exportBusy !== null || saveStatus === "conflict"} onClick={() => void runExport(format)} className="inline-flex items-center gap-2 rounded-xl border border-[#E5DDD2] bg-[#FBF7F0] px-4 py-2.5 text-sm font-medium text-[#2A2420] hover:border-[#B08D57] disabled:opacity-50">
              {exportBusy === format ? <Loader2 className="h-4 w-4 animate-spin" /> : format === "pdf" ? <FileDown className="h-4 w-4 text-[#B08D57]" /> : <Presentation className="h-4 w-4 text-[#B08D57]" />}
              {format === "pdf" ? "PDF" : "Editable PPTX"}
            </button>
          ))}
        </div>
      </div>

      {editLoadError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="status-moodboard-load-error">{editLoadError}<button type="button" data-testid="button-moodboard-retry" onClick={onRetryLoad} className="ml-3 font-semibold underline">Retry</button></p>}
      {savedDocumentResult.error && <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="status-moodboard-document-error"><AlertTriangle className="mr-2 inline h-4 w-4" />{savedDocumentResult.error}</p>}
      {!editState && !editLoadError && <p data-testid="status-moodboard-edit-history-loading" className="text-xs text-[#7A756D]">Loading admin-only moodboard data…</p>}

      {remoteDocument && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" data-testid="status-moodboard-conflict">
          <p className="font-semibold">A newer version was saved in another admin session.</p>
          <p className="mt-1">Load that version, or replace it with your current edits.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" data-testid="button-load-remote-moodboard" className="rounded-lg border border-amber-500 px-3 py-1.5 text-xs font-semibold" onClick={keepRemoteVersion}>Load newer version</button>
            <button type="button" data-testid="button-overwrite-remote-moodboard" className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white" onClick={() => void overwriteRemoteVersion()}>Keep my edits</button>
          </div>
        </div>
      )}

      {isEditing && editState && (
        <MoodboardDocumentEditor
          document={document}
          originalDocument={originalDocument}
          selectedPageId={selectedPageId}
          saveStatus={saveStatus}
          saveMessage={saveMessage}
          mediaBusy={mediaBusy}
          mediaProgress={mediaProgress}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onSelectPage={setSelectedPageId}
          onChange={commitDocument}
          onUploadImage={addPageContentImage}
          onUploadPersonPhoto={addPersonPortrait}
          onAddVideoLink={addVideoLink}
          onUploadVideo={uploadVideo}
          onResetPage={resetPage}
          onResetAll={resetAll}
          onUndo={undo}
          onRedo={redo}
        />
      )}

      {recoveredDraft && <p className="rounded-lg bg-[#F4EBDC] px-3 py-2 text-xs text-[#765B2C]" role="status" data-testid="status-moodboard-local-recovery">A pending local edit was restored and is saving now.</p>}
      {exportMessage && <p className={`text-sm ${/failed|could not|error/i.test(exportMessage) ? "text-[#9B3D2E]" : "text-[#7A756D]"}`} role="status" data-testid="status-moodboard-export">{exportBusy ? exportMessage : `Export failed: ${exportMessage}`}</p>}
      {saveStatus === "error" && !isEditing && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="status-moodboard-save-error">{saveMessage}</p>}

      <nav className="flex gap-1 overflow-x-auto scrollbar-none" aria-label="Moodboard sections">
        {presentSections.map((section) => (
          <button key={section.id} type="button" data-testid={`button-section-${section.id}`} onClick={() => goToSection(section.id)} className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs uppercase tracking-[0.12em] transition-colors ${currentPage?.section === section.id ? "bg-[#2A2420] text-[#F7F1E7]" : "text-[#7A6E62] hover:bg-[#F2ECE4]"}`}>
            {section.label}
          </button>
        ))}
      </nav>

      {scene && currentPage && (
        <div className="rounded-2xl bg-[#EFE8DC] p-3 sm:p-6">
          <div className="overflow-x-auto">
            <div className="min-w-[640px] overflow-hidden rounded-sm shadow-[0_18px_40px_-24px_rgba(60,40,20,0.45)]" key={currentPage.id}>
              <SceneSvg scene={scene} />
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <button type="button" onClick={() => goTo(pageIndex - 1)} disabled={pageIndex === 0} data-testid="button-prev-page" className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-[#2A2420] hover:bg-[#F7F1E7] disabled:opacity-30"><ChevronLeft className="h-4 w-4" /> Previous</button>
            <span className="text-xs tracking-[0.18em] text-[#7A6E62]" data-testid="text-page-position">{pageIndex + 1} / {visibleDocument.pages.length}</span>
            <button type="button" onClick={() => goTo(pageIndex + 1)} disabled={pageIndex >= visibleDocument.pages.length - 1} data-testid="button-next-page" className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-[#2A2420] hover:bg-[#F7F1E7] disabled:opacity-30">Next <ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
      )}

      <ol className="flex gap-2 overflow-x-auto pb-2" aria-label="Moodboard pages">
        {visibleDocument.pages.map((page, index) => (
          <li key={page.id}>
            <button type="button" onClick={() => goTo(index)} data-testid={`button-page-${page.id}`} className={`h-20 w-36 rounded-lg border p-2.5 text-left text-xs transition-colors ${page.id === selectedPageId ? "border-[#B08D57] bg-[#FBF7F0]" : "border-[#E5DDD2] bg-[#F7F1E7]/60 hover:border-[#CDBB9F]"}`}>
              <span className="block text-[10px] text-[#A9875A]">{index + 1}</span>
              <span className="line-clamp-2 block font-cormorant text-sm leading-tight text-[#2A2420]">{page.title}</span>
            </button>
          </li>
        ))}
      </ol>

      <p className="text-xs text-[#7A756D]">
        Changes are stored separately from the couple’s answers. Uploaded videos export as private thumbnail cards; shared video links remain clickable.
      </p>
      {isEditing && <button type="button" data-testid="button-cancel-moodboard-edit" disabled={saveStatus === "saving" || mediaBusy} onClick={() => {
        if (isDirty && !window.confirm("Stop editing and reload the last saved moodboard?")) return;
        setDocument(serverDocument);
        documentRef.current = serverDocument;
        setIsDirty(false);
        dirtyRef.current = false;
        setIsEditing(false);
        setUndoStack([]);
        setRedoStack([]);
        setSaveStatus("saved");
        setSaveMessage(undefined);
        try { localStorage.removeItem(localDraftKey); } catch { /* Ignore unavailable browser storage. */ }
      }} className="inline-flex items-center gap-2 rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-xs text-[#51483E]">
        <X className="h-3.5 w-3.5" /> Cancel editing
      </button>}
    </section>
  );
}
