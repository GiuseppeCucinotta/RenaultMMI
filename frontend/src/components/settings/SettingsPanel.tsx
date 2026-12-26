import { useCallback, useEffect, useRef } from "react";

import {
  resolveScrollActiveArtwork,
  type PlannedCategory,
  type ScrollArtworkEntry,
} from "@/lib/settings-layout";
import type { FieldValue } from "@/types/settings";
import { FieldRenderer } from "./fields";
import { ScrollBlurArea } from "./ScrollBlurArea";

export interface SettingsPanelProps {
  category: PlannedCategory;
  onFieldChange: (fieldId: string, value: FieldValue) => void;
  onOpenSubpage?: (subpageId: string, label: string) => void;
  onActiveArtworkChange?: (artwork: string | undefined) => void;
  /** Resolved "no settings yet" message. */
  emptyLabel: string;
}

/**
 * Center column: the settings themselves.
 *
 * Purely a renderer for the planner's output — it iterates groups and fields and
 * never inspects a `kind`, an id or a label. It deliberately prints **no
 * heading**: the only title on screen is the section header in the left column,
 * so switching category does not swap a title in and out.
 *
 * Delegates scrolling and the progressive bottom blur to {@link ScrollBlurArea},
 * and reports the group crossing the scroll focus threshold so the 3D artwork
 * slot can swap models dynamically as the user scrolls.
 */
export function SettingsPanel({
  category,
  onFieldChange,
  onOpenSubpage,
  onActiveArtworkChange,
  emptyLabel,
}: SettingsPanelProps) {
  const lastArtworkRef = useRef<string | undefined>(undefined);
  const categoryRef = useRef(category);
  categoryRef.current = category;
  const onActiveArtworkChangeRef = useRef(onActiveArtworkChange);
  onActiveArtworkChangeRef.current = onActiveArtworkChange;

  const reportArtwork = useCallback((next: string | undefined) => {
    if (lastArtworkRef.current === next) return;
    lastArtworkRef.current = next;
    onActiveArtworkChangeRef.current?.(next);
  }, []);

  useEffect(() => {
    if (category.empty) {
      reportArtwork(undefined);
    }
  }, [category.empty, reportArtwork]);

  const handleScrollMetrics = useCallback(
    (viewport: HTMLDivElement) => {
      const currentCategory = categoryRef.current;
      if (currentCategory.empty) {
        reportArtwork(undefined);
        return;
      }

      const viewportRect = viewport.getBoundingClientRect();
      const groupById = new Map(currentCategory.groups.map((group) => [group.id, group]));
      const entries: ScrollArtworkEntry[] = [];

      for (const node of viewport.querySelectorAll<HTMLElement>("[data-settings-group]")) {
        const groupId = node.dataset.settingsGroup;
        if (!groupId) continue;
        const group = groupById.get(groupId);
        if (!group) continue;
        const rect = node.getBoundingClientRect();
        entries.push({
          artwork: group.artwork,
          top: rect.top - viewportRect.top,
          bottom: rect.bottom - viewportRect.top,
        });
      }

      const nextArtwork = resolveScrollActiveArtwork(
        entries,
        0,
        viewport.clientHeight,
        currentCategory.artwork,
      );
      reportArtwork(nextArtwork);
    },
    [reportArtwork],
  );

  if (category.empty) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center">
        <p className="text-base text-warm-100/40">{emptyLabel}</p>
      </div>
    );
  }

  return (
    <ScrollBlurArea syncKey={category} onScrollMetricsChange={handleScrollMetrics}>
      {category.groups.map((group) => (
        <div key={group.id} data-settings-group={group.id} className="flex flex-col">
          {group.label ? (
            <p className="mb-1 text-xs uppercase tracking-[0.2em] text-warm-100/40">
              {group.label}
            </p>
          ) : null}
          {group.fields.map((planned) => (
            <FieldRenderer
              key={planned.field.id}
              planned={planned}
              onChange={(value) => onFieldChange(planned.field.id, value)}
              onOpenSubpage={onOpenSubpage}
            />
          ))}
        </div>
      ))}
    </ScrollBlurArea>
  );
}
