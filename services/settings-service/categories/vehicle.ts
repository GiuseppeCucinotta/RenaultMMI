import {
  DEFAULT_PARKING_SETTINGS,
  PARKING_DUCKING_MAX,
  PARKING_DUCKING_MIN,
  PARKING_PITCH_MAX,
  PARKING_PITCH_MIN,
  PARKING_SOUND_IDS,
  PARKING_VOLUME_MAX,
  PARKING_VOLUME_MIN,
} from "../../shared/parking-audio.js";
import type { CategoryDef, FieldDef } from "../types.js";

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

/* ---------- Parking Assist (PDC) & subpage-scoped sound settings ---------- */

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

export const vehicleCategory: CategoryDef = {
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
