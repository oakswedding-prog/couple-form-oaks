/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Mail,
  MessageCircle,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  STUDIO_CONTACT_EMAIL,
  STUDIO_CONTACT_WHATSAPP,
  STUDIO_NAME,
} from "../constants.ts";
import { getActiveCoupleSession } from "../lib/coupleSession.ts";
import { logSubmissionError } from "../lib/errorLogger.ts";
import {
  removeBackgroundPhotoEntry,
  retryBackgroundPhotoUpload,
  startBackgroundPhotoUpload,
  usePhotoIndexedDbUnavailable,
} from "../lib/photoUploadManager.ts";
import { validatePhotoFileWithDetails } from "../utils/imageCompressor.ts";
import {
  getUploadCategoryForIssue,
  type PhotoIssue,
  type PhotoIssuesSummary,
  type PhotoIssueTarget,
} from "../utils/photoIssues.ts";

interface ReviewPhotoIssuesPanelProps {
  coupleName: string;
  totalPhotoCount: number;
  summary: PhotoIssuesSummary;
  onReplacePhoto: (issue: PhotoIssue, newToken: string) => void;
  onRemovePhoto: (issue: PhotoIssue) => void;
  onGoToIssue: (target: PhotoIssueTarget) => void;
}

export const ReviewPhotoIssuesPanel: React.FC<ReviewPhotoIssuesPanelProps> = ({
  coupleName,
  totalPhotoCount,
  summary,
  onReplacePhoto,
  onRemovePhoto,
  onGoToIssue,
}) => {
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingIssue, setReplacingIssue] = useState<PhotoIssue | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showHelpDetails, setShowHelpDetails] = useState(false);
  const idbUnavailable = usePhotoIndexedDbUnavailable();

  const {
    blockingIssues,
    blockingUploading,
    partnerWaitingIssues,
    optionalIssues,
  } = summary;

  const shortRefCode = (
    getActiveCoupleSession()?.submissionId || "DRAFT"
  )
    .slice(-6)
    .toUpperCase();

  const helpMessage = `Hi ${STUDIO_NAME} team, this is ${coupleName} (Ref: ${shortRefCode}). I need a little help uploading photos in the wedding questionnaire.`;
  const whatsappClean = STUDIO_CONTACT_WHATSAPP.replace(/[^\d]/g, "");
  const hasWhatsapp = whatsappClean.length >= 7;
  const hasEmail = STUDIO_CONTACT_EMAIL.trim().length > 3;

  const handleRetry = async (issue: PhotoIssue) => {
    if (!issue.photoValue) return;
    setActionError(null);
    setRetryingId(issue.id);
    try {
      await retryBackgroundPhotoUpload(issue.photoValue);
    } catch {
      setActionError(
        `We couldn't upload "${issue.label}" just now. Please check your connection, try again, or replace the photo.`
      );
    } finally {
      setRetryingId(null);
    }
  };

  const handleTriggerReplace = (issue: PhotoIssue) => {
    setActionError(null);
    setReplacingIssue(issue);
    replaceInputRef.current?.click();
  };

  const handleReplaceSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const targetIssue = replacingIssue;
    const file = e.target.files?.[0];
    if (replaceInputRef.current) replaceInputRef.current.value = "";
    setReplacingIssue(null);
    if (!targetIssue || !file) return;

    const check = validatePhotoFileWithDetails(file);
    if (!check.ok) {
      setActionError(check.message);
      void logSubmissionError({
        step: `review_photo_reject_q${targetIssue.stepNumber}`,
        error: { code: check.reasonCode, message: check.reasonCode },
        photoCount: totalPhotoCount,
      });
      return;
    }

    const category = getUploadCategoryForIssue(targetIssue);
    const newToken = startBackgroundPhotoUpload(file, category);
    if (targetIssue.photoValue) {
      removeBackgroundPhotoEntry(targetIssue.photoValue);
    }
    onReplacePhoto(targetIssue, newToken);
    setActionError(null);
  };

  const handleRemove = (issue: PhotoIssue) => {
    setActionError(null);
    if (issue.photoValue) {
      removeBackgroundPhotoEntry(issue.photoValue);
    }
    onRemovePhoto(issue);
  };

  if (
    blockingIssues.length === 0 &&
    partnerWaitingIssues.length === 0 &&
    optionalIssues.length === 0
  ) {
    return (
      <div
        data-testid="review-photos-ready"
        className="mt-6 flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-[#ECFDF5] border border-[#A7F3D0] text-sm text-[#065F46]"
      >
        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        <span className="font-medium">All your photos are ready</span>
      </div>
    );
  }

  return (
    <section
      data-testid="review-photo-issues-panel"
      aria-label="Photos needing attention"
      className={`mt-6 rounded-2xl p-4 sm:p-5 space-y-4 shadow-2xs ${
        blockingIssues.length > 0
          ? "border border-red-200 bg-[#FFFDFB]"
          : "border border-amber-200 bg-amber-50/60"
      }`}
    >
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        onChange={handleReplaceSelect}
        className="hidden"
      />

      {blockingIssues.length > 0 ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                <h2 className="font-lora text-xl text-[#1A1A1A] font-medium">
                  A few photos need your attention
                </h2>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800 tabular-nums">
                  {blockingIssues.length}{" "}
                  {blockingIssues.length === 1 ? "issue" : "issues"}
                </span>
              </div>
              <p className="text-sm text-[#5F5F5F]">
                To send your questionnaire, please fix the photos below. It only
                takes a moment.
              </p>
            </div>
          </div>

          {idbUnavailable && blockingUploading.length > 0 && (
            <div className="px-3.5 py-2.5 rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] text-xs text-[#5C492A]">
              Please keep this page open until your photos finish uploading.
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-red-200 bg-red-50 text-xs sm:text-sm text-red-900"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                aria-label="Dismiss error message"
                className="p-1 text-red-700 hover:text-red-950 shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="space-y-2.5">
            {blockingIssues.map((issue) => {
              const isUploading = issue.type === "uploading";
              const isRetrying = retryingId === issue.id;
              return (
                <div
                  key={issue.id}
                  data-testid={`photo-issue-row-${issue.id}`}
                  className={`p-3 rounded-xl border bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isUploading
                      ? "border-amber-200 bg-amber-50/30"
                      : "border-red-200"
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {issue.thumbnailUrl ? (
                      <img
                        src={issue.thumbnailUrl}
                        alt={issue.label}
                        className={`w-12 h-12 rounded-lg object-cover shrink-0 ${
                          isUploading
                            ? "border border-amber-300"
                            : "border-2 border-red-400"
                        }`}
                      />
                    ) : (
                      <div
                        className={`w-12 h-12 rounded-lg flex items-center justify-center shrink-0 ${
                          isUploading
                            ? "bg-amber-50 border border-amber-200 text-amber-700"
                            : "bg-red-50 border border-red-200 text-red-600"
                        }`}
                      >
                        {isUploading ? (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                          <ImageIcon className="w-5 h-5" />
                        )}
                      </div>
                    )}

                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold text-[#8C7043]">
                        {issue.questionLabel}
                      </div>
                      <div className="text-sm font-semibold text-[#1A1A1A] truncate">
                        {issue.label}
                      </div>
                      <div
                        className={`text-xs leading-snug ${
                          isUploading ? "text-amber-800" : "text-red-700"
                        }`}
                      >
                        {issue.reason}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {issue.canRetry && (
                      <button
                        type="button"
                        disabled={isRetrying}
                        onClick={() => void handleRetry(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#1A1A1A] hover:bg-[#333333] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{isRetrying ? "Retrying…" : "Try again"}</span>
                      </button>
                    )}

                    {issue.canReplace && (
                      <button
                        type="button"
                        onClick={() => handleTriggerReplace(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-[#1A1A1A] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Upload className="w-3 h-3 text-[#8C7043]" />
                        <span>Replace photo</span>
                      </button>
                    )}

                    {issue.canRemove && (
                      <button
                        type="button"
                        onClick={() => handleRemove(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-red-50 border border-red-200 text-red-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onGoToIssue(issue.target)}
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF8F5] border border-[#E5DDD2] text-[#1A1A1A] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>Go to this question</span>
                      <ArrowRight className="w-3 h-3 text-[#8C7043]" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div
          data-testid="review-photos-ready"
          className={`flex items-center gap-2.5 text-sm ${
            optionalIssues.length > 0 ? "text-amber-900" : "text-[#065F46]"
          }`}
        >
          {optionalIssues.length > 0 ? (
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <span className="font-medium">
            {optionalIssues.length > 0
              ? "No selected photo uploads need attention. Family-tree uploads are optional."
              : "All your photos are ready"}
          </span>
        </div>
      )}

      {optionalIssues.length > 0 && (
        <div className="space-y-2.5">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-amber-950">
              Optional family-tree uploads
            </h3>
            <p className="text-xs text-amber-900">
              These uploads do not block sending. If one is unfinished, it may
              be left out of the submission.
            </p>
          </div>
          {actionError && blockingIssues.length === 0 && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
              {actionError}
            </div>
          )}
          <div className="space-y-2">
            {optionalIssues.map((issue) => {
              const isRetrying = retryingId === issue.id;
              return (
                <div
                  key={issue.id}
                  className="rounded-xl border border-amber-200 bg-white/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#1A1A1A]">{issue.label}</p>
                    <p className="mt-0.5 text-xs text-[#6A655D]">{issue.reason}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {issue.canRetry && (
                      <button
                        type="button"
                        disabled={isRetrying}
                        onClick={() => void handleRetry(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-[#1A1A1A] text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                      >
                        <RotateCcw className={`w-3 h-3 ${isRetrying ? "animate-spin" : ""}`} />
                        <span>{isRetrying ? "Retrying…" : "Retry"}</span>
                      </button>
                    )}
                    {issue.canReplace && (
                      <button
                        type="button"
                        onClick={() => handleTriggerReplace(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-[#1A1A1A] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Upload className="w-3 h-3 text-[#8C7043]" />
                        <span>Replace photo</span>
                      </button>
                    )}
                    {issue.canRemove && (
                      <button
                        type="button"
                        onClick={() => handleRemove(issue)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-red-50 border border-red-200 text-red-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onGoToIssue(issue.target)}
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF8F5] border border-[#E5DDD2] text-[#1A1A1A] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>Go to Q10</span>
                      <ArrowRight className="w-3 h-3 text-[#8C7043]" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Partner's own issues in Separate mode (informational only — never blocks this person) */}
      {partnerWaitingIssues.length > 0 && (
        <div className="pt-2 border-t border-[#EFECE6] space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#7A756D]">
            <Clock className="w-3.5 h-3.5 text-[#8C7043]" />
            <span>
              Waiting for{" "}
              {partnerWaitingIssues[0].waitingForPartnerName || "your partner"} (
              {partnerWaitingIssues.length}{" "}
              {partnerWaitingIssues.length === 1 ? "photo" : "photos"}) — this
              won&apos;t block your part
            </span>
          </div>
          <ul className="space-y-1 pl-5 text-xs text-[#6A655D] list-disc">
            {partnerWaitingIssues.map((issue) => (
              <li key={issue.id}>
                <span className="font-medium text-[#4A453E]">{issue.label}</span>:{" "}
                {issue.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Need help? footer */}
      {blockingIssues.length > 0 && (
        <div className="pt-2 border-t border-[#EFECE6] flex flex-wrap items-center justify-between gap-2 text-xs text-[#5F5F5F]">
          <button
            type="button"
            onClick={() => setShowHelpDetails((prev) => !prev)}
            className="inline-flex items-center gap-1.5 font-medium text-[#8C7043] hover:text-[#1A1A1A] cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Need help?</span>
          </button>

          {showHelpDetails && (
            <div className="w-full pt-1.5 flex flex-wrap items-center gap-2">
              {hasWhatsapp && (
                <a
                  href={`https://wa.me/${whatsappClean}?text=${encodeURIComponent(helpMessage)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-xs font-medium text-[#1A1A1A]"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Message studio on WhatsApp (Ref {shortRefCode})</span>
                </a>
              )}
              {hasEmail && (
                <a
                  href={`mailto:${STUDIO_CONTACT_EMAIL.trim()}?subject=${encodeURIComponent(
                    `${STUDIO_NAME} Photo Upload Help — ${coupleName} (${shortRefCode})`
                  )}&body=${encodeURIComponent(helpMessage)}`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FAF8F5] hover:bg-[#F2ECE1] border border-[#E5DDD2] text-xs font-medium text-[#1A1A1A]"
                >
                  <Mail className="w-3.5 h-3.5 text-[#8C7043]" />
                  <span>Email studio (Ref {shortRefCode})</span>
                </a>
              )}
              {!hasWhatsapp && !hasEmail && (
                <span className="text-xs text-[#5F5F5F]">
                  Please contact the studio. (Ref: {shortRefCode})
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
