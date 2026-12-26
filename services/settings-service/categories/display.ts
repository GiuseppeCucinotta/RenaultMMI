import type { CategoryDef, FieldDef } from "../types.js";

const brightnessMode: FieldDef = {
  id: "brightnessMode",
  kind: "select",
  labelKey: "settings.display.brightnessMode.label",
  helpKey: "settings.display.brightnessMode.help",
  default: "manual",
  options: [
    { value: "manual", labelKey: "settings.display.brightnessMode.manual" },
    { value: "night_lights", labelKey: "settings.display.brightnessMode.night_lights" },
    { value: "dash_dimmer", labelKey: "settings.display.brightnessMode.dash_dimmer" },
  ],
};

const brightness: FieldDef = {
  id: "brightness",
  kind: "slider",
  labelKey: "settings.display.brightness.label",
  helpKey: "settings.display.brightness.help",
  default: 85,
  min: 20,
  max: 100,
  step: 5,
  unitKey: "%",
  showWhen: { field: "brightnessMode", notEquals: "dash_dimmer" },
};

const nightDimLevel: FieldDef = {
  id: "nightDimLevel",
  kind: "slider",
  labelKey: "settings.display.nightDimLevel.label",
  helpKey: "settings.display.nightDimLevel.help",
  default: 45,
  min: 20,
  max: 80,
  step: 5,
  unitKey: "%",
  showWhen: { field: "brightnessMode", equals: "night_lights" },
};

const reducedMotion: FieldDef = {
  id: "reducedMotion",
  kind: "toggle",
  labelKey: "settings.display.reducedMotion.label",
  helpKey: "settings.display.reducedMotion.help",
  default: false,
};

const ambientGlow: FieldDef = {
  id: "ambientGlow",
  kind: "select",
  labelKey: "settings.display.ambientGlow.label",
  helpKey: "settings.display.ambientGlow.help",
  default: "normal",
  options: [
    { value: "off", labelKey: "settings.display.ambientGlow.off" },
    { value: "low", labelKey: "settings.display.ambientGlow.low" },
    { value: "normal", labelKey: "settings.display.ambientGlow.normal" },
  ],
};

const osdDurationSec: FieldDef = {
  id: "osdDurationSec",
  kind: "select",
  labelKey: "settings.display.osdDurationSec.label",
  helpKey: "settings.display.osdDurationSec.help",
  default: "3",
  options: [
    { value: "2", labelKey: "settings.display.osdDurationSec.2" },
    { value: "3", labelKey: "settings.display.osdDurationSec.3" },
    { value: "5", labelKey: "settings.display.osdDurationSec.5" },
  ],
};

export const displayCategory: CategoryDef = {
  id: "display",
  labelKey: "settings.category.display.label",
  titleKey: "settings.category.display.title",
  icon: { kind: "asset", src: "src/assets/icons/homeIcons/browser.svg" },
  artwork: "screen",
  groups: [
    {
      id: "brightness",
      labelKey: "settings.display.group.brightness",
      artwork: "screen",
      fields: [brightnessMode, brightness, nightDimLevel],
    },
    {
      id: "interface",
      labelKey: "settings.display.group.interface",
      artwork: "screen",
      fields: [reducedMotion, ambientGlow, osdDurationSec],
    },
  ],
  fields: [
    brightnessMode,
    brightness,
    nightDimLevel,
    reducedMotion,
    ambientGlow,
    osdDurationSec,
  ],
};
