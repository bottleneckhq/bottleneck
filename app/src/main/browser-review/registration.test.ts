import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

      const pairing = readBrowserReviewPairing(join(userData, "browser-review.json"));
      // This ID comes from the `key` in the extension's manifest.
      expect(pairing?.origin).toBe("chrome-extension://iknlfkiggldjoaibklgkanipflgkkile/");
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
  "restore drops extra extension IDs that older versions allowed",
  () => {
    const root = mkdtempSync("/tmp/bottleneck-pair-");
    try {
      const registration = browserReviewRegistration({
        appData: root,
        userData: join(root, "profile"),
        appPath: join(root, "app"),
        electron: "/Electron.app/Contents/MacOS/Electron",
        packaged: false,
      });
      registration.pair();
      const config = join(root, "profile", "browser-review.json");
      const previous = readBrowserReviewPairing(config);
      const manifest = join(
        root,
        "Google/Chrome/NativeMessagingHosts/dev.bottleneck.browser_review.json",
      );
      const current = JSON.parse(readFileSync(manifest, "utf8"));
      const legacyOrigin = `chrome-extension://${"a".repeat(32)}/`;
      writeFileSync(
        manifest,
        JSON.stringify({ ...current, allowed_origins: [previous?.origin, legacyOrigin] }),
      );

      expect(registration.restore()).toBe(true);
      expect(JSON.parse(readFileSync(manifest, "utf8")).allowed_origins).toEqual([
        previous?.origin,
      ]);
      expect(readBrowserReviewPairing(config)?.key).toBe(previous?.key);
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
