import { once } from "node:events";
import { lstatSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";

import { z } from "zod";

import { ApiError } from "../ipc/router.js";
import { readBrowserReviewPairing } from "./registration.js";

const messageSchema = z.object({ key: z.string(), request: z.unknown() });
const maxRequestSize = 32 * 1024 * 1024 + 1024;

export async function startBrowserReviewServer(
  userData: string,
  handle: (input: unknown) => Record<string, unknown>,
) {
  const pairing = readBrowserReviewPairing(join(userData, "browser-review.json"));
  if (!pairing)
    throw new Error("Browser review pairing is missing. Reconnect from the Bottleneck app menu.");
  const directory = lstatSync(dirname(pairing.socket));
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    (directory.mode & 0o077) !== 0
  )
    throw new Error("The browser review socket directory must be private to this user.");
  // The single-instance lock ensures only this Bottleneck process owns the endpoint.
  const previous = lstatSync(pairing.socket, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isSocket()) throw new Error("The browser review socket path is in use.");
    unlinkSync(pairing.socket);
  }
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setTimeout(15_000, () => socket.destroy());
    void (async () => {
      try {
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of socket) {
          length += (chunk as Buffer).length;
          if (length > maxRequestSize) {
            socket.destroy();
            return;
          }
          chunks.push(chunk as Buffer);
        }
        const message = messageSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (message.key !== pairing.key)
          throw new ApiError("forbidden", "Browser review pairing is invalid.");
        socket.end(JSON.stringify({ ok: true, ...handle(message.request) }));
      } catch (error) {
        if (!(error instanceof ApiError)) console.error("Browser review import failed", error);
        socket.end(
          JSON.stringify({
            ok: false,
            error:
              error instanceof ApiError
                ? error.message
                : "Bottleneck could not import this review.",
          }),
        );
      }
    })();
  });
  const listening = once(server, "listening");
  server.listen(pairing.socket);
  await listening;
  server.on("error", (error) => console.error("Browser review connection failed", error));
  return () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
}
