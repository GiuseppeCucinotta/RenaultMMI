import type { ComponentType } from "react";

export interface SettingsSubpageProps {
  onBack: () => void;
  title?: string;
}

export interface SettingsSubpageEntry {
  id: string;
  /** "wide" takes the full area right of CategoryRail; "panel" keeps CategoryArtworkSlot visible on the right. */
  layout: "wide" | "panel";
  /** Optional 3D model id when layout === "panel". */
  artwork?: string;
  /** When true, the subpage renders its own top bar (e.g. combining Back + title + Tabs on one row). */
  customHeader?: boolean;
  Component: ComponentType<SettingsSubpageProps>;
}

const subpages = new Map<string, SettingsSubpageEntry>();

/** Registers a settings subpage component under its schema `subpageId`. */
export function registerSettingsSubpage(entry: SettingsSubpageEntry): void {
  subpages.set(entry.id, entry);
}

/** Looks up a registered settings subpage by id, or `undefined` when none is registered. */
export function getSettingsSubpage(id: string): SettingsSubpageEntry | undefined {
  return subpages.get(id);
}
