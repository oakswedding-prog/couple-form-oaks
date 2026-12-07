import { ref, uploadBytesResumable, deleteObject } from "firebase/storage";
import { auth, storage } from "../lib/firebase.ts";
import { preparePhotoForUpload, MAX_PHOTO_UPLOAD_BYTES } from "../utils/imageCompressor.ts";
import type { MoodboardImage, MoodboardVideo } from "./types.ts";

export const MAX_MOODBOARD_VIDEO_BYTES = 25 * 1024 * 1024;

function requireAdminUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Your studio sign-in expired. Sign in again before uploading.");
  return uid;
}

function moodboardPath(submissionId: string, uid: string, extension: string): string {
  return `submissions/${submissionId}/${uid}/moodboard-${crypto.randomUUID()}.${extension}`;
}

function uploadBlob(
  path: string,
  blob: Blob,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(ref(storage, path), blob, { contentType });
    task.on(
      "state_changed",
      (snapshot) => {
        if (snapshot.totalBytes > 0) {
          onProgress?.(Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100));
        }
      },
      reject,
      () => resolve(path),
    );
  });
}

export async function uploadMoodboardImage(
  submissionId: string,
  file: File,
  label = file.name,
  onProgress?: (percent: number) => void,
): Promise<MoodboardImage> {
  const uid = requireAdminUid();
  const prepared = await preparePhotoForUpload(file);
  try {
    const path = moodboardPath(submissionId, uid, prepared.extension);
    await uploadBlob(path, prepared.blob, prepared.contentType, onProgress);
    return {
      id: `admin-image-${crypto.randomUUID()}`,
      src: path,
      label: label.trim() || "Moodboard reference",
      adminUploaded: true,
    };
  } finally {
    URL.revokeObjectURL(prepared.previewUrl);
  }
}

function readVideoFrame(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    let settled = false;
    const finish = (error?: Error, blob?: Blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
      if (error) reject(error);
      else if (blob) resolve(blob);
      else reject(new Error("A video preview could not be created."));
    };
    const timer = setTimeout(() => finish(new Error("This video took too long to prepare. Try a shorter MP4 clip.")), 12_000);
    video.onerror = () => finish(new Error("This MP4 could not be opened on this device."));
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = Math.min(0.5, video.duration / 3);
      }
    };
    video.onloadeddata = () => {
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        finish(new Error("This browser cannot prepare a video thumbnail."));
        return;
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          canvas.width = 0;
          canvas.height = 0;
          if (!blob || blob.size === 0) {
            finish(new Error("A video thumbnail could not be created."));
            return;
          }
          finish(undefined, blob);
        },
        "image/jpeg",
        0.84,
      );
    };
    video.src = objectUrl;
  });
}

async function isMp4File(file: File): Promise<boolean> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext !== "mp4" || (file.type && file.type !== "video/mp4")) return false;
  const header = new Uint8Array(await file.slice(4, 12).arrayBuffer());
  return String.fromCharCode(...header.slice(0, 4)) === "ftyp";
}

export async function uploadMoodboardVideo(
  submissionId: string,
  file: File,
  label: string,
  onProgress?: (message: string) => void,
): Promise<MoodboardVideo> {
  const uid = requireAdminUid();
  if (file.size > MAX_MOODBOARD_VIDEO_BYTES) {
    throw new Error("Videos must be 25 MB or smaller. Choose a shorter MP4 clip.");
  }
  if (!(await isMp4File(file))) {
    throw new Error("Choose an MP4 video file. Other video formats are not supported.");
  }

  const posterBlob = await readVideoFrame(file);
  if (posterBlob.size > MAX_PHOTO_UPLOAD_BYTES) {
    throw new Error("The video thumbnail is too large to save safely.");
  }
  const videoPath = moodboardPath(submissionId, uid, "mp4");
  const posterPath = moodboardPath(submissionId, uid, "jpg");
  let uploadedVideo = false;
  try {
    onProgress?.("Uploading video · 0%");
    await uploadBlob(videoPath, file, "video/mp4", (percent) => onProgress?.(`Uploading video · ${percent}%`));
    uploadedVideo = true;
    onProgress?.("Uploading video thumbnail");
    await uploadBlob(posterPath, posterBlob, "image/jpeg");
  } catch (error) {
    if (uploadedVideo) await deleteObject(ref(storage, videoPath)).catch(() => undefined);
    throw error;
  }

  return {
    id: `admin-video-${crypto.randomUUID()}`,
    label: label.trim() || file.name.replace(/\.mp4$/i, "") || "Video reference",
    sourceType: "upload",
    src: videoPath,
    posterSrc: posterPath,
    adminUploaded: true,
    posterAdminUploaded: true,
  };
}

export async function uploadMoodboardVideoPoster(
  submissionId: string,
  file: File,
  label = file.name,
  onProgress?: (percent: number) => void,
): Promise<MoodboardImage> {
  return uploadMoodboardImage(submissionId, file, label, onProgress);
}
