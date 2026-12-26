import { EQ_BANDS, EQ_MAX_DB, EQ_MIN_DB, STAGE_MAX, STAGE_MIN, TONE_MAX_DB, TONE_MIN_DB } from "../../shared/audio-dsp.js";
import type { CategoryDef, FieldDef } from "../types.js";

/**
 * Audio — startup defaults, call volume, ringtone chime, and Advanced Audio DSP
 * (Tone controls, 7-band Equalizer with presets, and Listening Position).
 *
 * Never owns live master volume (I5): `startupMaxVolume` only bounds the
 * initial volume when the head unit boots (`electron/main.ts`).
 */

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

/* ---------- Subpage-scoped DSP fields (persisted here, rendered in `audio-dsp`) ---------- */

const toneBass: FieldDef = {
  id: "toneBass",
  kind: "slider",
  labelKey: "settings.subpages.audioDsp.bass",
  default: 0,
  min: TONE_MIN_DB,
  max: TONE_MAX_DB,
  step: 1,
  unitKey: "dB",
  subpage: "audio-dsp",
};

const toneMid: FieldDef = {
  id: "toneMid",
  kind: "slider",
  labelKey: "settings.subpages.audioDsp.mid",
  default: 0,
  min: TONE_MIN_DB,
  max: TONE_MAX_DB,
  step: 1,
  unitKey: "dB",
  subpage: "audio-dsp",
};

const toneTreble: FieldDef = {
  id: "toneTreble",
  kind: "slider",
  labelKey: "settings.subpages.audioDsp.treble",
  default: 0,
  min: TONE_MIN_DB,
  max: TONE_MAX_DB,
  step: 1,
  unitKey: "dB",
  subpage: "audio-dsp",
};

const loudness: FieldDef = {
  id: "loudness",
  kind: "toggle",
  labelKey: "settings.subpages.audioDsp.loudness",
  default: false,
  subpage: "audio-dsp",
};

const eqPreset: FieldDef = {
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
};

const eqBandFields: FieldDef[] = EQ_BANDS.map((band) => ({
  id: band.id,
  kind: "slider" as const,
  labelKey: `settings.subpages.audioDsp.band.${band.id}`,
  default: 0,
  min: EQ_MIN_DB,
  max: EQ_MAX_DB,
  step: 1,
  unitKey: "dB",
  subpage: "audio-dsp",
}));

const balance: FieldDef = {
  id: "balance",
  kind: "slider",
  labelKey: "settings.subpages.audioDsp.balance",
  default: 0,
  min: STAGE_MIN,
  max: STAGE_MAX,
  step: 1,
  subpage: "audio-dsp",
};

const fader: FieldDef = {
  id: "fader",
  kind: "slider",
  labelKey: "settings.subpages.audioDsp.fader",
  default: 0,
  min: STAGE_MIN,
  max: STAGE_MAX,
  step: 1,
  subpage: "audio-dsp",
};

export const audioCategory: CategoryDef = {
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
    toneBass,
    toneMid,
    toneTreble,
    loudness,
    eqPreset,
    ...eqBandFields,
    balance,
    fader,
  ],
};
