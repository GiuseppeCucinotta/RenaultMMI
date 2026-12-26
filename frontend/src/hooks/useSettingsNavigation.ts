import { useCallback, useEffect, useRef } from "react";

/** Marks the elements the settings view steps through (rail items, field rows). */
export const SETTINGS_FOCUSABLE_SELECTOR = "[data-settings-focusable]";

export interface SettingsNavigationOptions {
  enabled?: boolean;
}

export interface SettingsNavigation {
  containerRef: React.RefObject<HTMLDivElement>;
}

/** Reads a field row's declared kind from its data attribute. */
function rowKind(element: HTMLElement): string {
  return element.dataset.settingsRowKind ?? "";
}

function horizontalStepDelta(key: string): 1 | -1 | null {
  if (key === "ArrowRight") return 1;
  if (key === "ArrowLeft") return -1;
  return null;
}

function focusDelta(key: string): 1 | -1 | null {
  if (key === "ArrowDown" || key === "ArrowRight") return 1;
  if (key === "ArrowUp" || key === "ArrowLeft") return -1;
  return null;
}

/**
 * Keyboard navigation for the Settings view.
 *
 * The panel is touch-driven: a tap activates a row, and the field controls
 * (`ui/slider`, `ui/switch`, `ui/segmented`) own every gesture themselves. This
 * hook only keeps it usable from a keyboard, where a slider has to be stepped
 * through the same buttons the tap target uses:
 *
 * - `slider` / `stepper` rows: arrows adjust the value by its declared `step`,
 *   by clicking the row's own `[data-settings-step]` button. Radix's fine-grained
 *   keyboard control is deliberately not used, because it consumes the arrows
 *   before focus can move.
 * - every other row: arrows move focus.
 * - `Escape` returns focus to the first item (the category rail).
 * - `Enter` / `Space` activate the focused row.
 *
 * There is no wheel handling on purpose: a wheel is a scrolling gesture, and
 * `preventDefault()`-ing it here is what stopped the panel from scrolling.
 */
export function useSettingsNavigation({
  enabled = true,
}: SettingsNavigationOptions = {}): SettingsNavigation {
  const containerRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef(0);

  const getItems = useCallback(
    () =>
      containerRef.current
        ? Array.from(
            containerRef.current.querySelectorAll<HTMLElement>(SETTINGS_FOCUSABLE_SELECTOR),
          ).filter((element) => !(element as HTMLButtonElement).disabled && element.tabIndex !== -1)
        : [],
    [],
  );

  const focusIndex = useCallback(
    (index: number) => {
      const items = getItems();
      if (items.length === 0) return;
      const wrapped = ((index % items.length) + items.length) % items.length;
      items[wrapped]?.focus({ preventScroll: true });
      indexRef.current = wrapped;
    },
    [getItems],
  );

  const stepFocused = useCallback((direction: 1 | -1) => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement)) return false;
    const row = focused.closest<HTMLElement>("[data-settings-row-kind]");
    if (!row) return false;

    const kind = rowKind(row);
    if (kind !== "slider" && kind !== "stepper") return false;

    const button = row.querySelector<HTMLButtonElement>(
      direction > 0 ? "[data-settings-step='up']" : "[data-settings-step='down']",
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    const currentIndex = () => {
      const items = getItems();
      const focused = document.activeElement;
      const index = focused ? items.indexOf(focused as HTMLElement) : -1;
      return index === -1 ? indexRef.current : index;
    };

    const activate = (event: Event) => {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement)) return;
      if (!container.contains(focused)) return;
      const control = focused.querySelector<HTMLElement>(
        "button, [role='switch'], [role='radio'], [role='slider']",
      );
      const target = control ?? focused;
      if (target instanceof HTMLButtonElement && target.disabled) return;
      event.preventDefault();
      target.click();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const horizontal = horizontalStepDelta(event.key);
      if (horizontal !== null && stepFocused(horizontal)) {
        event.preventDefault();
        return;
      }
      const delta = focusDelta(event.key);
      if (delta !== null) {
        event.preventDefault();
        focusIndex(currentIndex() + delta);
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        activate(event);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        focusIndex(0);
      }
    };

    const onFocusIn = () => {
      const items = getItems();
      const focused = document.activeElement;
      if (!focused || !container.contains(focused)) return;
      const index = items.indexOf(focused as HTMLElement);
      if (index !== -1) indexRef.current = index;
    };

    container.addEventListener("keydown", onKeyDown);
    container.addEventListener("focusin", onFocusIn);

    if (getItems().length > 0 && !container.contains(document.activeElement)) {
      focusIndex(0);
    }

    return () => {
      container.removeEventListener("keydown", onKeyDown);
      container.removeEventListener("focusin", onFocusIn);
    };
  }, [enabled, focusIndex, getItems, stepFocused]);

  return { containerRef };
}
