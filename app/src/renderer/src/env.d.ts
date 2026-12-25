import type { BottleneckBridge } from "../../shared/ipc";

declare global {
  /** The app's package version, inlined at build time. */
  const __APP_VERSION__: string;
  interface Window {
    bottleneck: BottleneckBridge;
  }
  /** Window Controls Overlay, which TypeScript's DOM library does not include yet. */
  interface Navigator {
    readonly windowControlsOverlay?: EventTarget & { readonly visible: boolean };
  }
}

export {};
