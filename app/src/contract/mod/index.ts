import { API_VERSION, operations, type ApiRequest, type OperationName } from "#api";
import { uuidV7Schema } from "#schema";
import { z } from "zod";
import { terminalRequestSchema } from "./terminal.js";

export const MOD_API_VERSION = 1;
export const modsSettingKey = "ui.mods";

export const modSettingsRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("enable"),
    modId: z.string(),
    enabled: z.boolean(),
    terminal: z.boolean(),
  }),
  z.object({ action: z.literal("reorder"), ids: z.array(z.string()) }),
  // `modId` is a mod's ID or a built-in pane's `shellPaneId`.
  z.object({ action: z.literal("newPanes"), modId: z.string(), shown: z.boolean() }),
]);
export type ModSettingsRequest = z.infer<typeof modSettingsRequestSchema>;

const asset = z.string().regex(/^[a-zA-Z0-9_-]+\.(js|css)$/);
const modIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/)
  .max(100);
/** A complete SVG document. The namespace is required to draw it as an image. */
const iconSchema = z
  .string()
  .max(16_384)
  .regex(
    /^\s*<svg\s[^>]*\bxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["'][^>]*>[\s\S]*<\/svg>\s*$/,
    'Icon must be one <svg> element with xmlns="http://www.w3.org/2000/svg"',
  )
  // Unpaired surrogates cannot be encoded in the image URL.
  .refine((svg) => !/\p{Cs}/u.test(svg), "Icon contains invalid characters");
/** Serialized JSON for a Workspace pane's mod, saved with the workspace's layout. */
export const paneDataSchema = z
  .string()
  .max(16_384, "Pane data is too large")
  .refine((data) => {
    try {
      JSON.parse(data);
      return true;
    } catch {
      return false;
    }
  }, "Pane data must be JSON");
export const openPaneRequestSchema = z.object({
  modId: modIdSchema,
  data: paneDataSchema,
});

/** Mods ship browser bundles, never executable main-process code. */
export const modManifestSchema = z.object({
  id: modIdSchema,
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(40),
  modApiVersion: z.literal(MOD_API_VERSION),
  apiVersion: z.literal(API_VERSION),
  entry: asset.refine((name) => name.endsWith(".js")),
  stylesheet: asset.refine((name) => name.endsWith(".css")).optional(),
  page: z.object({ title: z.string().min(1).max(80) }),
  /** Drawn in one color to match the theme. Mods without one get a generic icon. */
  icon: iconSchema.optional(),
  terminal: z.literal(true).optional(),
  /** Lets the mod add code comments to the unsent reply of the task its frame is opened on. */
  comments: z.literal(true).optional(),
  operations: z
    .array(
      z.custom<OperationName>(
        (value) => typeof value === "string" && Object.hasOwn(operations, value),
      ),
    )
    .max(100),
});

export type ModManifest = z.infer<typeof modManifestSchema>;
export interface ModPage {
  manifest: ModManifest;
  script: string;
  css: string;
  enabled: boolean;
  bundled: boolean;
  /** Whether a blank pane and the pane menu offer this mod, while it is enabled. */
  inNewPanes: boolean;
}
/** The panes built into the shell, in the order they follow mods by default. */
export const shellPaneKinds = ["files", "browser", "task-list", "task"] as const;
export type ShellPaneKind = (typeof shellPaneKinds)[number];
export interface ShellPane {
  kind: ShellPaneKind;
  /** Whether a blank pane and the pane menu offer this pane. */
  inNewPanes: boolean;
}
export type PaneEntry = ModPage | ShellPane;

/** A built-in pane's ID in `ui.mods`. No mod ID contains a colon, so the two can't collide. */
export function shellPaneId(kind: ShellPaneKind): string {
  return `pane:${kind}`;
}

export function paneEntryId(entry: PaneEntry): string {
  return "manifest" in entry ? entry.manifest.id : shellPaneId(entry.kind);
}

export interface ModCatalog {
  pages: ModPage[];
  shellPanes: ShellPane[];
  /** The user's order of mod and built-in pane IDs. It may omit some. */
  order: string[];
  sdk: string;
  errors: string[];
}

export interface ModTheme {
  vars: Record<string, string>;
  flags: Record<string, string>;
}

/** Cmd/Ctrl+1 through 9 jump to that page, read by physical key; 9 is always the last page. */
export const pageNumberKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

/**
 * Commands the shell can send to a mod. Nothing sends "close" now that every mod opens in a
 * Workspace pane, where Cmd/Ctrl+W closes the pane.
 */
export type ModCommand = "close";

export const modMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  // The frame gained focus. The shell gets no event when focus moves between two frames.
  z.object({ type: z.literal("focus") }),
  z.object({ type: z.literal("error"), message: z.string().max(2000) }),
  z.object({
    type: z.literal("invoke"),
    id: z.number().int().nonnegative(),
    request: z.unknown(),
  }),
  z.object({
    type: z.literal("openTask"),
    id: z.number().int().nonnegative(),
    taskId: uuidV7Schema,
  }),
  z.object({
    type: z.literal("openPane"),
    id: z.number().int().nonnegative(),
    request: z.unknown(),
  }),
  // JSON for the shell to save: a Workspace pane's data, or an edit to the journal.
  z.object({
    type: z.literal("savePane"),
    id: z.number().int().nonnegative(),
    data: z.string(),
  }),
  z.object({
    type: z.literal("terminal"),
    id: z.number().int().nonnegative(),
    request: terminalRequestSchema,
  }),
  // The host checks the request, so that an invalid comment is answered with the reason.
  z.object({
    type: z.literal("comments"),
    id: z.number().int().nonnegative(),
    request: z.unknown(),
  }),
  z.object({
    type: z.literal("shortcut"),
    // "[" and "]" stand for Cmd/Ctrl+Shift+[ and ], the previous and next page.
    // With Cmd/Ctrl, "1" through "9" jump to a page and "," opens settings.
    // "b" is Cmd/Ctrl+B, which toggles Bot.
    // "j" is Cmd/Ctrl+J, which adds a note to the journal. Pressed again, it opens the journal.
    // "t" is Cmd/Ctrl+T, which opens a new workspace.
    // "u" is Cmd/Ctrl+U, which shows usage details.
    // "d" and "D" are Cmd/Ctrl+D and Cmd/Ctrl+Shift+D, which split a Workspace pane.
    // "a", "m", and "e" cycle the default agent, model, and effort; uppercase is with Shift,
    // which cycles backward.
    // "previousPane" and "nextPane" are Cmd/Ctrl+[ and ] without Shift, sent only from a
    // Workspace pane.
    key: z.enum([
      "b",
      "n",
      "p",
      "j",
      "k",
      "t",
      "u",
      "?",
      "a",
      "A",
      "m",
      "M",
      "e",
      "E",
      "d",
      "D",
      "[",
      "]",
      "Escape",
      "previousPane",
      "nextPane",
      ",",
      ...pageNumberKeys,
    ]),
    command: z.boolean(),
  }),
]);

