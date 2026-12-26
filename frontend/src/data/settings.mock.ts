/**
 * Browser-dev fallback: mirrors the schema entries the service ships, so
 * `pnpm dev` in a plain browser (no Electron, no service) still renders the
 * view. Structure only — identical shape to `GET /api/state`.
 */

import type { SettingsState } from "@/types/settings";

export const MOCK_SETTINGS_STATE: SettingsState = {
  categories: [
    {
      id: "vehicle",
      labelKey: "settings.category.vehicle.label",
      titleKey: "settings.category.vehicle.title",
      icon: { kind: "asset", src: "src/assets/icons/homeIcons/home.svg" },
      artwork: "car",
      fields: [
        {
          id: "demoToggle",
          kind: "toggle",
          labelKey: "settings.vehicle.demoToggle.label",
          default: true,
        },
      ],
    },
    {
      id: "audio",
      labelKey: "settings.category.audio.label",
      titleKey: "settings.category.audio.title",
      icon: { kind: "asset", src: "src/assets/icons/homeIcons/media-cast.svg" },
      artwork: "speaker",
      fields: [
        {
          id: "demoLevel",
          kind: "slider",
          labelKey: "settings.audio.demoLevel.label",
          default: 5,
          min: 0,
          max: 10,
          step: 1,
        },
      ],
    },
    {
      id: "trip",
      labelKey: "settings.category.trip.label",
      titleKey: "settings.category.trip.title",
      icon: { kind: "asset", src: "src/assets/icons/homeIcons/fuelConsumptionIcon.svg" },
      artwork: "fuel_pump",
      fields: [
        {
          id: "consumptionUnit",
          kind: "select",
          labelKey: "settings.trip.consumptionUnit.label",
          helpKey: "settings.trip.consumptionUnit.help",
          default: "l_per_100km",
          options: [
            { value: "l_per_100km", labelKey: "settings.trip.consumptionUnit.l_per_100km" },
            { value: "km_per_l", labelKey: "settings.trip.consumptionUnit.km_per_l" },
          ],
        },
        {
          id: "currency",
          kind: "select",
          labelKey: "settings.trip.currency.label",
          helpKey: "settings.trip.currency.help",
          default: "EUR",
          options: [
            { value: "EUR", labelKey: "settings.trip.currency.EUR" },
            { value: "USD", labelKey: "settings.trip.currency.USD" },
            { value: "GBP", labelKey: "settings.trip.currency.GBP" },
          ],
        },
        {
          id: "homeGeofenceLat",
          kind: "stepper",
          labelKey: "settings.trip.homeGeofenceLat.label",
          helpKey: "settings.trip.homeGeofenceLat.help",
          default: 44.6471,
          min: 0,
          max: 90,
          step: 0.0001,
          unitKey: "°N",
        },
        {
          id: "homeGeofenceLon",
          kind: "stepper",
          labelKey: "settings.trip.homeGeofenceLon.label",
          helpKey: "settings.trip.homeGeofenceLon.help",
          default: 10.9252,
          min: 0,
          max: 180,
          step: 0.0001,
          unitKey: "°E",
        },
        {
          id: "homeGeofenceRadiusM",
          kind: "slider",
          labelKey: "settings.trip.homeGeofenceRadiusM.label",
          helpKey: "settings.trip.homeGeofenceRadiusM.help",
          default: 200,
          min: 50,
          max: 2000,
          step: 50,
          unitKey: "m",
        },
        {
          id: "stageDwellMinutes",
          kind: "stepper",
          labelKey: "settings.trip.stageDwellMinutes.label",
          helpKey: "settings.trip.stageDwellMinutes.help",
          default: 15,
          min: 1,
          max: 120,
          step: 1,
          unitKey: "min",
        },
        {
          id: "layoverHours",
          kind: "stepper",
          labelKey: "settings.trip.layoverHours.label",
          helpKey: "settings.trip.layoverHours.help",
          default: 18,
          min: 1,
          max: 72,
          step: 1,
          unitKey: "h",
        },
      ],
    },
    {
      id: "connectivity",
      labelKey: "settings.category.connectivity.label",
      titleKey: "settings.category.connectivity.title",
      icon: { kind: "asset", src: "src/assets/icons/views/smartphone.svg" },
      artwork: "phone",
      fields: [
        {
          id: "demoToggle",
          kind: "toggle",
          labelKey: "settings.connectivity.demoToggle.label",
          default: false,
        },
        {
          id: "demoRetries",
          kind: "stepper",
          labelKey: "settings.connectivity.demoRetries.label",
          default: 2,
          min: 1,
          max: 5,
          step: 1,
        },
      ],
    },
    {
      id: "display",
      labelKey: "settings.category.display.label",
      titleKey: "settings.category.display.title",
      icon: { kind: "asset", src: "src/assets/icons/homeIcons/browser.svg" },
      artwork: "screen",
      fields: [
        {
          id: "demoTheme",
          kind: "select",
          labelKey: "settings.display.demoTheme.label",
          default: "dark",
          options: [
            { value: "dark", labelKey: "settings.display.demoTheme.dark" },
            { value: "light", labelKey: "settings.display.demoTheme.light" },
            { value: "auto", labelKey: "settings.display.demoTheme.auto" },
          ],
        },
      ],
    },
    {
      id: "system",
      labelKey: "settings.category.system.label",
      titleKey: "settings.category.system.title",
      icon: { kind: "asset", src: "src/assets/icons/homeIcons/settings.svg" },
      artwork: "circuit",
      fields: [
        {
          id: "demoBuildLocked",
          kind: "toggle",
          labelKey: "settings.system.demoBuildLocked.label",
          default: false,
          readOnly: true,
        },
      ],
    },
  ],
  values: {
    vehicle: { demoToggle: true },
    trip: {
      consumptionUnit: "l_per_100km",
      currency: "EUR",
      homeGeofenceLat: 44.6471,
      homeGeofenceLon: 10.9252,
      homeGeofenceRadiusM: 200,
      stageDwellMinutes: 15,
      layoverHours: 18,
    },
    audio: { demoLevel: 5 },
    connectivity: { demoToggle: false, demoRetries: 2 },
    display: { demoTheme: "dark" },
    system: { demoBuildLocked: false },
  },
};
