/**
 * Browser-dev fallback: mirrors the schema entries the service ships, so
 * `pnpm dev` in a plain browser (no Electron, no service) still renders the
 * view. Structure only — identical shape to `GET /api/state`.
 */

import { EQ_BANDS, EQ_MAX_DB, EQ_MIN_DB, STAGE_MAX, STAGE_MIN, TONE_MAX_DB, TONE_MIN_DB } from "@shared/audio-dsp";
import {
  DEFAULT_PARKING_SETTINGS,
  PARKING_DUCKING_MAX,
  PARKING_DUCKING_MIN,
  PARKING_PITCH_MAX,
  PARKING_PITCH_MIN,
  PARKING_SOUND_IDS,
  PARKING_VOLUME_MAX,
  PARKING_VOLUME_MIN,
} from "@shared/parking-audio";
import type { CategoryDef, FieldDef, SettingsState } from "@/types/settings";

/* -------------------------------------------------------------------------- */
/* Vehicle                                                                    */
/* -------------------------------------------------------------------------- */

const tankCapacityLiters: FieldDef = {
  id: "tankCapacityLiters",
  kind: "stepper",
  labelKey: "settings.vehicle.tankCapacityLiters.label",
  helpKey: "settings.vehicle.tankCapacityLiters.help",
  default: 50,
  min: 40,
  max: 65,
  step: 1,
  unitKey: "L",
};

const reserveAlertLiters: FieldDef = {
  id: "reserveAlertLiters",
  kind: "stepper",
  labelKey: "settings.vehicle.reserveAlertLiters.label",
  helpKey: "settings.vehicle.reserveAlertLiters.help",
  default: 7,
  min: 4,
  max: 15,
  step: 1,
  unitKey: "L",
};

const maintenanceSoonDays: FieldDef = {
  id: "maintenanceSoonDays",
  kind: "stepper",
  labelKey: "settings.vehicle.maintenanceSoonDays.label",
  helpKey: "settings.vehicle.maintenanceSoonDays.help",
  default: 30,
  min: 7,
  max: 90,
  step: 1,
  unitKey: "settings.vehicle.maintenanceSoonDays.unit",
};

const maintenanceSoonKm: FieldDef = {
  id: "maintenanceSoonKm",
  kind: "stepper",
  labelKey: "settings.vehicle.maintenanceSoonKm.label",
  helpKey: "settings.vehicle.maintenanceSoonKm.help",
  default: 1000,
  min: 500,
  max: 5000,
  step: 250,
  unitKey: "km",
};

const shiftLightRpm: FieldDef = {
  id: "shiftLightRpm",
  kind: "stepper",
  labelKey: "settings.vehicle.shiftLightRpm.label",
  helpKey: "settings.vehicle.shiftLightRpm.help",
  default: 3500,
  min: 2200,
  max: 4500,
  step: 100,
  unitKey: "RPM",
};

const clusterConsumptionUnit: FieldDef = {
  id: "clusterConsumptionUnit",
  kind: "select",
  labelKey: "settings.vehicle.clusterConsumptionUnit.label",
  helpKey: "settings.vehicle.clusterConsumptionUnit.help",
  default: "l_per_100km",
  options: [
    { value: "l_per_100km", labelKey: "settings.vehicle.clusterConsumptionUnit.l_per_100km" },
    { value: "km_per_l", labelKey: "settings.vehicle.clusterConsumptionUnit.km_per_l" },
  ],
};

const clusterLanguage: FieldDef = {
  id: "clusterLanguage",
  kind: "select",
  labelKey: "settings.vehicle.clusterLanguage.label",
  helpKey: "settings.vehicle.clusterLanguage.help",
  default: "it",
  options: [
    { value: "it", labelKey: "settings.vehicle.clusterLanguage.it" },
    { value: "en", labelKey: "settings.vehicle.clusterLanguage.en" },
    { value: "fr", labelKey: "settings.vehicle.clusterLanguage.fr" },
    { value: "de", labelKey: "settings.vehicle.clusterLanguage.de" },
    { value: "es", labelKey: "settings.vehicle.clusterLanguage.es" },
  ],
};

