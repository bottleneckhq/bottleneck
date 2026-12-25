import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

const hostName = "dev.bottleneck.browser_review";
const extensionOrigin = "chrome-extension://iknlfkiggldjoaibklgkanipflgkkile/";
export const browserHostFlag = "--browser-review-host";

const pairingSchema = z.object({
  socket: z.string(),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.string(),
  allowedOrigins: z.array(z.string()).optional(),
  electron: z.string(),
  appPath: z.string(),
  userData: z.string(),
  packaged: z.boolean().default(false),
  path: z.string().optional(),
});

export type BrowserReviewPairing = z.output<typeof pairingSchema>;

export function readBrowserReviewPairing(file: string): BrowserReviewPairing | undefined {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new Error("The browser review pairing file must be private to this user.");
  }
  return pairingSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function writeAtomic(path: string, value: string, mode: number) {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temporary, value, { mode, flag: "wx" });
  try {
    renameSync(temporary, path);
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
  }
}

export function browserReviewRegistration(options: {
  appData: string;
  userData: string;
  appPath: string;
  electron: string;
  packaged: boolean;
}) {
  const directory = join(options.userData, "browser-review");
  const socket = join(directory, "bridge.sock");
  const launcher = join(directory, "native-host");
  const config = join(options.userData, "browser-review.json");
  const origins = [extensionOrigin];
  const extensionDir = join(options.appPath, "..", "chrome-extension");
  if (
    !options.packaged &&
    lstatSync(join(extensionDir, "manifest.json"), { throwIfNoEntry: false })?.isFile()
  ) {
    // The first unpacked builds used Chromium's path-based ID. An existing installation
    // can keep that ID on reload even after the manifest gains a public key.
    const checkoutId = createHash("sha256")
      .update(realpathSync(extensionDir))
      .digest("hex")
      .slice(0, 32)
      .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
    const checkoutOrigin = `chrome-extension://${checkoutId}/`;
    if (checkoutOrigin !== extensionOrigin) origins.push(checkoutOrigin);
  }
  // Chrome and Brave look in the Chrome native host directory on macOS.
  const manifest = join(
    options.appData,
    "Google",
    "Chrome",
    "NativeMessagingHosts",
    `${hostName}.json`,
  );

  function registeredOrigins(): string[] | undefined {
    if (!lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return undefined;
    const registered = JSON.parse(readFileSync(manifest, "utf8"));
    if (registered?.path !== launcher || !Array.isArray(registered.allowed_origins))
      return undefined;
    return registered.allowed_origins.includes(extensionOrigin)
      ? registered.allowed_origins
      : undefined;
  }

  function connected() {
    return Boolean(registeredOrigins());
  }

  function pair() {
    if (Buffer.byteLength(socket) > 103)
      throw new Error("The Bottleneck profile path is too long for the browser connection.");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
      throw new Error("The browser review directory must be private to this user.");
    const current = readBrowserReviewPairing(config);
    const pairing: BrowserReviewPairing = {
      socket,
      key: current?.key ?? randomBytes(32).toString("hex"),
      origin: extensionOrigin,
      allowedOrigins: origins,
      electron: options.electron,
      appPath: options.appPath,
      userData: options.userData,
      packaged: options.packaged,
      path: process.env["PATH"],
    };
    const args = [...(options.packaged ? [] : [options.appPath]), browserHostFlag, config];
    writeAtomic(config, JSON.stringify(pairing), 0o600);
    writeAtomic(
      launcher,
      `#!/bin/sh\nexec ${[options.electron, ...args].map(shellQuote).join(" ")} "$@"\n`,
      0o700,
    );
    mkdirSync(dirname(manifest), { recursive: true });
    writeAtomic(
      manifest,
      JSON.stringify({
        name: hostName,
        description: "Bottleneck local page review",
        path: launcher,
        type: "stdio",
        allowed_origins: origins,
      }),
      0o644,
    );
  }

  return {
    connected,
    pair,
    restore() {
      const registered = registeredOrigins();
      if (!registered) return false;
      const saved = readBrowserReviewPairing(config);
      const matches = (values: readonly string[]) =>
        values.length === origins.length && origins.every((origin) => values.includes(origin));
      // The launcher holds absolute paths, which change when the app moves or Electron is upgraded.
      const moved =
        saved?.electron !== options.electron ||
        saved.appPath !== options.appPath ||
        saved.packaged !== options.packaged;
      if (moved || !matches(registered) || !matches(saved.allowedOrigins ?? [saved.origin])) pair();
      return true;
    },
    disconnect() {
      if (connected()) unlinkSync(manifest);
    },
  };
}
