/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from "react";
import { Link as LinkIcon, X } from "lucide-react";
import { INVALID_WEB_LINK_MESSAGE, normalizeWebUrl } from "../utils/webLinks.ts";

interface VideoLinksEditorProps {
  links: string[];
  onChange: (links: string[]) => void;
  label?: string;
  idPrefix: string;
}

export const VideoLinksEditor: React.FC<VideoLinksEditorProps> = ({
  links,
  onChange,
  label = "Video links",
  idPrefix,
}) => {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const addLink = () => {
    const clean = draft.trim();
    if (!clean) return;
    const normalized = normalizeWebUrl(clean);
    if (!normalized) {
      setError(INVALID_WEB_LINK_MESSAGE);
      return;
    }
    onChange([...links, normalized]);
    setDraft("");
    setError(null);
  };

  return (
    <div className="space-y-2 p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl">
      <label htmlFor={`${idPrefix}-video-link`} className="block text-sm font-semibold text-[#1A1A1A]">
        {label}
      </label>
      <p className="text-xs text-[#6B655D]">Add YouTube, Vimeo, Instagram Reel, or another video URL.</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id={`${idPrefix}-video-link`}
          type="url"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addLink();
            }
          }}
          placeholder="https://..."
          className="w-full sm:flex-1 min-w-0 px-4 py-3 text-base bg-white border border-[#E8E8E8] rounded-xl focus:outline-hidden focus:border-[#1A1A1A]"
        />
        <button
          type="button"
          onClick={addLink}
          className="w-full sm:w-auto px-5 py-3 bg-[#1A1A1A] text-white rounded-xl text-sm font-medium hover:bg-[#333333] shrink-0 flex items-center justify-center min-h-[48px] transition-colors"
        >
          + Add video link
        </button>
      </div>
      {error && <p className="text-xs text-red-700" role="alert">{error}</p>}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {links.map((link, index) => (
            <span
              key={`${link}_${index}`}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#E8E8E8] text-xs text-[#1A1A1A] max-w-full min-w-0"
            >
              <LinkIcon className="w-3.5 h-3.5 text-[#B08D57] shrink-0" />
              <span className="truncate">{link}</span>
              <button
                type="button"
                onClick={() => onChange(links.filter((_, i) => i !== index))}
                aria-label={`Remove video link ${index + 1}`}
                className="p-1 hover:text-red-600 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
