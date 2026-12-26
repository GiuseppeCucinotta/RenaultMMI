import type { CategoryDef, FieldDef } from "../types.js";

/**
 * Connectivity — Bluetooth phone policies read by `bluetooth-service`
 * (`GET /api/values/connectivity`).
 */

const autoReconnect: FieldDef = {
  id: "autoReconnect",
  kind: "toggle",
  labelKey: "settings.connectivity.autoReconnect.label",
  helpKey: "settings.connectivity.autoReconnect.help",
  default: true,
};

const autoSyncPhonebook: FieldDef = {
  id: "autoSyncPhonebook",
  kind: "toggle",
  labelKey: "settings.connectivity.autoSyncPhonebook.label",
  helpKey: "settings.connectivity.autoSyncPhonebook.help",
  default: true,
};

const showAllDevices: FieldDef = {
  id: "showAllDevices",
  kind: "toggle",
  labelKey: "settings.connectivity.showAllDevices.label",
  helpKey: "settings.connectivity.showAllDevices.help",
  default: false,
};

export const connectivityCategory: CategoryDef = {
  id: "connectivity",
  labelKey: "settings.category.connectivity.label",
  titleKey: "settings.category.connectivity.title",
  icon: { kind: "asset", src: "src/assets/icons/views/smartphone.svg" },
  artwork: "phone",
  groups: [
    {
      id: "bluetooth",
      labelKey: "settings.connectivity.group.bluetooth",
      artwork: "phone",
      fields: [autoReconnect, autoSyncPhonebook, showAllDevices],
    },
  ],
  fields: [autoReconnect, autoSyncPhonebook, showAllDevices],
};
