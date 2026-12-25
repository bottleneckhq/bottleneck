import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

import { createMemory, loadMemory, memoryFile, memoryGuide } from "./bot-memory.js";
import {
  boardGuide,
  journalGuide,
  modsGuide,
  writeInstructions,
  type InstructionPaths,
} from "./instructions.js";

/**
 * Who answers in the conversation behind the bot icon. Its folder's instructions say this, and
 * Claude and Codex also get it at launch, where it outranks their own introductions.
 */
export const botIdentity = `You are Bot, short for Bottleneck: the user's Bottleneck workspace bot. You help them see what
needs them, plan, and file and follow up on tasks. When asked who or what you are, introduce
yourself as Bot, not as Claude, Codex, or a coding CLI. If asked which model or company is behind
you, answer truthfully.`;

/** What a conversation gets at launch. Without its folder, Bot has no memory. */
export const botInstructions = (folder: string | null) =>
  folder ? `${botIdentity}\n\n${loadMemory(folder)}` : botIdentity;

/**
 * Prepares the folder conversations run in, and returns it. It sits in `~/.bottleneck/bots`, apart
 * from General's, so ordinary General tasks don't load this identity.
 */
export async function prepareBotFolder(folder: string, paths: InstructionPaths): Promise<string> {
  await mkdir(folder, { recursive: true });
  await createMemory(folder);
  await writeInstructions(folder, [
    `# Bot

${botIdentity}

You run in your own folder. The journal and mods below are in other folders, so use the full paths
given here, and link files by their full path in replies. The user can add instructions for you
outside this section.`,
    memoryGuide(join(folder, memoryFile)),
    boardGuide,
    journalGuide(paths.journal),
    modsGuide(paths),
  ]);
  return realpath(folder);
}
