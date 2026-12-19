/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo, Suspense, lazy } from "react";
import {
  ArrowLeft,
  Printer,
  Download,
  FileText,
  FileCode,
  Star,
  CheckCircle2,
  X,
  Lock,
  Sparkles,
  Mic,
  Trash2,
  AlertTriangle,
  HeartHandshake,
  Link2,
  Check,
  Clock,
  Image as ImageIcon,
  AlertCircle,
  CircleDashed,
  RotateCcw,
  Mail,
} from "lucide-react";
import {
  DraftRecord,
  SubmissionErrorRecord,
  SubmissionRecord,
  SubmissionStatus,
} from "../types/questionnaire.ts";
import {
  getCachedSubmissionById,
  getSubmissionRecordFast,
  hasUnresolvedMediaPaths,
  resolveSubmissionMedia,
  updateSubmissionStatus,
  updateSubmissionNotes,
  updateSubmissionEditorialBrief,
  updateSubmissionInterviewQuestions,
  updateSubmissionCheatSheet,
  updateSubmissionCoupleLetter,
  deleteSubmission,
  getSubmissionDeliveryState,
  getSubmissionAttentionReasons,
  ensureResumeLinkForSubmission,
  recheckSubmissionPhotos,
  lockSubmissionLinkNow,
  resetSubmissionResumeLink,
  resendSubmissionEmails,
} from "../lib/submissions.ts";
import {
  formatSubmissionCoupleNames,
  getSubmissionCompletenessNote,
} from "../utils/draftRecovery.ts";
import { getSubmissionErrors } from "../lib/errorLogger.ts";
import { getAllAdminDrafts } from "../lib/drafts.ts";
import { isPrivatePreviewOrigin } from "../lib/coupleSession.ts";
import { buildNormalizedPhotoReport } from "../utils/photoStatusSummary.ts";
import {
  getDraftLinkInactiveReason,
  getLabelledOverlayDisplay,
  hasSplitOverlayAnswers,
  OverlayFieldKey,
} from "../utils/splitModeHelpers.ts";
import { ShootDayCheatSheet } from "../components/ShootDayCheatSheet.tsx";
import { DeleteSubmissionDialog } from "../components/DeleteSubmissionDialog.tsx";
import { CoupleDetailsBlock } from "../components/CoupleDetailsBlock.tsx";
import { EditorialBriefView } from "../components/EditorialBriefView.tsx";
import { CoupleInterviewView } from "../components/CoupleInterviewView.tsx";
import { CoupleLetterView } from "../components/CoupleLetterView.tsx";
import { synthesizeCoupleLetter } from "../utils/coupleLetterGenerator.ts";
import { exportToPdf, exportToDocx } from "../utils/exportBrief.ts";
import {
  exportFullResponsePdf,
  exportFullResponsePptx,
} from "../utils/fullResponseExports.ts";
import {
  getPartnerRoleLabel,
  getRoleAwareQ10People,
  getRoleAwareWardrobe,
} from "../utils/partnerRoles.ts";
import type { MoodboardEditState } from "../moodboard/types.ts";
import { applyGlobalMoodboardCorrections, hasGlobalMoodboardCorrections } from "../moodboard/derivedText.ts";
import { findMoodboardSourceConflicts } from "../moodboard/corrections.ts";
import { saveMoodboardDerivedText, subscribeMoodboardEditState } from "../moodboard/store.ts";
import { getWardrobePhotoEvents } from "../utils/wardrobe.ts";
import { getGroupedDecorEvents } from "../utils/decorEvents.ts";
import { usesLatestRequirements, usesNewRequirements } from "../config/questionnaireRequirements.ts";
import {
  getVisibleQuestionNumber,
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";
import { checkDecorEvent } from "../utils/requirements.ts";
import {
  LightboxModal,
  LightboxImage,
  SafeImageThumbnail,
  ThumbnailGallery,
  ReferenceLinksList,
} from "../components/MediaGallery.tsx";

const MoodboardView = lazy(() => import("../moodboard/EditableMoodboardView.tsx").then(m => ({ default: m.EditableMoodboardView })));

interface AdminCoupleDetailProps {
  submissionId: string;
  onBack: () => void;
}

export const AdminCoupleDetail: React.FC<AdminCoupleDetailProps> = ({
  submissionId,
  onBack,
}) => {
  type DetailTab = "letter" | "brief" | "cheatsheet" | "interview" | "moodboard" | "full" | "all";
  const initialCached = useMemo(
    () => getCachedSubmissionById(submissionId),
    [submissionId]
  );

  const [submission, setSubmission] = useState<SubmissionRecord | null>(
    () => initialCached
  );
  const [moodboardEditState, setMoodboardEditState] = useState<MoodboardEditState | null>(null);
  const [moodboardEditLoadError, setMoodboardEditLoadError] = useState<string | null>(null);
  const [moodboardOutputError, setMoodboardOutputError] = useState<string | null>(null);
  const [moodboardEditRetry, setMoodboardEditRetry] = useState(0);
  const [isLoading, setIsLoading] = useState<boolean>(() => !initialCached);
  const [error, setError] = useState<string | null>(null);

  // Private notes autosave state
  const [notes, setNotes] = useState<string>(() => initialCached?.privateNotes || "");
  const [notesSaveStatus, setNotesSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const notesDebounceRef = useRef<any>(null);

  // Download menu
  const [isDownloadOpen, setIsDownloadOpen] = useState<boolean>(false);
  const [fullResponseExporting, setFullResponseExporting] = useState<"pdf" | "pptx" | null>(null);
  const [fullResponseExportError, setFullResponseExportError] = useState<string | null>(null);

  // Active view tab & visited tab cache so switching back/forth is 0ms
  const [activeTab, setActiveTab] = useState<DetailTab>("letter");
  const [visitedTabs, setVisitedTabs] = useState<Set<DetailTab>>(
    () => new Set(["letter"])
  );

  const selectTab = (tab: DetailTab) => {
    setActiveTab(tab);
    setVisitedTabs((prev) => {
      if (tab === "all") {
        if (
          prev.has("letter") &&
          prev.has("brief") &&
          prev.has("interview") &&
          prev.has("cheatsheet") &&
          prev.has("full") &&
          prev.has("moodboard")
        ) {
          return prev;
        }
        return new Set(["letter", "brief", "interview", "cheatsheet", "moodboard", "full"]);
      }
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  };

  // Multi-image Lightbox modal state
  const [lightboxImages, setLightboxImages] = useState<LightboxImage[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number>(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState<boolean>(false);

  const openLightbox = (images: LightboxImage[], startIndex: number = 0) => {
    setLightboxImages(images);
    setLightboxIndex(startIndex);
    setIsLightboxOpen(true);
  };

  // Delete modal state
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Delivery health diagnostics, error log & admin resume-link copy state
  const [errorLogs, setErrorLogs] = useState<SubmissionErrorRecord[]>([]);
  const [allDrafts, setAllDrafts] = useState<DraftRecord[]>([]);
  const [copyingResume, setCopyingResume] = useState<boolean>(false);
  const [copiedResume, setCopiedResume] = useState<boolean>(false);
  const [lockingLink, setLockingLink] = useState<boolean>(false);
  const [resettingLink, setResettingLink] = useState<boolean>(false);
  const [resumeCopyNotice, setResumeCopyNotice] = useState<string | null>(null);
  const [showAllPhotoStatuses, setShowAllPhotoStatuses] = useState<boolean>(true);
  const [recheckingPhotos, setRecheckingPhotos] = useState<boolean>(false);
  const [photoRecheckNotice, setPhotoRecheckNotice] = useState<string | null>(null);
  const [resendMenuOpen, setResendMenuOpen] = useState<boolean>(false);
  const [resendingEmailType, setResendingEmailType] = useState<"studio" | "couple" | "both" | null>(null);
  const [resendEmailNotice, setResendEmailNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Load submission fast without blocking UI on Firebase Storage getDownloadURL calls
  useEffect(() => {
    let isMounted = true;
    const cached = getCachedSubmissionById(submissionId);
    setActiveTab("letter");
    setVisitedTabs(new Set(["letter"]));

    if (cached) {
      setSubmission(cached);
      setNotes(cached.privateNotes || "");
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    setError(null);

    async function loadData() {
      try {
        const raw = await getSubmissionRecordFast(submissionId);
        if (!isMounted) return;
        if (!raw) {
          setError("Submission not found.");
          setIsLoading(false);
          return;
        }
        setSubmission(raw);
        setNotes(raw.privateNotes || "");
        setIsLoading(false);

        if (hasUnresolvedMediaPaths(raw)) {
          resolveSubmissionMedia(raw)
            .then((resolved) => {
              if (isMounted && resolved) {
                setSubmission((prev) =>
                  prev && prev.id === resolved.id ? { ...resolved, status: prev.status, privateNotes: prev.privateNotes } : resolved
                );
              }
            })
            .catch(() => {});
        }
      } catch (err: any) {
        if (isMounted) {
          setError(err?.message || "Failed to load submission.");
          setIsLoading(false);
        }
      }
    }
    loadData();
    getSubmissionErrors(100)
      .then((list) => {
        if (isMounted) setErrorLogs(list);
      })
      .catch(() => {});
    getAllAdminDrafts()
      .then((list) => {
        if (isMounted) setAllDrafts(list);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [submissionId]);

  useEffect(() => {
    setMoodboardEditState(null);
    setMoodboardEditLoadError(null);
    try {
      return subscribeMoodboardEditState(
        submissionId,
        (state) => setMoodboardEditState(state),
        (loadError) => {
          setMoodboardEditLoadError(
            loadError instanceof Error
              ? loadError.message
              : "Admin-only moodboard edits could not be loaded.",
          );
        },
      );
    } catch (loadError) {
      setMoodboardEditLoadError(
        loadError instanceof Error
          ? loadError.message
          : "Admin-only moodboard edits could not be loaded.",
      );
      return undefined;
    }
  }, [submissionId, moodboardEditRetry]);

  // Handle status update
  const handleStatusChange = async (newStatus: SubmissionStatus) => {
    if (!submission) return;
    setSubmission({ ...submission, status: newStatus });
    try {
      await updateSubmissionStatus(submission.id, newStatus);
    } catch (err) {
      console.error("Failed to update status:", err);
    }
  };

  // Handle private notes autosave
  const handleNotesChange = (text: string) => {
    setNotes(text);
    setNotesSaveStatus("saving");

    if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current);
    notesDebounceRef.current = setTimeout(async () => {
      try {
        await updateSubmissionNotes(submissionId, text);
        setNotesSaveStatus("saved");
        setTimeout(() => setNotesSaveStatus("idle"), 2000);
      } catch (err) {
        console.error("Failed to save private notes:", err);
        setNotesSaveStatus("idle");
      }
    }, 800);
  };

  // Handle saving regenerated or edited editorial brief
  const handleSaveBrief = async (newBrief: string) => {
    if (!submission) return;
    if (!moodboardEditState) {
      setMoodboardOutputError("Wait for the admin edit history to load before saving this brief.");
      return;
    }
    setMoodboardOutputError(null);
    if (hasGlobalMoodboardCorrections(moodboardEditState.patches)) {
      try {
        const updated = await saveMoodboardDerivedText(
          submission.id,
          moodboardEditState.revision,
          moodboardEditState.patches,
          moodboardEditState.derivedTextOverrides,
          "editorialBrief",
          newBrief,
        );
        setMoodboardEditState(updated);
      } catch (err) {
        setMoodboardOutputError(err instanceof Error ? err.message : "The corrected brief could not be saved.");
      }
      return;
    }
    setSubmission({ ...submission, editorialBrief: newBrief });
    try {
      await updateSubmissionEditorialBrief(submission.id, newBrief);
    } catch (err) {
      console.error("Failed to save editorial brief:", err);
    }
  };

  // Handle saving regenerated or edited interview questions
  const handleSaveInterview = async (newInterview: string) => {
    if (!submission) return;
    setSubmission({ ...submission, interviewQuestions: newInterview });
    try {
      await updateSubmissionInterviewQuestions(submission.id, newInterview);
    } catch (err) {
      console.error("Failed to save interview questions:", err);
    }
  };

  // Handle saving regenerated or edited shoot day cheat sheet
  const handleSaveCheatSheet = async (newCheatSheet: string) => {
    if (!submission) return;
    if (!moodboardEditState) {
      setMoodboardOutputError("Wait for the admin edit history to load before saving the cheat sheet.");
      return;
    }
    setMoodboardOutputError(null);
    if (hasGlobalMoodboardCorrections(moodboardEditState.patches)) {
      try {
        const updated = await saveMoodboardDerivedText(
          submission.id,
          moodboardEditState.revision,
          moodboardEditState.patches,
          moodboardEditState.derivedTextOverrides,
          "cheatSheet",
          newCheatSheet,
        );
        setMoodboardEditState(updated);
      } catch (err) {
        setMoodboardOutputError(err instanceof Error ? err.message : "The corrected cheat sheet could not be saved.");
      }
      return;
    }
    setSubmission({ ...submission, cheatSheet: newCheatSheet });
    try {
      await updateSubmissionCheatSheet(submission.id, newCheatSheet);
    } catch (err) {
      console.error("Failed to save shoot day cheat sheet:", err);
    }
  };

  // Handle saving regenerated or edited couple letter
  const handleSaveLetter = async (newLetter: string) => {
    if (!submission) return;
    setSubmission({ ...submission, coupleLetter: newLetter });
    try {
      await updateSubmissionCoupleLetter(submission.id, newLetter);
    } catch (err) {
      console.error("Failed to save couple letter:", err);
    }
  };

  // Permanently delete submission after confirmation
  const handleConfirmDelete = async () => {
    if (!submission) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const result = await deleteSubmission(submission.id, submission);
      const label =
        result.deletedDisplayId || submission.displayId || submission.id;
      const notice = `Deleted submission ${label}, moved ${result.renumberedCount} later number${result.renumberedCount === 1 ? "" : "s"} into place, and removed ${result.deletedPhotoCount} photo${result.deletedPhotoCount === 1 ? "" : "s"}.`;
      try {
        sessionStorage.setItem("oaks_submission_delete_notice", notice);
      } catch {
        // The dashboard still confirms deletion through its refreshed list.
      }
      onBack();
    } catch (err: any) {
      console.error("Failed to delete submission:", err);
      setDeleteError(err?.message || "Failed to delete submission. Please try again.");
      setIsDeleting(false);
    }
  };

  const copyTextToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
  };

  // Admin-only: copy working resume link for this couple (works on any phone/browser, no login required)
  const handleCopyResumeLink = async () => {
    if (!submission) return;
    setCopyingResume(true);
    try {
      const { token, url } = await ensureResumeLinkForSubmission(submission, allDrafts);
      setSubmission((prev) =>
        prev ? { ...prev, resumeToken: token, finalized: false, linkLocked: false } : prev
      );
      getAllAdminDrafts().then(setAllDrafts).catch(() => {});
      await copyTextToClipboard(url);
      setCopiedResume(true);
      setResumeCopyNotice(
        isPrivatePreviewOrigin(url)
          ? "Link copied (valid for 90 days). Tip: Copy from your live Vercel dashboard when sharing with clients (AI Studio preview URLs only open for your Google account)."
          : "Resume link copied (valid for 90 days) — this couple can open it on any phone or browser with no email login needed to edit answers or add photos. It locks again once they resend."
      );
      window.setTimeout(() => setCopiedResume(false), 2800);
    } catch (err) {
      console.error("Could not copy resume link:", err);
    } finally {
      setCopyingResume(false);
    }
  };

  const handleRecheckPhotos = async () => {
    if (!submission) return;
    setRecheckingPhotos(true);
    setPhotoRecheckNotice(null);
    try {
      const result = await recheckSubmissionPhotos(submission.id);
      const refreshed = await getSubmissionRecordFast(submission.id);
      if (refreshed) setSubmission(refreshed);
      if (result.repairedCount > 0 || result.clearedStaleCount > 0) {
        const updates = [
          result.repairedCount
            ? `re-linked ${result.repairedCount} stored photo${result.repairedCount === 1 ? "" : "s"}`
            : "",
          result.clearedStaleCount
            ? `cleared ${result.clearedStaleCount} stale status${result.clearedStaleCount === 1 ? "" : "es"}`
            : "",
        ].filter(Boolean);
        setPhotoRecheckNotice(
          `Storage re-check ${updates.join(" and ")}. ${result.remainingIssueCount} photo issue${result.remainingIssueCount === 1 ? "" : "s"} remain. Text answers were not changed.`
        );
      } else {
        setPhotoRecheckNotice(
          "No exact matching stored files were found. Nothing was changed; the couple can replace failed photos from their resume link."
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not check Firebase Storage.";
      setPhotoRecheckNotice(`Storage re-check failed: ${message}`);
    } finally {
      setRecheckingPhotos(false);
    }
  };

  // Admin-only: lock resume link immediately so the couple can no longer reopen it
  const handleLockResumeLink = async () => {
    if (!submission) return;
    setLockingLink(true);
    try {
      await lockSubmissionLinkNow(submission, allDrafts);
      setSubmission((prev) =>
        prev ? { ...prev, linkLocked: true, finalized: true } : prev
      );
      getAllAdminDrafts().then(setAllDrafts).catch(() => {});
      setResumeCopyNotice(
        "Resume link locked — anyone opening the old link will now see that it is no longer active."
      );
    } catch (err) {
      console.error("Could not lock resume link:", err);
    } finally {
      setLockingLink(false);
    }
  };

  // Admin-only: permanently revoke old resume link and copy a brand-new 90-day link
  const handleResetResumeLink = async () => {
    if (!submission) return;
    setResettingLink(true);
    try {
      const { token, url } = await resetSubmissionResumeLink(submission, allDrafts);
      setSubmission((prev) =>
        prev ? { ...prev, resumeToken: token, finalized: false, linkLocked: false } : prev
      );
      getAllAdminDrafts().then(setAllDrafts).catch(() => {});
      await copyTextToClipboard(url);
      setCopiedResume(true);
      setResumeCopyNotice(
        isPrivatePreviewOrigin(url)
          ? "Old link disabled and brand-new 90-day link copied. Tip: Copy from your live Vercel dashboard when sharing with clients."
          : "Old link disabled permanently and brand-new 90-day resume link copied to your clipboard."
      );
      window.setTimeout(() => setCopiedResume(false), 2800);
    } catch (err) {
      console.error("Could not reset resume link:", err);
    } finally {
      setResettingLink(false);
    }
  };

  const adminSubmission = useMemo(
    () => submission
      ? applyGlobalMoodboardCorrections(submission, moodboardEditState || { schemaVersion: 1, revision: 0, patches: [] })
      : null,
    [submission, moodboardEditState],
  );
  const moodboardConflicts = useMemo(
    () => submission && moodboardEditState
      ? findMoodboardSourceConflicts(submission, moodboardEditState.patches)
      : [],
    [submission, moodboardEditState],
  );
  const groupedQ10 = useMemo(
    () => (adminSubmission?.answers ? getRoleAwareQ10People(adminSubmission.answers) : null),
    [adminSubmission?.answers]
  );
  const groupedWardrobe = useMemo(
    () => (adminSubmission?.answers ? getRoleAwareWardrobe(adminSubmission.answers) : null),
    [adminSubmission?.answers]
  );
  const groupedDecor = useMemo(
    () => (adminSubmission?.answers ? getGroupedDecorEvents(adminSubmission.answers) : null),
    [adminSubmission?.answers]
  );
  const photoReport = useMemo(
    () => buildNormalizedPhotoReport(submission?.answers, submission?.photoStatuses),
    [submission?.answers, submission?.photoStatuses]
  );

  if (isLoading) {
    return (
      <div className="min-h-[100dvh] bg-[#FAF8F5] text-[#1A1A1A] safe-bottom pb-16 animate-pulse">
        {/* Skeleton Top Bar */}
        <header className="bg-white border-b border-[#E5DDD2] sticky top-0 z-30">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-18 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-[#FAF7F2]" />
              <div className="w-12 h-6 rounded bg-[#FAF7F2]" />
              <div className="w-48 h-6 rounded bg-[#F2ECE1]" />
            </div>
            <div className="flex items-center gap-2">
              <div className="w-20 h-7 rounded-full bg-[#FAF7F2]" />
              <div className="w-24 h-7 rounded-xl bg-[#FAF7F2]" />
            </div>
          </div>
        </header>

        {/* Skeleton Content Area */}
        <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
          <div className="h-10 w-full max-w-md bg-white border border-[#E5DDD2] rounded-xl" />
          <div className="bg-white border border-[#E5DDD2] rounded-2xl p-6 sm:p-8 space-y-4 shadow-2xs">
            <div className="w-64 h-7 bg-[#F2ECE1] rounded-md" />
            <div className="space-y-2 pt-2">
              <div className="w-full h-4 bg-[#FAF7F2] rounded" />
              <div className="w-5/6 h-4 bg-[#FAF7F2] rounded" />
              <div className="w-3/4 h-4 bg-[#FAF7F2] rounded" />
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (error || !submission) {
    return (
      <div className="min-h-[100dvh] bg-[#FAF8F5] p-6 flex flex-col items-center justify-center text-center space-y-4">
        <p className="text-red-700 font-medium">{error || "Couple not found."}</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-[#1A1A1A] text-white rounded-xl text-sm"
        >
          ← Back to Couples
        </button>
      </div>
    );
  }

  const effectiveSubmission = adminSubmission || submission;
  const ans = effectiveSubmission.answers;
  const legacyQuestionnaire = isLegacyQuestionnaire(ans);
  const p1 = effectiveSubmission.partner1 || "Not provided";
  const p2 = effectiveSubmission.partner2 || "Not provided";
  const coupleDisplayName = formatSubmissionCoupleNames(
    effectiveSubmission.partner1,
    effectiveSubmission.partner2
  );
  const completenessNote = getSubmissionCompletenessNote(submission);
  const deliveryState = getSubmissionDeliveryState(submission, errorLogs);
  const attentionReasons = getSubmissionAttentionReasons(submission, errorLogs);

  const handleResendEmails = async (resendType: "studio" | "couple" | "both") => {
    setResendMenuOpen(false);
    if (resendType === "couple" || resendType === "both") {
      const targetEmail = (submission.email || submission.answers?.email || "").trim() || "the couple's saved email";
      const label = resendType === "both" ? "both the studio alert and the couple receipt" : "the couple confirmation receipt";
      if (!window.confirm(`Send ${label} now? This will email ${targetEmail}.`)) {
        return;
      }
    }
    setResendingEmailType(resendType);
    setResendEmailNotice(null);
    try {
      await resendSubmissionEmails(submission.id, resendType);
      const refreshed = await getSubmissionRecordFast(submission.id).catch(() => null);
      if (refreshed) {
        setSubmission((prev) =>
          prev ? { ...prev, ...refreshed, emailNotificationStatus: "sent" } : refreshed
        );
      } else {
        setSubmission((prev) =>
          prev ? { ...prev, emailNotificationStatus: "sent" } : prev
        );
      }
      setResendEmailNotice({
        kind: "ok",
        text:
          resendType === "studio"
            ? "Studio alert sent."
            : resendType === "couple"
            ? "Couple receipt sent."
            : "Studio alert and couple receipt sent.",
      });
    } catch (err: any) {
      setResendEmailNotice({
        kind: "error",
        text: err?.message || "Could not resend email.",
      });
    } finally {
      setResendingEmailType(null);
    }
  };
  const linkedDraft = submission.resumeToken
    ? allDrafts.find((d) => d.id === submission.resumeToken)
    : allDrafts.find((d) => d.submissionId === submission.id);
  const linkInactiveReason = linkedDraft
    ? getDraftLinkInactiveReason(linkedDraft)
    : submission.linkLocked || submission.finalized !== false
    ? "locked"
    : null;
  const isResumeLinkActive = linkInactiveReason === null && submission.finalized === false;

  const handleFullResponseExport = async (format: "pdf" | "pptx") => {
    setFullResponseExporting(format);
    setFullResponseExportError(null);
    try {
      if (format === "pdf") {
        await exportFullResponsePdf(effectiveSubmission);
      } else {
        await exportFullResponsePptx(effectiveSubmission);
      }
    } catch (exportError) {
      setFullResponseExportError(
        exportError instanceof Error
          ? exportError.message
          : "The full-response export could not be created. Please retry.",
      );
    } finally {
      setFullResponseExporting(null);
    }
  };

  const renderSplitOverlayText = (
    key: OverlayFieldKey,
    fallbackNode: React.ReactNode,
    highlightDifference = false
  ): React.ReactNode => {
    const display = getLabelledOverlayDisplay(ans, key);
    if (!display.isSplit) return fallbackNode;
    return (
      <div className="space-y-2">
        {highlightDifference && display.hasDifference && (
          <p className="text-[11px] font-medium text-[#8C7043]">
            Different partner preferences — review both before shoot day
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
            <span className="text-xs text-[#7A756D] font-medium block mb-1">
              {display.partnerALabel}:
            </span>
            <p className="text-[#1A1A1A] leading-relaxed whitespace-pre-wrap">
              {display.partnerAValue || <NotAnswered />}
            </p>
          </div>
          <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
            <span className="text-xs text-[#7A756D] font-medium block mb-1">
              {display.partnerBLabel}:
            </span>
            <p className="text-[#1A1A1A] leading-relaxed whitespace-pre-wrap">
              {display.partnerBValue || <NotAnswered />}
            </p>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-[100dvh] bg-[#FAF8F5] text-[#1A1A1A] safe-bottom pb-16">
      {/* Top Bar - Hidden when printing */}
      <header className="bg-white border-b border-[#E5DDD2] sticky top-0 z-30 shadow-2xs print:hidden">
        {/* Desktop Header */}
        <div className="hidden sm:flex max-w-6xl mx-auto px-6 h-18 items-center justify-between gap-3">
          {/* Back button & Title */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="p-2 -ml-2 rounded-xl text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#FAF7F2] transition-colors cursor-pointer shrink-0"
              title="Back to Couples"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono text-xs font-bold text-[#8C7043] bg-[#FAF7F2] px-2 py-1 rounded border border-[#E8DFD3] shrink-0">
                {submission.displayId || "Unnumbered"}
              </span>
              <h1 className="font-cormorant text-2xl font-semibold text-[#1A1A1A] truncate">
                {coupleDisplayName}
              </h1>
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${
                  deliveryState === "needs_attention"
                    ? "bg-red-50 text-red-800 border-red-200"
                    : deliveryState === "photos_pending"
                    ? "bg-amber-50 text-amber-900 border-amber-200"
                    : "bg-emerald-50 text-emerald-800 border-emerald-200"
                }`}
              >
                {deliveryState === "needs_attention"
                  ? "Needs attention"
                  : deliveryState === "photos_pending"
                  ? "Photos pending"
                  : "Submitted"}
              </span>
              {submission.recoveredFromDraft && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border bg-[#FAF7F2] text-[#8C7043] border-[#E8DFD3] shrink-0">
                  Recovered from draft
                </span>
              )}
              {completenessNote && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border bg-[#F4F2EE] text-[#6B655D] border-[#E2DDD5] shrink-0">
                  {completenessNote}
                </span>
              )}
            </div>
          </div>

          {/* Desktop Actions */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* Status Dropdown */}
            <select
              value={submission.status || "new"}
              onChange={(e) => handleStatusChange(e.target.value as SubmissionStatus)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer focus:outline-hidden ${
                (submission.status || "new") === "new"
                  ? "bg-[#FFF9EE] text-[#B08D57] border-[#E5C388]"
                  : submission.status === "reviewed"
                  ? "bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]"
                  : "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]"
              }`}
            >
              <option value="new">New</option>
              <option value="reviewed">Reviewed</option>
              <option value="shared">Shared with team</option>
            </select>

            {/* Resend Emails Dropdown */}
            <div className="relative">
              <button
                type="button"
                disabled={resendingEmailType !== null}
                onClick={() => setResendMenuOpen((open) => !open)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[#5C492A] bg-[#FAF7F2] hover:bg-[#F2ECE1] border border-[#E5DDD2] transition-colors cursor-pointer disabled:opacity-60"
                title="Resend studio alert or couple confirmation receipt"
              >
                <Mail className="w-3.5 h-3.5 text-[#8C7043]" />
                <span>{resendingEmailType ? "Sending…" : "Resend emails"}</span>
              </button>
              {resendMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-xl border border-[#E5DDD2] bg-white p-1.5 shadow-lg z-40">
                  <button
                    type="button"
                    onClick={() => void handleResendEmails("studio")}
                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-[#1A1A1A] hover:bg-[#FAF7F2] cursor-pointer"
                  >
                    Studio alert
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResendEmails("couple")}
                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-[#1A1A1A] hover:bg-[#FAF7F2] cursor-pointer"
                  >
                    Couple receipt
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResendEmails("both")}
                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-[#1A1A1A] hover:bg-[#FAF7F2] cursor-pointer"
                  >
                    Both emails
                  </button>
                </div>
              )}
            </div>

            {/* Admin-only Copy Resume Link */}
            <button
              type="button"
              disabled={copyingResume}
              onClick={() => void handleCopyResumeLink()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[#5C492A] bg-[#FAF7F2] hover:bg-[#F2ECE1] border border-[#E5DDD2] transition-colors cursor-pointer disabled:opacity-60"
              title="Copy resume link to send to this couple"
            >
              {copiedResume ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Link copied</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5 text-[#8C7043]" />
                  <span>Copy resume link</span>
                </>
              )}
            </button>

            {/* Download Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsDownloadOpen(!isDownloadOpen)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[#8C7043] bg-white hover:bg-[#FAF7F2] border border-[#E8DFD3] transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Brief</span>
              </button>

              {isDownloadOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-44 bg-white border border-[#E5DDD2] rounded-xl shadow-lg py-1 z-30 animate-in fade-in zoom-in-95 duration-100">
                  <button
                    type="button"
                    disabled={!moodboardEditState || Boolean(moodboardEditLoadError)}
                    onClick={() => {
                      setIsDownloadOpen(false);
                      exportToPdf(effectiveSubmission);
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-[#1A1A1A] hover:bg-[#FAF7F2] flex items-center gap-2 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-red-600" />
                    <span>PDF (Full Brief)</span>
                  </button>
                  <button
                    type="button"
                    disabled={!moodboardEditState || Boolean(moodboardEditLoadError)}
                    onClick={() => {
                      setIsDownloadOpen(false);
                      exportToDocx(effectiveSubmission);
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-[#1A1A1A] hover:bg-[#FAF7F2] flex items-center gap-2 cursor-pointer"
                  >
                    <FileCode className="w-3.5 h-3.5 text-blue-600" />
                    <span>Word (.docx)</span>
                  </button>
                </div>
              )}
            </div>

            {/* Delete Submission */}
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setShowDeleteModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-red-600 bg-red-50/70 hover:bg-red-100 hover:text-red-700 border border-red-200/70 transition-colors cursor-pointer"
              title="Delete this submission"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        {/* Mobile Header (Zero text clipping, perfect 2-row layout) */}
        <div className="sm:hidden px-4 py-3 space-y-2">
          {/* Mobile Row 1: Back + ID + Status + Download + Delete */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                className="p-1.5 -ml-1 rounded-xl text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#FAF7F2] transition-colors cursor-pointer"
                title="Back to Couples"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <span className="font-mono text-xs font-bold text-[#8C7043] bg-[#FAF7F2] px-2 py-0.5 rounded border border-[#E8DFD3]">
                {submission.displayId || "Unnumbered"}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Status Dropdown */}
              <select
                value={submission.status || "new"}
                onChange={(e) => handleStatusChange(e.target.value as SubmissionStatus)}
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border cursor-pointer focus:outline-hidden ${
                  (submission.status || "new") === "new"
                    ? "bg-[#FFF9EE] text-[#B08D57] border-[#E5C388]"
                    : submission.status === "reviewed"
                    ? "bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]"
                    : "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]"
                }`}
              >
                <option value="new">New</option>
                <option value="reviewed">Reviewed</option>
                <option value="shared">Shared</option>
              </select>

              {/* Download Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsDownloadOpen(!isDownloadOpen)}
                  className="p-1.5 rounded-lg text-[#8C7043] bg-white border border-[#E8DFD3] hover:bg-[#FAF7F2] transition-colors cursor-pointer"
                  title="Download Brief"
                >
                  <Download className="w-4 h-4" />
                </button>

                {isDownloadOpen && (
                  <div className="absolute right-0 top-full mt-1.5 w-40 bg-white border border-[#E5DDD2] rounded-xl shadow-lg py-1 z-30 animate-in fade-in zoom-in-95 duration-100">
                    <button
                      type="button"
                      disabled={!moodboardEditState || Boolean(moodboardEditLoadError)}
                      onClick={() => {
                        setIsDownloadOpen(false);
                        exportToPdf(effectiveSubmission);
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-[#1A1A1A] hover:bg-[#FAF7F2] flex items-center gap-2 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-red-600" />
                      <span>PDF</span>
                    </button>
                    <button
                      type="button"
                      disabled={!moodboardEditState || Boolean(moodboardEditLoadError)}
                      onClick={() => {
                        setIsDownloadOpen(false);
                        exportToDocx(effectiveSubmission);
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-[#1A1A1A] hover:bg-[#FAF7F2] flex items-center gap-2 cursor-pointer"
                    >
                      <FileCode className="w-3.5 h-3.5 text-blue-600" />
                      <span>Word (.docx)</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Admin-only Copy Resume Link (Mobile) */}
              <button
                type="button"
                disabled={copyingResume}
                onClick={() => void handleCopyResumeLink()}
                className="p-1.5 rounded-lg text-[#5C492A] bg-[#FAF7F2] border border-[#E5DDD2] hover:bg-[#F2ECE1] transition-colors cursor-pointer disabled:opacity-60"
                title="Copy resume link for couple"
              >
                {copiedResume ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Link2 className="w-4 h-4 text-[#8C7043]" />
                )}
              </button>

              {/* Delete Button */}
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setShowDeleteModal(true);
                }}
                className="p-1.5 rounded-lg text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 transition-colors cursor-pointer"
                title="Delete this submission"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Mobile Row 2: Full-width Couple Names and Wedding Date */}
          <div className="pt-0.5">
            <h1 className="font-cormorant text-2xl font-semibold text-[#1A1A1A] leading-tight truncate">
              {p1} &amp; {p2}
            </h1>
            <p className="text-xs text-[#7A756D] mt-0.5">
              {submission.weddingDate ? `Wedding: ${submission.weddingDate}` : "Wedding date: TBD"}
              {submission.phone ? ` · 📞 ${submission.phone}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
              <span className="rounded-full border border-[#E8DFD3] bg-[#FAF8F5] px-2.5 py-1 text-[#5F5F5F]">
                {p1}: {getPartnerRoleLabel(ans, "partnerA")}
              </span>
              <span className="rounded-full border border-[#E8DFD3] bg-[#FAF8F5] px-2.5 py-1 text-[#5F5F5F]">
                {p2}: {getPartnerRoleLabel(ans, "partnerB")}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 space-y-8">
        {resumeCopyNotice && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-center justify-between gap-3 text-xs text-emerald-900 print:hidden">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-medium">{resumeCopyNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setResumeCopyNotice(null)}
              className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Quiet neutral note if one partner sent before the other finished */}
        {submission.submittedIncompletePartner && (
          <div className="bg-[#FAF7F2] border border-[#E5DDD2] rounded-2xl p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3 text-xs text-[#5F5F5F] print:hidden">
            <span>
              Sent before <strong className="text-[#1A1A1A]">{submission.submittedIncompletePartner}</strong> finished their part.
              {submission.missingSummary && (
                <span className="block mt-1 font-medium text-[#7A5A12]" data-testid="missing-summary">
                  {submission.missingSummary}
                </span>
              )}
            </span>
            <button
              type="button"
              disabled={copyingResume}
              onClick={() => void handleCopyResumeLink()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[#5C492A] bg-white hover:bg-[#F2ECE1] border border-[#E5DDD2] cursor-pointer disabled:opacity-60"
            >
              <Link2 className="w-3.5 h-3.5 text-[#8C7043]" />
              <span>Copy resume link</span>
            </button>
          </div>
        )}

        {moodboardOutputError && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 print:hidden">
            {moodboardOutputError}
          </p>
        )}
        {moodboardEditLoadError && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 print:hidden">
            Admin correction history could not be loaded, so downloads are paused to avoid exporting outdated details: {moodboardEditLoadError}
          </p>
        )}

        {/* Resume Link Access Controls (90-day inactivity expiry, auto-lock on resend, Lock now, Reset link) */}
        <div className="bg-white border border-[#E5DDD2] rounded-2xl px-4 py-3 sm:px-5 flex flex-wrap items-center justify-between gap-3 text-xs print:hidden">
          <div className="flex flex-wrap items-center gap-2 text-[#5F5F5F]">
            <Link2 className="w-3.5 h-3.5 text-[#8C7043] shrink-0" />
            <span className="font-medium text-[#1A1A1A]">Couple resume link:</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                isResumeLinkActive
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : "bg-[#F4F2EE] text-[#6B655D] border-[#E2DDD5]"
              }`}
            >
              {isResumeLinkActive
                ? "Active (90-day window)"
                : linkInactiveReason === "expired"
                ? "Expired"
                : "Locked"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={copyingResume}
              onClick={() => void handleCopyResumeLink()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium text-[#5C492A] bg-[#FAF7F2] hover:bg-[#F2ECE1] border border-[#E5DDD2] transition-colors cursor-pointer disabled:opacity-60"
            >
              {copiedResume ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Copied</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5 text-[#8C7043]" />
                  <span>{isResumeLinkActive ? "Copy link" : "Unlock & copy link"}</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!isResumeLinkActive || lockingLink}
              onClick={() => void handleLockResumeLink()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl font-medium text-[#5F5F5F] bg-white hover:bg-[#FAF7F2] border border-[#E5DDD2] transition-colors cursor-pointer disabled:opacity-50"
              title={isResumeLinkActive ? "Lock link immediately" : "Link is already locked"}
            >
              <Lock className="w-3.5 h-3.5 text-[#8C7043]" />
              <span>{lockingLink ? "Locking…" : "Lock now"}</span>
            </button>
            <button
              type="button"
              disabled={resettingLink}
              onClick={() => void handleResetResumeLink()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl font-medium text-[#5F5F5F] bg-white hover:bg-[#FAF7F2] border border-[#E5DDD2] transition-colors cursor-pointer disabled:opacity-50"
              title="Disable old link permanently and create a fresh 90-day link"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#8C7043]" />
              <span>{resettingLink ? "Resetting…" : "Reset link"}</span>
            </button>
          </div>
        </div>

        {resendEmailNotice && (
          <div
            role="status"
            className={`rounded-2xl border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 print:hidden ${
              resendEmailNotice.kind === "ok"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <span>{resendEmailNotice.text}</span>
            <button
              type="button"
              onClick={() => setResendEmailNotice(null)}
              className="text-xs underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Needs Attention / Pending Photos Diagnostic Banner */}
        {deliveryState === "needs_attention" && attentionReasons.length > 0 && (
          <div className="bg-red-50/80 border border-red-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 print:hidden">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-red-900">
                  Needs attention
                </h2>
                <ul className="text-xs text-red-800 space-y-1 list-disc pl-4">
                  {attentionReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            </div>
            <button
              type="button"
              disabled={copyingResume}
              onClick={() => void handleCopyResumeLink()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-[#1A1A1A] bg-white hover:bg-[#FAF7F2] border border-red-200 transition-colors cursor-pointer shrink-0 disabled:opacity-60"
            >
              {copiedResume ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Resume link copied</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5 text-[#8C7043]" />
                  <span>Copy resume link for couple</span>
                </>
              )}
            </button>
          </div>
        )}

        {deliveryState === "photos_pending" && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center justify-between gap-3 text-xs text-amber-900 print:hidden">
            <div className="flex items-center gap-2.5">
              <Clock className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Photos pending:</strong>{" "}
                {photoReport.uploadingCount || submission.pendingPhotoCount || 1} photo(s) are still uploading from the couple's device.
              </span>
            </div>
            <button
              type="button"
              disabled={copyingResume}
              onClick={() => void handleCopyResumeLink()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-amber-950 font-semibold hover:bg-amber-100/60 cursor-pointer shrink-0"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{copiedResume ? "Copied" : "Copy resume link"}</span>
            </button>
          </div>
        )}

        {moodboardConflicts.length > 0 && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 print:hidden">
            <span>{moodboardConflicts.length} admin correction{moodboardConflicts.length === 1 ? "" : "s"} need a choice because the couple changed the source. Until resolved, the latest couple value is shown.</span>
            <button type="button" onClick={() => selectTab("moodboard")} className="rounded-lg bg-[#1A1A1A] px-3 py-2 text-xs font-semibold text-white">Review changes</button>
          </div>
        )}

        {/* View Mode Switcher Tabs */}
        <div className="flex items-center gap-2 border-b border-[#E5DDD2] pb-3 print:hidden overflow-x-auto scrollbar-none">
          <button
            type="button"
            onClick={() => selectTab("letter")}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "letter"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <HeartHandshake className="w-4 h-4 text-[#B08D57]" />
            <span>The Couple Letter</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("brief")}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "brief"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <Sparkles className="w-4 h-4 text-[#B08D57]" />
            <span>Editorial Creative Brief</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("interview")}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "interview"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <Mic className="w-4 h-4 text-[#B08D57]" />
            <span>Couple Interview (11 Qs)</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("cheatsheet")}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "cheatsheet"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <Printer className="w-4 h-4 text-[#8C7043]" />
            <span>Shoot Day Cheat Sheet</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("moodboard")}
            data-testid="tab-moodboard"
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "moodboard"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <ImageIcon className="w-4 h-4 text-[#B08D57]" />
            <span>Wedding Moodboard</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("full")}
            data-testid="tab-full-responses"
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              activeTab === "full"
                ? "bg-[#1A1A1A] text-white shadow-xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] hover:bg-[#F2ECE4]"
            }`}
          >
            <FileText className="w-4 h-4 text-[#7A756D]" />
            <span>Full Responses (Q1–27)</span>
          </button>

          <button
            type="button"
            onClick={() => selectTab("all")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-all cursor-pointer whitespace-nowrap ml-auto ${
              activeTab === "all"
                ? "bg-[#F2ECE4] text-[#1A1A1A] font-semibold"
                : "text-[#8C7043] hover:text-[#1A1A1A]"
            }`}
          >
            <span>Show All</span>
          </button>
        </div>

        {/* 0. THE COUPLE LETTER — Our Understanding of Your Wedding */}
        {(visitedTabs.has("letter") || activeTab === "letter" || activeTab === "all") && (
          <section
            className={
              activeTab === "letter" || activeTab === "all"
                ? "space-y-4"
                : "hidden print:hidden"
            }
          >
            <CoupleLetterView
              letter={effectiveSubmission.coupleLetter || synthesizeCoupleLetter(effectiveSubmission.answers)}
              answers={effectiveSubmission.answers}
              coupleNames={`${p1} & ${p2}`}
              displayId={submission.displayId || "Unnumbered"}
              weddingDate={submission.weddingDate}
              onSaveLetter={handleSaveLetter}
            />
          </section>
        )}

        {/* 1. EDITORIAL CREATIVE BRIEF */}
        {(visitedTabs.has("brief") || activeTab === "brief" || activeTab === "all") && (
          <section
            className={
              activeTab === "brief" || activeTab === "all"
                ? "space-y-4"
                : "hidden print:hidden"
            }
          >
            <EditorialBriefView
              key={`editorial-brief-${moodboardEditState?.revision ?? 0}`}
              brief={effectiveSubmission.editorialBrief}
              answers={effectiveSubmission.answers}
              coupleNames={`${p1} & ${p2}`}
              weddingDate={submission.weddingDate}
              displayId={submission.displayId || "Unnumbered"}
              onSaveBrief={handleSaveBrief}
            />
          </section>
        )}

        {/* 2. COUPLE INTERVIEW & TESTIMONIAL QUESTIONS (11 QUESTIONS) */}
        {(visitedTabs.has("interview") || activeTab === "interview" || activeTab === "all") && (
          <section
            className={
              activeTab === "interview" || activeTab === "all"
                ? "space-y-4"
                : "hidden print:hidden"
            }
          >
            <CoupleInterviewView
              questionsText={effectiveSubmission.interviewQuestions}
              answers={effectiveSubmission.answers}
              coupleNames={`${p1} & ${p2}`}
              displayId={submission.displayId || "Unnumbered"}
              onSaveInterview={handleSaveInterview}
            />
          </section>
        )}

        {/* 2. SHOOT DAY CHEAT SHEET */}
        {(visitedTabs.has("cheatsheet") || activeTab === "cheatsheet" || activeTab === "all") && (
          <section
            className={
              activeTab === "cheatsheet" || activeTab === "all"
                ? "space-y-3"
                : "hidden print:hidden"
            }
          >
            <div className="flex items-center justify-between print:hidden">
              <h2 className="font-cormorant text-2xl font-semibold text-[#1A1A1A] flex items-center gap-2">
                <span>Shoot Day Cheat Sheet</span>
                <span className="text-xs font-sans font-normal text-[#8C7043] bg-[#FAF7F2] px-2 py-0.5 rounded-md border border-[#E8DFD3]">
                  1-Page Quick Summary
                </span>
              </h2>
              <button
                type="button"
                disabled={!moodboardEditState || Boolean(moodboardEditLoadError)}
                onClick={() => exportToPdf(effectiveSubmission)}
                className="text-xs text-[#8C7043] hover:underline font-medium cursor-pointer inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download PDF →</span>
              </button>
            </div>

            <ShootDayCheatSheet
              key={`cheat-sheet-${moodboardEditState?.revision ?? 0}`}
              submission={effectiveSubmission}
              cheatSheetText={effectiveSubmission.cheatSheet}
              onSaveCheatSheet={handleSaveCheatSheet}
            />
          </section>
        )}

        {/* 2A. PHOTO UPLOAD STATUS BREAKDOWN (4 clear states: Uploaded / Still uploading / Not added by couple / Upload failed) */}
        {photoReport.items.length > 0 && (
          <section className="bg-white border border-[#E5DDD2] rounded-2xl p-5 sm:p-6 shadow-2xs space-y-3 print:hidden">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-[#8C7043]" />
                  <h3 className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
                    Photo Upload Status
                  </h3>
                </div>
                <p className="text-xs font-medium text-[#5F5F5F] tabular-nums">
                  {photoReport.summaryLine}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(photoReport.failedCount > 0 || photoReport.lostCount > 0) && (
                  <button
                    type="button"
                    disabled={recheckingPhotos}
                    onClick={() => void handleRecheckPhotos()}
                    title="Only re-links a stored file when its name exactly matches the original upload token. Text answers are not changed."
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium text-[#5C492A] hover:bg-[#F2ECE1] cursor-pointer disabled:opacity-60"
                  >
                    <RotateCcw className={`w-3.5 h-3.5 ${recheckingPhotos ? "animate-spin" : ""}`} />
                    {recheckingPhotos ? "Checking Storage…" : "Re-check Storage"}
                  </button>
                )}
                {photoReport.failedCount === 0 &&
                  photoReport.lostCount === 0 &&
                  photoReport.uploadingCount === 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllPhotoStatuses((v) => !v)}
                      className="text-xs font-medium text-[#8C7043] hover:text-[#1A1A1A] cursor-pointer"
                    >
                      {showAllPhotoStatuses ? "Hide list" : `Show list (${photoReport.items.length})`}
                    </button>
                  )}
              </div>
            </div>

            <p className="text-[11px] leading-5 text-[#777168]">
              The re-check only restores a file when Firebase Storage confirms its exact original upload name. It never edits written answers.
            </p>
            {photoRecheckNotice && (
              <p role="status" className="rounded-lg border border-[#E5DDD2] bg-[#FAF8F5] px-3 py-2 text-xs text-[#5C492A]">
                {photoRecheckNotice}
              </p>
            )}

            {(showAllPhotoStatuses ||
              photoReport.failedCount > 0 ||
              photoReport.lostCount > 0 ||
              photoReport.uploadingCount > 0) && (
              <div className="divide-y divide-[#F0E9DF] border border-[#EFE9E0] rounded-xl overflow-hidden">
                {photoReport.items.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs bg-[#FAF8F5]/50"
                  >
                    <div className="min-w-0">
                      <p
                        className={`font-medium truncate ${
                          entry.status === "not_added"
                            ? "text-[#7A756D]"
                            : "text-[#1A1A1A]"
                        }`}
                      >
                        {entry.label}
                      </p>
                      {(entry.status === "failed" || entry.status === "lost") && (
                        <div className="mt-1 space-y-0.5 text-[11px] text-red-800">
                          <p>
                            Reason: {entry.errorReason || "Reason not recorded (older submission)."}
                          </p>
                          {entry.errorCode && (
                            <p className="font-mono">Error code: {entry.errorCode}</p>
                          )}
                          {entry.errorMessage && (
                            <p>Technical detail: {entry.errorMessage}</p>
                          )}
                          {(entry.attempts !== undefined ||
                            entry.fileSizeBytes !== undefined ||
                            entry.contentType) && (
                            <p className="text-[#6B655D]">
                              {entry.attempts !== undefined
                                ? `${entry.attempts} attempts`
                                : ""}
                              {entry.fileSizeBytes !== undefined
                                ? `${entry.attempts !== undefined ? " · " : ""}${(entry.fileSizeBytes / 1024 / 1024).toFixed(1)} MB`
                                : ""}
                              {entry.contentType
                                ? `${entry.attempts !== undefined || entry.fileSizeBytes !== undefined ? " · " : ""}${entry.contentType}`
                                : ""}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${
                        entry.status === "uploaded"
                          ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                          : entry.status === "uploading"
                          ? "bg-amber-50 text-amber-900 border-amber-200"
                          : entry.status === "not_added"
                          ? "bg-[#F4F2EE] text-[#6B655D] border-[#E2DDD5]"
                        : "bg-red-50 text-red-800 border-red-200"
                      }`}
                    >
                      {entry.status === "uploaded" && <CheckCircle2 className="w-3 h-3" />}
                      {entry.status === "uploading" && <Clock className="w-3 h-3" />}
                      {entry.status === "not_added" && <CircleDashed className="w-3 h-3" />}
                      {(entry.status === "failed" || entry.status === "lost") && (
                        <AlertCircle className="w-3 h-3" />
                      )}
                      <span>{entry.statusLabel}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 2. PRIVATE TEAM NOTES (Auto-saving) */}
        <section className="bg-white border border-[#E5DDD2] rounded-2xl p-5 sm:p-6 shadow-2xs space-y-3 print:hidden">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#8C7043]" />
              <h3 className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
                Private Team Notes
              </h3>
              <span className="text-xs text-[#7A756D]">
                (Only visible to our studio team)
              </span>
            </div>
            <div className="text-xs text-[#7A756D]">
              {notesSaveStatus === "saving" && <span>Saving...</span>}
              {notesSaveStatus === "saved" && (
                <span className="text-emerald-600 font-medium">✓ Saved</span>
              )}
            </div>
          </div>

          <textarea
            value={notes}
            onChange={(e) => handleNotesChange(e.target.value)}
            rows={3}
            placeholder="Add internal notes, shoot reminders, mehendi contact, or coordinator details..."
            className="w-full p-3.5 text-sm bg-[#FAF8F5] border border-[#E8DFD3] rounded-xl focus:outline-hidden focus:border-[#1A1A1A] focus:ring-1 focus:ring-[#B08D57] leading-relaxed"
          />
        </section>

        {(visitedTabs.has("moodboard") || activeTab === "moodboard" || activeTab === "all") && (
          <div className={activeTab === "moodboard" || activeTab === "all" ? "print:hidden" : "hidden print:hidden"}>
            <Suspense fallback={<div className="aspect-video rounded-2xl bg-[#EFE8DC] animate-pulse" />}>
              <MoodboardView
                submission={submission}
                editState={moodboardEditState}
                editLoadError={moodboardEditLoadError}
                onEditStateChange={setMoodboardEditState}
                onRetryLoad={() => setMoodboardEditRetry((revision) => revision + 1)}
              />
            </Suspense>
          </div>
        )}

        {/* 3. FULL ANSWERS GROUPED BY CHAPTER */}
        {(visitedTabs.has("full") || activeTab === "full" || activeTab === "all") && (
          <section
            className={
              activeTab === "full" || activeTab === "all"
                ? "space-y-8 print:hidden"
                : "hidden print:hidden"
            }
          >
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#E5DDD2] pb-3">
              <div>
                <h2 className="font-cormorant text-3xl font-semibold text-[#1A1A1A]">
                  Full Questionnaire Responses
                </h2>
                <p className="text-sm text-[#7A756D] mt-0.5">
                  Exact questions and complete answers provided by {p1} &amp; {p2}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 print:hidden">
                <button
                  type="button"
                  data-testid="button-download-full-response-pdf"
                  disabled={fullResponseExporting !== null}
                  onClick={() => void handleFullResponseExport("pdf")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8DFD3] bg-white px-3 py-2 text-xs font-medium text-[#8C7043] hover:bg-[#FAF7F2] cursor-pointer disabled:cursor-wait disabled:opacity-60"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {fullResponseExporting === "pdf" ? "Preparing PDF…" : "Download PDF"}
                </button>
                <button
                  type="button"
                  data-testid="button-download-full-response-pptx"
                  disabled={fullResponseExporting !== null}
                  onClick={() => void handleFullResponseExport("pptx")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8DFD3] bg-white px-3 py-2 text-xs font-medium text-[#8C7043] hover:bg-[#FAF7F2] cursor-pointer disabled:cursor-wait disabled:opacity-60"
                >
                  <FileCode className="h-3.5 w-3.5" />
                  {fullResponseExporting === "pptx" ? "Preparing PPTX…" : "Download PPTX"}
                </button>
              </div>
            </div>
            {fullResponseExportError && (
              <p
                role="alert"
                data-testid="full-response-export-error"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                {fullResponseExportError}
              </p>
            )}
            <CoupleDetailsBlock submission={effectiveSubmission} />

          {/* CHAPTER 1: YOUR STORY */}
          <ChapterSection
            chapter="Chapter 1"
            title="Your Story"
            range={
              isPhaseTwoQuestionnaire(ans)
                ? "Questions 1–5"
                : legacyQuestionnaire
                  ? "Questions 1–9"
                  : "Questions 1–4"
            }
          >
            {/* Q1 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(1, ans)}
              question={legacyQuestionnaire ? "What do you call each other?" : "Couple photo"}
              content={
                <div className="space-y-4">
                  {legacyQuestionnaire && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                      <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                        {p1} calls {p2}:
                      </span>
                      <span className="font-medium text-[#1A1A1A]">
                        {ans.q1_calls?.aCallsB || <NotAnswered />}
                      </span>
                    </div>
                    <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                      <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                        {p2} calls {p1}:
                      </span>
                      <span className="font-medium text-[#1A1A1A]">
                        {ans.q1_calls?.bCallsA || <NotAnswered />}
                      </span>
                    </div>
                  </div>
                  )}

                  {ans.couplePhotoUrl && (
                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-[#4A453E] block">
                        Couple Photo:
                      </span>
                      <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3] inline-block">
                        <SafeImageThumbnail
                          src={ans.couplePhotoUrl}
                          alt={`${p1} & ${p2}`}
                          onClick={() =>
                            openLightbox([
                              {
                                url: ans.couplePhotoUrl!,
                                title: `${p1} & ${p2}`,
                                subtitle: "Couple photo uploaded with Question 1",
                              },
                            ])
                          }
                          className="max-h-56 w-auto min-w-[180px]"
                        />
                        <div className="mt-2 flex items-center justify-between text-[11px] text-[#7A756D]">
                          <span>Click photo to view full screen</span>
                          <span className="font-semibold text-[#8C7043]">1 image</span>
                        </div>
                      </div>
                    </div>
                  )}
                  {!ans.couplePhotoUrl && usesNewRequirements(ans) && (
                    <p className="text-xs font-medium text-amber-800">
                      No couple photo was saved.
                    </p>
                  )}
                  {isPhaseTwoQuestionnaire(ans) &&
                    (ans.coupleAddress?.trim() ||
                      ans.partnerInstagrams?.partnerA?.trim() ||
                      ans.partnerInstagrams?.partnerB?.trim()) && (
                      <div className="space-y-1.5 rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] p-3 text-sm">
                        {ans.coupleAddress?.trim() && (
                          <p><span className="font-medium">Couple address:</span> {ans.coupleAddress}</p>
                        )}
                        {ans.partnerInstagrams?.partnerA?.trim() && (
                          <p><span className="font-medium">{p1}&apos;s Instagram:</span> {ans.partnerInstagrams.partnerA}</p>
                        )}
                        {ans.partnerInstagrams?.partnerB?.trim() && (
                          <p><span className="font-medium">{p2}&apos;s Instagram:</span> {ans.partnerInstagrams.partnerB}</p>
                        )}
                      </div>
                    )}
                </div>
              }
            />

            {isPhaseTwoQuestionnaire(ans) && (
              <AnswerBlock
                num={getVisibleQuestionNumber(26, ans)}
                question="Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?"
                content={<TextAnswer text={ans.loveStoryNarrative} />}
              />
            )}

            {/* Q2 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(2, ans)}
              question="What do you both do for living and what are you truly passionate about doing?"
              content={
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      {p1}'s work &amp; passions:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q2_workPassion?.partnerA || <NotAnswered />}
                    </p>
                  </div>
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      {p2}'s work &amp; passions:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q2_workPassion?.partnerB || <NotAnswered />}
                    </p>
                  </div>
                </div>
              }
            />

            {/* Q3 */}
            {legacyQuestionnaire && (
              <AnswerBlock
                num={getVisibleQuestionNumber(3, ans)}
                question="How did you first meet?"
                content={<TextAnswer text={ans.q3_firstMeet} />}
              />
            )}

            {/* Q4 */}
            {legacyQuestionnaire && <AnswerBlock
              num={getVisibleQuestionNumber(4, ans)}
              question="What was your first impression of each other?"
              content={
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      {p1}'s first impression of {p2}:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q4_firstImpression?.partnerA || <NotAnswered />}
                    </p>
                  </div>
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      {p2}'s first impression of {p1}:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q4_firstImpression?.partnerB || <NotAnswered />}
                    </p>
                  </div>
                </div>
              }
            />}

            {/* Q5 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(5, ans)}
              question="How would you describe yourselves as a couple in three words?"
              content={
                ans.q5_threeWords?.filter(Boolean).length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {ans.q5_threeWords.map(
                      (w, idx) =>
                        w && (
                          <span
                            key={idx}
                            className="bg-[#FAF7F2] border border-[#E8DFD3] text-[#8C7043] px-3.5 py-1.5 rounded-full text-sm font-medium font-serif italic"
                          >
                            "{w}"
                          </span>
                        )
                    )}
                  </div>
                ) : (
                  <NotAnswered />
                )
              }
            />

            {/* Q6 */}
            {legacyQuestionnaire && <AnswerBlock
              num={getVisibleQuestionNumber(6, ans)}
              question="What do you enjoy doing together?"
              content={
                <div className="space-y-2">
                  <ChipList items={ans.q6_activities?.selected || []} />
                  {ans.q6_activities?.other && (
                    <p className="text-sm text-[#4A453E]">
                      <span className="font-medium text-[#1A1A1A]">Also:</span>{" "}
                      {ans.q6_activities.other}
                    </p>
                  )}
                </div>
              }
            />}

            {/* Q7 */}
            {legacyQuestionnaire && <AnswerBlock
              num={getVisibleQuestionNumber(7, ans)}
              question="What do you love most about each other?"
              content={
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      What {p1} loves most about {p2}:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q7_loveMost?.partnerA || <NotAnswered />}
                    </p>
                  </div>
                  <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                    <span className="text-xs text-[#7A756D] font-medium block mb-0.5">
                      What {p2} loves most about {p1}:
                    </span>
                    <p className="text-[#1A1A1A]">
                      {ans.q7_loveMost?.partnerB || <NotAnswered />}
                    </p>
                  </div>
                </div>
              }
            />}

            {/* Q8 */}
            {legacyQuestionnaire && <AnswerBlock
              num={getVisibleQuestionNumber(8, ans)}
              question="Is there a funny story, inside joke, or special moment that defines your relationship?"
              content={<TextAnswer text={ans.q8_funnyStory} />}
            />}

            {/* Q9 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(9, ans)}
              question="How did the proposal happen? (If applicable.)"
              content={<TextAnswer text={ans.q9_proposal?.story} />}
            />
          </ChapterSection>

          {/* CHAPTER 2: YOUR PEOPLE */}
          <ChapterSection
            chapter="Chapter 2"
            title="Your People"
            range={legacyQuestionnaire ? "Question 10" : "Question 5"}
          >
            <AnswerBlock
              num={getVisibleQuestionNumber(10, ans)}
              question="Who are the most important people you want us to capture?"
              content={(() => {
                const grouped = groupedQ10!;
                const renderAdminSideBlock = (
                  sideLabel: string,
                  sideData: typeof grouped.bride
                ) => {
                  const hasContent =
                    sideData.photos.length > 0 ||
                    sideData.members.length > 0 ||
                    Boolean(sideData.notes.trim());

                  const sideLightboxImages: LightboxImage[] = [
                    ...sideData.photos.map((ph, idx) => ({
                      url: ph.url,
                      title: ph.caption?.trim() || `${sideLabel} — Photo ${idx + 1}`,
                      subtitle: `${sideLabel}${ph.mustCapture ? " · ★ Must capture" : ""}`,
                    })),
                    ...sideData.members
                      .filter((m) => Boolean(m.photoUrl))
                      .map((m) => ({
                        url: m.photoUrl!,
                        title: m.name,
                        subtitle: `${m.relationship} · ${sideLabel}${
                          m.mustCapture ? " · ★ Must capture" : ""
                        }`,
                      })),
                  ];

                  return (
                    <div className="bg-[#FAF8F5] border border-[#E8DFD3] rounded-2xl p-4 sm:p-5 space-y-4">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E8DFD3]">
                        <span className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
                          {sideLabel}
                        </span>
                        <span className="text-xs text-[#7A756D] tabular-nums">
                          {[
                            sideData.photos.length > 0
                              ? `${sideData.photos.length} ${
                                  sideData.photos.length === 1 ? "photo" : "photos"
                                }`
                              : null,
                            sideData.members.length > 0
                              ? `${sideData.members.length} VIP`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "No entries"}
                        </span>
                      </div>

                      {!hasContent ? (
                        <NotAnswered text={`No ${sideLabel.toLowerCase()} details provided.`} />
                      ) : (
                        <div className="space-y-4">
                          {/* Uploaded Family Tree / Important People Photos */}
                          {sideData.photos.length > 0 && (
                            <div className="space-y-2">
                              <span className="text-xs font-medium text-[#5F5F5F] block">
                                Family tree &amp; VIP photos ({sideData.photos.length})
                              </span>
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                                {sideData.photos.map((ph, pIdx) => (
                                  <div
                                    key={ph.id || pIdx}
                                    className="bg-white border border-[#E8DFD3] rounded-xl overflow-hidden flex flex-col"
                                  >
                                    <SafeImageThumbnail
                                      src={ph.url}
                                      alt={ph.caption?.trim() || `${sideLabel} photo ${pIdx + 1}`}
                                      onClick={() => {
                                        const targetIdx = sideLightboxImages.findIndex(
                                          (item) => item.url === ph.url
                                        );
                                        openLightbox(
                                          sideLightboxImages,
                                          targetIdx >= 0 ? targetIdx : 0
                                        );
                                      }}
                                      className="aspect-4/3 w-full"
                                    />
                                    {(ph.caption?.trim() || ph.mustCapture) && (
                                      <div className="px-2.5 py-2 border-t border-[#E8DFD3]/70 space-y-0.5">
                                        {ph.caption?.trim() && (
                                          <p className="text-xs font-medium text-[#1A1A1A] truncate">
                                            {ph.caption}
                                          </p>
                                        )}
                                        {ph.mustCapture && (
                                          <p className="text-[11px] font-medium text-[#8C7043] inline-flex items-center gap-1">
                                            <Star className="w-3 h-3 fill-[#8C7043]" />
                                            <span>Must capture</span>
                                          </p>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Named VIP Members */}
                          {sideData.members.length > 0 && (
                            <div className="space-y-2">
                              <span className="text-xs font-medium text-[#5F5F5F] block">
                                Listed VIPs ({sideData.members.length})
                              </span>
                              <div className="space-y-2">
                                {sideData.members.map((m, mIdx) => (
                                  <div
                                    key={m.id || mIdx}
                                    className="p-2.5 rounded-xl border border-[#E8DFD3] bg-white flex gap-3 items-center"
                                  >
                                    {m.photoUrl ? (
                                      <SafeImageThumbnail
                                        src={m.photoUrl}
                                        alt={m.name}
                                        onClick={() => {
                                          const targetIdx = sideLightboxImages.findIndex(
                                            (item) => item.url === m.photoUrl
                                          );
                                          openLightbox(
                                            sideLightboxImages,
                                            targetIdx >= 0 ? targetIdx : 0
                                          );
                                        }}
                                        className="w-12 h-12 shrink-0 rounded-lg"
                                      />
                                    ) : (
                                      <div className="w-12 h-12 shrink-0 rounded-lg bg-[#FAF8F5] border border-[#E8DFD3] flex items-center justify-center font-cormorant font-semibold text-base text-[#8C7043]">
                                        {m.name ? m.name.charAt(0).toUpperCase() : "?"}
                                      </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <div className="font-semibold text-[#1A1A1A] truncate text-sm">
                                        {m.name}
                                      </div>
                                      <div className="text-xs text-[#5F5F5F] flex items-center gap-1.5 flex-wrap">
                                        <span>{m.relationship}</span>
                                        {m.mustCapture && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="text-[#8C7043] font-medium">
                                              ★ Must capture
                                            </span>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Side Notes */}
                          {sideData.notes.trim() && (
                            <div className="bg-white p-3 rounded-xl border border-[#E8DFD3] text-sm">
                              <span className="text-xs text-[#7A756D] font-medium block mb-1">
                                {sideLabel} Notes
                              </span>
                              <p className="text-[#1A1A1A] leading-relaxed">{sideData.notes}</p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                };

                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {renderAdminSideBlock(`${grouped.brideRoleLabel}'s Side`, grouped.bride)}
                      {renderAdminSideBlock(`${grouped.groomRoleLabel}'s Side`, grouped.groom)}
                    </div>

                    {/* Legacy Shared / Tree Sketch fallback for older submissions */}
                    {(grouped.sharedMembers.length > 0 ||
                      grouped.legacyTreePhotoUrl ||
                      grouped.legacyTreeNotes) && (
                      <div className="bg-[#FAF8F5] p-4 rounded-xl border border-[#E8DFD3] space-y-3">
                        <span className="text-xs font-semibold text-[#4A453E] block">
                          Shared / Legacy Family Details
                        </span>
                        {grouped.sharedMembers.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {grouped.sharedMembers.map((m, idx) => (
                              <div
                                key={m.id || idx}
                                className="p-2.5 bg-white rounded-xl border border-[#E8DFD3] text-xs"
                              >
                                <span className="font-semibold text-[#1A1A1A]">{m.name}</span>{" "}
                                <span className="text-[#5F5F5F]">({m.relationship})</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {grouped.legacyTreePhotoUrl && (
                          <div className="inline-block">
                            <SafeImageThumbnail
                              src={grouped.legacyTreePhotoUrl}
                              alt="Uploaded Family Tree Sketch"
                              onClick={() =>
                                openLightbox([
                                  {
                                    url: grouped.legacyTreePhotoUrl!,
                                    title: "Family Tree Sketch",
                                    subtitle: `Provided by ${p1} & ${p2}`,
                                  },
                                ])
                              }
                              className="max-h-52 w-auto min-w-[180px]"
                            />
                          </div>
                        )}
                        {grouped.legacyTreeNotes && (
                          <p className="text-sm text-[#1A1A1A] leading-relaxed">
                            {grouped.legacyTreeNotes}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
            />
          </ChapterSection>

          {/* CHAPTER 3: THE LOOK AND FEEL */}
          <ChapterSection
            chapter="Chapter 3"
            title="The Look and Feel"
            range={legacyQuestionnaire ? "Questions 11–15" : "Questions 6–10"}
          >
            {/* Q11 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(11, ans)}
              question="How do you want your wedding photographs and films to feel?"
              content={renderSplitOverlayText(
                "q11_filmFeel",
                Array.isArray((ans.q11_filmFeel as any)?.selected) &&
                  (ans.q11_filmFeel as any).selected.length > 0 ? (
                  <div className="space-y-2">
                    <ChipList items={(ans.q11_filmFeel as any).selected} />
                    {(ans.q11_filmFeel as any).other && (
                      <p className="text-sm text-[#4A453E]">
                        <span className="font-medium text-[#1A1A1A]">Other:</span>{" "}
                        {(ans.q11_filmFeel as any).other}
                      </p>
                    )}
                  </div>
                ) : typeof ans.q11_filmFeel === "string" && ans.q11_filmFeel ? (
                  <TextAnswer text={ans.q11_filmFeel} />
                ) : (
                  <NotAnswered />
                ),
                true
              )}
            />

            {isPhaseTwoQuestionnaire(ans) && (
              <AnswerBlock
                num={getVisibleQuestionNumber(31, ans)}
                question="Song preferences for your wedding film"
                content={
                  ans.filmSongPreferences?.trim()
                    ? <TextAnswer text={ans.filmSongPreferences} />
                    : <NotAnswered />
                }
              />
            )}

            {/* Q12 */}
            <AnswerBlock
              num={getVisibleQuestionNumber(12, ans)}
              question="Are there any photographers, films, or Pinterest references you love?"
              content={
                <div className="space-y-4">
                  {legacyQuestionnaire && ans.q12_references?.notes && (
                    <TextAnswer text={ans.q12_references.notes} />
                  )}

                  {/* Links as clickable chips opening in new tabs */}
                  {ans.q12_references?.links && ans.q12_references.links.length > 0 && (
                    <ReferenceLinksList links={ans.q12_references.links} />
                  )}
                  {isPhaseTwoQuestionnaire(ans) &&
                    Boolean(ans.q12_references?.videoLinks?.length) && (
                      <div className="space-y-1">
                        <p className="text-xs font-semibold text-[#8C7043]">Video links</p>
                        <ReferenceLinksList links={ans.q12_references.videoLinks || []} />
                      </div>
                    )}

                  {/* Mood inspiration images */}
                  <ThumbnailGallery
                    images={ans.q12_references?.images || []}
                    titlePrefix="Reference Inspiration"
                    categoryLabel="Inspiration Photos &amp; Screenshots"
                    emptyLabel="No reference photos or screenshots uploaded."
                    onOpenImage={(idx) => {
                      const list: LightboxImage[] = (ans.q12_references?.images || []).map(
                        (img, i) => ({
                          url: img,
                          title: `Reference Mood Image ${i + 1}`,
                          subtitle: `Inspiration reference for ${p1} & ${p2}`,
                        })
                      );
                      openLightbox(list, idx);
                    }}
                  />
                </div>
              }
            />

            {/* Q13: WEDDING OUTFITS */}
            <AnswerBlock
              num={getVisibleQuestionNumber(13, ans)}
              question="Have you finalised your wedding wardrobe? Share your outfit plans, colour preferences, and styling ideas. Knowing these details helps us plan your photography and films more thoughtfully."
              content={(() => {
                const groupedWardrobeData = groupedWardrobe!;
                const renderWardrobeSide = (
                  sideHeading: string,
                  sideData: typeof groupedWardrobeData.bride
                ) => {
                  const photoEvents = getWardrobePhotoEvents(sideData);
                  const hasSide =
                    Boolean(sideData.notes.trim()) ||
                    sideData.links.length > 0 ||
                    Boolean(sideData.videoLinks?.length) ||
                    sideData.photos.length > 0;

                  return (
                    <div className="bg-[#FAF8F5] border border-[#E8DFD3] rounded-2xl p-4 sm:p-5 space-y-3.5">
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E8DFD3]">
                        <h4 className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
                          {sideHeading}
                        </h4>
                        <span className="text-xs text-[#7A756D] tabular-nums">
                          {[
                            sideData.photos.length > 0
                              ? `${sideData.photos.length} ${
                                  sideData.photos.length === 1 ? "photo" : "photos"
                                }`
                              : null,
                            sideData.links.length > 0
                              ? `${sideData.links.length} ${
                                  sideData.links.length === 1 ? "link" : "links"
                                }`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || (hasSide ? "Notes added" : "Empty")}
                        </span>
                      </div>

                      {!hasSide ? (
                        <NotAnswered text={`No ${sideHeading.toLowerCase()} details provided yet.`} />
                      ) : (
                        <div className="space-y-3">
                          {sideData.notes.trim() && (
                            <TextAnswer text={sideData.notes} />
                          )}

                          {sideData.links.length > 0 && (
                            <ReferenceLinksList links={sideData.links} />
                          )}
                          {isPhaseTwoQuestionnaire(ans) &&
                            Boolean(sideData.videoLinks?.length) && (
                              <div className="space-y-1">
                                <p className="text-xs font-semibold text-[#8C7043]">Video links</p>
                                <ReferenceLinksList links={sideData.videoLinks || []} />
                              </div>
                            )}

                          <ThumbnailGallery
                            images={sideData.photos}
                            imageLabels={photoEvents}
                            titlePrefix={sideHeading}
                            categoryLabel={`${sideHeading} — Photos &amp; References`}
                            emptyLabel={`No ${sideHeading.toLowerCase()} photos uploaded.`}
                            onOpenImage={(idx) => {
                              const list: LightboxImage[] = sideData.photos.map(
                                (img, i) => ({
                                  url: img,
                                  title: photoEvents[i]
                                    ? `${sideHeading} — ${photoEvents[i]}`
                                    : `${sideHeading} Reference ${i + 1}`,
                                  subtitle: `Wardrobe plans for ${p1} & ${p2}`,
                                })
                              );
                              openLightbox(list, idx);
                            }}
                          />
                        </div>
                      )}
                    </div>
                  );
                };

                const renderWardrobeEvents = () => {
                  if (!isPhaseTwoQuestionnaire(ans) || !ans.wardrobeEvents?.length) return null;
                  return (
                    <div className="space-y-3">
                      <h4 className="text-sm font-semibold text-[#1A1A1A]">Wardrobe by event</h4>
                      {ans.wardrobeEvents.map((event) => {
                        const detailBlocks = [
                          { name: p1, details: event.partnerA },
                          { name: p2, details: event.partnerB },
                        ];
                        return (
                          <div key={event.id} className="rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] p-3 space-y-2">
                            <p className="text-sm font-semibold text-[#8C7043]">{event.name}</p>
                            {detailBlocks.map(({ name, details }) => {
                              const rows = [
                                details?.designerName ? `Designer: ${details.designerName}` : "",
                                details?.designerInstagramUrl ? `Designer Instagram: ${details.designerInstagramUrl}` : "",
                                details?.storeName ? `Store: ${details.storeName}` : "",
                                details?.storeInstagramUrl ? `Store Instagram: ${details.storeInstagramUrl}` : "",
                              ].filter(Boolean);
                              return rows.length ? (
                                <p key={name} className="text-xs text-[#4A453E] break-all">
                                  <span className="font-semibold">{name}:</span> {rows.join(" · ")}
                                </p>
                              ) : null;
                            })}
                            {!detailBlocks.some(({ details }) =>
                              Boolean(details?.designerName || details?.designerInstagramUrl || details?.storeName || details?.storeInstagramUrl)
                            ) && <NotAnswered text="No designer or store details provided." />}
                          </div>
                        );
                      })}
                    </div>
                  );
                };

                if (groupedWardrobeData.legacyShared) {
                  return (
                    <div className="space-y-4">
                      {groupedWardrobeData.legacyShared.notes ? (
                        <TextAnswer text={groupedWardrobeData.legacyShared.notes} />
                      ) : null}
                      {groupedWardrobeData.legacyShared.links.length > 0 && (
                        <ReferenceLinksList links={groupedWardrobeData.legacyShared.links} />
                      )}
                      <ThumbnailGallery
                        images={groupedWardrobeData.legacyShared.photos}
                        titlePrefix="Wedding Outfit Reference"
                        categoryLabel="Outfit Photos &amp; Styling References"
                        emptyLabel="No outfit photos or references uploaded."
                        onOpenImage={(idx) => {
                          const list: LightboxImage[] =
                            groupedWardrobeData.legacyShared!.photos.map((img, i) => ({
                              url: img,
                              title: `Outfit Reference ${i + 1}`,
                              subtitle: `Wardrobe plans for ${p1} & ${p2}`,
                            }));
                          openLightbox(list, idx);
                        }}
                      />
                      {renderWardrobeEvents()}
                    </div>
                  );
                }

                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {renderWardrobeSide(`${groupedWardrobeData.brideRoleLabel}'s wardrobe`, groupedWardrobeData.bride)}
                      {renderWardrobeSide(`${groupedWardrobeData.groomRoleLabel}'s wardrobe`, groupedWardrobeData.groom)}
                    </div>
                    {renderWardrobeEvents()}
                  </div>
                );
              })()}
            />

            {/* Q14: DECOR MOOD BOARD (BY EVENT) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(14, ans)}
              question="Do you have a wedding decor mood board or any visual references for your celebration?"
              content={(() => {
                const groupedDecorData = groupedDecor!;
                const showAllEvents = usesLatestRequirements(ans);
                if (!groupedDecorData.hasAnyContent && !showAllEvents) {
                  return <NotAnswered />;
                }
                const eventsToShow = showAllEvents
                  ? groupedDecorData.events
                  : groupedDecorData.populatedEvents;

                return (
                  <div className="space-y-4">
                    {eventsToShow.map((ev) => {
                      const requirement = showAllEvents ? checkDecorEvent(ev) : null;
                      const requirementMissing = requirement?.message
                        ?.replace(`${ev.name}: `, "")
                        .replace(/ to continue$/, "");
                      return (
                        <div
                          key={ev.id}
                          className="p-4 rounded-xl bg-[#FAFAFA] border border-[#E8E8E8] space-y-3"
                        >
                          <h4 className="text-xs font-semibold text-[#8C7043]">
                            {ev.name}
                          </h4>
                          {requirement && (
                            <p
                              className={`text-xs font-medium ${requirement.complete ? "text-emerald-700" : "text-amber-800"}`}
                            >
                              {requirement.complete
                                ? "Required links and photos are complete."
                                : `Missing: ${requirementMissing || "required event details"}`}
                            </p>
                          )}

                          {ev.notes.trim() ? (
                            <TextAnswer text={ev.notes} />
                          ) : !ev.links.length && !ev.videoLinks?.length && !ev.images.length && !showAllEvents ? (
                            <NotAnswered />
                          ) : null}

                          {ev.links.length > 0 && (
                            <ReferenceLinksList links={ev.links} />
                          )}
                          {isPhaseTwoQuestionnaire(ans) && Boolean(ev.videoLinks?.length) && (
                            <div className="space-y-1">
                              <p className="text-xs font-semibold text-[#8C7043]">Video links</p>
                              <ReferenceLinksList links={ev.videoLinks || []} />
                            </div>
                          )}

                          {ev.images.length > 0 && (
                            <ThumbnailGallery
                              images={ev.images}
                              titlePrefix={`${ev.name} Decor`}
                              categoryLabel={`${ev.name} Mood Board &amp; Colour References`}
                              emptyLabel="No decor mood board images uploaded."
                              onOpenImage={(idx) => {
                                const list: LightboxImage[] = ev.images.map(
                                  (img, i) => ({
                                    url: img,
                                    title: `${ev.name} Decor Image ${i + 1}`,
                                    subtitle: `Decor reference for ${p1} & ${p2}`,
                                  })
                                );
                                openLightbox(list, idx);
                              }}
                            />
                          )}
                          {showAllEvents && !ev.links.length && !ev.videoLinks?.length && !ev.images.length && (
                            <p className="text-xs text-[#7A756D]">
                              No links, photos, or videos saved for this event yet.
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            />

            {/* Q15 (previously Q13) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(15, ans)}
              question="What tone are you expecting to set for your wedding day"
              content={renderSplitOverlayText(
                "q13_tone",
                Array.isArray((ans.q13_tone as any)?.selected) &&
                  (ans.q13_tone as any).selected.length > 0 ? (
                  <div className="space-y-2">
                    <ChipList items={(ans.q13_tone as any).selected} />
                    {(ans.q13_tone as any).other && (
                      <p className="text-sm text-[#4A453E]">
                        <span className="font-medium text-[#1A1A1A]">Other:</span>{" "}
                        {(ans.q13_tone as any).other}
                      </p>
                    )}
                  </div>
                ) : typeof ans.q13_tone === "string" && ans.q13_tone ? (
                  <TextAnswer text={ans.q13_tone} />
                ) : (
                  <NotAnswered />
                ),
                true
              )}
            />
          </ChapterSection>

          {/* CHAPTER 4: YOUR DAY */}
          <ChapterSection
            chapter="Chapter 4"
            title="Your Day"
            range={legacyQuestionnaire ? "Questions 16–19" : "Questions 11–14"}
          >
            {/* Q16 (previously Q14) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(16, ans)}
              question="What are the moments you are most looking forward to during your wedding?"
              content={renderSplitOverlayText(
                "q14_moments",
                <div className="space-y-2">
                  <ChipList items={ans.q14_moments?.selected || []} />
                  {ans.q14_moments?.other && (
                    <p className="text-sm text-[#4A453E]">
                      <span className="font-medium text-[#1A1A1A]">Other:</span>{" "}
                      {ans.q14_moments.other}
                    </p>
                  )}
                </div>
              )}
            />

            {/* Q17 (previously Q15) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(17, ans)}
              question={isPhaseTwoQuestionnaire(ans)
                ? "Is there anything you definitely want us to avoid shooting?"
                : "Is there anything you definitely want us to capture or avoid?"}
              content={isPhaseTwoQuestionnaire(ans)
                ? renderSplitOverlayText(
                    "q15_avoidShooting",
                    <TextAnswer text={ans.q15_avoidShooting} />
                  )
                : (
                hasSplitOverlayAnswers(ans, "q15_captureAvoid") ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    {([
                      { label: p1, data: ans.partnerAnswers?.partnerA?.q15_captureAvoid },
                      { label: p2, data: ans.partnerAnswers?.partnerB?.q15_captureAvoid },
                    ] as const).map((entry) => (
                      <div
                        key={entry.label}
                        className="bg-[#FAF8F5] p-3.5 rounded-xl border border-[#E8DFD3] space-y-2"
                      >
                        <span className="text-xs font-semibold text-[#8C7043] block">
                          {entry.label}
                        </span>
                        <div>
                          <span className="text-[11px] text-[#059669] font-semibold block">
                            ✓ Definitely Capture:
                          </span>
                          <p className="text-[#1A1A1A] whitespace-pre-wrap">
                            {entry.data?.definitelyCapture?.trim() || <NotAnswered />}
                          </p>
                        </div>
                        <div>
                          <span className="text-[11px] text-red-600 font-semibold block">
                            ✗ Please Avoid:
                          </span>
                          <p className="text-[#1A1A1A] whitespace-pre-wrap">
                            {entry.data?.pleaseAvoid?.trim() || <NotAnswered />}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                      <span className="text-xs text-[#059669] font-semibold block mb-0.5">
                        ✓ Definitely Capture:
                      </span>
                      <p className="text-[#1A1A1A]">
                        {ans.q15_captureAvoid?.definitelyCapture || <NotAnswered />}
                      </p>
                    </div>
                    <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3]">
                      <span className="text-xs text-red-600 font-semibold block mb-0.5">
                        ✗ Please Avoid:
                      </span>
                      <p className="text-[#1A1A1A]">
                        {ans.q15_captureAvoid?.pleaseAvoid || <NotAnswered />}
                      </p>
                    </div>
                  </div>
                )
              )}
            />

            {/* Q18 (previously Q16) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(18, ans)}
              question="Please mention your non negotiables in your films and photographs?"
              content={renderSplitOverlayText(
                "q16_nonNegotiables",
                <TextAnswer text={ans.q16_nonNegotiables} />
              )}
            />

            {/* Q19 (previously Q17) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(19, ans)}
              question="Who do you think is going to be more emotional during wedding?"
              content={renderSplitOverlayText(
                "q17_emotional",
                <TextAnswer text={ans.q17_emotional} />
              )}
            />
          </ChapterSection>

          {/* CHAPTER 5: WORKING TOGETHER */}
          <ChapterSection
            chapter="Chapter 5"
            title="Working Together"
            range={legacyQuestionnaire ? "Questions 20–25" : "Questions 15–20"}
          >
            {/* Q20 (previously Q18) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(20, ans)}
              question="How versatile are you with the camera?"
              content={renderSplitOverlayText(
                "q18_cameraVersatility",
                <TextAnswer text={ans.q18_cameraVersatility} />,
                true
              )}
            />

            {/* Q21 (previously Q19) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(21, ans)}
              question="What mattered most to you when choosing OAKS Wedding to capture your wedding?"
              content={renderSplitOverlayText(
                "choosingOaks",
                <TextAnswer text={ans.choosingOaks} />
              )}
            />

            {/* Q22 (previously Q23) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(22, ans)}
              question="How comfortable are you with being guided or directed during portraits and filming?"
              content={renderSplitOverlayText(
                "q20_guidanceComfort",
                <TextAnswer text={ans.q20_guidanceComfort} />,
                true
              )}
            />

            {/* Q23 (previously Q24) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(23, ans)}
              question="Is there anything that would help you feel more comfortable in front of the camera?"
              content={renderSplitOverlayText(
                "q21_comfortTips",
                <div className="space-y-2">
                  <ChipList items={ans.q21_comfortTips?.selected || []} />
                  {ans.q21_comfortTips?.notes && (
                    <p className="text-sm text-[#4A453E]">
                      <span className="font-medium text-[#1A1A1A]">In their words:</span>{" "}
                      {ans.q21_comfortTips.notes}
                    </p>
                  )}
                </div>
              )}
            />

            {/* Q24 (previously Q25) */}
            <AnswerBlock
              num={getVisibleQuestionNumber(24, ans)}
              question="What do you hope to feel when you watch your wedding film years from now?"
              content={renderSplitOverlayText(
                "q22_futureFeeling",
                <TextAnswer text={ans.q22_futureFeeling} />
              )}
            />

            {/* Q25 (previously Q26): YOUR PRIMARY POINT OF CONTACT */}
            <AnswerBlock
              num={getVisibleQuestionNumber(25, ans)}
              question="Who should be our primary point of contact for wedding-related communication and coordination?"
              content={
                ans.primaryContact?.role ? (
                  <div className="space-y-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#FAF7F2] border border-[#E8DFD3] text-[#1A1A1A] font-medium">
                        {ans.primaryContact.role}
                      </span>
                      {ans.primaryContact.role === "Someone else" &&
                        ans.primaryContact.side && (
                          <span className="inline-flex items-center px-3 py-1 rounded-full bg-white border border-[#E8DFD3] text-[#5F5F5F]">
                            {ans.primaryContact.side}
                          </span>
                        )}
                      {ans.primaryContact.role === "Someone else" &&
                        (ans.primaryContact.designation || ans.primaryContact.gender) && (
                          <span className="inline-flex items-center px-3 py-1 rounded-full bg-white border border-[#E8DFD3] text-[#5F5F5F]">
                            {ans.primaryContact.designation || ans.primaryContact.gender}
                          </span>
                        )}
                    </div>
                    <div className="bg-[#FAF8F5] p-3 rounded-xl border border-[#E8DFD3] space-y-1">
                      <p className="text-[#1A1A1A]">
                        <span className="text-xs text-[#7A756D] font-medium">Name: </span>
                        {ans.primaryContact.name || "—"}
                      </p>
                      <p className="text-[#1A1A1A]">
                        <span className="text-xs text-[#7A756D] font-medium">Phone / WhatsApp: </span>
                        {ans.primaryContact.phone || "—"}
                      </p>
                    </div>
                  </div>
                ) : (
                  <NotAnswered />
                )
              }
            />
          </ChapterSection>

          {/* CHAPTER 6: ONE LAST THING */}
          <ChapterSection
            chapter="Chapter 6"
            title="One Last Thing"
            range={
              isPhaseTwoQuestionnaire(ans)
                ? "Question 23"
                : legacyQuestionnaire
                  ? "Questions 26–27"
                  : "Questions 21–22"
            }
          >
            {!isPhaseTwoQuestionnaire(ans) && (
              <AnswerBlock
                num={getVisibleQuestionNumber(26, ans)}
                question="Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?"
                content={<TextAnswer text={ans.loveStoryNarrative} />}
              />
            )}

            <AnswerBlock
              num={getVisibleQuestionNumber(27, ans)}
              question="Is there anything else you'd like to let us know?"
              content={
                hasSplitOverlayAnswers(ans, "q23_oneLastThing") ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {([
                      { label: p1, data: ans.partnerAnswers?.partnerA?.q23_oneLastThing },
                      { label: p2, data: ans.partnerAnswers?.partnerB?.q23_oneLastThing },
                    ] as const).map((entry) => {
                      const imgs = entry.data?.images || [];
                      return (
                        <div
                          key={entry.label}
                          className="bg-[#FAF8F5] p-3.5 rounded-xl border border-[#E8DFD3] space-y-3"
                        >
                          <span className="text-xs font-semibold text-[#8C7043] block">
                            {entry.label}
                          </span>
                          {entry.data?.notes?.trim() ? (
                            <TextAnswer text={entry.data.notes} />
                          ) : imgs.length === 0 ? (
                            <NotAnswered />
                          ) : null}
                          {imgs.length > 0 && (
                            <ThumbnailGallery
                              images={imgs}
                              titlePrefix={`${entry.label} Photo`}
                              categoryLabel={`${entry.label}'s Attached Photos`}
                              emptyLabel="No photos attached."
                              onOpenImage={(idx) => {
                                const list: LightboxImage[] = imgs.map((img, i) => ({
                                  url: img,
                                  title: `${entry.label} — Attached Photo ${i + 1}`,
                                  subtitle: `Shared by ${entry.label}`,
                                }));
                                openLightbox(list, idx);
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {ans.q23_oneLastThing?.notes && (
                      <TextAnswer text={ans.q23_oneLastThing.notes} />
                    )}

                    {/* Attached Photos */}
                    <ThumbnailGallery
                      images={ans.q23_oneLastThing?.images || []}
                      titlePrefix="Attached Photo"
                      categoryLabel="Attached Photos"
                      emptyLabel="No additional photos attached."
                      onOpenImage={(idx) => {
                        const list: LightboxImage[] = (ans.q23_oneLastThing?.images || []).map(
                          (img, i) => ({
                            url: img,
                            title: `Attached Photo ${i + 1}`,
                            subtitle: `Shared by ${p1} & ${p2}`,
                          })
                        );
                        openLightbox(list, idx);
                      }}
                    />
                  </div>
                )
              }
            />
          </ChapterSection>

          {isPhaseTwoQuestionnaire(ans) && (
            <ChapterSection
              chapter="Chapter 7"
              title="Vendor Form"
              range="Question 24"
            >
              <AnswerBlock
                num={getVisibleQuestionNumber(30, ans)}
                question="Wedding vendors"
                content={
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {([
                      ["weddingDecorator", "Wedding decorator", true],
                      ["weddingPlanner", "Wedding planner", false],
                      ["makeupArtist", "Makeup artist", false],
                      ["dj", "DJ", false],
                      ["florist", "Florist", false],
                      ["draper", "Draper", false],
                      ["hairStylist", "Hair stylist", false],
                      ["socialMediaTeam", "Social media team", false],
                      ["caterers", "Caterers", false],
                      ["band", "Band", false],
                    ] as const).map(([key, label, required]) => {
                      const vendor = ans.vendorForm?.[key];
                      const hasDetails = Boolean(
                        vendor?.businessName?.trim() ||
                        vendor?.instagramUrl?.trim() ||
                        vendor?.contactNumber?.trim()
                      );
                      return (
                        <div key={key} className="rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-[#1A1A1A]">{label}</p>
                            {required && <span className="text-[10px] uppercase tracking-wide text-[#8C7043]">Required</span>}
                          </div>
                          {vendor?.notApplicable ? (
                            <p className="text-xs text-[#5F5F5F]">Not hired yet / Not applicable</p>
                          ) : hasDetails ? (
                            <div className="text-xs text-[#4A453E] space-y-0.5 break-all">
                              {vendor?.businessName?.trim() && <p>Name: {vendor.businessName}</p>}
                              {vendor?.contactNumber?.trim() && <p>Contact: {vendor.contactNumber}</p>}
                              {vendor?.instagramUrl?.trim() && <p>Instagram: {vendor.instagramUrl}</p>}
                            </div>
                          ) : (
                            <NotAnswered text={required ? "Required vendor details not provided." : "Not provided."} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                }
              />
            </ChapterSection>
          )}
        </section>
        )}
      </main>

      {/* Full-Screen Multi-Image Lightbox Modal */}
      <LightboxModal
        images={lightboxImages}
        currentIndex={lightboxIndex}
        isOpen={isLightboxOpen}
        onClose={() => setIsLightboxOpen(false)}
        onNavigate={(idx) => setLightboxIndex(idx)}
      />

      <DeleteSubmissionDialog
        submission={showDeleteModal ? submission : null}
        isDeleting={isDeleting}
        error={deleteError}
        onCancel={() => {
          if (!isDeleting) {
            setShowDeleteModal(false);
            setDeleteError(null);
          }
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};

// UI Helpers
const ChapterSection: React.FC<{
  chapter: string;
  title: string;
  range: string;
  children: React.ReactNode;
}> = ({ chapter, title, range, children }) => (
  <div className="bg-white border border-[#E5DDD2] rounded-2xl p-6 sm:p-8 shadow-2xs space-y-6">
    <div className="border-b border-[#E8DFD3] pb-3 flex items-center justify-between">
      <div>
        <span className="text-xs uppercase tracking-widest font-semibold text-[#8C7043]">
          {chapter}
        </span>
        <h3 className="font-cormorant text-2xl font-semibold text-[#1A1A1A]">
          {title}
        </h3>
      </div>
      <span className="text-xs text-[#7A756D]">{range}</span>
    </div>
    <div className="space-y-6">{children}</div>
  </div>
);

const AnswerBlock: React.FC<{
  num: number;
  question: string;
  content: React.ReactNode;
}> = ({ num, question, content }) => (
  <div className="space-y-2">
    <div className="text-sm font-semibold text-[#1A1A1A]">
      <span className="text-[#8C7043] mr-1.5">{num}.</span>
      {question}
    </div>
    <div>{content}</div>
  </div>
);

const TextAnswer: React.FC<{ text?: string }> = ({ text }) => {
  if (!text || !text.trim()) return <NotAnswered />;
  return (
    <p className="text-sm text-[#2A2A2A] leading-relaxed whitespace-pre-wrap">
      {text}
    </p>
  );
};

const ChipList: React.FC<{ items: string[] }> = ({ items }) => {
  if (!items || items.length === 0) return <NotAnswered />;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item, idx) => (
        <span
          key={idx}
          className="inline-flex items-center gap-1 bg-[#FAF8F5] border border-[#E8DFD3] px-3 py-1 rounded-full text-xs font-medium text-[#2A2A2A]"
        >
          <CheckCircle2 className="w-3 h-3 text-[#8C7043]" />
          {item}
        </span>
      ))}
    </div>
  );
};

const NotAnswered: React.FC<{ text?: string }> = ({ text = "Not answered" }) => (
  <span className="text-xs text-[#9E988F] italic font-light">{text}</span>
);
