import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useForm } from "react-hook-form";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  ImagePlus,
  Link2,
  LoaderCircle,
  Plus,
  Play,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  Undo2,
  Redo2,
  Video,
  X,
} from "lucide-react";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import type { MoodboardDocument, MoodboardPage, MoodboardSection, MoodboardPerson } from "./types.ts";
import { resolveMediaUrl } from "../lib/submissions.ts";
import { familyGroup } from "./document.ts";
import {
  appendMoodboardContinuationPage,
  getMoodboardPageVisualLimit,
  moveMoodboardImageToPage,
} from "./editableDocument.ts";

interface MoodboardImageUploadResult {
  message: string;
  warning?: string;
}

export interface MoodboardDocumentEditorProps {
  document: MoodboardDocument;
  originalDocument: MoodboardDocument;
  selectedPageId: string;
  saveStatus: "saved" | "saving" | "error" | "conflict";
  saveMessage?: string;
  mediaBusy?: boolean;
  mediaProgress?: string;
  canUndo: boolean;
  canRedo: boolean;
  onSelectPage(pageId: string): void;
  onChange(nextDocument: MoodboardDocument, label: string): void;
  onUploadImage(pageId: string, files: File[], replaceImageId?: string): Promise<MoodboardImageUploadResult | void>;
  onUploadPersonPhoto(pageId: string, personId: string, file: File): Promise<void>;
  onAddVideoLink(pageId: string, url: string, label: string, posterFile?: File): Promise<void>;
  onUploadVideo(pageId: string, file: File, label: string): Promise<void>;
  onResetPage(pageId: string): void;
  onResetAll(): void;
  onUndo(): void;
  onRedo(): void;
}

type PageFormValues = {
  title: string;
  subtitle: string;
  kind: MoodboardPage["kind"];
  section: MoodboardSection;
};

const sections: MoodboardSection[] = ["cover", "decor", "wardrobe", "inspiration", "family"];
const pageKinds: MoodboardPage["kind"][] = ["cover", "divider", "gallery", "details", "family"];
const inputClass =
  "w-full rounded-lg border border-[#DED4C6] bg-[#FFFEFC] px-3 py-2 text-sm text-[#2A2420] placeholder:text-[#A49A8B] focus:border-[#A9875A] focus:outline-none";
const buttonClass =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[#DED4C6] bg-[#FFFEFC] px-3 py-2 text-xs font-medium text-[#51483E] transition-colors hover:bg-[#F6F0E7] disabled:cursor-not-allowed disabled:opacity-45";
const primaryButtonClass =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-[#2A2420] px-3.5 py-2 text-xs font-semibold text-[#FFFCF7] transition-colors hover:bg-[#51483E] disabled:cursor-not-allowed disabled:opacity-45";

const confirmDelete = (message: string) =>
  typeof window !== "undefined" && window.confirm(message);

function ResolvedImage({
  src,
  alt,
  className,
  testId,
}: {
  src: string;
  alt: string;
  className: string;
  testId: string;
}) {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setResolvedSrc(null);
    setFailed(false);
    resolveMediaUrl(src).then((url) => {
      if (live) setResolvedSrc(url || null);
    }).catch(() => {
      if (live) setFailed(true);
    });
    return () => { live = false; };
  }, [src]);
  return resolvedSrc
    ? <img data-testid={testId} src={resolvedSrc} alt={alt} className={className} loading="lazy" onError={() => { setFailed(true); setResolvedSrc(null); }} />
    : <span data-testid={failed ? `${testId}-failed` : `${testId}-loading`} className={`${className} flex items-center justify-center bg-[#EDE5D8] text-[10px] text-[#766B5F]`} role="img" aria-label={alt}>{failed ? "Image unavailable" : "Loading image…"}</span>;
}