export type ModMessage = z.infer<typeof modMessageSchema>;
export type ModRequest = ApiRequest;

export function disabledModIds(value: unknown): string[] {
  const result = z.object({ disabledIds: z.array(z.string()) }).safeParse(value);
  return result.success ? result.data.disabledIds : [];
}

export function terminalEnabledModIds(value: unknown, deviceId: string): string[] {
  const result = z
    .object({ terminalDeviceId: z.literal(deviceId), terminalEnabledIds: z.array(z.string()) })
    .safeParse(value);
  return result.success ? result.data.terminalEnabledIds : [];
}

/**
 * The user's choices of which mods and built-in panes new panes list, from `ui.mods`. Null before the first
 * catalog scan has recorded any.
 */
export function newPaneMods(value: unknown): Record<string, boolean> | null {
  const result = z.object({ inNewPanes: z.record(z.string(), z.boolean()) }).safeParse(value);
  return result.success ? result.data.inNewPanes : null;
}

/** The user's order of mods and built-in panes from `ui.mods`. */
export function modOrder(value: unknown): string[] {
  const result = z.object({ order: z.array(z.string()) }).safeParse(value);
  return result.success ? result.data.order : [];
}

/** Puts ordered entries first; entries missing from the order, such as new installs, follow. */
export function sortPaneEntries<T extends PaneEntry>(entries: T[], order: string[]): T[] {
  const rank = (entry: T) => {
    const index = order.indexOf(paneEntryId(entry));
    return index === -1 ? order.length : index;
  };
  return [...entries].sort((a, b) => rank(a) - rank(b));
}
