import { api } from "../api";
import type { Upload } from "../../../shared/prompt-drafts";

export type { Upload };

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const supported = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });
}

/** The app stores PNG and JPEG; GIF and WebP send their first frame as a PNG. */
async function encoded(file: File): Promise<string> {
  if (file.type === "image/png" || file.type === "image/jpeg") return dataUrl(file);
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Could not convert the image."))),
        "image/png",
      ),
    );
    return dataUrl(png);
  } finally {
    bitmap.close();
  }
}

const previews = new Map<string, Promise<string>>();

/** Thumbnails are read once per image and kept for the session. */
export function attachmentPreview(id: string): Promise<string> {
  const cached = previews.get(id);
  if (cached) return cached;
  const preview = api.call("attachments.read", { id }).then((result) => result.dataUrl);
  preview.catch(() => previews.delete(id));
  previews.set(id, preview);
  return preview;
}

export async function uploadImage(file: File): Promise<Upload> {
  if (!supported.has(file.type))
    throw new Error(`${file.name || "This file"} is not a PNG, JPEG, GIF, or WebP image.`);
  if (file.size > MAX_SOURCE_BYTES) throw new Error(`${file.name} is larger than 20 MB.`);
  const source = await encoded(file);
  const filename = file.name || `image.${file.type.slice("image/".length)}`;
  const { attachment } = await api.call("attachments.create", { filename, dataUrl: source });
  previews.set(attachment.id, Promise.resolve(source));
  return attachment;
}

/** Files carried by a paste or drop. Other content, such as text or a dragged task, is ignored. */
export function droppedFiles(data: DataTransfer | null): File[] {
  return data ? [...data.files] : [];
}

export function carriesFiles(data: DataTransfer | null): boolean {
  return Boolean(data?.types.includes("Files"));
}
