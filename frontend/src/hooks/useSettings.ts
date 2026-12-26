import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SETTINGS_HEALTH_POLL_MS } from "@/constants/settings";
import { MOCK_SETTINGS_STATE } from "@/data/settings.mock";
import {
  checkSettingsHealth,
  fetchSettingsState,
  getSettingsEndpoint,
  patchSettingsValues,
  resetSettingsCategory,
  subscribeSettings,
} from "@/services/settings";
import {
  isValueField,
  type CategoryDef,
  type FieldValue,
  type SettingsCategoryId,
  type SettingsMode,
  type SettingsState,
  type SettingsValues,
} from "@/types/settings";

/** Coalescing window for rapid writes (e.g. continuous slider drags) to protect SD storage and avoid jitter. */
const PATCH_THROTTLE_MS = 150;

export interface UseSettingsResult {
  mode: SettingsMode;
  isService: boolean;
  categories: CategoryDef[];
  values: SettingsState["values"];
  activeCategoryId: SettingsCategoryId | null;
  selectCategory: (categoryId: SettingsCategoryId) => void;
  /** Optimistic write; coalesces rapid updates and rolls back if the service rejects them. */
  setValue: (categoryId: SettingsCategoryId, fieldId: string, value: FieldValue) => Promise<void>;
  /** Optimistic multi-field write in a single PATCH (e.g. applying an EQ preset). */
  setValues: (categoryId: SettingsCategoryId, patch: SettingsValues) => Promise<void>;
  resetCategory: (categoryId: SettingsCategoryId) => Promise<void>;
}

/**
 * Settings state for the renderer.
 *
 * Deliberately mirrors `useCd`: probe `/api/health` once, poll every 5 s, switch
 * to the static mock when the service is unreachable so a plain browser stays
 * usable, and never throw into render.
 */
