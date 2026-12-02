/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Loads an image URL (https, data URI, or blob) and converts it to a base64 Data URL.
 * Safely handles CORS and returns null if the image cannot be loaded.
 */
export async function loadImageAsDataUrl(url: string | undefined | null): Promise<string | null> {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("data:image/")) {
    return trimmed;
  }

  try {
    const response = await fetch(trimmed, { mode: "cors" });
    if (!response.ok) return null;
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(reader.result as string);
      };
      reader.onerror = () => {
        resolve(null);
      };
      reader.readAsDataURL(blob);
    });
  } catch (err) {
    console.warn("Could not load image as data URL:", url, err);
    return null;
  }
}

/**
 * Converts browser-supported image formats such as WebP to JPEG before jsPDF embeds them.
 * PNG and JPEG can be passed through directly; transparent converted images get a white
 * background so their appearance remains predictable in the PDF.
 */
export async function normalizeImageDataUrlForPdf(
  dataUrl: string,
  maxSide = 900
): Promise<string> {
  if (/^data:image\/(?:png|jpe?g);base64,/i.test(dataUrl)) return dataUrl;
  if (!/^data:image\/[^;]+;base64,/i.test(dataUrl)) {
    throw new Error("The family photo is not a valid image data URL.");
  }
  if (typeof Image === "undefined" || typeof document === "undefined") {
    throw new Error("This browser cannot convert the family photo for PDF export.");
  }

  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("The family photo format could not be decoded."));
    image.src = dataUrl;
  });

  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("The family photo has no readable image dimensions.");
  }

  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("A canvas is unavailable for photo conversion.");
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const converted = canvas.toDataURL("image/jpeg", 0.88);
    if (!/^data:image\/(?:jpeg|png);base64,/i.test(converted)) {
      throw new Error("The browser did not create a PDF-compatible photo.");
    }
    return converted;
  } finally {
    // Release the temporary canvas memory promptly, especially on mobile Safari.
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Loads an image URL and converts it to a Uint8Array for docx ImageRun.
 */
export async function loadImageAsUint8Array(url: string | undefined | null): Promise<Uint8Array | null> {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith("data:image/")) {
      const commaIdx = trimmed.indexOf(",");
      if (commaIdx === -1) return null;
      const base64 = trimmed.slice(commaIdx + 1);
      const binaryStr = atob(base64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return bytes;
    }

    const response = await fetch(trimmed, { mode: "cors" });
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return new Uint8Array(arrayBuffer);
  } catch (err) {
    console.warn("Could not load image as Uint8Array:", url, err);
    return null;
  }
}