function VideoPreviewButton({ video }: { video: MoodboardPage["videos"][number] }) {
  const [href, setHref] = useState<string | null>(video.sourceType === "link" ? video.src : null);
  useEffect(() => {
    let live = true;
    if (video.sourceType === "link") {
      setHref(video.src);
    } else {
      setHref(null);
      resolveMediaUrl(video.src).then((url) => { if (live) setHref(url || null); }).catch(() => { if (live) setHref(null); });
    }
    return () => { live = false; };
  }, [video.sourceType, video.src]);
  const className = "absolute flex h-9 w-9 items-center justify-center rounded-full bg-[#1A1A1A]/80 text-white hover:bg-[#1A1A1A]";
  return href
    ? <a data-testid={`link-preview-video-${video.id}`} className={className} href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open video preview ${video.label}`}><Play className="ml-0.5 h-4 w-4 fill-current" /></a>
    : <span className={`${className} opacity-80`} aria-label={`Preparing video preview ${video.label}`}><Play className="ml-0.5 h-4 w-4 fill-current" /></span>;
}

function SectionLabel({ children }: { children: string }) {
  return (
    <h3 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8C7043]">
      {children}
    </h3>
  );
}

export function MoodboardDocumentEditor({
  document,
  originalDocument,
  selectedPageId,
  saveStatus,
  saveMessage,
  mediaBusy = false,
  mediaProgress,
  canUndo,
  canRedo,
  onSelectPage,
  onChange,
  onUploadImage,
  onUploadPersonPhoto,
  onAddVideoLink,
  onUploadVideo,
  onResetPage,
  onResetAll,
  onUndo,
  onRedo,
}: MoodboardDocumentEditorProps) {
  const [docTitle, setDocTitle] = useState(document.title);
  const [filename, setFilename] = useState(document.filename);
  const [newLine, setNewLine] = useState("");
  const [newLink, setNewLink] = useState("");
  const [newLinkLabel, setNewLinkLabel] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [videoLabel, setVideoLabel] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState("");
  const [mediaMessage, setMediaMessage] = useState("");
  const [imageLabels, setImageLabels] = useState<Record<string, string>>({});
  const [imageSources, setImageSources] = useState<Record<string, string>>({});
  const [videoValues, setVideoValues] = useState<Record<string, { label: string; src: string; posterSrc: string }>>({});
  const [linkValues, setLinkValues] = useState<Record<string, string>>({});
  const [linkLabelValues, setLinkLabelValues] = useState<Record<string, string>>({});
  const [lineValues, setLineValues] = useState<Record<string, string>>({});
  const [personValues, setPersonValues] = useState<Record<string, { name: string; relationship: string; side: MoodboardPerson["side"]; mustCapture: boolean }>>({});
  const [newPersonName, setNewPersonName] = useState("");
  const [newPersonRelationship, setNewPersonRelationship] = useState("");
  const [familySubject, setFamilySubject] = useState("");
  const [familyGroupLabel, setFamilyGroupLabel] = useState("");
  const currentPage = useMemo(
    () => document.pages.find((page) => page.id === selectedPageId) || document.pages[0],
    [document.pages, selectedPageId],
  );
  const firstRoleLabel =
    document.pages.find((page) => page.section === "family" && page.side === "bride" && page.roleLabel)?.roleLabel ||
    "Bride";
  const secondRoleLabel =
    document.pages.find((page) => page.section === "family" && page.side === "groom" && page.roleLabel)?.roleLabel ||
    "Groom";
  const noteLimit = currentPage?.kind === "details" || currentPage?.kind === "family" || currentPage?.kind === "divider" ? 1 : 3;
  const linkLimit = currentPage?.kind === "cover" || currentPage?.kind === "family" || currentPage?.kind === "divider" ? 3 : 5;
  const canAddPageLink = currentPage?.kind !== "details" || currentPage.lines.length === 0;
  const mediaLimit = currentPage ? getMoodboardPageVisualLimit(currentPage.kind) : 6;
  const hasMediaSpace = Boolean(currentPage && currentPage.images.length + currentPage.videos.length < mediaLimit);
  const moveTargets = currentPage
    ? document.pages.filter((page) =>
      page.id !== currentPage.id
      && page.kind === currentPage.kind
      && page.section === currentPage.section
      && page.images.length + page.videos.length < getMoodboardPageVisualLimit(page.kind),
    )
    : [];
  const originalPage = originalDocument.pages.find((page) => page.id === currentPage?.id);
  const canResetCurrentPage = Boolean(
    originalPage && currentPage && JSON.stringify(originalPage) !== JSON.stringify(currentPage),
  );
  const pageForm = useForm<PageFormValues>({
    mode: "onChange",
    defaultValues: {
      title: currentPage?.title || "",
      subtitle: currentPage?.subtitle || "",
      kind: currentPage?.kind || "gallery",
      section: currentPage?.section || "inspiration",
    },
  });

  useEffect(() => {
    setDocTitle(document.title);
    setFilename(document.filename);
  }, [document.title, document.filename]);

  useEffect(() => {
    if (!currentPage) return;
    pageForm.reset({
      title: currentPage.title,
      subtitle: currentPage.subtitle,
      kind: currentPage.kind,
      section: currentPage.section,
    });
    setImageLabels({});
    setImageSources({});
    setVideoValues({});
    setLinkValues({});
    setLinkLabelValues({});
    setLineValues({});
    setPersonValues({});
    setNewLine("");
    setNewLink("");
    setNewLinkLabel("");
    setVideoUrl("");
    setVideoLabel("");
    setNewPersonName("");
    setNewPersonRelationship("");
    setFamilySubject(currentPage.subject || "");
    setFamilyGroupLabel(currentPage.group || "");
  }, [
    currentPage?.id,
    currentPage?.title,
    currentPage?.subtitle,
    currentPage?.kind,
    currentPage?.section,
    currentPage?.side,
    currentPage?.subject,
    currentPage?.group,
    JSON.stringify(currentPage?.images || []),
    JSON.stringify(currentPage?.videos || []),
    JSON.stringify(currentPage?.lines || []),
    JSON.stringify(currentPage?.links || []),
    JSON.stringify(currentPage?.people || []),
    pageForm,
  ]);

  const updateDocument = (pages: MoodboardPage[], label: string, extra?: Partial<MoodboardDocument>) => {
    onChange({ ...document, ...extra, pages }, label);
  };

  const updatePage = (nextPage: MoodboardPage, label: string) => {
    updateDocument(document.pages.map((page) => page.id === nextPage.id ? nextPage : page), label);
  };

  const saveDocumentDetails = () => {
    const safeFilename = filename.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+|\.+$/g, "").slice(0, 120);
    onChange({
      ...document,
      title: docTitle.trim().slice(0, 140) || document.title,
      filename: safeFilename || document.filename,
    }, "Update moodboard document details");
  };

  const commitPageDetails = (values: PageFormValues) => {
    if (!currentPage) return;
    updatePage({
      ...currentPage,
      title: values.title.trim(),
      subtitle: values.subtitle.trim(),
      kind: values.kind,
      section: values.section,
    }, "Update page details");
  };

  const addPage = () => {
    const nextIndex = document.pages.length + 1;
    const page: MoodboardPage = {
      id: `admin-page-${crypto.randomUUID()}`,
      kind: "gallery",
      section: "inspiration",
      title: `New page ${nextIndex}`,
      subtitle: "",
      images: [],
      videos: [],
      lines: [],
      links: [],
      people: [],
    };
    updateDocument([...document.pages, page], "Add moodboard page");
    onSelectPage(page.id);
  };

  const addContinuationPage = () => {
    try {
      const continuation = appendMoodboardContinuationPage(document, currentPage.id);
      updateDocument(continuation.document.pages, "Add moodboard continuation page");
      onSelectPage(continuation.page.id);
      setMediaError("");
      setMediaMessage("A continuation page was added. Add images here or return to the previous page.");
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "A continuation page could not be added.");
      setMediaMessage("");
    }
  };

  const duplicatePage = (source: MoodboardPage) => {
    const copy: MoodboardPage = {
      ...JSON.parse(JSON.stringify(source)) as MoodboardPage,
      id: `admin-page-${crypto.randomUUID()}`,
      title: `${source.title || "Untitled page"} — Copy`,
      continuationOf: undefined,
      continuationIndex: undefined,
      images: source.images.map((image) => ({ ...image, id: `image-${crypto.randomUUID()}` })),
      videos: source.videos.map((video) => ({ ...video, id: `video-${crypto.randomUUID()}` })),
    };
    updateDocument([...document.pages, copy], "Duplicate moodboard page");
    onSelectPage(copy.id);
  };

  const deletePage = (page: MoodboardPage) => {
    if (document.pages.length <= 1) return;
    if (!confirmDelete(`Delete “${page.title}” and all of its moodboard content? This cannot be undone except with Undo.`)) return;
    const remaining = document.pages.filter((item) => item.id !== page.id);
    updateDocument(remaining, "Delete moodboard page");
    if (selectedPageId === page.id) onSelectPage(remaining[Math.max(0, document.pages.indexOf(page) - 1)].id);
  };

  const movePage = (pageId: string, offset: -1 | 1) => {
    const from = document.pages.findIndex((page) => page.id === pageId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= document.pages.length) return;
    const pages = [...document.pages];
    [pages[from], pages[to]] = [pages[to], pages[from]];
    updateDocument(pages, "Reorder moodboard pages");
  };

  const moveImage = (imageId: string, offset: -1 | 1) => {
    const images = [...currentPage.images];
    const from = images.findIndex((image) => image.id === imageId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= images.length) return;
    [images[from], images[to]] = [images[to], images[from]];
    updatePage({ ...currentPage, images }, "Reorder moodboard images");
  };

  const moveImageToPage = (imageId: string, targetPageId: string) => {
    if (!targetPageId) return;
    try {
      const next = moveMoodboardImageToPage(document, currentPage.id, imageId, targetPageId);
      updateDocument(next.pages, "Move moodboard image to another page");
      onSelectPage(targetPageId);
      setMediaMessage("Image moved to the selected page.");
      setMediaError("");
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "The image could not be moved.");
      setMediaMessage("");
    }
  };

  const removePerson = (person: MoodboardPerson) => {
    if (!confirmDelete(`Remove ${person.name || "this person"} from this moodboard page?`)) return;
    updatePage({ ...currentPage, people: currentPage.people.filter((item) => item.id !== person.id) }, "Remove moodboard person");
  };

  const addPerson = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newPersonName.trim() || currentPage.people.length >= 6) return;
    const side = currentPage.side === "groom" ? "groom" : currentPage.side === "bride" ? "bride" : "both";
    const person: MoodboardPerson = {
      id: `admin-person-${crypto.randomUUID()}`,
      name: newPersonName.trim(),
      relationship: newPersonRelationship.trim() || "Other",
      side,
      mustCapture: false,
      group: familyGroup(newPersonRelationship.trim() || "Other"),
    };
    updatePage({ ...currentPage, people: [...currentPage.people, person] }, "Add moodboard person");
    setNewPersonName("");
    setNewPersonRelationship("");
  };

  const updateCollectionItem = <T extends { id: string }>(
    page: MoodboardPage,
    collection: "images" | "videos",
    id: string,
    updater: (item: T) => T,
    label: string,
  ) => {
    const items = page[collection] as unknown as T[];
    updatePage({ ...page, [collection]: items.map((item) => item.id === id ? updater(item) : item) }, label);
  };

  const runMediaAction = async (key: string, action: () => Promise<MoodboardImageUploadResult | void>) => {
    setBusyAction(key);
    setMediaError("");
    setMediaMessage("");
    try {
      const result = await action();
      if (result) {
        setMediaMessage(result.message);
        if (result.warning) setMediaError(result.warning);
      }
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "The media change could not be completed. Try again.");
    } finally {
      setBusyAction(null);
    }
  };

  if (!currentPage) {
    return (
      <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-6 text-[#51483E]" data-testid="moodboard-document-editor-empty">
        <div className="mx-auto max-w-md py-8 text-center">
          <p className="font-serif text-2xl text-[#2A2420]">A blank canvas</p>
          <p className="mt-2 text-sm text-[#766B5F]">This moodboard has no pages yet. Add one to begin shaping the reference.</p>
          <button type="button" data-testid="button-add-first-page" className={`${primaryButtonClass} mt-5`} onClick={addPage}>
            <FilePlus2 className="h-4 w-4" /> Add first page
          </button>
        </div>
      </section>
    );
  }

  const saveStatusText = {
    saved: "All changes saved",
    saving: "Saving changes",
    error: saveMessage || "Changes could not be saved",
    conflict: saveMessage || "A newer version needs review",
  }[saveStatus];
  const statusTone = saveStatus === "saved"
    ? "text-[#55705A]"
    : saveStatus === "saving"
      ? "text-[#8C7043]"
      : "text-[#9B4F3E]";

  return (
    <div className="moodboard-document-editor min-h-[100dvh] bg-[#F7F3EC] text-[#2A2420]" data-testid="moodboard-document-editor">
      <header className="border-b border-[#E8DFD3] bg-[#FFFCF7]">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#8C7043]">OAKS Wedding · Studio workspace</p>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="font-serif text-2xl leading-tight sm:text-[28px]">Moodboard editor</h1>
              <span className="text-xs text-[#766B5F]">{document.pages.length} {document.pages.length === 1 ? "page" : "pages"}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className={`mr-1 inline-flex items-center gap-2 text-xs font-medium ${statusTone}`} role="status" aria-live="polite" data-testid="status-moodboard-save">
              {saveStatus === "saving" && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {saveStatus === "saved" && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{saveStatusText}</span>
            </div>
            <button type="button" data-testid="button-undo-moodboard" className={buttonClass} disabled={!canUndo} onClick={onUndo} aria-label="Undo last moodboard change">
              <Undo2 className="h-4 w-4" /><span className="hidden sm:inline">Undo</span>
            </button>
            <button type="button" data-testid="button-redo-moodboard" className={buttonClass} disabled={!canRedo} onClick={onRedo} aria-label="Redo moodboard change">
              <Redo2 className="h-4 w-4" /><span className="hidden sm:inline">Redo</span>
            </button>
            <button
              type="button"
              data-testid="button-reset-all-moodboard"
              className={buttonClass}
              onClick={() => {
                if (confirmDelete("Reset the entire moodboard to its original submitted reference pages? Your current admin edits will be replaced.")) onResetAll();
              }}
            >
              <RotateCcw className="h-4 w-4" /><span>Reset all</span>
            </button>
          </div>
        </div>
        {saveMessage && saveStatus !== "saved" && (
          <p className="mx-auto max-w-[1440px] px-4 pb-3 text-xs text-[#9B4F3E] sm:px-6 lg:px-8" data-testid="text-moodboard-save-message">{saveMessage}</p>
        )}
      </header>

      <main className="mx-auto grid max-w-[1440px] grid-cols-1 gap-4 px-4 py-4 sm:px-6 lg:grid-cols-[250px_minmax(0,1fr)] lg:gap-6 lg:px-8 lg:py-6">
        <aside className="min-w-0 space-y-4">
          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4" aria-labelledby="moodboard-doc-settings">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="moodboard-doc-settings" className="text-sm font-semibold">Document details</h2>
              <button type="button" data-testid="button-save-document-details" onClick={saveDocumentDetails} className="rounded-md p-1.5 text-[#8C7043] hover:bg-[#F6F0E7]" aria-label="Save document details">
                <Save className="h-4 w-4" />
              </button>
            </div>
            <label className="mb-3 block space-y-1.5 text-xs font-medium text-[#51483E]">
              <span>Document title</span>
              <input data-testid="input-document-title" maxLength={140} className={inputClass} value={docTitle} onChange={(event) => setDocTitle(event.target.value)} onBlur={saveDocumentDetails} />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[#51483E]">
              <span>Export filename</span>
              <input data-testid="input-document-filename" maxLength={120} className={inputClass} value={filename} onChange={(event) => setFilename(event.target.value)} onBlur={saveDocumentDetails} />
            </label>
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-3" aria-labelledby="moodboard-page-list-heading">
            <div className="flex items-center justify-between px-1 pb-2">
              <div>
                <h2 id="moodboard-page-list-heading" className="text-sm font-semibold">Pages</h2>
                <p className="mt-0.5 text-[11px] text-[#766B5F]">Select a page to edit</p>
              </div>
              <button type="button" data-testid="button-add-moodboard-page" onClick={addPage} className="rounded-lg p-2 text-[#8C7043] hover:bg-[#F6F0E7]" aria-label="Add page">
                <Plus className="h-4 w-4" />
              </button>
            </div>
            <ol className="space-y-1">
              {document.pages.map((page, index) => (
                <li key={page.id}>
                  <div className={`flex items-center gap-1 rounded-xl p-1 ${page.id === currentPage.id ? "bg-[#F3EBDD]" : "hover:bg-[#FAF7F2]"}`}>
                    <button type="button" data-testid={`button-select-page-${page.id}`} onClick={() => onSelectPage(page.id)} aria-current={page.id === currentPage.id ? "page" : undefined} className="min-w-0 flex-1 rounded-lg px-2 py-2 text-left">
                      <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-[#9A8666]">Page {String(index + 1).padStart(2, "0")}</span>
                      <span className="mt-0.5 block truncate text-sm font-medium text-[#2A2420]">{page.title || "Untitled page"}</span>
                    </button>
                    <div className="flex shrink-0">
                      <button type="button" data-testid={`button-page-up-${page.id}`} className="rounded p-1.5 text-[#766B5F] hover:bg-white disabled:opacity-30" aria-label={`Move ${page.title || "page"} up`} disabled={index === 0} onClick={() => movePage(page.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></button>
                      <button type="button" data-testid={`button-page-down-${page.id}`} className="rounded p-1.5 text-[#766B5F] hover:bg-white disabled:opacity-30" aria-label={`Move ${page.title || "page"} down`} disabled={index === document.pages.length - 1} onClick={() => movePage(page.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8C7043]">Submitted answers</p>
            <p className="mt-2 text-xs leading-relaxed text-[#766B5F]">Edits here shape the visual reference only. The couple’s original questionnaire responses remain untouched.</p>
          </section>
        </aside>

        <section className="min-w-0 space-y-4">
          <div className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-[#EEE6DA] pb-4">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8C7043]">Editing page</p>
                <h2 className="mt-1 font-serif text-2xl">{currentPage.title || "Untitled page"}</h2>
                <p className="mt-1 text-xs text-[#766B5F]">{currentPage.kind} · {currentPage.section}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" data-testid={`button-duplicate-page-${currentPage.id}`} className={buttonClass} onClick={() => duplicatePage(currentPage)}>
                  <Copy className="h-4 w-4" /> Duplicate page
                </button>
                <button type="button" data-testid={`button-reset-page-${currentPage.id}`} className={buttonClass} disabled={!canResetCurrentPage} onClick={() => {
                  if (confirmDelete(`Restore “${currentPage.title || "this page"}” to its original version?`)) onResetPage(currentPage.id);
                }}>
                  <RotateCcw className="h-4 w-4" /> Reset page
                </button>
                <button type="button" data-testid={`button-delete-page-${currentPage.id}`} className={`${buttonClass} text-[#9B4F3E]`} disabled={document.pages.length <= 1} onClick={() => deletePage(currentPage)}>
                  <Trash2 className="h-4 w-4" /> Delete page
                </button>
              </div>
            </div>

            <Form {...pageForm}>
              <form data-testid="form-moodboard-page" className="space-y-4" onSubmit={pageForm.handleSubmit(commitPageDetails)}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField control={pageForm.control} name="title" rules={{ required: "Add a page title." }} render={({ field }) => (
                    <FormItem className="space-y-1.5 text-xs font-medium text-[#51483E]">
                      <FormLabel>Page title</FormLabel><FormControl><input {...field} data-testid="input-page-title" maxLength={140} className={inputClass} /></FormControl><FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={pageForm.control} name="subtitle" render={({ field }) => (
                    <FormItem className="space-y-1.5 text-xs font-medium text-[#51483E]">
                      <FormLabel>Page subtitle</FormLabel><FormControl><input {...field} data-testid="input-page-subtitle" maxLength={240} className={inputClass} /></FormControl><FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={pageForm.control} name="kind" render={({ field }) => (
                    <FormItem className="space-y-1.5 text-xs font-medium text-[#51483E]">
                      <FormLabel>Page layout</FormLabel><FormControl><select {...field} data-testid="select-page-kind" className={inputClass}>{pageKinds.map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select></FormControl>
                    </FormItem>
                  )} />
                  <FormField control={pageForm.control} name="section" render={({ field }) => (
                    <FormItem className="space-y-1.5 text-xs font-medium text-[#51483E]">
                      <FormLabel>Section</FormLabel><FormControl><select {...field} data-testid="select-page-section" className={inputClass}>{sections.map((section) => <option key={section} value={section}>{section}</option>)}</select></FormControl>
                    </FormItem>
                  )} />
                </div>
                <div className="flex justify-end">
                  <button type="submit" data-testid="button-save-page-details" className={primaryButtonClass} disabled={!pageForm.formState.isDirty || !pageForm.formState.isValid}>
                    <Save className="h-4 w-4" /> Apply page details
                  </button>
                </div>
              </form>
            </Form>
          </div>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5" aria-labelledby="moodboard-notes-heading">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div><SectionLabel>Written notes</SectionLabel><h3 id="moodboard-notes-heading" className="mt-1 text-sm font-semibold">Text and captions</h3></div>
              <span className="text-[11px] text-[#8A8175]">{currentPage.lines.length} notes</span>
            </div>
            {currentPage.lines.length > 0 ? (
              <div className="space-y-2">
                {currentPage.lines.map((line, index) => {
                  const key = `${currentPage.id}:${index}`;
                  return <div key={key} className="flex flex-col gap-2 rounded-xl border border-[#EEE6DA] bg-[#FAF7F2] p-2.5 sm:flex-row sm:items-start">
                    <textarea data-testid={`textarea-page-note-${index}`} aria-label={`Note ${index + 1}`} rows={2} maxLength={currentPage.kind === "details" ? 700 : 180} className={`${inputClass} min-h-[66px] resize-y`} value={lineValues[key] ?? line} onChange={(event) => setLineValues((prev) => ({ ...prev, [key]: event.target.value }))} />
                    <div className="flex shrink-0 gap-2 sm:flex-col">
                      <button type="button" data-testid={`button-save-page-note-${index}`} className={buttonClass} onClick={() => {
                        const lines = [...currentPage.lines];
                        lines[index] = (lineValues[key] ?? line).trim();
                        updatePage({ ...currentPage, lines }, "Edit moodboard note");
                      }}><Save className="h-3.5 w-3.5" /><span className="sm:hidden">Save note</span></button>
                      <button type="button" data-testid={`button-delete-page-note-${index}`} className={`${buttonClass} text-[#9B4F3E]`} aria-label={`Delete note ${index + 1}`} onClick={() => {
                        if (!confirmDelete("Delete this note from the moodboard page?")) return;
                        updatePage({ ...currentPage, lines: currentPage.lines.filter((_, itemIndex) => itemIndex !== index) }, "Delete moodboard note");
                      }}><Trash2 className="h-3.5 w-3.5" /><span className="sm:hidden">Delete</span></button>
                    </div>
                  </div>;
                })}
              </div>
            ) : <p className="rounded-xl border border-dashed border-[#DED4C6] px-4 py-5 text-center text-xs text-[#8A8175]" data-testid="empty-moodboard-notes">No written notes on this page yet.</p>}
            <form className="mt-3 flex flex-col gap-2 sm:flex-row" data-testid="form-add-page-note" onSubmit={(event) => {
              event.preventDefault();
              if (!newLine.trim() || currentPage.lines.length >= noteLimit || (currentPage.kind === "details" && currentPage.links.length)) return;
              updatePage({ ...currentPage, lines: [...currentPage.lines, newLine.trim()] }, "Add moodboard note");
              setNewLine("");
            }}>
              <input data-testid="input-new-page-note" maxLength={currentPage.kind === "details" ? 700 : 180} className={inputClass} value={newLine} onChange={(event) => setNewLine(event.target.value)} placeholder="Add a note or text fragment" aria-label="New page note" />
              <button type="submit" data-testid="button-add-page-note" className={buttonClass} disabled={!newLine.trim() || currentPage.lines.length >= noteLimit || Boolean(currentPage.kind === "details" && currentPage.links.length)}><Plus className="h-4 w-4" /> Add note</button>
            </form>
            {currentPage.kind === "details" && currentPage.links.length > 0 && <p className="mt-2 text-[10px] text-[#8A8175]">Keep notes and links on separate details pages to preserve readability.</p>}
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5" aria-labelledby="moodboard-links-heading">
            <div className="mb-3 flex items-center justify-between">
              <div><SectionLabel>Reference links</SectionLabel><h3 id="moodboard-links-heading" className="mt-1 text-sm font-semibold">Links for this page</h3></div>
              <span className="text-[11px] text-[#8A8175]">{currentPage.links.length} links</span>
            </div>
            {currentPage.links.length ? <div className="space-y-2">
              {currentPage.links.map((link, index) => {
                const key = `${currentPage.id}:${index}`;
                const displayLabel = currentPage.linkLabels?.[index] || "";
                return <div key={key} className="flex flex-col gap-2 rounded-xl border border-[#EEE6DA] p-2 sm:flex-row">
                  <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)]">
                    <div className="flex min-w-0 items-center gap-2">
                    <Link2 className="h-4 w-4 shrink-0 text-[#A9875A]" />
                    <input data-testid={`input-page-link-${index}`} aria-label={`Reference link ${index + 1}`} className={inputClass} value={linkValues[key] ?? link} onChange={(event) => setLinkValues((prev) => ({ ...prev, [key]: event.target.value }))} />
                    </div>
                    <input data-testid={`input-page-link-label-${index}`} aria-label={`Display label for reference link ${index + 1}`} className={inputClass} placeholder="Optional display label" value={linkLabelValues[key] ?? displayLabel} onChange={(event) => setLinkLabelValues((prev) => ({ ...prev, [key]: event.target.value }))} />
                  </div>
                  <div className="flex gap-2">
                    <button type="button" data-testid={`button-save-page-link-${index}`} className={buttonClass} onClick={() => {
                      const links = [...currentPage.links];
                      links[index] = (linkValues[key] ?? link).trim();
                      const linkLabels = [...(currentPage.linkLabels || currentPage.links.map(() => ""))];
                      linkLabels[index] = (linkLabelValues[key] ?? displayLabel).trim();
                      updatePage({ ...currentPage, links, linkLabels }, "Edit reference link");
                    }}><Save className="h-3.5 w-3.5" /><span>Save</span></button>
                    <button type="button" data-testid={`button-delete-page-link-${index}`} className={`${buttonClass} text-[#9B4F3E]`} aria-label={`Delete reference link ${index + 1}`} onClick={() => {
                      if (!confirmDelete("Delete this reference link from the moodboard?")) return;
                      updatePage({
                        ...currentPage,
                        links: currentPage.links.filter((_, itemIndex) => itemIndex !== index),
                        linkLabels: currentPage.linkLabels?.filter((_, itemIndex) => itemIndex !== index),
                      }, "Delete reference link");
                    }}><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>;
              })}
            </div> : <p className="rounded-xl border border-dashed border-[#DED4C6] px-4 py-5 text-center text-xs text-[#8A8175]" data-testid="empty-moodboard-links">No links saved on this page.</p>}
            <form className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)_auto]" data-testid="form-add-page-link" onSubmit={(event) => {
              event.preventDefault();
              if (!newLink.trim() || currentPage.links.length >= linkLimit || !canAddPageLink) return;
              let displayLabel = newLinkLabel.trim();
              if (!displayLabel) {
                try { displayLabel = new URL(newLink.trim()).hostname.replace(/^www\./, ""); } catch { displayLabel = `Reference ${currentPage.links.length + 1}`; }
              }
              updatePage({
                ...currentPage,
                links: [...currentPage.links, newLink.trim()],
                linkLabels: [...currentPage.links.map((_, index) => currentPage.linkLabels?.[index] || ""), displayLabel],
              }, "Add reference link");
              setNewLink("");
              setNewLinkLabel("");
            }}>
              <input data-testid="input-new-page-link" type="url" className={inputClass} value={newLink} onChange={(event) => setNewLink(event.target.value)} placeholder="https://…" aria-label="New reference URL" />
              <input data-testid="input-new-page-link-label" maxLength={120} className={inputClass} value={newLinkLabel} onChange={(event) => setNewLinkLabel(event.target.value)} placeholder="Display label (optional)" aria-label="Reference display label" />
              <button type="submit" data-testid="button-add-page-link" className={buttonClass} disabled={!newLink.trim() || currentPage.links.length >= linkLimit || !canAddPageLink}><Plus className="h-4 w-4" /> Add link</button>
            </form>
            {!canAddPageLink && <p className="mt-2 text-[10px] text-[#8A8175]">Keep notes and links on separate details pages to preserve readability.</p>}
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5" aria-labelledby="moodboard-images-heading">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div><SectionLabel>Visual references</SectionLabel><h3 id="moodboard-images-heading" className="mt-1 text-sm font-semibold">Images and captions</h3></div>
              <label className={`${buttonClass} cursor-pointer`}>
                <ImagePlus className="h-4 w-4 shrink-0" />
                <span className="max-w-[240px] text-left leading-tight">{hasMediaSpace ? "Add image" : "This page is full. Add to a new page?"}</span>
                <input data-testid="input-upload-image" type="file" multiple accept="image/*,.heic,.heif" className="sr-only" disabled={mediaBusy || Boolean(busyAction)} onChange={(event) => {
                  const files = Array.from(event.currentTarget.files || []);
                  if (files.length) void runMediaAction("new-image", () => onUploadImage(currentPage.id, files));
                  event.currentTarget.value = "";
                }} />
              </label>
            </div>
            {!hasMediaSpace && <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E8DFD3] bg-[#FAF7F2] px-3 py-2">
              <p className="text-[11px] text-[#766B5F]">This page has reached its {mediaLimit}-reference limit.</p>
              <button type="button" data-testid="button-add-continuation-page" className={buttonClass} disabled={mediaBusy || Boolean(busyAction)} onClick={addContinuationPage}>
                <FilePlus2 className="h-3.5 w-3.5" /> Add another page
              </button>
            </div>}
            {currentPage.images.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {currentPage.images.map((image) => <article key={image.id} className="overflow-hidden rounded-xl border border-[#EEE6DA] bg-[#FAF7F2]" data-testid={`card-moodboard-image-${image.id}`}>
                <div className="relative aspect-[4/3] bg-[#EDE5D8]">
                  <ResolvedImage src={image.src} alt={image.label || "Moodboard reference"} className="h-full w-full object-cover" testId={`img-moodboard-image-${image.id}`} />
                </div>
                <div className="space-y-2 p-3">
                  <label className="block space-y-1 text-[11px] font-medium text-[#766B5F]">
                    <span>Caption</span>
                    <input data-testid={`input-image-caption-${image.id}`} maxLength={160} className={inputClass} value={imageLabels[image.id] ?? image.label} onChange={(event) => setImageLabels((prev) => ({ ...prev, [image.id]: event.target.value }))} />
                  </label>
                  <label className="block space-y-1 text-[11px] font-medium text-[#766B5F]">
                    <span>Image address</span>
                    <input data-testid={`input-image-src-${image.id}`} maxLength={2048} className={inputClass} value={imageSources[image.id] ?? image.src} onChange={(event) => setImageSources((prev) => ({ ...prev, [image.id]: event.target.value }))} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" data-testid={`button-image-up-${image.id}`} className={buttonClass} aria-label={`Move image ${image.label} up`} disabled={currentPage.images[0]?.id === image.id} onClick={() => moveImage(image.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></button>
                    <button type="button" data-testid={`button-image-down-${image.id}`} className={buttonClass} aria-label={`Move image ${image.label} down`} disabled={currentPage.images[currentPage.images.length - 1]?.id === image.id} onClick={() => moveImage(image.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></button>
                    <button type="button" data-testid={`button-save-image-${image.id}`} className={`${buttonClass} flex-1`} onClick={() => {
                      const label = imageLabels[image.id] ?? image.label;
                      const src = imageSources[image.id] ?? image.src;
                      updateCollectionItem(pageForCurrent(), "images", image.id, (item) => ({ ...item, label, src }) as typeof item, "Edit moodboard image");
                    }}><Save className="h-3.5 w-3.5" /> Save</button>
                    <label className={`${buttonClass} cursor-pointer`}>
                      <Upload className="h-3.5 w-3.5" /> Replace
                      <input data-testid={`input-replace-image-${image.id}`} type="file" accept="image/*,.heic,.heif" className="sr-only" disabled={mediaBusy || Boolean(busyAction)} onChange={(event) => {
                        const file = event.target.files?.[0];
                         if (file) void runMediaAction(`replace-${image.id}`, () => onUploadImage(currentPage.id, [file], image.id));
                        event.currentTarget.value = "";
                      }} />
                    </label>
                    <button type="button" data-testid={`button-delete-image-${image.id}`} className={`${buttonClass} text-[#9B4F3E]`} aria-label={`Delete image ${image.label || ""}`} onClick={() => {
                      if (!confirmDelete(`Delete image “${image.label || "untitled"}” from this moodboard?`)) return;
                      updatePage({ ...currentPage, images: currentPage.images.filter((item) => item.id !== image.id) }, "Delete moodboard image");
                    }}><Trash2 className="h-3.5 w-3.5" /></button>
                    <label className="min-w-[150px] flex-1 space-y-1 text-[10px] font-medium text-[#766B5F]">
                      <span>Move to page…</span>
                      <select
                        data-testid={`select-move-image-${image.id}`}
                        aria-label={`Move image ${image.label || ""} to page`}
                        className={inputClass}
                        value=""
                        disabled={!moveTargets.length || mediaBusy || Boolean(busyAction)}
                        onChange={(event) => moveImageToPage(image.id, event.currentTarget.value)}
                      >
                        <option value="">{moveTargets.length ? "Choose destination" : "No same-layout page has space"}</option>
                        {moveTargets.map((page) => (
                          <option key={page.id} value={page.id}>{page.title || "Untitled page"}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              </article>)}
            </div> : <p className="rounded-xl border border-dashed border-[#DED4C6] px-4 py-8 text-center text-xs text-[#8A8175]" data-testid="empty-moodboard-images">No visual references yet. Add an image to build this page’s visual story.</p>}
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5" aria-labelledby="moodboard-videos-heading">
            <div className="mb-4"><SectionLabel>Moving references</SectionLabel><h3 id="moodboard-videos-heading" className="mt-1 text-sm font-semibold">Videos</h3></div>
            {currentPage.videos.length ? <div className="space-y-3">
              {currentPage.videos.map((video) => {
                const values = videoValues[video.id] || { label: video.label, src: video.src, posterSrc: video.posterSrc || "" };
                return <article key={video.id} className="grid gap-3 rounded-xl border border-[#EEE6DA] bg-[#FAF7F2] p-3 sm:grid-cols-[130px_minmax(0,1fr)]" data-testid={`card-moodboard-video-${video.id}`}>
                  <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-[#EDE5D8]">
                    {video.posterSrc
                      ? <ResolvedImage src={video.posterSrc} alt="" className="h-full w-full object-cover" testId={`img-video-poster-${video.id}`} />
                      : <Video className="h-7 w-7 text-[#A9875A]" aria-hidden="true" />}
                    <VideoPreviewButton video={video} />
                  </div>
                  <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                    <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Video label</span><input data-testid={`input-video-label-${video.id}`} className={inputClass} value={values.label} onChange={(event) => setVideoValues((prev) => ({ ...prev, [video.id]: { ...values, label: event.target.value } }))} /></label>
                    <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>{video.sourceType === "link" ? "Video URL" : "Storage address"}</span><input data-testid={`input-video-src-${video.id}`} className={inputClass} value={values.src} onChange={(event) => setVideoValues((prev) => ({ ...prev, [video.id]: { ...values, src: event.target.value } }))} /></label>
                    <label className="space-y-1 text-[11px] font-medium text-[#766B5F] sm:col-span-2"><span>Poster image address</span><input data-testid={`input-video-poster-${video.id}`} className={inputClass} value={values.posterSrc} onChange={(event) => setVideoValues((prev) => ({ ...prev, [video.id]: { ...values, posterSrc: event.target.value } }))} /></label>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <button type="button" data-testid={`button-save-video-${video.id}`} className={buttonClass} onClick={() => updateCollectionItem(pageForCurrent(), "videos", video.id, (item) => ({ ...item, label: values.label, src: values.src, posterSrc: values.posterSrc || undefined }) as typeof item, "Edit moodboard video")}><Save className="h-3.5 w-3.5" /> Save video</button>
                      <button type="button" data-testid={`button-delete-video-${video.id}`} className={`${buttonClass} text-[#9B4F3E]`} onClick={() => {
                        if (!confirmDelete(`Delete video “${video.label || "untitled"}” from this moodboard?`)) return;
                        updatePage({ ...currentPage, videos: currentPage.videos.filter((item) => item.id !== video.id) }, "Delete moodboard video");
                      }}><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                    </div>
                  </div>
                </article>;
              })}
            </div> : <p className="rounded-xl border border-dashed border-[#DED4C6] px-4 py-5 text-center text-xs text-[#8A8175]" data-testid="empty-moodboard-videos">No videos on this page.</p>}
            <div className="mt-4 grid gap-4 border-t border-[#EEE6DA] pt-4 lg:grid-cols-2">
              <form data-testid="form-add-video-link" className="space-y-2" onSubmit={(event) => {
                event.preventDefault();
                if (!videoUrl.trim() || !videoLabel.trim()) return;
                const poster = (event.currentTarget.elements.namedItem("poster") as HTMLInputElement | null)?.files?.[0];
                void runMediaAction("add-video-link", () => onAddVideoLink(currentPage.id, videoUrl.trim(), videoLabel.trim(), poster));
                setVideoUrl("");
                setVideoLabel("");
                event.currentTarget.reset();
              }}>
                <p className="text-xs font-semibold text-[#51483E]">Add a video link</p>
                <input data-testid="input-new-video-url" type="url" className={inputClass} value={videoUrl} onChange={(event) => setVideoUrl(event.target.value)} placeholder="Video share URL" aria-label="Video share URL" />
                <input data-testid="input-new-video-label" className={inputClass} value={videoLabel} onChange={(event) => setVideoLabel(event.target.value)} placeholder="A short label" aria-label="Video label" />
                 <label className="block text-[11px] text-[#766B5F]">Optional poster image<input data-testid="input-new-video-poster" name="poster" type="file" accept="image/*,.heic,.heif" className="mt-1 block w-full text-xs file:mr-3 file:rounded-md file:border-0 file:bg-[#F3EBDD] file:px-3 file:py-2 file:text-xs file:font-medium file:text-[#51483E]" /></label>
                <button type="submit" data-testid="button-add-video-link" className={buttonClass} disabled={!videoUrl.trim() || !videoLabel.trim() || mediaBusy || Boolean(busyAction) || !hasMediaSpace}><Plus className="h-4 w-4" /> Add video link</button>
              </form>
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#51483E]">Upload a video</p>
                <label className="block space-y-1 text-[11px] text-[#766B5F]"><span>Video label</span><input data-testid="input-upload-video-label" className={inputClass} value={videoLabel} onChange={(event) => setVideoLabel(event.target.value)} placeholder="A short label" /></label>
                <label className={`${buttonClass} w-full cursor-pointer justify-center`}>
                  <Upload className="h-4 w-4" /> Choose video file
                  <input data-testid="input-upload-video" type="file" accept="video/mp4,.mp4" className="sr-only" disabled={mediaBusy || Boolean(busyAction) || !videoLabel.trim() || !hasMediaSpace} onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void runMediaAction("upload-video", () => onUploadVideo(currentPage.id, file, videoLabel.trim()));
                    event.currentTarget.value = "";
                  }} />
                </label>
                <p className="text-[10px] leading-relaxed text-[#8A8175]">MP4 only, up to 25 MB. Choose a label first.</p>
              </div>
            </div>
            {(mediaBusy || busyAction || mediaProgress) && <div className="mt-4 flex items-center gap-2 rounded-lg bg-[#F3EBDD] px-3 py-2 text-xs text-[#6B5A42]" role="status" aria-live="polite" data-testid="status-moodboard-media">
              {(mediaBusy || busyAction) && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>{mediaProgress || (busyAction ? "Processing media…" : "Media operation in progress")}</span>
            </div>}
            {mediaMessage && <p role="status" className="mt-3 rounded-lg border border-[#D8E6D8] bg-[#F1F7F0] px-3 py-2 text-xs text-[#55705A]" data-testid="text-moodboard-media-success">{mediaMessage}</p>}
            {mediaError && <p role="alert" className="mt-3 rounded-lg border border-[#E8C9BE] bg-[#FBF0EC] px-3 py-2 text-xs text-[#9B4F3E]" data-testid="text-moodboard-media-error">{mediaError}</p>}
          </section>

          {currentPage.kind === "family" && <section className="rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-4 sm:p-5" aria-labelledby="moodboard-people-heading">
            <div className="mb-3"><SectionLabel>People in frame</SectionLabel><h3 id="moodboard-people-heading" className="mt-1 text-sm font-semibold">Portraits</h3></div>
            <div className="mb-4 grid gap-2 sm:grid-cols-3">
              <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Family heading</span><input data-testid="input-family-subject" maxLength={120} className={inputClass} value={familySubject} onChange={(event) => setFamilySubject(event.target.value)} /></label>
              <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Family side</span><select data-testid="select-family-side" className={inputClass} value={currentPage.side || "shared"} onChange={(event) => {
                const side = event.target.value as MoodboardPage["side"];
                const roleLabel = side === "bride" ? firstRoleLabel : side === "groom" ? secondRoleLabel : undefined;
                updatePage({
                  ...currentPage,
                  side,
                  roleLabel,
                  title: roleLabel ? `${roleLabel}'s Family Tree` : "Shared Family Tree",
                }, "Edit family side");
              }}><option value="bride">{firstRoleLabel}</option><option value="groom">{secondRoleLabel}</option><option value="shared">Shared</option></select></label>
              <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Group label</span><input data-testid="input-family-group" maxLength={80} className={inputClass} value={familyGroupLabel} onChange={(event) => setFamilyGroupLabel(event.target.value)} /></label>
              <div className="sm:col-span-3"><button type="button" data-testid="button-save-family-heading" className={buttonClass} onClick={() => updatePage({ ...currentPage, subject: familySubject.trim() || undefined, group: familyGroupLabel.trim() || undefined }, "Edit family heading")}>Apply family heading</button></div>
            </div>
            <div className="space-y-2">
              {!currentPage.people.length && <p className="rounded-xl border border-dashed border-[#DED4C6] px-4 py-5 text-center text-xs text-[#8A8175]" data-testid="empty-moodboard-people">No people on this page yet.</p>}
              {currentPage.people.map((person) => {
                  const values = personValues[person.id] || {
                    name: person.name,
                    relationship: person.relationship,
                    side: person.side,
                    mustCapture: person.mustCapture,
                  };
                return <div key={person.id} className="flex flex-col gap-3 rounded-xl border border-[#EEE6DA] bg-[#FAF7F2] p-3 sm:flex-row sm:items-center" data-testid={`card-moodboard-person-${person.id}`}>
                  {person.photoUrl ? <ResolvedImage src={person.photoUrl} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" testId={`img-person-photo-${person.id}`} /> : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EDE5D8] text-xs font-semibold text-[#8C7043]" aria-hidden="true">{person.name.slice(0, 1).toUpperCase()}</span>}
                    <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                    <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Name</span><input data-testid={`input-person-name-${person.id}`} maxLength={120} className={inputClass} value={values.name} onChange={(event) => setPersonValues((prev) => ({ ...prev, [person.id]: { ...values, name: event.target.value } }))} /></label>
                    <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Relationship</span><input data-testid={`input-person-relationship-${person.id}`} maxLength={80} className={inputClass} value={values.relationship} onChange={(event) => setPersonValues((prev) => ({ ...prev, [person.id]: { ...values, relationship: event.target.value } }))} /></label>
                      <label className="space-y-1 text-[11px] font-medium text-[#766B5F]"><span>Side</span><select data-testid={`select-person-side-${person.id}`} className={inputClass} value={values.side} onChange={(event) => setPersonValues((prev) => ({ ...prev, [person.id]: { ...values, side: event.target.value as MoodboardPerson["side"] } }))}><option value="bride">{firstRoleLabel}’s side</option><option value="groom">{secondRoleLabel}’s side</option><option value="both">Both sides</option></select></label>
                      <label className="flex items-center gap-2 self-end pb-2 text-[11px] font-medium text-[#766B5F]"><input data-testid={`checkbox-person-must-capture-${person.id}`} type="checkbox" checked={values.mustCapture} onChange={(event) => setPersonValues((prev) => ({ ...prev, [person.id]: { ...values, mustCapture: event.target.checked } }))} /> Must capture</label>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <button type="button" data-testid={`button-save-person-details-${person.id}`} className={buttonClass} onClick={() => updatePage({
                        ...currentPage,
                         people: currentPage.people.map((item) => item.id === person.id ? {
                           ...item,
                           name: values.name.trim(),
                           relationship: values.relationship.trim(),
                           side: values.side,
                           mustCapture: values.mustCapture,
                           group: familyGroup(values.relationship.trim()),
                         } : item),
                      }, "Edit moodboard person details")}><Save className="h-3.5 w-3.5" /> Save details</button>
                      <label className={`${buttonClass} cursor-pointer`}>
                        <Upload className="h-3.5 w-3.5" /> Upload portrait
                        <input data-testid={`input-upload-person-photo-${person.id}`} type="file" accept="image/*,.heic,.heif" className="sr-only" disabled={mediaBusy || Boolean(busyAction)} onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void runMediaAction(`person-${person.id}`, () => onUploadPersonPhoto(currentPage.id, person.id, file));
                          event.currentTarget.value = "";
                        }} />
                      </label>
                      {person.photoUrl && <button type="button" data-testid={`button-remove-person-photo-${person.id}`} className={`${buttonClass} text-[#9B4F3E]`} onClick={() => {
                        if (!confirmDelete(`Remove ${person.name}’s portrait from this moodboard? The couple’s original photo will remain unchanged.`)) return;
                        updatePage({ ...currentPage, people: currentPage.people.map((item) => item.id === person.id ? { ...item, photoUrl: undefined } : item) }, "Remove moodboard portrait");
                      }}><X className="h-3.5 w-3.5" /> Remove portrait</button>}
                      <button type="button" data-testid={`button-delete-person-${person.id}`} className={`${buttonClass} text-[#9B4F3E]`} onClick={() => removePerson(person)} aria-label={`Remove ${person.name} from this moodboard`}><Trash2 className="h-3.5 w-3.5" /> Remove</button>
                    </div>
                  </div>
                </div>;
              })}
            </div>
            <form data-testid="form-add-moodboard-person" className="mt-4 grid gap-2 border-t border-[#EEE6DA] pt-4 sm:grid-cols-[1fr_1fr_auto]" onSubmit={addPerson}>
              <input data-testid="input-new-person-name" maxLength={120} className={inputClass} value={newPersonName} onChange={(event) => setNewPersonName(event.target.value)} placeholder="Person’s name" aria-label="Person’s name" />
              <input data-testid="input-new-person-relationship" maxLength={80} className={inputClass} value={newPersonRelationship} onChange={(event) => setNewPersonRelationship(event.target.value)} placeholder="Relationship" aria-label="Person’s relationship" />
              <button type="submit" data-testid="button-add-moodboard-person" className={buttonClass} disabled={!newPersonName.trim() || currentPage.people.length >= 6}><Plus className="h-4 w-4" /> Add person</button>
            </form>
            {currentPage.people.length >= 6 && <p className="mt-2 text-[10px] text-[#8A8175]">This page has six people. Add another family page for more.</p>}
          </section>}

          <nav className="flex items-center justify-between rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-3" aria-label="Page navigation">
            <button type="button" data-testid="button-previous-page" className={buttonClass} disabled={document.pages.findIndex((page) => page.id === currentPage.id) === 0} onClick={() => {
              const index = document.pages.findIndex((page) => page.id === currentPage.id);
              if (index > 0) onSelectPage(document.pages[index - 1].id);
            }}><ChevronLeft className="h-4 w-4" /> Previous</button>
            <span className="text-xs text-[#766B5F]" data-testid="text-current-page-position">{document.pages.findIndex((page) => page.id === currentPage.id) + 1} of {document.pages.length}</span>
            <button type="button" data-testid="button-next-page" className={buttonClass} disabled={document.pages.findIndex((page) => page.id === currentPage.id) === document.pages.length - 1} onClick={() => {
              const index = document.pages.findIndex((page) => page.id === currentPage.id);
              if (index < document.pages.length - 1) onSelectPage(document.pages[index + 1].id);
            }}>Next <ChevronRight className="h-4 w-4" /></button>
          </nav>
        </section>
      </main>
    </div>
  );

  function pageForCurrent() {
    return currentPage;
  }
}
