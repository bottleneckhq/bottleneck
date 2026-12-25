import { z } from "zod";

import { modManifestSchema } from "./index.js";

export const maxModAssetBytes = 4 * 1024 * 1024;
// Leave room for JSON escaping of two assets that are each at the byte limit.
export const maxModPackageChars = 64 * 1024 * 1024;

const source = z
  .string()
  .max(maxModAssetBytes)
  .refine((text) => new TextEncoder().encode(text).byteLength <= maxModAssetBytes, {
    message: "Mod asset exceeds 4 MiB",
  });

/** The clipboard format contains code and metadata, never personal settings. */
export const modPackageSchema = z
  .object({ manifest: modManifestSchema, script: source, css: source.default("") })
  .refine((mod) => !mod.css || mod.manifest.stylesheet, {
    message: "CSS requires a stylesheet filename in the manifest",
    path: ["manifest", "stylesheet"],
  });

export type ModPackage = z.infer<typeof modPackageSchema>;

export function parseModPackage(text: string): ModPackage {
  if (text.length > maxModPackageChars) throw new Error("Pasted mod is too large");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(
      "Paste a complete mod JSON object containing manifest, script, and optional css.",
    );
  }
  return modPackageSchema.parse(value);
}

export function copyableMod(mod: ModPackage): string {
  const { manifest, script, css } = modPackageSchema.parse(mod);
  return JSON.stringify({ manifest, script, css }, null, 2);
}
