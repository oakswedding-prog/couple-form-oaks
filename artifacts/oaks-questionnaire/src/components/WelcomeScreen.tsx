/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from "react";
import { ArrowRight, Lock, Smartphone, Users } from "lucide-react";
import { STUDIO_NAME, STUDIO_LOGO_URL } from "../constants.ts";
import type {
  FillMode,
  PartnerRole,
  PartnerRoleAssignments,
  PartnerRoleLabels,
  PartnerSlot,
} from "../types/questionnaire.ts";

interface WelcomeScreenProps {
  partner1: string;
  partner2: string;
  partnerRoles?: PartnerRoleAssignments;
  partnerRoleLabels?: PartnerRoleLabels;
  weddingDate: string;
  phone: string;
  email: string;
  onPartner1Change: (name: string) => void;
  onPartner2Change: (name: string) => void;
  onPartnerRoleChange: (slot: PartnerSlot, role: PartnerRole) => void;
  onPartnerRoleLabelChange: (slot: PartnerSlot, label: string) => void;
  onWeddingDateChange: (date: string) => void;
  onPhoneChange: (phone: string) => void;
  onEmailChange: (email: string) => void;
  onOpenAdmin: () => void;
  onBegin: () => void;
  hasSavedProgress: boolean;
  savedStep: number;
  savedTotalSteps?: number;
  onResume: () => void;
  splitModeEnabled?: boolean;
  fillMode?: FillMode;
  activePartner?: PartnerSlot;
  onFillModeChange?: (mode: FillMode) => void;
  onActivePartnerChange?: (slot: PartnerSlot) => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  partner1,
  partner2,
  partnerRoles,
  partnerRoleLabels,
  weddingDate,
  phone,
  email,
  onPartner1Change,
  onPartner2Change,
  onPartnerRoleChange,
  onPartnerRoleLabelChange,
  onWeddingDateChange,
  onPhoneChange,
  onEmailChange,
  onOpenAdmin,
  onBegin,
  hasSavedProgress,
  savedStep,
  savedTotalSteps = 27,
  onResume,
  splitModeEnabled = false,
  fillMode = "together",
  activePartner = "partnerA",
  onFillModeChange,
  onActivePartnerChange,
}) => {
  const hasNames = partner1.trim().length > 0 && partner2.trim().length > 0;
  const hasWeddingDate = weddingDate.trim().length > 0;
  const hasContact = phone.trim().length > 0 || email.trim().length > 0;
  const preserveLegacyRoleDefaults =
    hasSavedProgress && !partnerRoles?.partnerA && !partnerRoles?.partnerB;
  const roleForSlot = (slot: PartnerSlot): PartnerRole | undefined =>
    partnerRoles?.[slot] ??
    (preserveLegacyRoleDefaults ? (slot === "partnerA" ? "Bride" : "Groom") : undefined);
  const roleLabelForSlot = (slot: PartnerSlot) =>
    partnerRoleLabels?.[slot]?.trim() || "Other";
  const roleIsReady = (slot: PartnerSlot) => {
    const role = roleForSlot(slot);
    return Boolean(role && (role !== "Other" || roleLabelForSlot(slot) !== "Other"));
  };
  const isReady =
    hasNames &&
    hasWeddingDate &&
    hasContact &&
    roleIsReady("partnerA") &&
    roleIsReady("partnerB");
  const roleProfiles = [
    {
      slot: "partnerA" as const,
      name: partner1,
      onNameChange: onPartner1Change,
      nameId: "partner1-input",
      placeholder: "e.g. Maya",
    },
    {
      slot: "partnerB" as const,
      name: partner2,
      onNameChange: onPartner2Change,
      nameId: "partner2-input",
      placeholder: "e.g. Leo",
    },
  ].sort((left, right) =>
    left.slot === activePartner ? -1 : right.slot === activePartner ? 1 : 0
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isReady) {
      onBegin();
    }
  };

  return (
    <div className="relative min-h-[100dvh] bg-white flex flex-col justify-between px-5 py-8 sm:py-12 safe-bottom safe-top max-w-[620px] mx-auto">
      {/* Subtle Admin Button in Top-Right Corner */}
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6 z-10">
        <button
          type="button"
          onClick={onOpenAdmin}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-sans text-[#7A756D]/70 hover:text-[#1A1A1A] hover:bg-[#FAF7F2] transition-colors cursor-pointer border border-transparent hover:border-[#E8DFD3]"
          title="Studio Admin"
        >
          <Lock className="w-3.5 h-3.5 text-[#9A7B4F]" />
          <span className="tracking-wider uppercase text-[10px] font-medium">Admin</span>
        </button>
      </div>

      {/* Studio Brand Header - OAKS logo only with responsive size */}
      <div className="flex flex-col items-center text-center pt-3 sm:pt-6 mb-6 sm:mb-8">
        <img
          src={
            STUDIO_LOGO_URL ||
            "https://res.cloudinary.com/pcodbmuo/image/upload/v1792483927/Black_OAKS_uctgsb.webp"
          }
          alt={STUDIO_NAME}
          className="h-14 sm:h-18 md:h-20 w-auto max-w-[190px] sm:max-w-[240px] md:max-w-[280px] object-contain mx-auto"
        />
      </div>

      {/* Main Content Area */}
      <div className="my-auto py-2 sm:py-6 space-y-7 sm:space-y-8 text-center">
        {/* Editorial Headline */}
        <div className="space-y-3">
          <h1 className="font-cormorant text-[40px] sm:text-[52px] leading-[1.08] text-[#1A1A1A] font-normal tracking-tight">
            <span>Let&apos;s get to know</span>
            <span className="block font-cormorant italic text-[44px] sm:text-[58px] leading-[1.08] text-[#1A1A1A] font-normal mt-0.5">
              your story
            </span>
          </h1>

          {/* Elegant gold accent divider line */}
          <div className="w-10 h-0.5 bg-[#B08D57]/70 mx-auto mt-4 mb-3 rounded-full" />

          {/* Tagline */}
          <p className="font-cormorant text-lg sm:text-[21px] text-[#5F5F5F] font-normal max-w-lg mx-auto leading-relaxed">
            The more we know your story, the more meaningfully we can tell it...
          </p>
        </div>

        {/* 3 Luxury Pillars */}
        <div className="pt-2 pb-1">
          <div className="grid grid-cols-3 divide-x divide-[#E8DFD3]/80 py-2">
            {/* Pillar 1: 10 Minutes */}
            <div className="flex flex-col items-center px-1 sm:px-3 text-center">
              <div className="w-13 h-13 sm:w-14 sm:h-14 rounded-full bg-[#FAF7F2] border border-[#E8DFD3] flex items-center justify-center shadow-2xs mb-2.5">
                <svg
                  className="w-6 h-6 text-[#9A7B4F]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <polyline points="11 6 11 11 14.5 11" />
                  <path
                    d="M19 14.5 L19.8 17.5 L22.8 18.3 L19.8 19.1 L19 22.1 L18.2 19.1 L15.2 18.3 L18.2 17.5 Z"
                    fill="#B08D57"
                    stroke="none"
                  />
                </svg>
              </div>
              <span className="text-[11px] sm:text-[13px] tracking-[0.14em] uppercase font-semibold text-[#1A1A1A] leading-tight">
                10 MINUTES
              </span>
              <span className="text-[9px] sm:text-[10px] tracking-[0.18em] uppercase font-medium text-[#7A756D] mt-0.5 leading-tight">
                AT YOUR PACE
              </span>
            </div>

            {/* Pillar 2: Auto-Saves */}
            <div className="flex flex-col items-center px-1 sm:px-3 text-center">
              <div className="w-13 h-13 sm:w-14 sm:h-14 rounded-full bg-[#FAF7F2] border border-[#E8DFD3] flex items-center justify-center shadow-2xs mb-2.5">
                <svg
                  className="w-6 h-6 text-[#9A7B4F]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h6" />
                  <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                  <path d="M5 9h7" />
                  <path d="M5 13h5" />
                  <path d="M5 17h3" />
                  <circle cx="18" cy="18" r="4" fill="#B08D57" stroke="none" />
                  <path
                    d="M16.5 18 l1 1 l2.5 -2.5"
                    stroke="white"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </svg>
              </div>
              <span className="text-[11px] sm:text-[13px] tracking-[0.14em] uppercase font-semibold text-[#1A1A1A] leading-tight">
                AUTO-SAVES
              </span>
              <span className="text-[9px] sm:text-[10px] tracking-[0.18em] uppercase font-medium text-[#7A756D] mt-0.5 leading-tight">
                CONTINUOUSLY
              </span>
            </div>

            {/* Pillar 3: Voice & Typing */}
            <div className="flex flex-col items-center px-1 sm:px-3 text-center">
              <div className="w-13 h-13 sm:w-14 sm:h-14 rounded-full bg-[#FAF7F2] border border-[#E8DFD3] flex items-center justify-center shadow-2xs mb-2.5">
                <svg
                  className="w-6 h-6 text-[#9A7B4F]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <line x1="5" y1="10" x2="5" y2="14" />
                  <line x1="9" y1="7" x2="9" y2="17" />
                  <line x1="13" y1="5" x2="13" y2="19" />
                  <line x1="17" y1="8" x2="17" y2="16" />
                  <path
                    d="M19.5 2.5 L20 4.5 L22 5 L20 5.5 L19.5 7.5 L19 5.5 L17 5 L19 4.5 Z"
                    fill="#B08D57"
                    stroke="none"
                  />
                </svg>
              </div>
              <span className="text-[11px] sm:text-[13px] tracking-[0.14em] uppercase font-semibold text-[#1A1A1A] leading-tight">
                VOICE &amp; TYPING
              </span>
              <span className="text-[9px] sm:text-[10px] tracking-[0.18em] uppercase font-medium text-[#7A756D] mt-0.5 leading-tight">
                BOTH WORK
              </span>
            </div>
          </div>
        </div>

        {/* Couple Inputs with Cormorant Serif styling */}
        <form onSubmit={handleSubmit} className="space-y-4 max-w-md mx-auto text-left pt-2">
          {roleProfiles.map((profile) => {
            const role = roleForSlot(profile.slot);
            const isFilling = profile.slot === activePartner;
            const roleOptions: PartnerRole[] = ["Bride", "Groom", "Other"];
            return (
              <section
                key={profile.slot}
                className="space-y-3 rounded-2xl border border-[#E8DFD3] bg-[#FAF8F5]/70 p-4"
              >
                <div className="space-y-1">
                  <h2 className="font-cormorant text-lg text-[#1A1A1A]">
                    {isFilling ? "Who is filling this out?" : "Your partner's role"}
                  </h2>
                  <p className="text-xs text-[#7A756D]">
                    Choose a role, then enter the name for that person.
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label={isFilling ? "Who is filling this out?" : "Your partner's role"}
                  className="grid grid-cols-3 gap-2"
                >
                  {roleOptions.map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={role === option}
                      onClick={() => onPartnerRoleChange(profile.slot, option)}
                      className={`min-h-[42px] rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                        role === option
                          ? "border-[#1A1A1A] bg-[#1A1A1A] text-white"
                          : "border-[#E5DDD2] bg-white text-[#4A453E] hover:border-[#B08D57]"
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
                {role === "Other" && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${profile.nameId}-role-label`}
                      className="block text-xs font-medium text-[#4A453E]"
                    >
                      Your custom role label
                    </label>
                    <input
                      id={`${profile.nameId}-role-label`}
                      type="text"
                      value={partnerRoleLabels?.[profile.slot] || ""}
                      onChange={(event) =>
                        onPartnerRoleLabelChange(profile.slot, event.target.value)
                      }
                      placeholder="e.g. Partner"
                      maxLength={48}
                      className="w-full rounded-xl border border-[#E5DDD2] bg-white px-4 py-3 font-cormorant text-lg text-[#1A1A1A] placeholder:text-[#5F5F5F]/40 focus:border-[#1A1A1A] focus:outline-hidden focus:ring-2 focus:ring-[#B08D57]/20"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <label
                    htmlFor={profile.nameId}
                    className="block font-cormorant tracking-[0.22em] text-xs sm:text-[13px] font-medium text-[#4A453E] uppercase"
                  >
                    {isFilling ? "YOUR FIRST NAME" : "YOUR PARTNER'S FIRST NAME"}{" "}
                    <span className="text-[#B08D57] font-semibold">*</span>
                  </label>
                  <input
                    id={profile.nameId}
                    type="text"
                    value={profile.name}
                    onChange={(event) => profile.onNameChange(event.target.value)}
                    placeholder={profile.placeholder}
                    autoComplete={isFilling ? "given-name" : "off"}
                    className="w-full min-h-[54px] rounded-2xl border border-[#E5DDD2] bg-white px-5 py-3.5 font-cormorant text-[19px] text-[#1A1A1A] placeholder:text-[#5F5F5F]/40 shadow-xs focus:border-[#1A1A1A] focus:outline-hidden focus:ring-2 focus:ring-[#B08D57]/20 sm:text-[21px]"
                  />
                </div>
              </section>
            );
          })}

          {/* Wedding Date Input */}
          <div className="space-y-1.5">
            <label
              htmlFor="wedding-date-input"
              className="block font-cormorant tracking-[0.22em] text-xs sm:text-[13px] font-medium text-[#4A453E] uppercase"
            >
              YOUR WEDDING DATE <span className="text-[#B08D57] font-semibold">*</span>
            </label>
            <input
              id="wedding-date-input"
              type="date"
              value={weddingDate}
              onChange={(e) => onWeddingDateChange(e.target.value)}
              required
              className="w-full px-5 py-3.5 font-cormorant text-[18px] sm:text-[20px] text-[#1A1A1A] bg-white border border-[#E5DDD2] rounded-2xl focus:outline-hidden focus:border-[#1A1A1A] focus:ring-2 focus:ring-[#B08D57]/20 shadow-xs min-h-[54px]"
            />
          </div>

          {/* Phone & Email Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* Phone / WhatsApp */}
            <div className="space-y-1.5">
              <label
                htmlFor="phone-input"
                className="block font-cormorant tracking-[0.2em] text-xs font-medium text-[#4A453E] uppercase"
              >
                PHONE / WHATSAPP <span className="text-[#B08D57] text-[11px] font-normal lowercase tracking-normal">*</span>
              </label>
              <input
                id="phone-input"
                type="tel"
                value={phone}
                onChange={(e) => onPhoneChange(e.target.value)}
                placeholder="e.g. +91 98765 43210"
                autoComplete="tel"
                className="w-full px-4 py-3.5 font-cormorant text-[17px] sm:text-[19px] text-[#1A1A1A] placeholder:text-[#5F5F5F]/40 bg-white border border-[#E5DDD2] rounded-2xl focus:outline-hidden focus:border-[#1A1A1A] focus:ring-2 focus:ring-[#B08D57]/20 shadow-xs min-h-[54px]"
              />
            </div>

            {/* Email */}
            <div className="space-y-1.5">
              <label
                htmlFor="email-input"
                className="block font-cormorant tracking-[0.2em] text-xs font-medium text-[#4A453E] uppercase"
              >
                EMAIL <span className="text-[#B08D57] text-[11px] font-normal lowercase tracking-normal">*</span>
              </label>
              <input
                id="email-input"
                type="email"
                value={email}
                onChange={(e) => onEmailChange(e.target.value)}
                placeholder="e.g. maya@example.com"
                autoComplete="email"
                className="w-full px-4 py-3.5 font-cormorant text-[17px] sm:text-[19px] text-[#1A1A1A] placeholder:text-[#5F5F5F]/40 bg-white border border-[#E5DDD2] rounded-2xl focus:outline-hidden focus:border-[#1A1A1A] focus:ring-2 focus:ring-[#B08D57]/20 shadow-xs min-h-[54px]"
              />
            </div>
          </div>
          <p className="text-[11px] text-[#7A756D] font-sans -mt-1">
            * Please provide at least one contact method so our team can reach you.
          </p>

          {/* Optional Together vs Separately mode selector (only shown when ENABLE_SPLIT_MODE is ON) */}
          {splitModeEnabled && onFillModeChange && (
            <div className="pt-2 space-y-3">
              <span className="block font-cormorant tracking-[0.2em] text-xs font-medium text-[#4A453E] uppercase">
                HOW WOULD YOU LIKE TO FILL THIS?
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => onFillModeChange("together")}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-start gap-2.5 ${
                    fillMode === "together"
                      ? "bg-[#FAF7F2] border-[#1A1A1A] ring-1 ring-[#B08D57]/30"
                      : "bg-white border-[#E5DDD2] hover:border-[#B08D57]"
                  }`}
                >
                  <Users className="w-4 h-4 text-[#9A7B4F] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="block text-sm font-medium text-[#1A1A1A] leading-snug">
                      Together, on one phone
                    </span>
                    <span className="block text-[11px] text-[#7A756D] leading-relaxed">
                      Pass the phone between you.
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onFillModeChange("separate")}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-start gap-2.5 ${
                    fillMode === "separate"
                      ? "bg-[#FAF7F2] border-[#1A1A1A] ring-1 ring-[#B08D57]/30"
                      : "bg-white border-[#E5DDD2] hover:border-[#B08D57]"
                  }`}
                >
                  <Smartphone className="w-4 h-4 text-[#9A7B4F] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="block text-sm font-medium text-[#1A1A1A] leading-snug">
                      Separately, each on our own
                    </span>
                    <span className="block text-[11px] text-[#7A756D] leading-relaxed">
                      Each of you answers in your own time, on your own phone. We&apos;ll give you a link to send your partner.
                    </span>
                  </div>
                </button>
              </div>
              <p className="text-[11px] text-[#7A756D] font-sans">
                You can change this any time.
              </p>

              {fillMode === "separate" && onActivePartnerChange && (
                <div className="p-3.5 rounded-2xl bg-[#FAF8F5] border border-[#E8DFD3] space-y-2">
                  <span className="block text-xs font-medium text-[#4A453E]">
                    Who&apos;s starting right now?
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onActivePartnerChange("partnerA")}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium transition-colors cursor-pointer truncate ${
                        activePartner === "partnerA"
                          ? "bg-[#1A1A1A] text-white"
                          : "bg-white border border-[#E5DDD2] text-[#1A1A1A] hover:border-[#1A1A1A]"
                      }`}
                    >
                      I&apos;m {partner1.trim() || "Partner 1"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onActivePartnerChange("partnerB")}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium transition-colors cursor-pointer truncate ${
                        activePartner === "partnerB"
                          ? "bg-[#1A1A1A] text-white"
                          : "bg-white border border-[#E5DDD2] text-[#1A1A1A] hover:border-[#1A1A1A]"
                      }`}
                    >
                      I&apos;m {partner2.trim() || "Partner 2"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-3 space-y-3">
            <button
              type="submit"
              disabled={!isReady}
              className={`w-full min-h-[58px] py-4 px-6 rounded-full font-cormorant text-[20px] sm:text-[22px] tracking-wide font-normal transition-all flex items-center justify-center gap-3 ${
                isReady
                  ? "bg-[#1A1A1A] text-[#F5F2ED] hover:bg-[#2A2A2A] active:scale-[0.99] border border-[#B08D57]/60 ring-1 ring-[#B08D57]/20 shadow-md cursor-pointer"
                  : "bg-[#FAFAFA] text-[#5F5F5F]/50 border border-[#E8E8E8] cursor-not-allowed"
              }`}
            >
              <span>Begin Questionnaire</span>
              <ArrowRight className="w-5 h-5 text-[#C4A474]" />
            </button>

            {/* Resume button for returning users */}
            {hasSavedProgress && savedStep > 0 && (
              <button
                type="button"
                onClick={onResume}
                className="w-full min-h-[48px] py-2.5 px-4 rounded-full font-cormorant text-[17px] text-[#1A1A1A] hover:bg-[#FAF7F2] border border-[#E5DDD2] transition-colors"
              >
                {savedStep >= 28
                  ? "Resume where you left off (Review Answers)"
                  : `Resume where you left off (Question ${savedStep} of ${savedTotalSteps})`}
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Footer reassurance */}
      <div className="text-center text-xs font-light text-[#7A756D] py-2">
        A private questionnaire crafted exclusively for couples booked with{" "}
        {STUDIO_NAME}
      </div>
    </div>
  );
};
