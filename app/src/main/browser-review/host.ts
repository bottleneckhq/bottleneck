import { spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { endianness } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { readBrowserReviewPairing, type BrowserReviewPairing } from "./registration.js";

const maxRequestSize = 32 * 1024 * 1024;
const maxReplySize = 512 * 1024;
const isLE = endianness() === "LE";

async function readRequest() {
  const chunks: Buffer[] = [];
  let received = 0;
  let length: number | undefined;
  for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
    chunks.push(chunk);
    received += chunk.length;
    if (length === undefined && received >= 4) {
      const header = Buffer.concat(chunks, 4);
      length = isLE ? header.readUInt32LE() : header.readUInt32BE();
      if (length < 2 || length > maxRequestSize)
        throw new Error("The review is too large. Use fewer screenshots.");
    }
    if (length !== undefined && received >= length + 4) {
      return Buffer.concat(chunks, length + 4).subarray(4);
    }
  }
  throw new Error("Chrome did not send a complete review.");
}

async function exchange(pairing: BrowserReviewPairing, request: Buffer) {
  const socket = createConnection(pairing.socket);
  socket.setTimeout(15_000, () =>
    socket.destroy(
      new Error("Bottleneck did not confirm the review. Retry to check the submission."),
    ),
  );
  socket.on("connect", () => {
    socket.write(`{"key":${JSON.stringify(pairing.key)},"request":`);
    socket.write(request);
    socket.end("}");
  });
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of socket) {
    length += chunk.length;
    if (length > maxReplySize) {
      socket.destroy();
      throw new Error("The Bottleneck reply was too large.");
    }
    chunks.push(chunk);
  }
  if (!length)
    throw new Error("Bottleneck did not confirm the review. Retry to check the submission.");
  return Buffer.concat(chunks);
}

function connectionUnavailable(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

async function send(pairing: BrowserReviewPairing, request: Buffer) {
  try {
    return await exchange(pairing, request);
  } catch (error) {
    if (!connectionUnavailable(error)) throw error;
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: pairing.path,
    BOTTLENECK_USER_DATA: pairing.userData,
  };
  delete env["ELECTRON_RENDERER_URL"];
  delete env["ELECTRON_RUN_AS_NODE"];
  const args = [...(pairing.packaged ? [] : [pairing.appPath]), "--browser-review-background"];
  const child = spawn(pairing.electron, args, {
    cwd: pairing.appPath,
    detached: true,
    stdio: "ignore",
    env,
  });
  await once(child, "spawn");
  child.unref();
  // If another launcher won Bottleneck's instance lock, wait for that instance's socket.
  const deadline = Date.now() + 10_000;
  do {
    await delay(200);
    try {
      return await exchange(pairing, request);
    } catch (error) {
      if (!connectionUnavailable(error)) throw error;
    }
  } while (Date.now() < deadline);
  throw new Error(
    "Couldn't connect to Bottleneck. In Bottleneck, reconnect the browser extension from the app menu.",
  );
}

export async function runBrowserReviewHost(
  config: string,
  origin: string | undefined,
): Promise<void> {
  let reply: Buffer;
  try {
    const pairing = readBrowserReviewPairing(config);
    if (!pairing || !origin || !(pairing.allowedOrigins ?? [pairing.origin]).includes(origin))
      throw new Error("This extension is not paired with Bottleneck.");
    const request = await readRequest();
    // Validate one JSON value before forwarding it into the local socket envelope.
    JSON.parse(request.toString("utf8"));
    reply = await send(pairing, request);
  } catch (error) {
    reply = Buffer.from(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : "Bottleneck could not receive this review.",
      }),
    );
  }
  const header = Buffer.alloc(4);
  if (isLE) header.writeUInt32LE(reply.length);
  else header.writeUInt32BE(reply.length);
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(Buffer.concat([header, reply]), (error) =>
      error ? reject(error) : resolve(),
    );
  });
}
