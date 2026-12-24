/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from "react";
import type {
  VendorFormEntry,
  VendorKey,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import { isValidWebUrl } from "../utils/webLinks.ts";

interface VendorFormQuestionProps {
  value: QuestionnaireAnswers["vendorForm"];
  onChange: (value: QuestionnaireAnswers["vendorForm"]) => void;
}

const VENDORS: { key: VendorKey; label: string }[] = [
  { key: "weddingDecorator", label: "Wedding decorator" },
  { key: "weddingPlanner", label: "Wedding planner" },
  { key: "makeupArtist", label: "Makeup artist" },
  { key: "dj", label: "DJ" },
  { key: "florist", label: "Florist" },
  { key: "draper", label: "Draper" },
  { key: "hairStylist", label: "Hair stylist" },
  { key: "socialMediaTeam", label: "Social media team" },
  { key: "caterers", label: "Caterers" },
  { key: "band", label: "Band" },
];

export const VendorFormQuestion: React.FC<VendorFormQuestionProps> = ({
  value,
  onChange,
}) => {
  const updateVendor = (key: VendorKey, patch: Partial<VendorFormEntry>) => {
    onChange({
      ...value,
      [key]: { ...(value?.[key] || {}), ...patch },
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-[#1A1A1A]">Wedding vendors</h2>
        <p className="mt-1 text-sm text-[#6B655D]">
          Add details for any vendors you have booked. You can leave any vendor blank.
        </p>
      </div>
      {VENDORS.map(({ key, label }) => {
        const entry = value?.[key] || {};
        const disabled = Boolean(entry.notApplicable);
        const invalidInstagram = Boolean(
          entry.instagramUrl?.trim() && !isValidWebUrl(entry.instagramUrl)
        );
        return (
          <section
            key={key}
            className="p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl space-y-3"
            aria-labelledby={`vendor-${key}-heading`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={`vendor-${key}-heading`} className="font-semibold text-[#1A1A1A]">
                {label}
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor={`vendor-${key}-name`} className="block text-xs font-medium text-[#5F5F5F]">
                  Vendor or business name
                </label>
                <input
                  id={`vendor-${key}-name`}
                  type="text"
                  value={entry.businessName || ""}
                  disabled={disabled}
                  onChange={(event) => updateVendor(key, { businessName: event.target.value })}
                  className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl disabled:bg-[#F2EFE9] disabled:text-[#8A847C]"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`vendor-${key}-instagram`} className="block text-xs font-medium text-[#5F5F5F]">
                  Instagram link
                </label>
                <input
                  id={`vendor-${key}-instagram`}
                  type="url"
                  value={entry.instagramUrl || ""}
                  disabled={disabled}
                  onChange={(event) => updateVendor(key, { instagramUrl: event.target.value })}
                  placeholder="https://instagram.com/..."
                  aria-invalid={invalidInstagram || undefined}
                  className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl disabled:bg-[#F2EFE9] disabled:text-[#8A847C]"
                />
                {invalidInstagram && (
                  <p className="text-xs text-red-700" role="alert">Enter a valid web address.</p>
                )}
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label htmlFor={`vendor-${key}-phone`} className="block text-xs font-medium text-[#5F5F5F]">
                  Contact number
                </label>
                <input
                  id={`vendor-${key}-phone`}
                  type="tel"
                  value={entry.contactNumber || ""}
                  disabled={disabled}
                  onChange={(event) => updateVendor(key, { contactNumber: event.target.value })}
                  className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl disabled:bg-[#F2EFE9] disabled:text-[#8A847C]"
                />
              </div>
            </div>
            <label className="inline-flex min-h-[40px] items-center gap-2 text-sm text-[#4A453E]">
              <input
                type="checkbox"
                checked={Boolean(entry.notApplicable)}
                onChange={(event) => updateVendor(key, { notApplicable: event.target.checked })}
                className="h-4 w-4 accent-[#8C7043]"
              />
              Not hired yet / Not applicable
            </label>
          </section>
        );
      })}
    </div>
  );
};
