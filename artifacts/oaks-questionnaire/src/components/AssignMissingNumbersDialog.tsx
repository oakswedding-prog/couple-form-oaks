/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from "react";
import { AlertTriangle, Check, RefreshCw, X } from "lucide-react";
import type { RenumberPreview } from "../lib/submissionNumbering.ts";

interface AssignMissingNumbersDialogProps {
  open: boolean;
  preview: RenumberPreview | null;
  isLoading: boolean;
  isApplying: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose: () => void;
  onApply: () => void;
}

function numberLabel(value: string | null): string {
  return value || "Unnumbered";
}

export const AssignMissingNumbersDialog: React.FC<
  AssignMissingNumbersDialogProps
> = ({
  open,
  preview,
  isLoading,
  isApplying,
  error,
  onRefresh,
  onClose,
  onApply,
}) => {
  if (!open) return null;
  const hasChanges = Boolean(preview?.changes.length);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isApplying) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="assign-missing-numbers-title"
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E5DDD2] bg-white shadow-2xl"
      >
        <header className="flex items-start justify-between border-b border-[#F0EBE1] p-5 sm:p-6">
          <div className="space-y-1">
            <h2
              id="assign-missing-numbers-title"
              className="font-cormorant text-2xl font-semibold text-[#1A1A1A]"
            >
              Preview submission numbers
            </h2>
            <p className="text-sm text-[#5F5F5F]">
              Review every change before applying it. This does not send email or change couple answers.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            aria-label="Close numbering preview"
            className="rounded-lg p-1.5 text-[#7A756D] hover:bg-[#FAF7F2] disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
          {isLoading && (
            <div className="flex items-center gap-2 rounded-xl bg-[#FAF7F2] p-4 text-sm text-[#5F5F5F]">
              <RefreshCw className="h-4 w-4 animate-spin text-[#8C7043]" />
              Preparing a fresh preview…
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {preview && (
            <>
              <p className="text-xs text-[#5F5F5F]">
                {preview.changes.length
                  ? `${preview.changes.length} record${preview.changes.length === 1 ? "" : "s"} will change across ${preview.submissionCount} numbered submissions.`
                  : `${preview.submissionCount} submissions checked. The numbering is already correct.`}
              </p>
              {hasChanges && (
                <div className="overflow-hidden rounded-xl border border-[#E5DDD2]">
                  <div className="max-h-[45dvh] overflow-auto">
                    <table className="w-full min-w-[520px] text-left text-xs">
                      <thead className="sticky top-0 bg-[#FAF7F2] text-[#5F5F5F]">
                        <tr>
                          <th className="px-3 py-2.5 font-semibold">Couple</th>
                          <th className="px-3 py-2.5 font-semibold">Current</th>
                          <th className="px-3 py-2.5 font-semibold">After applying</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EBE1]">
                        {preview.changes.map((change) => (
                          <tr key={change.id}>
                            <td className="px-3 py-2.5 font-medium text-[#1A1A1A]">
                              {change.partner1} &amp; {change.partner2}
                            </td>
                            <td className="px-3 py-2.5 text-[#7A756D]">
                              {numberLabel(change.fromDisplayId)}
                            </td>
                            <td className="px-3 py-2.5 font-semibold text-[#5C492A]">
                              {numberLabel(change.toDisplayId)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {hasChanges && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                  Applying this preview updates all listed numbers atomically. If a record changes before confirmation, the service rejects this preview and no numbers are changed.
                </p>
              )}
            </>
          )}
        </div>

        <footer className="flex flex-wrap justify-end gap-2 border-t border-[#F0EBE1] p-4 sm:p-5">
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="rounded-xl border border-[#E5DDD2] px-4 py-2.5 text-sm text-[#5F5F5F] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isApplying}
            className="inline-flex items-center gap-2 rounded-xl border border-[#D8C8AE] bg-[#FAF7F2] px-4 py-2.5 text-sm font-semibold text-[#5C492A] disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            Refresh preview
          </button>
          {hasChanges && (
            <button
              type="button"
              onClick={onApply}
              disabled={isLoading || isApplying}
              className="inline-flex items-center gap-2 rounded-xl bg-[#1A1A1A] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {isApplying ? "Applying…" : "Apply these numbers"}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
};
