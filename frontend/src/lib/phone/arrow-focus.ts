import type { KeyboardEvent } from "react";

/**
 * Keyboard convenience for touch lists: ArrowUp/ArrowDown move focus between
 * the `[data-list-item]` buttons inside the element that owns the handler.
 */
export function focusSiblingOnArrow(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>("[data-list-item]:not([disabled])"),
  );
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = items[Math.min(items.length - 1, Math.max(0, index < 0 ? 0 : index + step))];
  event.preventDefault();
  next?.focus();
  next?.scrollIntoView({ block: "nearest" });
}
