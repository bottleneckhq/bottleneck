import { readFileSync } from "node:fs";

import type { SessionRequest } from "./types.js";

/** Sent by every ACP agent: the host offers no filesystem or terminal execution. */
export const acpInitialize = {
  protocolVersion: 1,
  clientCapabilities: {},
  clientInfo: { name: "bottleneck", version: "0.0.0" },
};

/** ACP content blocks; agents advertise image support during initialize. */
export function acpPrompt(request: Pick<SessionRequest, "prompt" | "images">) {
  return [
    ...(request.images ?? []).map((image) => ({
      type: "image",
      mimeType: image.mediaType,
      data: readFileSync(image.path).toString("base64"),
    })),
    ...(request.prompt || !request.images?.length ? [{ type: "text", text: request.prompt }] : []),
  ];
}