const clusterServiceIntervalKm: FieldDef = {
  id: "clusterServiceIntervalKm",
  kind: "select",
  labelKey: "settings.vehicle.clusterServiceIntervalKm.label",
  helpKey: "settings.vehicle.clusterServiceIntervalKm.help",
  default: "20000",
  options: [
    { value: "15000", labelKey: "settings.vehicle.clusterServiceIntervalKm.15000" },
    { value: "20000", labelKey: "settings.vehicle.clusterServiceIntervalKm.20000" },
    { value: "30000", labelKey: "settings.vehicle.clusterServiceIntervalKm.30000" },
  ],
};

const clusterAutoDoorLock: FieldDef = {
  id: "clusterAutoDoorLock",
  kind: "toggle",
  labelKey: "settings.vehicle.clusterAutoDoorLock.label",
  helpKey: "settings.vehicle.clusterAutoDoorLock.help",
  default: true,
};

const parkingAutoOpen: FieldDef = {
  id: "parkingAutoOpen",
  kind: "toggle",
  labelKey: "settings.vehicle.parkingAutoOpen.label",
  helpKey: "settings.vehicle.parkingAutoOpen.help",
  default: DEFAULT_PARKING_SETTINGS.autoOpen,
};

const parkingAudioDucking: FieldDef = {
  id: "parkingAudioDucking",
  kind: "toggle",
  labelKey: "settings.vehicle.parkingAudioDucking.label",
  helpKey: "settings.vehicle.parkingAudioDucking.help",
  default: DEFAULT_PARKING_SETTINGS.audioDucking,
};

const parkingAudioDuckingPct: FieldDef = {
  id: "parkingAudioDuckingPct",
  kind: "slider",
  labelKey: "settings.vehicle.parkingAudioDuckingPct.label",
  helpKey: "settings.vehicle.parkingAudioDuckingPct.help",
  default: DEFAULT_PARKING_SETTINGS.audioDuckingPct,
  min: PARKING_DUCKING_MIN,
  max: PARKING_DUCKING_MAX,
  step: 5,
  unitKey: "%",
  showWhen: { field: "parkingAudioDucking", equals: true },
};

const parkingGuidelinesDefault: FieldDef = {
  id: "parkingGuidelinesDefault",
  kind: "toggle",
  labelKey: "settings.vehicle.parkingGuidelinesDefault.label",
  helpKey: "settings.vehicle.parkingGuidelinesDefault.help",
  default: DEFAULT_PARKING_SETTINGS.guidelinesDefault,
};

const parkingSoundConfig: FieldDef = {
  id: "parkingSoundConfig",
  kind: "subpage",
  labelKey: "settings.vehicle.parkingSoundConfig.label",
  helpKey: "settings.vehicle.parkingSoundConfig.help",
  subpageId: "parking-sound",
};

const parkingSoundEnabled: FieldDef = {
  id: "parkingSoundEnabled",
  kind: "toggle",
  labelKey: "settings.subpages.parkingSound.enabled",
  default: DEFAULT_PARKING_SETTINGS.soundEnabled,
  subpage: "parking-sound",
};

const parkingSoundType: FieldDef = {
  id: "parkingSoundType",
  kind: "select",
  labelKey: "settings.subpages.parkingSound.soundType",
  default: DEFAULT_PARKING_SETTINGS.soundType,
  options: PARKING_SOUND_IDS.map((id) => ({
    value: id,
    labelKey: `settings.subpages.parkingSound.pack.${id}`,
  })),
  subpage: "parking-sound",
};

const parkingSoundPitch: FieldDef = {
  id: "parkingSoundPitch",
  kind: "slider",
  labelKey: "settings.subpages.parkingSound.pitch",
  default: DEFAULT_PARKING_SETTINGS.soundPitchSemitones,
  min: PARKING_PITCH_MIN,
  max: PARKING_PITCH_MAX,
  step: 1,
  unitKey: "st",
  subpage: "parking-sound",
};

