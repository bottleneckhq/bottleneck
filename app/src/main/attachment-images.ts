import { nativeImage } from "electron";

import type { PrepareImage } from "./services/attachments.js";

// Larger images are downscaled by the providers anyway; these match Claude's guidance.
const MAX_EDGE = 1568;
const MAX_PIXELS = 1_150_000;
const PREFERRED_BYTES = 4 * 1024 * 1024;
const JPEG_QUALITIES = [85, 75, 65];

/** Resizes to what agents accept, keeping small images byte-for-byte. */
export const prepareImage: PrepareImage = (data, mediaType) => {
  const decoded = nativeImage.createFromBuffer(data);
  const { width, height } = decoded.getSize();
  if (decoded.isEmpty() || width <= 0 || height <= 0) throw new Error("Image could not be decoded");
  const scale = Math.min(
    1,
    MAX_EDGE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
  );
  if (scale === 1 && data.length <= PREFERRED_BYTES) return { data, mediaType };
  const image =
    scale === 1
      ? decoded
      : decoded.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          quality: "best",
        });
  // PNG stays lossless so screenshot text and transparency survive.
  if (mediaType === "image/png") return { data: image.toPNG(), mediaType };
  let jpeg = image.toJPEG(JPEG_QUALITIES[0]!);
  for (const quality of JPEG_QUALITIES.slice(1)) {
    if (jpeg.length <= PREFERRED_BYTES) break;
    jpeg = image.toJPEG(quality);
  }
  return { data: jpeg, mediaType };
};