export function useSettings(): UseSettingsResult {
  const [mode, setMode] = useState<SettingsMode>("loading");
  const [state, setState] = useState<SettingsState>(MOCK_SETTINGS_STATE);
  const [activeCategoryId, setActiveCategoryId] = useState<SettingsCategoryId | null>(null);
  const endpointRef = useRef<string | null>(null);
  const modeRef = useRef<SettingsMode>("loading");

  /** Pending optimistic values not yet acknowledged by the service, per category. */
  const pendingPatchesRef = useRef<Map<SettingsCategoryId, SettingsValues>>(new Map());
  /** Throttle cooldown timers per category. */
  const cooldownTimersRef = useRef<Map<SettingsCategoryId, number>>(new Map());

  const setModeSafe = useCallback((next: SettingsMode) => {
    modeRef.current = next;
    setMode(next);
  }, []);

  /**
   * Merges any unsent local optimistic patches on top of an incoming service frame
   * so continuous slider dragging never snaps backward on a stale SSE tick.
   */
  const applyIncomingState = useCallback((incoming: SettingsState) => {
    const pending = pendingPatchesRef.current;
    if (pending.size === 0) {
      setState(incoming);
      return;
    }
    const mergedValues: SettingsState["values"] = { ...incoming.values };
    for (const [categoryId, patch] of pending.entries()) {
      mergedValues[categoryId] = { ...(mergedValues[categoryId] ?? {}), ...patch };
    }
    setState({ ...incoming, values: mergedValues });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | undefined;

    const check = async (baseUrl: string) => {
      const healthy = await checkSettingsHealth(baseUrl);
      if (cancelled) return;
      const current = modeRef.current;

      if (healthy && current !== "service") {
        try {
          const loaded = await fetchSettingsState(baseUrl);
          if (cancelled) return;
          applyIncomingState(loaded);
          setModeSafe("service");
        } catch {
          if (cancelled) return;
          setModeSafe("mock");
        }
      } else if (!healthy) {
        if (current === "service") {
          setState(MOCK_SETTINGS_STATE);
        }
        if (current !== "mock") {
          setModeSafe("mock");
        }
      }
    };

    (async () => {
      let baseUrl: string;
      try {
        baseUrl = await getSettingsEndpoint();
      } catch {
        if (!cancelled) setModeSafe("mock");
        return;
      }
      endpointRef.current = baseUrl;
      await check(baseUrl);
      if (cancelled) return;
      pollTimer = window.setInterval(() => void check(baseUrl), SETTINGS_HEALTH_POLL_MS);
    })();

    return () => {
      cancelled = true;
      if (pollTimer) window.clearInterval(pollTimer);
    };
  }, [applyIncomingState, setModeSafe]);

  useEffect(() => {
    if (mode !== "service" || !endpointRef.current) return;
    return subscribeSettings(endpointRef.current, applyIncomingState);
  }, [mode, applyIncomingState]);

  // Keep a valid selection as the schema arrives (or changes under us).
  useEffect(() => {
    if (state.categories.length === 0) {
      if (activeCategoryId !== null) setActiveCategoryId(null);
      return;
    }
    const stillValid = state.categories.some((category) => category.id === activeCategoryId);
    if (!stillValid) setActiveCategoryId(state.categories[0].id);
  }, [state.categories, activeCategoryId]);

  const flushCategoryPatch = useCallback(async (categoryId: SettingsCategoryId) => {
    const baseUrl = endpointRef.current;
    const patch = pendingPatchesRef.current.get(categoryId);
    if (!patch || !baseUrl || modeRef.current !== "service") return;

    pendingPatchesRef.current.delete(categoryId);
    try {
      const values = await patchSettingsValues(baseUrl, categoryId, patch);
      const stillPending = pendingPatchesRef.current.get(categoryId);
      setState((prev) => ({
        ...prev,
        values: {
          ...prev.values,
          [categoryId]: stillPending ? { ...values, ...stillPending } : values,
        },
      }));
    } catch {
      try {
        const fresh = await fetchSettingsState(baseUrl);
        applyIncomingState(fresh);
      } catch {
        // The service is unreachable; the health poll will switch to mock mode.
      }
    }
  }, [applyIncomingState]);

  // Flush any trailing coalesced patches on unmount so the final drag value is never lost.
  useEffect(() => {
    const timers = cooldownTimersRef.current;
    const pending = pendingPatchesRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      for (const categoryId of Array.from(pending.keys())) {
        void flushCategoryPatch(categoryId);
      }
    };
  }, [flushCategoryPatch]);

  const isService = mode === "service";

  /**
   * Applies a write optimistically for responsiveness (working in both service
   * and browser mock mode). In service mode, sends leading-edge immediately and
   * coalesces rapid bursts (e.g. slider drags) into a single trailing PATCH so
   * disk writes stay light and SSE ticks never pull the slider thumb backward.
   */
  const setValues = useCallback(
    async (categoryId: SettingsCategoryId, patch: SettingsValues) => {
      if (Object.keys(patch).length === 0) return;

      setState((prev) => ({
        ...prev,
        values: {
          ...prev.values,
          [categoryId]: { ...prev.values[categoryId], ...patch },
        },
      }));

      const baseUrl = endpointRef.current;
      if (!isService || !baseUrl) return;

      const queued = pendingPatchesRef.current.get(categoryId);
      pendingPatchesRef.current.set(categoryId, { ...(queued ?? {}), ...patch });

      if (cooldownTimersRef.current.has(categoryId)) {
        return;
      }

      // Leading edge: send right away, then hold subsequent rapid writes until cooldown ends.
      const timer = window.setTimeout(() => {
        cooldownTimersRef.current.delete(categoryId);
        if (pendingPatchesRef.current.has(categoryId)) {
          void flushCategoryPatch(categoryId);
        }
      }, PATCH_THROTTLE_MS);
      cooldownTimersRef.current.set(categoryId, timer);

      await flushCategoryPatch(categoryId);
    },
    [flushCategoryPatch, isService],
  );

  const setValue = useCallback(
    (categoryId: SettingsCategoryId, fieldId: string, value: FieldValue) =>
      setValues(categoryId, { [fieldId]: value }),
    [setValues],
  );

  const resetCategory = useCallback(
    async (categoryId: SettingsCategoryId) => {
      const existingTimer = cooldownTimersRef.current.get(categoryId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        cooldownTimersRef.current.delete(categoryId);
      }
      pendingPatchesRef.current.delete(categoryId);

      const baseUrl = endpointRef.current;
      if (!isService || !baseUrl) {
        setState((prev) => {
          const category = prev.categories.find((entry) => entry.id === categoryId);
          if (!category) return prev;
          const defaults: SettingsValues = {};
          for (const field of category.fields) {
            if (isValueField(field)) {
              defaults[field.id] = field.default;
            }
          }
          return { ...prev, values: { ...prev.values, [categoryId]: defaults } };
        });
        return;
      }

      try {
        const values = await resetSettingsCategory(baseUrl, categoryId);
        setState((prev) => ({
          ...prev,
          values: { ...prev.values, [categoryId]: values },
        }));
      } catch {
        // SSE or the next poll will correct the state; nothing to roll back.
      }
    },
    [isService],
  );

  const selectCategory = useCallback((categoryId: SettingsCategoryId) => {
    setActiveCategoryId(categoryId);
  }, []);

  return useMemo(
    () => ({
      mode,
      isService,
      categories: state.categories,
      values: state.values,
      activeCategoryId,
      selectCategory,
      setValue,
      setValues,
      resetCategory,
    }),
    [mode, isService, state, activeCategoryId, selectCategory, setValue, setValues, resetCategory],
  );
}