const parkingSoundVolume: FieldDef = {
  id: "parkingSoundVolume",
  kind: "slider",
  labelKey: "settings.subpages.parkingSound.volume",
  default: DEFAULT_PARKING_SETTINGS.soundVolumePct,
  min: PARKING_VOLUME_MIN,
  max: PARKING_VOLUME_MAX,
  step: 5,
  unitKey: "%",
  subpage: "parking-sound",
};

const vehicleCategory: CategoryDef = {
  id: "vehicle",
  labelKey: "settings.category.vehicle.label",
  titleKey: "settings.category.vehicle.title",
  icon: { kind: "asset", src: "src/assets/icons/homeIcons/home.svg" },
  artwork: "car",
  groups: [
    {
      id: "fuel",
      labelKey: "settings.vehicle.group.fuel",
      artwork: "car",
      fields: [tankCapacityLiters, reserveAlertLiters],
    },
    {
      id: "maintenance",
      labelKey: "settings.vehicle.group.maintenance",
      artwork: "car",
      fields: [maintenanceSoonDays, maintenanceSoonKm, shiftLightRpm],
    },
    {
      id: "parking",
      labelKey: "settings.vehicle.group.parking",
      artwork: "car",
      fields: [
        parkingAutoOpen,
        parkingAudioDucking,
        parkingAudioDuckingPct,
        parkingGuidelinesDefault,
        parkingSoundConfig,
      ],
    },
    {
      id: "clusterCan",
      labelKey: "settings.vehicle.group.clusterCan",
      artwork: "screen",
      fields: [
        clusterConsumptionUnit,
        clusterLanguage,
        clusterServiceIntervalKm,
        clusterAutoDoorLock,
      ],
    },
  ],
  fields: [
    tankCapacityLiters,
    reserveAlertLiters,
    maintenanceSoonDays,
    maintenanceSoonKm,
    shiftLightRpm,
    parkingAutoOpen,
    parkingAudioDucking,
    parkingAudioDuckingPct,
    parkingGuidelinesDefault,
    parkingSoundConfig,
    parkingSoundEnabled,
    parkingSoundType,
    parkingSoundPitch,
    parkingSoundVolume,
    clusterConsumptionUnit,
    clusterLanguage,
    clusterServiceIntervalKm,
    clusterAutoDoorLock,
  ],
};

/* -------------------------------------------------------------------------- */
/* Trip                                                                       */
/* -------------------------------------------------------------------------- */

const consumptionUnit: FieldDef = {
  id: "consumptionUnit",
  kind: "select",
  labelKey: "settings.trip.consumptionUnit.label",
  helpKey: "settings.trip.consumptionUnit.help",
  default: "l_per_100km",
  options: [
    { value: "l_per_100km", labelKey: "settings.trip.consumptionUnit.l_per_100km" },
    { value: "km_per_l", labelKey: "settings.trip.consumptionUnit.km_per_l" },
  ],
};

const currency: FieldDef = {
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
};

const useHomeGeofence: FieldDef = {
  id: "useHomeGeofence",
  kind: "toggle",
  labelKey: "settings.trip.useHomeGeofence.label",
  helpKey: "settings.trip.useHomeGeofence.help",
  default: true,
};

const homeGeofenceLat: FieldDef = {
  id: "homeGeofenceLat",
  kind: "stepper",
  labelKey: "settings.trip.homeGeofenceLat.label",
  helpKey: "settings.trip.homeGeofenceLat.help",
  default: 44.6471,
  min: 0,
  max: 90,
  step: 0.0001,
  unitKey: "°N",
  showWhen: { field: "useHomeGeofence", equals: true },
};

