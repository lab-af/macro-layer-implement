/**
 * The Keyboard Lock API lets a page (while in fullscreen, Chrome/Edge only)
 * ask the OS to stop intercepting reserved shortcuts - like Win+Shift+S or
 * Win+V - so they can be captured as ordinary keydown/keyup events instead.
 * It's not in TypeScript's standard DOM types yet, so we access it through
 * a narrow, explicitly-typed surface here rather than sprinkling `any`
 * casts through main.ts.
 */
interface KeyboardLockNavigator extends Navigator {
  keyboard?: {
    lock(codes?: string[]): Promise<void>;
    unlock(): void;
  };
}

export function keyboardLockSupported(): boolean {
  return typeof (navigator as KeyboardLockNavigator).keyboard?.lock === "function";
}

/** Best-effort: enters fullscreen and requests keyboard lock. Resolves to
 * true if both succeeded, false if either was unavailable or denied - in
 * which case recording still works for everything except OS-reserved
 * shortcuts, so callers should proceed either way. */
export async function tryLockKeyboardForRecording(): Promise<boolean> {
  if (!keyboardLockSupported()) return false;
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    }
    await (navigator as KeyboardLockNavigator).keyboard!.lock();
    return true;
  } catch {
    return false;
  }
}

export function unlockKeyboardAfterRecording(): void {
  if (keyboardLockSupported()) {
    (navigator as KeyboardLockNavigator).keyboard!.unlock();
  }
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}
