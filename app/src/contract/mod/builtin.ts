import { codeDiffMod } from "../../renderer/mods/code-diff/manifest.js";
import { gitVisualizerMod } from "../../renderer/mods/git-visualizer/manifest.js";
import { notesMod } from "../../renderer/mods/notes/manifest.js";
import { performanceMod } from "../../renderer/mods/performance/manifest.js";
import { terminalMod } from "../../renderer/mods/terminal/manifest.js";
import type { ModManifest } from "./index.js";

export const bundledMods: Array<{
  manifest: ModManifest;
  bundleEntry: string;
}> = [terminalMod, codeDiffMod, gitVisualizerMod, notesMod, performanceMod];