const homeGeofenceLon: FieldDef = {
  id: "homeGeofenceLon",
  kind: "stepper",
  labelKey: "settings.trip.homeGeofenceLon.label",
  helpKey: "settings.trip.homeGeofenceLon.help",
  default: 10.9252,
  min: 0,
  max: 180,
  step: 0.0001,
  unitKey: "°E",
  showWhen: { field: "useHomeGeofence", equals: true },
};

const homeGeofenceRadiusM: FieldDef = {
  id: "homeGeofenceRadiusM",
  kind: "slider",
  labelKey: "settings.trip.homeGeofenceRadiusM.label",
  helpKey: "settings.trip.homeGeofenceRadiusM.help",
  default: 200,
  min: 50,
  max: 2000,
  step: 50,
  unitKey: "m",
  showWhen: { field: "useHomeGeofence", equals: true },
};

const stageDwellMinutes: FieldDef = {
  id: "stageDwellMinutes",
  kind: "stepper",
  labelKey: "settings.trip.stageDwellMinutes.label",
  helpKey: "settings.trip.stageDwellMinutes.help",
  default: 15,
  min: 1,
  max: 120,
  step: 1,
  unitKey: "min",
};

const layoverHours: FieldDef = {
  id: "layoverHours",
  kind: "stepper",
  labelKey: "settings.trip.layoverHours.label",
  helpKey: "settings.trip.layoverHours.help",
  default: 18,
  min: 1,
  max: 72,
  step: 1,
  unitKey: "h",
};

const tripCategory: CategoryDef = {
  id: "trip",
  labelKey: "settings.category.trip.label",
  titleKey: "settings.category.trip.title",
  icon: { kind: "asset", src: "src/assets/icons/homeIcons/fuelConsumptionIcon.svg" },
  artwork: "fuel_pump",
  groups: [
    {
      id: "units",
      labelKey: "settings.trip.group.units",
      artwork: "fuel_pump",
      fields: [consumptionUnit, currency],
    },
    {
      id: "geofence",
      labelKey: "settings.trip.group.geofence",
      artwork: "fuel_pump",
      fields: [useHomeGeofence, homeGeofenceLat, homeGeofenceLon, homeGeofenceRadiusM],
    },
    {
      id: "segmentation",
      labelKey: "settings.trip.group.segmentation",
      artwork: "fuel_pump",
      fields: [stageDwellMinutes, layoverHours],
    },
  ],
  fields: [
    consumptionUnit,
    currency,
    useHomeGeofence,
    homeGeofenceLat,
    homeGeofenceLon,
    homeGeofenceRadiusM,
    stageDwellMinutes,
    layoverHours,
  ],
};

/* -------------------------------------------------------------------------- */
/* Audio                                                                      */
/* -------------------------------------------------------------------------- */

const defaultSource: FieldDef = {
  id: "defaultSource",
  kind: "select",
  labelKey: "settings.audio.defaultSource.label",
  helpKey: "settings.audio.defaultSource.help",
  default: "bluetooth",
  options: [
    { value: "bluetooth", labelKey: "settings.audio.defaultSource.bluetooth" },
    { value: "jukebox", labelKey: "settings.audio.defaultSource.jukebox" },
    { value: "cd", labelKey: "settings.audio.defaultSource.cd" },
  ],
};

const startupVolumeMode: FieldDef = {
  id: "startupVolumeMode",
  kind: "select",
  labelKey: "settings.audio.startupVolumeMode.label",
  helpKey: "settings.audio.startupVolumeMode.help",
  default: "limit",
  options: [
    { value: "remember", labelKey: "settings.audio.startupVolumeMode.remember" },
    { value: "limit", labelKey: "settings.audio.startupVolumeMode.limit" },
  ],
};

const startupMaxVolume: FieldDef = {
  id: "startupMaxVolume",
  kind: "slider",
  labelKey: "settings.audio.startupMaxVolume.label",
  helpKey: "settings.audio.startupMaxVolume.help",
  default: 18,
  min: 5,
  max: 30,
  step: 1,
  showWhen: { field: "startupVolumeMode", equals: "limit" },
};

