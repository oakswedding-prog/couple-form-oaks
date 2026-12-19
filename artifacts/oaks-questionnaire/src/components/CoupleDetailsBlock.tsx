import React from "react";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import {
  buildFullResponseDetails,
  formatFullResponseTimestamp,
} from "../utils/fullResponseDetails.ts";

export function CoupleDetailsBlock({
  submission,
}: {
  submission: SubmissionRecord;
}) {
  const details = buildFullResponseDetails(submission);

  return (
    <section
      className="rounded-2xl border border-[#E5DDD2] bg-white p-4 sm:p-5 shadow-2xs"
      data-testid="couple-details-block"
    >
      <h3 className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
        Couple details
      </h3>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {details.rows.map((row) => (
          <div
            key={row.label}
            className="min-w-0 rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] px-3 py-2.5"
          >
            <p className="text-[11px] font-medium text-[#7A756D]">{row.label}</p>
            <p className="mt-0.5 break-words text-sm font-medium text-[#1A1A1A]">
              {row.value}
            </p>
          </div>
        ))}
      </div>

      {details.fillMode === "separate" && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {details.partners.map((partner) => (
            <div
              key={partner.slot}
              className="rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] px-3 py-2.5"
              data-testid={`partner-progress-${partner.slot}`}
            >
              <p className="text-sm font-semibold text-[#1A1A1A]">
                {partner.label} · {partner.role}
              </p>
              <p className="mt-0.5 text-sm text-[#4A453E]">{partner.name}</p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#7A756D]">
                <span>Progress: {partner.completion}</span>
                <span>
                  Last saved: {formatFullResponseTimestamp(partner.lastSavedAt)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
