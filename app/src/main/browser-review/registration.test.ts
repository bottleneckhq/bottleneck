import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import { browserReviewRegistration, readBrowserReviewPairing } from "./registration.js";

test.runIf(process.platform === "darwin")(
  "pairs the fixed extension, keeps the same key on reconnect, and disconnects",
  () => {
    const root = mkdtempSync("/tmp/bottleneck-pair-");
    try {
      const userData = join(root, "profile");
      const registration = browserReviewRegistration({
        appData: root,
        userData,
        appPath: "/Bottleneck.app/Contents/Resources/app.asar",
        electron: "/Bottleneck.app/Contents/MacOS/Bottleneck",
        packaged: true,
      });
      expect(registration.connected()).toBe(false);
      registration.pair();
      expect(registration.connected()).toBe(true);

      const manifest = JSON.parse(
        readFileSync(
          new URL("../../../../chrome-extension/manifest.json", import.meta.url),
          "utf8",
        ),
      );
      const extensionId = createHash("sha256")
        .update(Buffer.from(manifest.key, "base64"))
        .digest("hex")
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (n) => String.fromCharCode(97 + Number.parseInt(n, 16)));
      const pairing = readBrowserReviewPairing(join(userData, "browser-review.json"));
      expect(pairing?.origin).toBe(`chrome-extension://${extensionId}/`);
      const launcher = join(userData, "browser-review", "native-host");
      expect(lstatSync(launcher).mode & 0o777).toBe(0o700);
      expect(readFileSync(launcher, "utf8")).toContain(
        "'/Bottleneck.app/Contents/MacOS/Bottleneck' '--browser-review-host'",
      );
      registration.pair();
      expect(readBrowserReviewPairing(join(userData, "browser-review.json"))?.key).toBe(
        pairing?.key,
      );
      registration.disconnect();
      expect(registration.connected()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.runIf(process.platform === "darwin")(
  "restores an existing pairing for both unpacked checkout IDs",
  () => {
    const root = mkdtempSync("/tmp/bottleneck-pair-");
    try {
      const options = {
        appData: root,
        userData: join(root, "profile"),
        appPath: join(root, "app"),
        electron: "/Electron.app/Contents/MacOS/Electron",
      };
      const extension = join(root, "chrome-extension");
      mkdirSync(extension);
      writeFileSync(join(extension, "manifest.json"), "{}");
      browserReviewRegistration({ ...options, packaged: true }).pair();
      const config = join(options.userData, "browser-review.json");
      const previous = readBrowserReviewPairing(config);
      const id = createHash("sha256")
        .update(realpathSync(extension))
        .digest("hex")
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
      const legacyOrigin = `chrome-extension://${id}/`;

      expect(browserReviewRegistration({ ...options, packaged: false }).restore()).toBe(true);
      const pairing = readBrowserReviewPairing(config);
      expect(pairing?.key).toBe(previous?.key);
      expect(pairing?.allowedOrigins).toEqual([previous?.origin, legacyOrigin]);
      const nativeManifest = JSON.parse(
        readFileSync(
          join(root, "Google/Chrome/NativeMessagingHosts/dev.bottleneck.browser_review.json"),
          "utf8",
        ),
      );
      expect(nativeManifest.allowed_origins).toEqual(pairing?.allowedOrigins);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.runIf(process.platform === "darwin")(
  "restore refreshes the launcher after the app or Electron moves",
  () => {
    const root = mkdtempSync("/tmp/bottleneck-pair-");
    try {
      const options = {
        appData: root,
        userData: join(root, "profile"),
        appPath: join(root, "app"),
        electron: "/electron@1/Electron",
        packaged: false,
      };
      browserReviewRegistration(options).pair();
      const config = join(options.userData, "browser-review.json");
      const launcher = join(options.userData, "browser-review", "native-host");
      const key = readBrowserReviewPairing(config)?.key;

      const upgraded = { ...options, electron: "/electron@2/Electron" };
      expect(browserReviewRegistration(upgraded).restore()).toBe(true);
      expect(readFileSync(launcher, "utf8")).toContain("'/electron@2/Electron'");
      expect(readBrowserReviewPairing(config)).toMatchObject({ electron: upgraded.electron, key });

      const moved = { ...upgraded, appPath: join(root, "moved") };
      expect(browserReviewRegistration(moved).restore()).toBe(true);
      expect(readFileSync(launcher, "utf8")).toContain(`'${moved.appPath}'`);

      const written = lstatSync(launcher).ino;
      expect(browserReviewRegistration(moved).restore()).toBe(true);
      expect(lstatSync(launcher).ino).toBe(written);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
