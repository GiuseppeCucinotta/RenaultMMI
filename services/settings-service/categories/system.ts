import type { CategoryDef, FieldDef } from "../types.js";

const driverName: FieldDef = {
  id: "driverName",
  kind: "text",
  labelKey: "settings.system.driverName.label",
  helpKey: "settings.system.driverName.help",
  placeholderKey: "settings.system.driverName.placeholder",
  default: "Giuseppe",
  maxLength: 24,
};

const language: FieldDef = {
  id: "language",
  kind: "select",
  labelKey: "settings.system.language.label",
  helpKey: "settings.system.language.help",
  default: "it",
  options: [
    { value: "it", labelKey: "settings.system.language.it" },
    { value: "en", labelKey: "settings.system.language.en" },
  ],
};

const carModelStyle: FieldDef = {
  id: "carModelStyle",
  kind: "select",
  labelKey: "settings.system.carModelStyle.label",
  helpKey: "settings.system.carModelStyle.help",
  default: "wireframe",
  options: [
    { value: "wireframe", labelKey: "settings.system.carModelStyle.wireframe" },
    { value: "solid", labelKey: "settings.system.carModelStyle.solid" },
  ],
};

const graphicsQuality: FieldDef = {
  id: "graphicsQuality",
  kind: "select",
  labelKey: "settings.system.graphicsQuality.label",
  helpKey: "settings.system.graphicsQuality.help",
  default: "high",
  options: [
    { value: "high", labelKey: "settings.system.graphicsQuality.high" },
    { value: "medium", labelKey: "settings.system.graphicsQuality.medium" },
    { value: "low", labelKey: "settings.system.graphicsQuality.low" },
  ],
};

const autoSuspendServices: FieldDef = {
  id: "autoSuspendServices",
  kind: "toggle",
  labelKey: "settings.system.autoSuspendServices.label",
  helpKey: "settings.system.autoSuspendServices.help",
  default: true,
};

const idleTimeoutMinutes: FieldDef = {
  id: "idleTimeoutMinutes",
  kind: "stepper",
  labelKey: "settings.system.idleTimeoutMinutes.label",
  helpKey: "settings.system.idleTimeoutMinutes.help",
  default: 5,
  min: 1,
  max: 30,
  step: 1,
  unitKey: "min",
  showWhen: { field: "autoSuspendServices", equals: true },
};

const systemWifi: FieldDef = {
  id: "systemWifi",
  kind: "subpage",
  labelKey: "settings.system.systemWifi.label",
  helpKey: "settings.system.systemWifi.help",
  subpageId: "system-wifi",
};

const systemUpdates: FieldDef = {
  id: "systemUpdates",
  kind: "subpage",
  labelKey: "settings.system.systemUpdates.label",
  helpKey: "settings.system.systemUpdates.help",
  subpageId: "system-updates",
};

const systemInfo: FieldDef = {
  id: "systemInfo",
  kind: "subpage",
  labelKey: "settings.system.systemInfo.label",
  helpKey: "settings.system.systemInfo.help",
  subpageId: "system-info",
};

export const systemCategory: CategoryDef = {
  id: "system",
  labelKey: "settings.category.system.label",
  titleKey: "settings.category.system.title",
  icon: { kind: "asset", src: "src/assets/icons/homeIcons/settings.svg" },
  artwork: "circuit",
  groups: [
    {
      id: "general",
      labelKey: "settings.system.group.general",
      artwork: "circuit",
      fields: [driverName, language, carModelStyle, graphicsQuality],
    },
    {
      id: "power",
      labelKey: "settings.system.group.power",
      artwork: "circuit",
      fields: [autoSuspendServices, idleTimeoutMinutes],
    },
    {
      id: "device",
      labelKey: "settings.system.group.device",
      artwork: "circuit",
      fields: [systemWifi, systemUpdates, systemInfo],
    },
  ],
  fields: [
    driverName,
    language,
    carModelStyle,
    graphicsQuality,
    autoSuspendServices,
    idleTimeoutMinutes,
    systemWifi,
    systemUpdates,
    systemInfo,
  ],
};
