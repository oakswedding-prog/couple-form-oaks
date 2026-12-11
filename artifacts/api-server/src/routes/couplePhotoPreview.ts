import { Router, type IRouter } from "express";
import {
  NumberingServiceError,
  readCoupleDraftPhotoPreview,
} from "@workspace/submission-numbering";

const router: IRouter = Router();

router.post("/couple-photo-preview", async (req, res): Promise<void> => {
  const source = req.body?.source;
  const resumeToken = req.body?.resumeToken;
  if (
    typeof source !== "string" ||
    source.length > 4096 ||
    typeof resumeToken !== "string" ||
    !resumeToken.trim() ||
    resumeToken.length > 256
  ) {
    res.status(400).json({
      success: false,
      code: "invalid_media_source",
      error: "A valid image source and draft token are required.",
    });
    return;
  }

  try {
    const image = await readCoupleDraftPhotoPreview({
      authorization: req.get("authorization"),
      resumeToken,
      source,
    });
    res
      .setHeader("Content-Type", image.contentType)
      .setHeader("Content-Length", String(image.bytes.byteLength))
      .setHeader("Cache-Control", "private, max-age=300")
      .setHeader("X-Content-Type-Options", "nosniff")
      .status(200)
      .send(image.bytes);
  } catch (error) {
    if (error instanceof NumberingServiceError) {
      res.status(error.status).json({
        success: false,
        code: error.code,
        error: error.message,
      });
      return;
    }
    req.log.error(
      { errorType: error instanceof Error ? error.name : "unknown" },
      "Could not load a couple photo preview"
    );
    res.status(500).json({
      success: false,
      code: "image_unavailable",
      error: "The photo preview could not be downloaded.",
    });
  }
});

export default router;
