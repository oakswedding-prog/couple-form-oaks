import type { MoodboardDocument, MoodboardPage, MoodboardSection } from "./types.ts";

const MAX_DOCUMENT_BYTES = 850_000;
const MAX_PAGES = 100;
const MAX_IMAGES_PER_PAGE = 12;
const MAX_VIDEOS_PER_PAGE = 12;
const MAX_LINKS_PER_PAGE = 5;
const MAX_LINES_PER_PAGE = 3;
const MAX_TEXT_LENGTH = 700;

export function cloneMoodboardDocument(document: MoodboardDocument): MoodboardDocument {
  return JSON.parse(JSON.stringify(document)) as MoodboardDocument;
}

export function normalizeMoodboardDocument(document: MoodboardDocument): MoodboardDocument {
  const normalized = cloneMoodboardDocument(document);
  normalized.pages = normalized.pages.map((page) => ({
    ...page,
    images: Array.isArray(page.images) ? page.images : [],
    videos: Array.isArray(page.videos) ? page.videos : [],
    lines: Array.isArray(page.lines) ? page.lines : [],
    links: Array.isArray(page.links) ? page.links : [],
    linkLabels: Array.isArray(page.linkLabels) ? page.linkLabels : [],
    people: Array.isArray(page.people) ? page.people : [],
  }));
  normalized.imageCount = normalized.pages.reduce(
    (count, page) => count + page.images.length + page.people.filter((person) => Boolean(person.photoUrl)).length,
    0,
  );
  normalized.videoCount = normalized.pages.reduce((count, page) => count + page.videos.length, 0);
  normalized.personCount = new Set(normalized.pages.flatMap((page) => page.people.map((person) => person.id))).size;
  return normalized;
}

export function createBlankMoodboardPage(
  section: MoodboardSection,
  title = "New page",
): MoodboardPage {
  return {
    id: `custom-${crypto.randomUUID()}`,
    section,
    kind: "details",
    title,
    subtitle: "",
    images: [],
    videos: [],
    lines: [],
    links: [],
    linkLabels: [],
    people: [],
  };
}

export function duplicateMoodboardPage(page: MoodboardPage): MoodboardPage {
  const copy = JSON.parse(JSON.stringify(page)) as MoodboardPage;
  copy.id = `custom-${crypto.randomUUID()}`;
  copy.title = `${page.title} — Copy`;
  copy.images = copy.images.map((image) => ({ ...image, id: `image-${crypto.randomUUID()}` }));
  copy.videos = copy.videos.map((video) => ({ ...video, id: `video-${crypto.randomUUID()}` }));
  return copy;
}

export function moveMoodboardPage(
  document: MoodboardDocument,
  pageId: string,
  offset: -1 | 1,
): MoodboardDocument {
  const next = cloneMoodboardDocument(document);
  const from = next.pages.findIndex((page) => page.id === pageId);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= next.pages.length) return document;
  [next.pages[from], next.pages[to]] = [next.pages[to], next.pages[from]];
  return normalizeMoodboardDocument(next);
}

