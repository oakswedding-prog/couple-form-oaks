/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBoundedWorkQueue } from "../lib/boundedWorkQueue.ts";
import { createRestoredPhotoUploadEntry } from "../lib/photoUploadManager.ts";
import { registerPhotoSelections } from "../lib/photoSelection.ts";

describe("bounded photo work queue", () => {
  it("limits a large multi-file batch and returns results in selection order", async () => {
    const queue = createBoundedWorkQueue(2);
    let active = 0;
    let peakActive = 0;
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, index) =>
        queue.run(async () => {
          active += 1;
          peakActive = Math.max(peakActive, active);
          await new Promise((resolve) => setTimeout(resolve, index % 3));
          active -= 1;
          return `photo-${index}`;
        })
      )
    );

    assert.equal(peakActive, 2);
    assert.deepEqual(
      results,
      Array.from({ length: 15 }, (_, index) => `photo-${index}`)
    );
    assert.equal(queue.activeCount, 0);
    assert.equal(queue.queuedCount, 0);
  });

  it("continues later files after one preparation or upload fails", async () => {
    const queue = createBoundedWorkQueue(2);
    const completed: number[] = [];
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        queue.run(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (index === 2) throw new Error("synthetic photo failure");
          completed.push(index);
          return index;
        })
      )
    );

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 5);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.deepEqual(completed.sort((a, b) => a - b), [0, 1, 3, 4, 5]);
    assert.equal(queue.activeCount, 0);
    assert.equal(queue.queuedCount, 0);
  });

  it("restores raw selections as preparing and legacy compressed entries as upload-ready", () => {
    const base = {
      localToken: "pending_photo:restore",
      submissionId: "sub_restore",
      category: "reference",
      fileName: "reference.jpg",
      extension: "jpg",
      contentType: "image/jpeg",
      blob: new Blob(["photo"], { type: "image/jpeg" }),
      createdAt: "2026-12-02T00:00:00.000Z",
    };

    const raw = createRestoredPhotoUploadEntry(
      { ...base, preparedForUpload: false },
      "blob:raw-preview"
    );
    assert.equal(raw.status, "uploading");
    assert.equal(raw.preparedForUpload, false);
    assert.equal(raw.phase, "preparing");
    assert.equal(raw.previewUrl, "blob:raw-preview");

    const legacy = createRestoredPhotoUploadEntry(base, "blob:legacy-preview");
    assert.equal(legacy.preparedForUpload, true);
    assert.equal(legacy.phase, "queued");
  });

  it("adds pending tokens for an entire multi-file selection before async work resolves", () => {
    const selectedFiles = ["family.jpg", "decor.jpg", "outfit.jpg", "portrait.jpg"];
    const startedPreparations: string[] = [];
    const registered = registerPhotoSelections(
      ["existing-photo"],
      selectedFiles,
      (file) => {
        const token = `pending_photo:${file}`;
        startedPreparations.push(file);
        return token;
      }
    );

    assert.deepEqual(startedPreparations, selectedFiles);
    assert.deepEqual(registered.images, [
      "existing-photo",
      "pending_photo:family.jpg",
      "pending_photo:decor.jpg",
      "pending_photo:outfit.jpg",
      "pending_photo:portrait.jpg",
    ]);
    assert.deepEqual(registered.errors, []);
  });

  it("keeps successful selections when one file cannot be registered", () => {
    const registered = registerPhotoSelections(
      [],
      ["first.jpg", "bad.jpg", "last.jpg"],
      (file) => {
        if (file === "bad.jpg") throw new Error("could not queue");
        return `pending_photo:${file}`;
      }
    );
    assert.deepEqual(registered.images, [
      "pending_photo:first.jpg",
      "pending_photo:last.jpg",
    ]);
    assert.equal((registered.errors[0] as Error).message, "could not queue");
  });
});
