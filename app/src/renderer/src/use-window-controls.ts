import { useEffect, useState } from "react";

/**
 * Whether the OS draws window controls over the app, as macOS does with its traffic lights in
 * the hidden title bar. False in fullscreen, where macOS hides them, and on platforms with a
 * native frame.
 */
export function useWindowControlsOverlay(): boolean {
  const overlay = navigator.windowControlsOverlay;
  const [visible, setVisible] = useState(() => overlay?.visible ?? false);

  useEffect(() => {
    if (!overlay) return;
    const sync = () => setVisible(overlay.visible);
    sync();
    overlay.addEventListener("geometrychange", sync);
    return () => overlay.removeEventListener("geometrychange", sync);
  }, [overlay]);

  return visible;
}