export function validateMoodboardDocument(document: MoodboardDocument): void {
  if (!Array.isArray(document.pages) || document.pages.length > MAX_PAGES) {
    throw new Error(`A moodboard can contain up to ${MAX_PAGES} pages.`);
  }
  const pageIds = new Set<string>();
  for (const page of document.pages) {
    if (!page.id || pageIds.has(page.id)) throw new Error("Every moodboard page needs a unique ID.");
    pageIds.add(page.id);
    if (page.images.length > MAX_IMAGES_PER_PAGE) throw new Error(`A page can contain up to ${MAX_IMAGES_PER_PAGE} images.`);
    if (page.videos.length > MAX_VIDEOS_PER_PAGE) throw new Error(`A page can contain up to ${MAX_VIDEOS_PER_PAGE} videos.`);
    if (page.links.length > MAX_LINKS_PER_PAGE) throw new Error(`A page can contain up to ${MAX_LINKS_PER_PAGE} links.`);
    if (page.images.length + page.videos.length > 12) throw new Error("A page can contain up to 12 visual references. Add another page for more.");
    if (page.lines.length > MAX_LINES_PER_PAGE) throw new Error(`A page can contain up to ${MAX_LINES_PER_PAGE} text blocks. Add a details page for more.`);
    const visualLimit = page.kind === "gallery" ? 12 : 6;
    if (page.images.length + page.videos.length > visualLimit) {
      throw new Error(`This page layout supports up to ${visualLimit} visual references. Add another gallery page for more.`);
    }
    if (page.people.length > 6) throw new Error("A family page supports up to 6 people. Add another family page for more.");

    for (const value of [page.title, page.subtitle, ...page.lines, ...(page.linkLabels ?? []), ...page.images.map((image) => image.label), ...page.videos.map((video) => video.label)]) {
      if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) {
        throw new Error("Moodboard text must be 700 characters or fewer per field.");
      }
    }
    for (const link of page.links) {
      if (!isSafeHttpsUrl(link)) throw new Error("Links must use a valid HTTPS address.");
    }
    for (const image of page.images) {
      if (!isSafeMediaSource(image.src)) throw new Error("Image addresses must be secure web links or approved Firebase media paths.");
    }
    for (const person of page.people) {
      if (person.photoUrl && !isSafeMediaSource(person.photoUrl)) throw new Error("Portrait addresses must be secure web links or approved Firebase media paths.");
    }
    for (const video of page.videos) {
      if (video.sourceType === "link" && !isSupportedVideoLink(video.src)) {
        throw new Error("Video links must use HTTPS and come from YouTube, Vimeo, Google Drive, or Instagram.");
      }
      if (video.sourceType === "upload" && !video.src.startsWith("submissions/")) {
        throw new Error("Uploaded videos must stay in private submission storage.");
      }
      if (video.posterSrc && !isSafeMediaSource(video.posterSrc)) {
        throw new Error("Video posters must be secure web links or approved Firebase media paths.");
      }
    }
    if (page.kind === "details" && page.lines.length > 1) {
      throw new Error("A details page can show one note block. Add another details page for more.");
    }
    if (page.kind === "details" && page.lines.length && page.links.length) {
      throw new Error("Keep long notes and links on separate details pages so neither gets crowded.");
    }
    if (page.kind === "family" && (page.lines.length > 1 || page.links.length > 3)) {
      throw new Error("A family page supports one short note and up to 3 links. Add another page for more.");
    }
    if (page.kind === "divider" && (page.lines.length > 1 || page.links.length > 3)) {
      throw new Error("A section divider supports one short note and up to 3 links. Add another page for more.");
    }
    if (page.kind === "cover" && page.links.length > 3) {
      throw new Error("A cover page supports up to 3 links. Add another page for more.");
    }
    if (page.kind !== "details" && page.lines.some((line) => line.length > 180)) {
      throw new Error("On this page layout, each note must be 180 characters or fewer. Use a details page for longer notes.");
    }
  }

  const bytes = new TextEncoder().encode(JSON.stringify(document)).byteLength;
  if (bytes > MAX_DOCUMENT_BYTES) {
    throw new Error("This moodboard is too large to save safely. Remove some media references or text and try again.");
  }
}

export function isSafeHttpsUrl(value: string): boolean {
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function isSafeMediaSource(value: string): boolean {
  if (value.startsWith("submissions/") || value.startsWith("gs://")) return true;
  if (/^data:image\/(jpeg|png|webp|gif);base64,/i.test(value)) return true;
  return isSafeHttpsUrl(value);
}

export function isSupportedVideoLink(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return [
      "youtube.com",
      "m.youtube.com",
      "youtube-nocookie.com",
      "youtu.be",
      "vimeo.com",
      "player.vimeo.com",
      "drive.google.com",
      "docs.google.com",
      "instagram.com",
    ].includes(host);
  } catch {
    return false;
  }
}

export function isMoodboardPageOriginal(
  document: MoodboardDocument,
  original: MoodboardDocument,
  pageId: string,
): boolean {
  const currentPage = document.pages.find((page) => page.id === pageId);
  const originalPage = original.pages.find((page) => page.id === pageId);
  return Boolean(currentPage && originalPage && JSON.stringify(currentPage) === JSON.stringify(originalPage));
}

export function isMoodboardDocumentOriginal(
  document: MoodboardDocument,
  original: MoodboardDocument,
): boolean {
  const current = normalizeMoodboardDocument(document);
  const source = normalizeMoodboardDocument(original);
  return current.title === source.title
    && JSON.stringify(current.pages) === JSON.stringify(source.pages);
}