const defaultCallVolume: FieldDef = {
  id: "defaultCallVolume",
  kind: "slider",
  labelKey: "settings.audio.defaultCallVolume.label",
  helpKey: "settings.audio.defaultCallVolume.help",
  default: 20,
  min: 5,
  max: 30,
  step: 1,
};

const carRingtone: FieldDef = {
  id: "carRingtone",
  kind: "toggle",
  labelKey: "settings.audio.carRingtone.label",
  helpKey: "settings.audio.carRingtone.help",
  default: true,
};

const audioAdvanced: FieldDef = {
  id: "audioAdvanced",
  kind: "subpage",
  labelKey: "settings.audio.audioAdvanced.label",
  helpKey: "settings.audio.audioAdvanced.help",
  subpageId: "audio-dsp",
};

const audioDspFields: FieldDef[] = [
  { id: "toneBass", kind: "slider", labelKey: "settings.subpages.audioDsp.bass", default: 0, min: TONE_MIN_DB, max: TONE_MAX_DB, step: 1, unitKey: "dB", subpage: "audio-dsp" },
  { id: "toneMid", kind: "slider", labelKey: "settings.subpages.audioDsp.mid", default: 0, min: TONE_MIN_DB, max: TONE_MAX_DB, step: 1, unitKey: "dB", subpage: "audio-dsp" },
  { id: "toneTreble", kind: "slider", labelKey: "settings.subpages.audioDsp.treble", default: 0, min: TONE_MIN_DB, max: TONE_MAX_DB, step: 1, unitKey: "dB", subpage: "audio-dsp" },
  { id: "loudness", kind: "toggle", labelKey: "settings.subpages.audioDsp.loudness", default: false, subpage: "audio-dsp" },
  {
    id: "eqPreset",
    kind: "select",
    labelKey: "settings.subpages.audioDsp.presetsLabel",
    default: "flat",
    options: [
      { value: "flat", labelKey: "settings.subpages.audioDsp.preset.flat" },
      { value: "vocal", labelKey: "settings.subpages.audioDsp.preset.vocal" },
      { value: "rock", labelKey: "settings.subpages.audioDsp.preset.rock" },
      { value: "electronic", labelKey: "settings.subpages.audioDsp.preset.electronic" },
      { value: "jazz", labelKey: "settings.subpages.audioDsp.preset.jazz" },
      { value: "custom", labelKey: "settings.subpages.audioDsp.preset.custom" },
    ],
    subpage: "audio-dsp",
  },
  ...EQ_BANDS.map((band): FieldDef => ({
    id: band.id,
    kind: "slider",
    labelKey: `settings.subpages.audioDsp.band.${band.id}`,
    default: 0,
    min: EQ_MIN_DB,
    max: EQ_MAX_DB,
    step: 1,
    unitKey: "dB",
    subpage: "audio-dsp",
  })),
  { id: "balance", kind: "slider", labelKey: "settings.subpages.audioDsp.balance", default: 0, min: STAGE_MIN, max: STAGE_MAX, step: 1, subpage: "audio-dsp" },
  { id: "fader", kind: "slider", labelKey: "settings.subpages.audioDsp.fader", default: 0, min: STAGE_MIN, max: STAGE_MAX, step: 1, subpage: "audio-dsp" },
];

const audioCategory: CategoryDef = {
  id: "audio",
  labelKey: "settings.category.audio.label",
  titleKey: "settings.category.audio.title",
  icon: { kind: "asset", src: "src/assets/icons/homeIcons/media-cast.svg" },
  artwork: "audio_rig",
  groups: [
    {
      id: "playback",
      labelKey: "settings.audio.group.playback",
      artwork: "audio_rig",
      fields: [
        defaultSource,
        startupVolumeMode,
        startupMaxVolume,
        defaultCallVolume,
        carRingtone,
      ],
    },
    {
      id: "advanced",
      labelKey: "settings.audio.group.advanced",
      artwork: "audio_rig",
      fields: [audioAdvanced],
    },
  ],
  fields: [
    defaultSource,
    startupVolumeMode,
    startupMaxVolume,
    defaultCallVolume,
    carRingtone,
    audioAdvanced,
    ...audioDspFields,
  ],
};

