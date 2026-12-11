/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState } from "react";
import {
  ArrowLeft,
  Send,
  Edit3,
  Loader2,
  AlertCircle,
  CloudCheck,
  RotateCcw,
  User,
  Share2,
  Copy,
  Check,
  MessageCircle,
  Mail,
  CheckCircle2,
} from "lucide-react";
import type {
  FillMode,
  PartnerProgressMap,
  PartnerSlot,
  PhotoStatusEntry,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import { STUDIO_NAME, ACCENT_COLOR, STORAGE_KEY } from "../constants.ts";
import {
  getVisibleQuestionNumber,
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";
import {
  createSubmission,
  PhotoSendBlockedError,
  SubmissionConfirmationError,
  SubmissionRepairUnavailableError,
  SubmissionResult,
  type SubmitProgress,
} from "../lib/submissions.ts";
import {
  extractShortErrorCode,
  logSubmissionError,
} from "../lib/errorLogger.ts";
import { generateBriefSummary } from "../utils/briefGenerator.ts";
import { getMissingMandatoryQuestions } from "../utils/questionnaireValidation.ts";
import {
  getPartnerRoleLabel,
  getRoleAwareQ10People,
  getRoleAwareWardrobe,
} from "../utils/partnerRoles.ts";
import { getGroupedDecorEvents } from "../utils/decorEvents.ts";
import { getWardrobePhotoEvents } from "../utils/wardrobe.ts";
import {
  countAllPhotosInAnswers,
  getPhotoPreviewSrc,
  retryBackgroundPhotoUpload,
  usePhotoUploadStatus,
  usePhotoUploadVersion,
  waitForSelectedPhotoUploads,
} from "../lib/photoUploadManager.ts";
import {
  getPhotoIssues,
  removePhotoForIssue,
  replacePhotoForIssue,
  stripUnresolvedOptionalQ10TreePhotos,
  summarizePhotoIssues,
  type PhotoIssue,
  type PhotoIssueTarget,
} from "../utils/photoIssues.ts";
import { ReviewPhotoIssuesPanel } from "./ReviewPhotoIssuesPanel.tsx";
import { ResumeLinkButton } from "./ResumeLinkButton.tsx";
import { InvitePartnerButton } from "./SplitModeUI.tsx";
import {
  getLabelledOverlayDisplay,
  getMissingMandatoryQuestionsForPartner,
  getOtherPartnerSlot,
  getOverlayFieldKeyForStep,
  getPartnerDisplayName,
} from "../utils/splitModeHelpers.ts";

interface ReviewScreenProps {
  answers: QuestionnaireAnswers;
  savedPhotoStatuses?: Record<string, PhotoStatusEntry> | null;
  resumeToken?: string | null;
  onEditQuestion: (stepNumber: number) => void;
  onEditRoles: () => void;
  onGoToPhotoIssue?: (target: PhotoIssueTarget) => void;
  onUpdateAnswers?: (updater: (prev: QuestionnaireAnswers) => QuestionnaireAnswers) => void;
  onClearSavedPhotoStatus?: (key: string) => void;
  onBack: () => void;
  onSubmitted: (result: SubmissionResult) => void;
  splitModeEnabled?: boolean;
  fillMode?: FillMode;
  activePartner?: PartnerSlot;
  partnerProgress?: PartnerProgressMap;
  participantUids?: string[];
  invitedAlready?: boolean;
  onPartnerInvited?: () => void;
  onMarkMyPartDone?: (slot: PartnerSlot) => Promise<{ bothDone: boolean; nextProgress: PartnerProgressMap }>;
}


export const ReviewScreen: React.FC<ReviewScreenProps> = ({
  answers,
  savedPhotoStatuses = null,
  resumeToken = null,
  onEditQuestion,
  onEditRoles,
  onGoToPhotoIssue,
  onUpdateAnswers,
  onClearSavedPhotoStatus,
  onBack,
  onSubmitted,
  splitModeEnabled = false,
  fillMode = "together",
  activePartner = "partnerA",
  partnerProgress,
  participantUids,
  invitedAlready = false,
  onPartnerInvited,
  onMarkMyPartDone,
}) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingMyPart, setIsSavingMyPart] = useState(false);
  const [confirmSendIncomplete, setConfirmSendIncomplete] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [submitProgress, setSubmitProgress] = useState<SubmitProgress | null>(null);
  const [showShareBackup, setShowShareBackup] = useState(false);
  const [copiedBackup, setCopiedBackup] = useState(false);
  const legacyQuestionnaire = isLegacyQuestionnaire(answers);
  const submitInFlightRef = useRef(false);
  const savePartInFlightRef = useRef(false);

  // Re-evaluate live photo health whenever any background upload changes state
  usePhotoUploadVersion();

  const p1 = answers.partner1 || "Partner 1";
  const p2 = answers.partner2 || "Partner 2";
  const isSeparateMode = splitModeEnabled && fillMode === "separate";
  const otherPartnerSlot = getOtherPartnerSlot(activePartner);
  const myName = getPartnerDisplayName(answers, activePartner);
  const otherName = getPartnerDisplayName(answers, otherPartnerSlot);
  const myDone = Boolean(partnerProgress?.[activePartner]?.done);
  const otherDone = Boolean(partnerProgress?.[otherPartnerSlot]?.done);

  const photoSendGateActive = true;
  const effectiveMode: FillMode = isSeparateMode ? "separate" : "together";
  const photoIssues = getPhotoIssues(answers, effectiveMode, activePartner, {
    savedPhotoStatuses,
  });
  const photoSummary = summarizePhotoIssues(photoIssues, answers);

  const hasPhotoProblems =
    photoSendGateActive && photoSummary.blockingIssues.length > 0;
  const onlyUploadingPhotos =
    photoSendGateActive &&
    photoSummary.blockingUploading.length > 0 &&
    photoSummary.blockingFailedOrLost.length === 0 &&
    photoSummary.blockingMissingRequired.length === 0;
  const nonUploadingProblemCount =
    photoSummary.blockingFailedOrLost.length +
    photoSummary.blockingMissingRequired.length;

  const missingMandatorySteps = isSeparateMode
    ? getMissingMandatoryQuestionsForPartner(answers, activePartner)
    : getMissingMandatoryQuestions(answers);
  const hasMissingMandatory = missingMandatorySteps.length > 0;
  const isBlockedByGate =
    hasMissingMandatory || nonUploadingProblemCount > 0;

  const photoGateReasonText = onlyUploadingPhotos
    ? `Uploading photos: ${photoSummary.blockingUploadedCount} of ${photoSummary.blockingTotalTrackedCount}. Please keep this page open.`
    : nonUploadingProblemCount > 0
      ? `Fix ${nonUploadingProblemCount} ${nonUploadingProblemCount === 1 ? "photo" : "photos"} to send`
      : hasMissingMandatory
        ? "Complete required questions to send"
        : null;

  const handleReplacePhotoInline = (issue: PhotoIssue, newToken: string) => {
    onUpdateAnswers?.((prev) => replacePhotoForIssue(prev, issue, newToken));
    if (issue.target.savedStatusKey) {
      onClearSavedPhotoStatus?.(issue.target.savedStatusKey);
    }
  };

  const handleRemovePhotoInline = (issue: PhotoIssue) => {
    onUpdateAnswers?.((prev) => removePhotoForIssue(prev, issue));
    if (issue.target.savedStatusKey) {
      onClearSavedPhotoStatus?.(issue.target.savedStatusKey);
    }
  };

  const handleGoToPhotoIssue = (target: PhotoIssueTarget) => {
    if (onGoToPhotoIssue) {
      onGoToPhotoIssue(target);
    } else {
      onEditQuestion(target.stepNumber);
    }
  };

  const renderOverlayAnswer = (
    step: number,
    fallback: React.ReactNode
  ): React.ReactNode => {
    if (!splitModeEnabled) return fallback;
    const fieldKey = getOverlayFieldKeyForStep(step, answers);
    if (!fieldKey) return fallback;
    const display = getLabelledOverlayDisplay(answers, fieldKey);
    if (isSeparateMode) {
      const ownVal =
        activePartner === "partnerA" ? display.partnerAValue : display.partnerBValue;
      return <span>{ownVal || "—"}</span>;
    }
    if (!display.isSplit) return fallback;
    return (
      <div className="space-y-1.5">
        <div>
          <span className="font-semibold text-[#1A1A1A]">{p1}:</span>{" "}
          <span>{display.partnerAValue || "—"}</span>
        </div>
        <div>
          <span className="font-semibold text-[#1A1A1A]">{p2}:</span>{" "}
          <span>{display.partnerBValue || "—"}</span>
        </div>
      </div>
    );
  };

  const buildBackupText = () => generateBriefSummary(STUDIO_NAME, answers);

  const handleCopyBackup = async () => {
    const text = buildBackupText();
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBackup(true);
      window.setTimeout(() => setCopiedBackup(false), 2600);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        setCopiedBackup(true);
        window.setTimeout(() => setCopiedBackup(false), 2600);
      } catch {
        // ignore
      }
    }
  };

  const logBlockedPhotoSendAttempt = (sourceStep: string) => {
    const first = photoSummary.blockingIssues[0];
    if (!first) return;
    void logSubmissionError({
      step: "send_blocked_photos",
      error: {
        code: first.reasonCode,
        message: `${sourceStep}: Q${first.stepNumber} ${first.reasonCode} (${photoSummary.blockingIssues.length} blocking)`,
      },
      photoCount: countAllPhotosInAnswers(answers),
    });
  };

  const handleSend = async (
    overrideOptions?: {
      submittedIncompletePartner?: string;
      nextProgress?: PartnerProgressMap;
    },
    deadlineAt = Date.now() + 60_000
  ) => {
    // Always block if the sender's OWN mandatory questions are incomplete
    // (including "Send now anyway", which may only skip the OTHER partner's unfinished part).
    if (
      hasMissingMandatory &&
      (photoSendGateActive || !overrideOptions?.submittedIncompletePartner)
    ) {
      setErrorMessage(
        "Please complete the highlighted required questions above before sending your story."
      );
      setFailureCode(null);
      return;
    }

    if (photoSendGateActive && isBlockedByGate && nonUploadingProblemCount > 0) {
      logBlockedPhotoSendAttempt(
        overrideOptions?.submittedIncompletePartner
          ? "send_now_anyway"
          : "send"
      );
      setErrorMessage(
        "To send your questionnaire, please fix the photos highlighted at the top of this screen."
      );
      setFailureCode(null);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);
    setFailureCode(null);
    setSubmitProgress(null);

    try {
      const result = await createSubmission(answers, {
        ...(splitModeEnabled
          ? {
              fillMode,
              activePartner,
              partnerProgress: overrideOptions?.nextProgress || partnerProgress,
              participantUids,
              submittedIncompletePartner:
                overrideOptions?.submittedIncompletePartner,
            }
          : {}),
        savedPhotoStatuses,
        deadlineAt,
        onProgress: setSubmitProgress,
      });

      if (!result.completionReady) {
        setIsSubmitting(false);
        setSubmitProgress(null);
        setFailureCode(
          result.pendingPhotoCount > 0 ||
            result.lostPhotoCount > 0 ||
            result.failedPhotoCount > 0
            ? "send/photos-blocked"
            : "submission/confirmation-incomplete"
        );
        setErrorMessage(
          result.pendingPhotoCount > 0 ||
            result.lostPhotoCount > 0 ||
            result.failedPhotoCount > 0
            ? "Some photos still need attention. Your answers are preserved; fix the photo issues and try again."
            : "We saved your answers but could not confirm every required step. Your answers are preserved; retry to finish securely."
        );
        return;
      }

      // Only clear the local recovery copy after the record, ticket, and draft state are confirmed.
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }

      // Transition immediately to Thank You screen (already preloaded in main bundle)
      setIsSubmitting(false);
      setSubmitProgress(null);
      onSubmitted(result);

      // Celebratory confetti runs quietly after transition; never triggers an error
      void import("canvas-confetti")
        .then((mod) => {
          const confetti = mod.default;
          confetti({
            particleCount: 80,
            spread: 70,
            origin: { y: 0.6 },
            colors: ["#B08D57", "#D4AF37", "#1A1A1A", "#8C7043", "#F5F2ED"],
          });
        })
        .catch(() => {});
    } catch (err: any) {
      setIsSubmitting(false);
      setSubmitProgress(null);
      if (err instanceof PhotoSendBlockedError || err?.code === "send/photos-blocked") {
        setFailureCode("send/photos-blocked");
        setErrorMessage(
          "A few photos still need your attention before sending. Your answers and photos are safe — please review the list at the top."
        );
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (err instanceof SubmissionConfirmationError || err?.code === "submission/confirmation-timeout") {
        setFailureCode("submission/confirmation-timeout");
        setErrorMessage(
          err.message ||
            "We couldn't confirm every save within one minute. Your answers are preserved; retry to continue."
        );
        return;
      }
      if (
        err instanceof SubmissionRepairUnavailableError ||
        err?.code === "submission/repair-locked"
      ) {
        setFailureCode("submission/repair-locked");
        setErrorMessage(err.message);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      setFailureCode(extractShortErrorCode(err, "send/failed"));
      setErrorMessage("We couldn't send this just now. Your answers are safe.");
    } finally {
      submitInFlightRef.current = false;
    }
  };

  const handleDoneWithMyPart = async () => {
    if (savePartInFlightRef.current || submitInFlightRef.current) return;
    if (hasMissingMandatory) {
      setErrorMessage(
        "Please complete your highlighted required questions above before marking your part done."
      );
      setFailureCode(null);
      return;
    }
    if (photoSendGateActive && nonUploadingProblemCount > 0) {
      logBlockedPhotoSendAttempt("done_with_my_part");
      setErrorMessage("Please fix your photos highlighted at the top before marking your part done.");
      setFailureCode(null);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const deadlineAt = Date.now() + 60_000;
    savePartInFlightRef.current = true;
    setIsSavingMyPart(true);
    setErrorMessage(null);
    setFailureCode(null);
    setSubmitProgress(null);
    try {
      const answersForPartSave = stripUnresolvedOptionalQ10TreePhotos(answers);
      const photoWait = await waitForSelectedPhotoUploads(
        answersForPartSave,
        deadlineAt,
        (state) =>
          setSubmitProgress({
            phase: "photos",
            uploadedPhotos: state.uploaded,
            totalPhotos: state.total,
            message: "Waiting for your selected photos to finish uploading…",
          })
      );
      const currentIssues = summarizePhotoIssues(
        getPhotoIssues(answersForPartSave, effectiveMode, activePartner, {
          savedPhotoStatuses,
        }),
        answersForPartSave
      );
      if (photoWait.timedOut || photoWait.uploading > 0) {
        throw new SubmissionConfirmationError(
          "Photo uploads are still running. Your answers are preserved; retry when the connection is stable."
        );
      }
      if (
        photoWait.lost > 0 ||
        photoWait.failed > 0 ||
        currentIssues.blockingIssues.length > 0
      ) {
        throw new PhotoSendBlockedError(currentIssues.blockingIssues);
      }
      if (onMarkMyPartDone) {
        const res = await onMarkMyPartDone(activePartner);
        setIsSavingMyPart(false);
        setSubmitProgress(null);
        if (res.bothDone) {
          // Both partners have finished — send the complete combined submission automatically!
          await handleSend({ nextProgress: res.nextProgress }, deadlineAt);
        }
      } else {
        setIsSavingMyPart(false);
        setSubmitProgress(null);
        await handleSend(undefined, deadlineAt);
      }
    } catch (err: any) {
      setIsSavingMyPart(false);
      setSubmitProgress(null);
      if (err instanceof PhotoSendBlockedError) {
        setFailureCode("send/photos-blocked");
        setErrorMessage(
          "Some selected photos are still uploading or need attention. Your answers are preserved; fix the photo issues before continuing."
        );
      } else if (err instanceof SubmissionConfirmationError) {
        setFailureCode("submission/confirmation-timeout");
        setErrorMessage(err.message);
      } else {
        setFailureCode(extractShortErrorCode(err, "save/failed"));
        setErrorMessage("We couldn't save your completion right now. Please try again.");
      }
    } finally {
      savePartInFlightRef.current = false;
    }
  };

  const backupTextSummary = showShareBackup ? buildBackupText() : "";
  const compactShareSnippet = backupTextSummary.slice(0, 3500);
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(compactShareSnippet)}`;
  const emailShareUrl = `mailto:mywedding@oakswedding.com?subject=${encodeURIComponent(
    `${STUDIO_NAME} Questionnaire Answers — ${p1} & ${p2}`
  )}&body=${encodeURIComponent(compactShareSnippet)}`;

  return (
    <div className="max-w-[680px] mx-auto px-5 py-8 sm:py-12 safe-bottom">
      {/* Top bar with back & resume link */}
      <div className="flex items-center justify-between gap-2 pb-6 border-b border-[#E8E8E8]">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 px-3 py-2 -ml-2 rounded-xl text-[#1A1A1A] hover:bg-[#FAFAFA] font-medium cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Back</span>
        </button>
        <div className="flex items-center gap-2">
          {isSeparateMode && resumeToken ? (
            <InvitePartnerButton
              resumeToken={resumeToken}
              partner1={p1}
              partner2={p2}
              activePartner={activePartner}
              invitedAlready={invitedAlready}
              onShared={onPartnerInvited}
              compact
            />
          ) : (
            <ResumeLinkButton
              resumeToken={resumeToken}
              partner1={answers.partner1}
              partner2={answers.partner2}
              email={answers.email}
              compact
            />
          )}
          <span className="text-xs uppercase tracking-widest font-semibold text-[#5F5F5F] hidden sm:inline">
            Review &amp; Confirm
          </span>
        </div>
      </div>

      {/* Header */}
      <div className="pt-8 pb-6 space-y-2 text-center sm:text-left">
        <h1 className="font-lora text-[30px] sm:text-[38px] text-[#1A1A1A] font-normal leading-tight">
          Review your answers
        </h1>
        <p className="text-base sm:text-lg text-[#5F5F5F]">
          {p1} &amp; {p2}, take a moment to look over your story. You can edit
          any answer with a single tap.
        </p>
      </div>

      <section className="rounded-2xl border border-[#E8DFD3] bg-[#FAF8F5] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-cormorant text-xl text-[#1A1A1A]">Confirm your roles</h2>
            <p className="mt-1 text-sm text-[#7A756D]">
              Check the role saved next to each person&apos;s name.
            </p>
          </div>
          <button
            type="button"
            onClick={onEditRoles}
            className="rounded-full border border-[#E5DDD2] bg-white px-4 py-2 text-sm text-[#4A453E] transition-colors hover:border-[#B08D57]"
          >
            Edit roles
          </button>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {(
            [
              ["partnerA", p1],
              ["partnerB", p2],
            ] as const
          ).map(([slot, name]) => (
            <div
              key={slot}
              className="rounded-xl border border-[#E8DFD3] bg-white px-4 py-3"
            >
              <span className="block text-xs uppercase tracking-wide text-[#7A756D]">
                {name || "Partner"}
              </span>
              <span className="mt-1 block font-medium text-[#1A1A1A]">
                {getPartnerRoleLabel(answers, slot)}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Photo health panel */}
      {photoSendGateActive && (
        <ReviewPhotoIssuesPanel
          coupleName={`${p1} & ${p2}`}
          totalPhotoCount={countAllPhotosInAnswers(answers)}
          summary={photoSummary}
          onReplacePhoto={handleReplacePhotoInline}
          onRemovePhoto={handleRemovePhotoInline}
          onGoToIssue={handleGoToPhotoIssue}
        />
      )}

      {(isSubmitting || isSavingMyPart) && submitProgress && (
        <div
          role="status"
          aria-live="polite"
          className="mt-5 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-4 py-3 text-sm text-[#4A453E]"
        >
          <p className="font-medium">{submitProgress.message}</p>
          {submitProgress.phase === "photos" && submitProgress.totalPhotos > 0 && (
            <p className="mt-1 text-xs">
              {submitProgress.uploadedPhotos} of {submitProgress.totalPhotos} photos confirmed.
              The page will continue when uploads and secure saves finish.
            </p>
          )}
        </div>
      )}

      {/* Chapter 1: Your Story */}
      <section className="mt-8 space-y-4">
        <ChapterHeader title="Chapter 1: Your Story" />
        {legacyQuestionnaire ? (
          <ReviewItem
            num={getVisibleQuestionNumber(1, answers)}
            photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[1] || 0 : 0}
            question="What do you call each other?"
            answer={
              <div className="space-y-2">
                <p>
                  {`${p1} calls ${p2}: "${answers.q1_calls.aCallsB || "—"}" • ${p2} calls ${p1}: "${answers.q1_calls.bCallsA || "—"}"`}
                </p>
                {answers.couplePhotoUrl && (
                  <div className="flex items-center gap-2.5">
                    <ReviewAvatar
                      src={answers.couplePhotoUrl}
                      alt={`${p1} & ${p2}`}
                      sizeClass="w-12 h-12 rounded-lg"
                    />
                    <span className="text-sm text-[#B08D57] font-medium">
                      ✓ Couple photo attached
                    </span>
                  </div>
                )}
              </div>
            }
            onEdit={() => onEditQuestion(1)}
          />
        ) : (
          <ReviewItem
            num={getVisibleQuestionNumber(1, answers)}
            photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[1] || 0 : 0}
            question="Couple photo"
            answer={
              <div className="space-y-2">
                {answers.couplePhotoUrl ? (
                  <div className="flex items-center gap-2.5">
                    <ReviewAvatar
                      src={answers.couplePhotoUrl}
                      alt={`${p1} & ${p2}`}
                      sizeClass="w-12 h-12 rounded-lg"
                    />
                    <span className="text-sm text-[#B08D57] font-medium">
                      ✓ Couple photo attached
                    </span>
                  </div>
                ) : (
                  <span className="text-[#7A756D]">No photo added</span>
                )}
                {isPhaseTwoQuestionnaire(answers) && (
                  <>
                    {answers.coupleAddress?.trim() && (
                      <p className="text-sm text-[#5F5F5F]">
                        Address: {answers.coupleAddress}
                      </p>
                    )}
                    {answers.partnerInstagrams?.partnerA?.trim() && (
                      <p className="text-sm text-[#5F5F5F]">
                        {p1}&apos;s Instagram: {answers.partnerInstagrams.partnerA}
                      </p>
                    )}
                    {answers.partnerInstagrams?.partnerB?.trim() && (
                      <p className="text-sm text-[#5F5F5F]">
                        {p2}&apos;s Instagram: {answers.partnerInstagrams.partnerB}
                      </p>
                    )}
                  </>
                )}
              </div>
            }
            onEdit={() => onEditQuestion(1)}
          />
        )}
        {isPhaseTwoQuestionnaire(answers) && (
          <ReviewItem
            num={getVisibleQuestionNumber(26, answers)}
            question="Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?"
            answer={answers.loveStoryNarrative || "Skipped"}
            onEdit={() => onEditQuestion(26)}
          />
        )}
        <ReviewItem
          num={getVisibleQuestionNumber(2, answers)}
          question="What do you both do for living and what are you truly passionate about doing?"
          answer={`${p1}: ${answers.q2_workPassion.partnerA || "—"}\n${p2}: ${answers.q2_workPassion.partnerB || "—"}`}
          onEdit={() => onEditQuestion(2)}
        />
        {legacyQuestionnaire && (
          <ReviewItem
            num={getVisibleQuestionNumber(3, answers)}
            question="How did you first meet?"
            answer={answers.q3_firstMeet || "Skipped"}
            onEdit={() => onEditQuestion(3)}
          />
        )}
        {legacyQuestionnaire && (
          <ReviewItem
            num={getVisibleQuestionNumber(4, answers)}
            question="What was your first impression of each other?"
            answer={`${p1}: ${answers.q4_firstImpression.partnerA || "—"}\n${p2}: ${answers.q4_firstImpression.partnerB || "—"}`}
            onEdit={() => onEditQuestion(4)}
          />
        )}
        <ReviewItem
          num={getVisibleQuestionNumber(5, answers)}
          question="How would you describe yourselves as a couple in three words?"
          answer={answers.q5_threeWords.filter(Boolean).join(" • ") || "Skipped"}
          onEdit={() => onEditQuestion(5)}
        />
        {legacyQuestionnaire && (
          <ReviewItem
            num={getVisibleQuestionNumber(6, answers)}
            question="What do you enjoy doing together?"
            answer={
              [
                ...(answers.q6_activities.selected || []),
                answers.q6_activities.other
                  ? `Other: ${answers.q6_activities.other}`
                  : null,
              ]
                .filter(Boolean)
                .join(", ") || "Skipped"
            }
            onEdit={() => onEditQuestion(6)}
          />
        )}
        {legacyQuestionnaire && (
          <ReviewItem
            num={getVisibleQuestionNumber(7, answers)}
            question="What do you love most about each other?"
            answer={`${p1}: ${answers.q7_loveMost.partnerA || "—"}\n${p2}: ${answers.q7_loveMost.partnerB || "—"}`}
            onEdit={() => onEditQuestion(7)}
          />
        )}
        {legacyQuestionnaire && (
          <ReviewItem
            num={getVisibleQuestionNumber(8, answers)}
            question="Is there a funny story, inside joke, or special moment that defines your relationship?"
            answer={answers.q8_funnyStory || "Skipped"}
            onEdit={() => onEditQuestion(8)}
          />
        )}
        <ReviewItem
          num={getVisibleQuestionNumber(9, answers)}
          question="How did the proposal happen? (If applicable.)"
          answer={
            answers.q9_proposal.choice === "na"
              ? "Not applicable"
              : answers.q9_proposal.story || "Skipped"
          }
          onEdit={() => onEditQuestion(9)}
        />
      </section>

      {/* Chapter 2: Your People */}
      <section className="mt-10 space-y-4">
        <ChapterHeader title="Chapter 2: Your People" />
        <ReviewItem
          num={getVisibleQuestionNumber(10, answers)}
          photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[10] || 0 : 0}
          question="Who are the most important people you want us to capture?"
          answer={(() => {
            const grouped = getRoleAwareQ10People(answers);
            const hasAny =
              grouped.hasBrideEntry ||
              grouped.hasGroomEntry ||
              grouped.sharedMembers.length > 0 ||
              Boolean(grouped.legacyTreePhotoUrl) ||
              Boolean(grouped.legacyTreeNotes);

            if (!hasAny) {
              return <span className="text-[#5F5F5F]">Skipped</span>;
            }

            const renderSideSummary = (
              label: string,
              sideData: typeof grouped.bride
            ) => {
              const hasSide =
                sideData.photos.length > 0 ||
                sideData.members.length > 0 ||
                Boolean(sideData.notes.trim());
              if (!hasSide) {
                return (
                  <div className="p-3 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5]">
                    <div className="text-xs font-semibold text-[#8C7043] mb-1">
                      {label}
                    </div>
                    <p className="text-xs text-[#7A756D]">No entries added yet</p>
                  </div>
                );
              }
              return (
                <div className="p-3.5 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5] space-y-2.5">
                  <div className="text-xs font-semibold text-[#1A1A1A]">
                    {label}
                    {sideData.photos.length > 0 && (
                      <span className="font-normal text-[#7A756D] ml-1.5">
                        · {sideData.photos.length}{" "}
                        {sideData.photos.length === 1 ? "photo" : "photos"}
                      </span>
                    )}
                  </div>

                  {sideData.photos.length > 0 && (
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                      {sideData.photos.map((photo, idx) => (
                        <div key={photo.id} className="space-y-1">
                          <ReviewThumb
                            src={photo.url}
                            alt={photo.caption || `${label} photo ${idx + 1}`}
                          />
                          {photo.caption && (
                            <p className="text-[11px] text-[#4A453E] truncate">
                              {photo.caption}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {sideData.members.length > 0 && (
                    <ul className="space-y-1.5 text-xs sm:text-sm text-[#5F5F5F]">
                      {sideData.members.map((m) => (
                        <li key={m.id} className="flex items-center gap-2">
                          {m.photoUrl && (
                            <ReviewAvatar
                              src={m.photoUrl}
                              alt={m.name}
                              sizeClass="w-6 h-6 rounded-full"
                            />
                          )}
                          <span>
                            {m.name} ({m.relationship})
                            {m.mustCapture && " — Must capture"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {sideData.notes.trim() && (
                    <p className="text-xs text-[#5F5F5F]">
                      Notes: {sideData.notes}
                    </p>
                  )}
                </div>
              );
            };

            return (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderSideSummary(`${grouped.brideRoleLabel}'s Side`, grouped.bride)}
                  {renderSideSummary(`${grouped.groomRoleLabel}'s Side`, grouped.groom)}
                </div>

                {grouped.sharedMembers.length > 0 && (
                  <p className="text-xs text-[#5F5F5F]">
                    Mutual / Both:{" "}
                    {grouped.sharedMembers
                      .map((m) => `${m.name} (${m.relationship})`)
                      .join(", ")}
                  </p>
                )}
                {grouped.legacyTreePhotoUrl && (
                  <p className="text-xs text-[#B08D57] font-medium">
                    Family tree photo reference attached
                  </p>
                )}
                {grouped.legacyTreeNotes && (
                  <p className="text-xs text-[#5F5F5F]">
                    Notes: {grouped.legacyTreeNotes}
                  </p>
                )}
              </div>
            );
          })()}
          onEdit={() => onEditQuestion(10)}
        />
      </section>

      {/* Chapter 3: The Look and Feel */}
      <section className="mt-10 space-y-4">
        <ChapterHeader title="Chapter 3: The Look and Feel" />
        <ReviewItem
          num={getVisibleQuestionNumber(11, answers)}
          question="How do you want your wedding photographs and films to feel?"
          answer={renderOverlayAnswer(
            11,
            Array.isArray(answers.q11_filmFeel?.selected) &&
              answers.q11_filmFeel.selected.length > 0 ? (
              <div className="space-y-1">
                <div className="font-medium text-[#1A1A1A]">
                  {answers.q11_filmFeel.selected.join(" · ")}
                </div>
                {answers.q11_filmFeel.other && (
                  <div className="text-xs text-[#5F5F5F]">
                    Note: {answers.q11_filmFeel.other}
                  </div>
                )}
              </div>
            ) : typeof answers.q11_filmFeel === "string" && answers.q11_filmFeel ? (
              answers.q11_filmFeel
            ) : (
              "Skipped"
            )
          )}
          onEdit={() => onEditQuestion(11)}
        />

        {isPhaseTwoQuestionnaire(answers) && (
          <ReviewItem
            num={getVisibleQuestionNumber(31, answers)}
            question="Song preferences for your wedding film"
            answer={answers.filmSongPreferences?.trim() || "Not added"}
            onEdit={() => onEditQuestion(31)}
          />
        )}

        <ReviewItem
          num={getVisibleQuestionNumber(12, answers)}
          photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[12] || 0 : 0}
          question="Are there any photographers, films, or Pinterest references you love?"
          answer={
            <div>
              {answers.q12_references.links?.length > 0 && (
                <div className="text-sm text-[#1A1A1A] mb-1">
                  Links: {answers.q12_references.links.join(", ")}
                </div>
              )}
              {isPhaseTwoQuestionnaire(answers) &&
                (answers.q12_references.videoLinks || []).length > 0 && (
                  <div className="text-sm text-[#1A1A1A] mb-1 break-all">
                    Video links: {(answers.q12_references.videoLinks || []).join(", ")}
                  </div>
                )}
              {answers.q12_references.images?.length > 0 && (
                <div className="space-y-1.5 mb-1.5">
                  <div className="text-sm text-[#B08D57] font-medium">
                    ✓ {answers.q12_references.images.length} reference photos attached
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {answers.q12_references.images.slice(0, 6).map((img, i) => (
                      <ReviewThumb
                        key={`${img}_${i}`}
                        src={img}
                        alt={`Visual reference ${i + 1}`}
                      />
                    ))}
                  </div>
                </div>
              )}
              {legacyQuestionnaire && answers.q12_references.notes && (
                <div className="text-sm text-[#5F5F5F]">
                  {answers.q12_references.notes}
                </div>
              )}
              {!answers.q12_references.links?.length &&
                (!isPhaseTwoQuestionnaire(answers) ||
                  !answers.q12_references.videoLinks?.length) &&
                !answers.q12_references.images?.length &&
                (!legacyQuestionnaire || !answers.q12_references.notes) && <span>Skipped</span>}
            </div>
          }
          onEdit={() => onEditQuestion(12)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(13, answers)}
          photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[13] || 0 : 0}
          question="Have you finalised your wedding wardrobe? Share your outfit plans, colour preferences, and styling ideas. Knowing these details helps us plan your photography and films more thoughtfully."
          answer={(() => {
            const groupedWardrobe = getRoleAwareWardrobe(answers);
            const hasAny =
              groupedWardrobe.hasBrideContent ||
              groupedWardrobe.hasGroomContent ||
              Boolean(groupedWardrobe.legacyShared) ||
              Boolean(isPhaseTwoQuestionnaire(answers) && answers.wardrobeEvents?.length);

            if (!hasAny) {
              return <span>Skipped</span>;
            }

            const renderSide = (
              label: string,
              side: typeof groupedWardrobe.bride
            ) => {
              const hasSide =
                Boolean(side.notes.trim()) ||
                side.links.length > 0 ||
                Boolean(side.videoLinks?.length) ||
                side.photos.length > 0;
              if (!hasSide) {
                return (
                  <div className="p-3 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5]">
                    <div className="text-xs font-semibold text-[#8C7043] mb-0.5">
                      {label}
                    </div>
                    <p className="text-xs text-[#7A756D]">Not added yet</p>
                  </div>
                );
              }
              return (
                <div className="p-3 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5] space-y-1.5">
                  <div className="text-xs font-semibold text-[#1A1A1A]">
                    {label}
                  </div>
                  {side.notes.trim() && (
                    <p className="text-sm text-[#5F5F5F] whitespace-pre-wrap">
                      {side.notes}
                    </p>
                  )}
                  {side.links.length > 0 && (
                    <div className="text-xs text-[#1A1A1A] break-all">
                      Links: {side.links.join(", ")}
                    </div>
                  )}
                  {isPhaseTwoQuestionnaire(answers) && Boolean(side.videoLinks?.length) && (
                    <div className="text-xs text-[#1A1A1A] break-all">
                      Video links: {side.videoLinks?.join(", ")}
                    </div>
                  )}
                  {side.photos.length > 0 && (
                    <div className="space-y-1.5 pt-0.5">
                      <div className="text-xs text-[#B08D57] font-medium">
                        ✓ {side.photos.length}{" "}
                        {side.photos.length === 1 ? "photo" : "photos"} attached
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {side.photos.map((imgUrl, idx) => (
                          <ReviewThumb
                            key={`${imgUrl}_${idx}`}
                            src={imgUrl}
                            alt={`${label} reference ${idx + 1}`}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            };

            return (
              <div className="space-y-2.5">
                {groupedWardrobe.legacyShared
                  ? renderSide("Outfit Details", groupedWardrobe.legacyShared)
                  : (
                    <>
                      {renderSide(`${groupedWardrobe.brideRoleLabel}'s wardrobe`, groupedWardrobe.bride)}
                      {renderSide(`${groupedWardrobe.groomRoleLabel}'s wardrobe`, groupedWardrobe.groom)}
                    </>
                  )}
                {isPhaseTwoQuestionnaire(answers) &&
                  Boolean(answers.wardrobeEvents?.length) && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-[#8C7043]">Wardrobe by event</p>
                      {answers.wardrobeEvents!.map((event) => {
                        const brideDetails = event.partnerA || {};
                        const groomDetails = event.partnerB || {};
                        const brideEventPhotoCount = groupedWardrobe.bride.photos.filter(
                          (_, index) =>
                            getWardrobePhotoEvents(groupedWardrobe.bride)[index]
                              .trim().toLocaleLowerCase() === event.name.trim().toLocaleLowerCase()
                        ).length;
                        const groomEventPhotoCount = groupedWardrobe.groom.photos.filter(
                          (_, index) =>
                            getWardrobePhotoEvents(groupedWardrobe.groom)[index]
                              .trim().toLocaleLowerCase() === event.name.trim().toLocaleLowerCase()
                        ).length;
                        const detailsFor = (name: string, details: typeof brideDetails, photoCount: number) => {
                          const lines = [
                            details.designerName ? `Designer: ${details.designerName}` : "",
                            details.designerInstagramUrl ? `Designer Instagram: ${details.designerInstagramUrl}` : "",
                            details.storeName ? `Store: ${details.storeName}` : "",
                            details.storeInstagramUrl ? `Store Instagram: ${details.storeInstagramUrl}` : "",
                            photoCount ? `Outfit photos: ${photoCount}` : "",
                          ].filter(Boolean);
                          return lines.length ? `${name}: ${lines.join(" · ")}` : "";
                        };
                        const eventLines = [
                          detailsFor(p1, brideDetails, brideEventPhotoCount),
                          detailsFor(p2, groomDetails, groomEventPhotoCount),
                        ].filter(Boolean);
                        return (
                          <div key={event.id} className="p-3 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5] space-y-1">
                            <p className="text-xs font-semibold text-[#1A1A1A]">{event.name}</p>
                            {eventLines.length ? (
                              eventLines.map((line) => <p key={line} className="text-xs text-[#5F5F5F] break-all">{line}</p>)
                            ) : (
                              <p className="text-xs text-[#7A756D]">No event details added.</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
              </div>
            );
          })()}
          onEdit={() => onEditQuestion(13)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(14, answers)}
          photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[14] || 0 : 0}
          question="Do you have a wedding decor mood board or any visual references for your celebration?"
          answer={(() => {
            const groupedDecor = getGroupedDecorEvents(answers);
            if (!groupedDecor.hasAnyContent) {
              return <span>Skipped</span>;
            }
            return (
              <div className="space-y-3">
                {groupedDecor.populatedEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-3 rounded-xl bg-white border border-[#EFECE6] space-y-1.5"
                  >
                    <p className="text-xs font-semibold text-[#8C7043]">
                      {ev.name}
                    </p>
                    {ev.links.length > 0 && (
                      <div className="text-sm text-[#1A1A1A] break-all">
                        Links: {ev.links.join(", ")}
                      </div>
                    )}
                    {isPhaseTwoQuestionnaire(answers) &&
                      Boolean(ev.videoLinks?.length) && (
                        <div className="text-sm text-[#1A1A1A] break-all">
                          Video links: {ev.videoLinks?.join(", ")}
                        </div>
                      )}
                    {ev.images.length > 0 && (
                      <div className="space-y-1.5 pt-0.5">
                        <div className="text-xs text-[#B08D57] font-medium">
                          ✓ {ev.images.length}{" "}
                          {ev.images.length === 1 ? "image" : "images"} attached
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {ev.images.slice(0, 6).map((img, i) => (
                            <ReviewThumb
                              key={`${img}_${i}`}
                              src={img}
                              alt={`${ev.name} decor reference ${i + 1}`}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {ev.notes && (
                      <div className="text-sm text-[#5F5F5F] whitespace-pre-wrap">
                        {ev.notes}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}
          onEdit={() => onEditQuestion(14)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(15, answers)}
          question="What tone are you expecting to set for your wedding day"
          answer={renderOverlayAnswer(
            15,
            Array.isArray(answers.q13_tone?.selected) &&
              answers.q13_tone.selected.length > 0 ? (
              <div className="space-y-1">
                <div className="font-medium text-[#1A1A1A]">
                  {answers.q13_tone.selected.join(" · ")}
                </div>
                {answers.q13_tone.other && (
                  <div className="text-xs text-[#5F5F5F]">
                    Note: {answers.q13_tone.other}
                  </div>
                )}
              </div>
            ) : typeof answers.q13_tone === "string" && answers.q13_tone ? (
              answers.q13_tone
            ) : (
              "Skipped"
            )
          )}
          onEdit={() => onEditQuestion(15)}
        />
      </section>

      {/* Chapter 4: Your Day */}
      <section className="mt-10 space-y-4">
        <ChapterHeader title="Chapter 4: Your Day" />
        <ReviewItem
          num={getVisibleQuestionNumber(16, answers)}
          question="What are the moments you are most looking forward to during your wedding?"
          answer={renderOverlayAnswer(
            16,
            [
              ...(answers.q14_moments.selected || []),
              answers.q14_moments.other
                ? `Other: ${answers.q14_moments.other}`
                : null,
            ]
              .filter(Boolean)
              .join(", ") || "Skipped"
          )}
          onEdit={() => onEditQuestion(16)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(17, answers)}
          question={isPhaseTwoQuestionnaire(answers)
            ? "Is there anything you definitely want us to avoid shooting?"
            : "Is there anything you definitely want us to capture or avoid?"}
          answer={renderOverlayAnswer(
            17,
            isPhaseTwoQuestionnaire(answers)
              ? answers.q15_avoidShooting || "Skipped"
              : `Definitely capture: ${answers.q15_captureAvoid.definitelyCapture || "—"}\nPlease avoid: ${answers.q15_captureAvoid.pleaseAvoid || "—"}`
          )}
          onEdit={() => onEditQuestion(17)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(18, answers)}
          question="Please mention your non negotiables in your films and photographs?"
          answer={renderOverlayAnswer(18, answers.q16_nonNegotiables || "Skipped")}
          onEdit={() => onEditQuestion(18)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(19, answers)}
          question="Who do you think is going to be more emotional during wedding?"
          answer={renderOverlayAnswer(19, answers.q17_emotional || "Skipped")}
          onEdit={() => onEditQuestion(19)}
        />
      </section>

      {/* Chapter 5: Working Together */}
      <section className="mt-10 space-y-4">
        <ChapterHeader title="Chapter 5: Working Together" />
        <ReviewItem
          num={getVisibleQuestionNumber(20, answers)}
          question="How versatile are you with the camera?"
          answer={renderOverlayAnswer(20, answers.q18_cameraVersatility || "Skipped")}
          onEdit={() => onEditQuestion(20)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(21, answers)}
          question="What mattered most to you when choosing OAKS Wedding to capture your wedding?"
          answer={renderOverlayAnswer(21, answers.choosingOaks || "Skipped")}
          onEdit={() => onEditQuestion(21)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(22, answers)}
          question="How comfortable are you with being guided or directed during portraits and filming?"
          answer={renderOverlayAnswer(22, answers.q20_guidanceComfort || "Skipped")}
          onEdit={() => onEditQuestion(22)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(23, answers)}
          question="Is there anything that would help you feel more comfortable in front of the camera?"
          answer={renderOverlayAnswer(
            23,
            [
              ...(answers.q21_comfortTips.selected || []),
              answers.q21_comfortTips.notes
                ? `Notes: ${answers.q21_comfortTips.notes}`
                : null,
            ]
              .filter(Boolean)
              .join(", ") || "Skipped"
          )}
          onEdit={() => onEditQuestion(23)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(24, answers)}
          question="What do you hope to feel when you watch your wedding film years from now?"
          answer={renderOverlayAnswer(24, answers.q22_futureFeeling || "Skipped")}
          onEdit={() => onEditQuestion(24)}
        />
        <ReviewItem
          num={getVisibleQuestionNumber(25, answers)}
          question="Who should be our primary point of contact for wedding-related communication and coordination?"
          answer={
            answers.primaryContact?.role ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium text-[#1A1A1A]">
                  {answers.primaryContact.role}
                  {answers.primaryContact.role === "Someone else" &&
                  (answers.primaryContact.side ||
                    answers.primaryContact.designation ||
                    answers.primaryContact.gender)
                    ? ` (${[
                        answers.primaryContact.side,
                        answers.primaryContact.designation || answers.primaryContact.gender,
                      ]
                        .filter(Boolean)
                        .join(" · ")})`
                    : ""}
                </div>
                {(answers.primaryContact.name || answers.primaryContact.phone) && (
                  <div className="text-[#5F5F5F]">
                    {answers.primaryContact.name || "—"}
                    {answers.primaryContact.phone ? ` · ${answers.primaryContact.phone}` : ""}
                  </div>
                )}
              </div>
            ) : (
              "Not provided"
            )
          }
          onEdit={() => onEditQuestion(25)}
        />
      </section>

      {/* One Last Thing */}
      <section className="mt-10 space-y-4">
        <ChapterHeader title="One Last Thing" />
        {!isPhaseTwoQuestionnaire(answers) && (
          <ReviewItem
            num={getVisibleQuestionNumber(26, answers)}
            question="Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?"
            answer={answers.loveStoryNarrative || "Skipped"}
            onEdit={() => onEditQuestion(26)}
          />
        )}
        <ReviewItem
          num={getVisibleQuestionNumber(27, answers)}
          photoProblemCount={photoSendGateActive ? photoSummary.stepIssueCounts[27] || 0 : 0}
          question="Is there anything else you'd like to let us know?"
          answer={(() => {
            const overlay = splitModeEnabled
              ? getLabelledOverlayDisplay(answers, "q23_oneLastThing")
              : null;
            const allImages = isSeparateMode
              ? Array.from(
                  new Set([
                    ...(answers.partnerAnswers?.[activePartner]?.q23_oneLastThing?.images || []),
                  ])
                )
              : Array.from(
                  new Set([
                    ...(answers.q23_oneLastThing.images || []),
                    ...(answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images || []),
                    ...(answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images || []),
                  ])
                );
            return (
              <div>
                {isSeparateMode && overlay ? (
                  <p>
                    {(activePartner === "partnerA"
                      ? overlay.partnerAValue
                      : overlay.partnerBValue) || "Skipped"}
                  </p>
                ) : overlay?.isSplit ? (
                  <div className="space-y-1.5">
                    <div>
                      <span className="font-semibold text-[#1A1A1A]">{p1}:</span>{" "}
                      <span>{overlay.partnerAValue || "—"}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-[#1A1A1A]">{p2}:</span>{" "}
                      <span>{overlay.partnerBValue || "—"}</span>
                    </div>
                  </div>
                ) : (
                  <p>{answers.q23_oneLastThing.notes || "Skipped"}</p>
                )}
                {allImages.length > 0 && (
                  <div className="space-y-1.5 mt-1.5">
                    <p className="text-sm text-[#B08D57] font-medium">
                      ✓ {allImages.length} photos attached
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {allImages.slice(0, 6).map((img, i) => (
                        <ReviewThumb
                          key={`${img}_${i}`}
                          src={img}
                          alt={`Additional photo ${i + 1}`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
          onEdit={() => onEditQuestion(27)}
        />
        {isPhaseTwoQuestionnaire(answers) && (
          <>
            <ChapterHeader title="Chapter 7: Vendor Form" />
            <ReviewItem
              num={getVisibleQuestionNumber(30, answers)}
              question="Wedding vendors"
              answer={
                <div className="space-y-2">
                  {([
                    ["weddingDecorator", "Wedding decorator"],
                    ["weddingPlanner", "Wedding planner"],
                    ["makeupArtist", "Makeup artist"],
                    ["dj", "DJ"],
                    ["florist", "Florist"],
                    ["draper", "Draper"],
                    ["hairStylist", "Hair stylist"],
                    ["socialMediaTeam", "Social media team"],
                    ["caterers", "Caterers"],
                    ["band", "Band"],
                  ] as const).map(([key, label]) => {
                    const vendor = answers.vendorForm?.[key];
                    const details = vendor?.notApplicable
                      ? "Not hired yet / Not applicable"
                      : [
                          vendor?.businessName?.trim(),
                          vendor?.instagramUrl?.trim(),
                          vendor?.contactNumber?.trim(),
                        ].filter(Boolean).join(" · ") || "Not provided";
                    return (
                      <p key={key} className="text-sm">
                        <span className="font-semibold text-[#1A1A1A]">{label}:</span>{" "}
                        <span className="text-[#5F5F5F] break-all">{details}</span>
                      </p>
                    );
                  })}
                </div>
              }
              onEdit={() => onEditQuestion(30)}
            />
          </>
        )}
      </section>

      {/* Missing mandatory questions banner */}
      {hasMissingMandatory && (
        <div className="mt-8 p-4 sm:p-5 rounded-2xl bg-[#FAF7F2] border border-[#E8DFD3] space-y-3">
          <div className="flex items-start gap-2.5 text-[#8C7043]">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-[#B08D57]" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#1A1A1A]">
                {missingMandatorySteps.length === 1
                  ? "1 required question still needs your answer"
                  : `${missingMandatorySteps.length} required questions still need your answers`}
              </p>
              <p className="text-xs sm:text-sm text-[#5F5F5F]">
                Tap a question below to complete it before sending your story.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-7">
            {missingMandatorySteps.map((step) => (
              <button
                key={step}
                type="button"
                onClick={() => onEditQuestion(step)}
                className="px-3 py-1.5 rounded-lg bg-white border border-[#E8DFD3] hover:border-[#1A1A1A] text-xs font-medium text-[#1A1A1A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Question {step}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Friendly Send Failure Recovery Card */}
      {errorMessage && (
        <div
          role="alert"
          className="mt-6 p-5 sm:p-6 rounded-2xl bg-[#FAF7F2] border border-[#E5DDD2] space-y-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-[#B08D57]" />
            <div className="space-y-1">
              <p className="text-base font-semibold text-[#1A1A1A]">
                {errorMessage}
              </p>
              {failureCode && (
                <p className="text-xs text-[#5F5F5F] leading-relaxed">
                  Nothing has been lost. You can try sending again right now, or share a copy of your written answers directly with our studio.
                </p>
              )}
            </div>
          </div>

          {failureCode && (
            <div className="space-y-3 pl-0 sm:pl-8">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleSend()}
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#1A1A1A] hover:bg-[#333333] text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className="w-4 h-4 text-[#E5C687]" />
                  <span>Try again</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowShareBackup((v) => !v)}
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-white hover:bg-[#F5F0E6] border border-[#DFD4C3] text-[#1A1A1A] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Share2 className="w-4 h-4 text-[#8C7043]" />
                  <span>Share my answers with the studio</span>
                </button>
              </div>

              {showShareBackup && (
                <div className="p-3.5 rounded-xl bg-white border border-[#E8DFD3] space-y-2.5">
                  <p className="text-xs text-[#5F5F5F]">
                    Send your complete written answers to {STUDIO_NAME} as an instant backup:
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyBackup()}
                      className="min-h-[40px] px-3 py-2 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-xs font-medium text-[#1A1A1A] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {copiedBackup ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Copied answers</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[#8C7043]" />
                          <span>Copy all text</span>
                        </>
                      )}
                    </button>

                    <a
                      href={whatsappShareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[40px] px-3 py-2 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-xs font-medium text-[#1A1A1A] inline-flex items-center justify-center gap-1.5"
                    >
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                      <span>WhatsApp studio</span>
                    </a>

                    <a
                      href={emailShareUrl}
                      className="min-h-[40px] px-3 py-2 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-xs font-medium text-[#1A1A1A] inline-flex items-center justify-center gap-1.5"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#8C7043]" />
                      <span>Email studio</span>
                    </a>
                  </div>
                </div>
              )}

              <p className="text-[11px] font-mono text-[#8A857D]">
                Error: {failureCode}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Bottom Send Action */}
      <div className="sticky bottom-4 z-20 pt-8 pb-4 bg-white/95 backdrop-blur-xs">
        {isSeparateMode ? (
          myDone && !otherDone ? (
            <div className="p-5 rounded-2xl bg-[#FAF8F5] border border-[#E8DFD3] space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-base font-semibold text-[#1A1A1A]">
                    Your part is saved, {myName}!
                  </p>
                  <p className="text-sm text-[#5F5F5F] leading-relaxed">
                    Waiting for {otherName} to finish their part. Once they tap done,
                    your combined story will be sent to {STUDIO_NAME} automatically.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <InvitePartnerButton
                  resumeToken={resumeToken}
                  partner1={p1}
                  partner2={p2}
                  activePartner={activePartner}
                  invitedAlready={true}
                  onShared={onPartnerInvited}
                />

                {!confirmSendIncomplete ? (
                  <button
                    type="button"
                    disabled={isSubmitting || (photoSendGateActive && isBlockedByGate)}
                    onClick={() => setConfirmSendIncomplete(true)}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-white border border-[#DFD4C3] hover:border-[#1A1A1A] text-sm font-medium text-[#5F5F5F] hover:text-[#1A1A1A] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {photoSendGateActive && isBlockedByGate && photoGateReasonText
                      ? photoGateReasonText
                      : "Send now anyway"}
                  </button>
                ) : (
                  <div className="w-full p-3.5 rounded-xl bg-white border border-amber-200 space-y-2.5">
                    <p className="text-sm font-medium text-[#1A1A1A]">
                      {otherName} hasn&apos;t finished. Send anyway?
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isSubmitting || (photoSendGateActive && isBlockedByGate)}
                        onClick={() =>
                          void handleSend({ submittedIncompletePartner: otherName })
                        }
                        className="px-4 py-2 rounded-xl bg-[#1A1A1A] text-white text-xs font-medium hover:bg-[#333333] cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isSubmitting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B08D57]" />
                            <span>Sending...</span>
                          </>
                        ) : (
                          <span>Yes, send now</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmSendIncomplete(false)}
                        className="px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-[#E8E8E8] text-xs font-medium text-[#4A453E] cursor-pointer"
                      >
                        Keep waiting
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {photoSendGateActive && onlyUploadingPhotos && (
                <div className="px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-900 font-medium flex items-start justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                  <span className="space-y-1">
                    Uploading photos: {photoSummary.blockingUploadedCount} of{" "}
                    {photoSummary.blockingTotalTrackedCount}.
                    <span className="block text-[11px] font-normal leading-relaxed">
                      Keep this page open until your photos finish. If you switch apps or lock your phone, uploads pause and continue when you come back.
                    </span>
                  </span>
                </div>
              )}
              <button
                type="button"
                disabled={isSubmitting || isSavingMyPart || isBlockedByGate}
                onClick={() => void handleDoneWithMyPart()}
                className={`w-full min-h-[58px] py-4 px-6 rounded-2xl font-medium text-[19px] shadow-lg transition-all flex items-center justify-center gap-3 ${
                  isSubmitting || isSavingMyPart || isBlockedByGate
                    ? "bg-[#E8E8E8] text-[#7A756D] cursor-not-allowed"
                    : "bg-[#1A1A1A] hover:bg-[#333333] active:scale-[0.99] text-white cursor-pointer"
                }`}
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-[#B08D57]" />
                    <span>Sending your story to {STUDIO_NAME}...</span>
                  </>
                ) : isSavingMyPart ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-[#B08D57]" />
                    <span>Saving your part...</span>
                  </>
                ) : photoSendGateActive && hasPhotoProblems ? (
                  <span>
                    {onlyUploadingPhotos
                      ? "Send now; we’ll wait for photo uploads"
                      : `Fix ${nonUploadingProblemCount} ${nonUploadingProblemCount === 1 ? "photo" : "photos"} to continue`}
                  </span>
                ) : hasMissingMandatory ? (
                  <span>Complete your required questions</span>
                ) : otherDone ? (
                  <>
                    <Send className="w-5 h-5 text-[#B08D57]" />
                    <span>I&apos;m done · Send to {STUDIO_NAME}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-5 h-5 text-[#B08D57]" />
                    <span>I&apos;m done with my part</span>
                  </>
                )}
              </button>
              {!otherDone && (
                <p className="text-center text-xs text-[#7A756D]">
                  Once {otherName} finishes their part too, your combined answers send automatically.
                </p>
              )}
            </div>
          )
        ) : (
          <div className="space-y-2.5">
            {photoSendGateActive && onlyUploadingPhotos && (
              <div className="px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-900 font-medium flex items-start justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                <span className="space-y-1">
                  Uploading photos: {photoSummary.blockingUploadedCount} of{" "}
                  {photoSummary.blockingTotalTrackedCount}.
                  <span className="block text-[11px] font-normal leading-relaxed">
                    Keep this page open until your photos finish. If you switch apps or lock your phone, uploads pause and continue when you come back.
                  </span>
                </span>
              </div>
            )}
            <button
              type="button"
              disabled={isSubmitting || isBlockedByGate}
              onClick={() => void handleSend()}
              className={`w-full min-h-[58px] py-4 px-6 rounded-2xl font-medium text-[19px] shadow-lg transition-all flex items-center justify-center gap-3 ${
                isSubmitting || isBlockedByGate
                  ? "bg-[#E8E8E8] text-[#7A756D] cursor-not-allowed"
                  : "bg-[#1A1A1A] hover:bg-[#333333] active:scale-[0.99] text-white cursor-pointer"
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin text-[#B08D57]" />
                  <span>Sending your story to {STUDIO_NAME}...</span>
                </>
              ) : photoSendGateActive && hasPhotoProblems ? (
                <span>
                  {onlyUploadingPhotos
                    ? "Send now; we’ll wait for photo uploads"
                    : `Fix ${nonUploadingProblemCount} ${nonUploadingProblemCount === 1 ? "photo" : "photos"} to send`}
                </span>
              ) : hasMissingMandatory ? (
                <span>Complete required questions to send</span>
              ) : (
                <>
                  <Send className="w-5 h-5 text-[#B08D57]" />
                  <span>Send to {STUDIO_NAME}</span>
                </>
              )}
            </button>

          </div>
        )}
      </div>
    </div>
  );
};

const ChapterHeader: React.FC<{ title: string }> = ({ title }) => (
  <div className="pt-4 pb-2 border-b border-[#E8E8E8] flex items-center gap-3">
    <div
      className="w-2.5 h-2.5 rounded-full"
      style={{ backgroundColor: ACCENT_COLOR }}
    />
    <h2 className="text-xs sm:text-sm uppercase tracking-widest font-semibold text-[#1A1A1A]">
      {title}
    </h2>
  </div>
);

interface ReviewItemProps {
  num: number;
  question: string;
  answer: React.ReactNode;
  onEdit: () => void;
  photoProblemCount?: number;
}

const ReviewItem: React.FC<ReviewItemProps> = ({
  num,
  question,
  answer,
  onEdit,
  photoProblemCount = 0,
}) => {
  return (
    <div
      className={`p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row sm:items-start justify-between gap-3 group transition-colors ${
        photoProblemCount > 0
          ? "bg-[#FFFDFB] border-2 border-red-200 hover:border-red-300"
          : "bg-[#FAFAFA] border border-[#E8E8E8] hover:border-[#1A1A1A]/30"
      }`}
    >
      <div className="flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs uppercase tracking-wider font-semibold text-[#5F5F5F]">
            Question {num}
          </span>
          {photoProblemCount > 0 && (
            <span
              data-testid={`review-item-photo-badge-${num}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-semibold"
            >
              <AlertCircle className="w-3 h-3" />
              <span>
                {photoProblemCount === 1
                  ? "1 photo issue"
                  : `${photoProblemCount} photo issues`}
              </span>
            </span>
          )}
        </div>
        <h3 className="font-lora text-[17px] sm:text-[19px] text-[#1A1A1A] font-normal leading-snug">
          {question}
        </h3>
        <div className="text-[16px] text-[#5F5F5F] leading-relaxed whitespace-pre-line pt-1">
          {answer}
        </div>
      </div>

      <button
        type="button"
        onClick={onEdit}
        className="self-end sm:self-start shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E8E8E8] hover:border-[#1A1A1A] text-xs sm:text-sm font-medium text-[#1A1A1A] transition-colors shadow-2xs"
        aria-label={`Edit question ${num}`}
      >
        <Edit3 className="w-3.5 h-3.5 text-[#B08D57]" />
        <span>Edit</span>
      </button>
    </div>
  );
};

function isRenderablePhotoSrc(src: string | undefined | null): src is string {
  return Boolean(
    src &&
      (src.startsWith("blob:") ||
        src.startsWith("http://") ||
        src.startsWith("https://") ||
        src.startsWith("data:image/"))
  );
}

const ReviewThumb: React.FC<{ src: string; alt: string }> = ({ src, alt }) => {
  const uploadEntry = usePhotoUploadStatus(src);
  const previewSrc = getPhotoPreviewSrc(src);

  return (
    <div className="relative w-full aspect-4/3 rounded-lg overflow-hidden border border-[#E8E8E8] bg-[#FAF8F5]">
      {isRenderablePhotoSrc(previewSrc) ? (
        <img src={previewSrc} alt={alt} className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-0.5 text-[#7A756D] px-1">
          <CloudCheck className="w-4 h-4 text-[#B08D57]" />
          <span className="text-[10px] font-medium">Saved</span>
        </div>
      )}

      {uploadEntry?.status === "uploading" && (
        <div className="absolute inset-x-0 bottom-0 bg-[#1A1A1A]/75 text-white px-1.5 py-0.5 flex items-center justify-between text-[10px] tabular-nums">
          <Loader2 className="w-2.5 h-2.5 animate-spin text-[#E5C687]" />
          <span>{uploadEntry.progress}%</span>
        </div>
      )}

      {uploadEntry?.status === "error" && (
        <button
          type="button"
          onClick={() => {
            void retryBackgroundPhotoUpload(src).catch(() => {});
          }}
          className="absolute inset-0 bg-[#1A1A1A]/70 text-white flex flex-col items-center justify-center gap-1 text-[10px] font-semibold cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Retry</span>
        </button>
      )}
    </div>
  );
};

const ReviewAvatar: React.FC<{
  src: string;
  alt: string;
  sizeClass?: string;
}> = ({ src, alt, sizeClass = "w-8 h-8 rounded-full" }) => {
  usePhotoUploadStatus(src);
  const previewSrc = getPhotoPreviewSrc(src);

  if (isRenderablePhotoSrc(previewSrc)) {
    return (
      <img
        src={previewSrc}
        alt={alt}
        className={`${sizeClass} object-cover border border-[#E8E8E8] shrink-0`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} bg-[#FAF8F5] border border-[#E8E8E8] flex items-center justify-center text-[#B08D57] shrink-0`}
      title="Saved photo"
    >
      <User className="w-3.5 h-3.5" />
    </div>
  );
};
