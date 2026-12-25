import { z } from "zod";
import { uuidV7Schema } from "#schema";

export const maxFileBytes = 1024 * 1024;
const filePath = z.string().max(8192);
export const filesScopeSchema = z.union([
  z.strictObject({ taskId: uuidV7Schema }),
  z.strictObject({ projectId: uuidV7Schema }),
]);
export const fileSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("entry"), path: filePath.min(1) }),
  z.object({ kind: z.literal("link"), href: filePath.min(1) }),
]);
export const listFilesSchema = z.object({ scope: filesScopeSchema, directory: filePath });
export const readFilesSchema = z.object({
  scope: filesScopeSchema,
  selection: fileSelectionSchema,
});
export const saveFilesSchema = readFilesSchema.extend({
  path: filePath.min(1),
  previous: z.string().max(maxFileBytes),
  text: z.string().max(maxFileBytes),
});

export type FilesScope = z.infer<typeof filesScopeSchema>;
export type FileSelection = z.infer<typeof fileSelectionSchema>;
export type ListFilesRequest = z.infer<typeof listFilesSchema>;
export type ReadFilesRequest = z.infer<typeof readFilesSchema>;
export type SaveFilesRequest = z.infer<typeof saveFilesSchema>;

export interface FileEntry {
  name: string;
  kind: "file" | "directory";
}

export interface FileDocument {
  path: string;
  name: string;
  text: string;
  markdown: boolean;
  editable: boolean;
}