/* -------------------------------------------------------------------------- */
/* Connectivity                                                               */
/* -------------------------------------------------------------------------- */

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

const connectivityCategory: CategoryDef = {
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

/* -------------------------------------------------------------------------- */
/* Display                                                                    */
/* -------------------------------------------------------------------------- */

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

const displayCategory: CategoryDef = {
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

/* -------------------------------------------------------------------------- */
/* System                                                                     */
/* -------------------------------------------------------------------------- */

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

const driverName: FieldDef = {
  id: "driverName",
  kind: "text",
  labelKey: "settings.system.driverName.label",
  helpKey: "settings.system.driverName.help",
  placeholderKey: "settings.system.driverName.placeholder",
  default: "Giuseppe",
  maxLength: 24,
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

const systemCategory: CategoryDef = {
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

/* -------------------------------------------------------------------------- */
/* Full mock state                                                            */
/* -------------------------------------------------------------------------- */

export const MOCK_SETTINGS_STATE: SettingsState = {
  categories: [
    vehicleCategory,
    tripCategory,
    audioCategory,
    connectivityCategory,
    displayCategory,
    systemCategory,
  ],
  values: {
    vehicle: {
      tankCapacityLiters: 50,
      reserveAlertLiters: 7,
      maintenanceSoonDays: 30,
      maintenanceSoonKm: 1000,
      shiftLightRpm: 3500,
      parkingAutoOpen: DEFAULT_PARKING_SETTINGS.autoOpen,
      parkingAudioDucking: DEFAULT_PARKING_SETTINGS.audioDucking,
      parkingAudioDuckingPct: DEFAULT_PARKING_SETTINGS.audioDuckingPct,
      parkingGuidelinesDefault: DEFAULT_PARKING_SETTINGS.guidelinesDefault,
      parkingSoundEnabled: DEFAULT_PARKING_SETTINGS.soundEnabled,
      parkingSoundType: DEFAULT_PARKING_SETTINGS.soundType,
      parkingSoundPitch: DEFAULT_PARKING_SETTINGS.soundPitchSemitones,
      parkingSoundVolume: DEFAULT_PARKING_SETTINGS.soundVolumePct,
      clusterConsumptionUnit: "l_per_100km",
      clusterLanguage: "it",
      clusterServiceIntervalKm: "20000",
      clusterAutoDoorLock: true,
    },
    trip: {
      consumptionUnit: "l_per_100km",
      currency: "EUR",
      useHomeGeofence: true,
      homeGeofenceLat: 44.6471,
      homeGeofenceLon: 10.9252,
      homeGeofenceRadiusM: 200,
      stageDwellMinutes: 15,
      layoverHours: 18,
    },
    audio: {
      defaultSource: "bluetooth",
      startupVolumeMode: "limit",
      startupMaxVolume: 18,
      defaultCallVolume: 20,
      carRingtone: true,
      toneBass: 0,
      toneMid: 0,
      toneTreble: 0,
      loudness: false,
      eqPreset: "flat",
      eqBand63: 0,
      eqBand160: 0,
      eqBand400: 0,
      eqBand1k: 0,
      eqBand2k5: 0,
      eqBand6k3: 0,
      eqBand16k: 0,
      balance: 0,
      fader: 0,
    },
    connectivity: {
      autoReconnect: true,
      autoSyncPhonebook: true,
      showAllDevices: false,
    },
    display: {
      brightnessMode: "manual",
      brightness: 85,
      nightDimLevel: 45,
      reducedMotion: false,
      ambientGlow: "normal",
      osdDurationSec: "3",
    },
    system: {
      driverName: "Giuseppe",
      language: "it",
      carModelStyle: "wireframe",
      graphicsQuality: "high",
      autoSuspendServices: true,
      idleTimeoutMinutes: 5,
    },
  },
};
