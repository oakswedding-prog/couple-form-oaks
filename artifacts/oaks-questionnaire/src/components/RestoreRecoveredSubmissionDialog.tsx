/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect } from "react";
import { RotateCcw, X } from "lucide-react";
import type { SubmissionRecord } from "../types/questionnaire.ts";

interface RestoreRecoveredSubmissionDialogProps {
  submission: SubmissionRecord | null;
  isRestoring: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const RestoreRecoveredSubmissionDialog: React.FC<
  RestoreRecoveredSubmissionDialogProps
> = ({ submission, isRestoring, error, onCancel, onConfirm }) => {
  useEffect(() => {
    if (!submission || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isRestoring) onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [submission, isRestoring, onCancel]);

  if (!submission) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isRestoring) onCancel();
      }}
    >
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="restore-recovered-submission-title"
        aria-describedby="restore-recovered-submission-description"
        className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between">
          <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#E8DFD3] bg-[#FAF7F2] text-[#8C7043]">
            <RotateCcw className="h-6 w-6" />
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isRestoring}
            className="rounded-lg p-1.5 text-[#7A756D] hover:bg-[#FAF7F2] hover:text-[#1A1A1A] disabled:opacity-50"
            aria-label="Cancel restore"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-1.5">
          <h2
            id="restore-recovered-submission-title"
            className="font-cormorant text-2xl font-semibold text-[#1A1A1A]"
          >
            Return to Missing or Unfinished?
          </h2>
          <p
            id="restore-recovered-submission-description"
            className="text-sm leading-relaxed text-[#5F5F5F]"
          >
            This removes the recovered submission row for{" "}
            <strong className="text-[#1A1A1A]">
              {submission.partner1} &amp; {submission.partner2}
            </strong>{" "}
            and returns its original draft to Missing or Unfinished. The server
            checks the saved answers and every linked photo before changing anything.
            If a photo is missing, the restore stops without changing the submission
            or draft. The resume link is reactivated for 90 days. If this row has a
            number, later numbers may shift to close the gap. No email will be sent.
          </p>
        </div>

        {error && (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs text-red-800">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-[#F0EBE1] pt-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isRestoring}
            className="rounded-xl border border-[#E5DDD2] px-4 py-2.5 text-sm text-[#5F5F5F] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isRestoring}
            className="inline-flex items-center gap-2 rounded-xl bg-[#1A1A1A] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
          >
            <RotateCcw className="h-4 w-4" />
            {isRestoring ? "Restoring…" : "Return to unfinished"}
          </button>
        </div>
      </section>
    </div>
  );
};
