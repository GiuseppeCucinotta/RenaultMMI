import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  audioDspFromValues,
  buildMpvAudioFilter,
  cabinPointerToSoundstage,
  cabinSoundstageToPercent,
  computeEffectiveBandGains,
  computeSpeakerWeights,
  DEFAULT_AUDIO_DSP,
  detectMatchingEqPreset,
  detectSoundstagePreset,
  EQ_BANDS,
  EQ_PRESETS,
  eqPresetPatch,
  formatSignedDb,
  pointerToSoundstage,
  SOUNDSTAGE_PRESETS,
  soundstageToPercent,
} from "@shared/audio-dsp";

describe("shared audio DSP model", () => {
  test("audioDspFromValues clamps out-of-range inputs and falls back cleanly", () => {
    const empty = audioDspFromValues(undefined);
    assert.deepEqual(empty, DEFAULT_AUDIO_DSP);

    const parsed = audioDspFromValues({
      toneBass: 99,
      toneMid: -20,
      toneTreble: 2.6,
      loudness: true,
      eqPreset: "rock",
      eqBand63: 15,
      eqBand160: -14,
      eqBand1k: 3,
      balance: -15,
      fader: 12,
    });
    assert.equal(parsed.toneBass, 6);
    assert.equal(parsed.toneMid, -6);
    assert.equal(parsed.toneTreble, 3);
    assert.equal(parsed.loudness, true);
    assert.equal(parsed.eqPreset, "rock");
    assert.equal(parsed.bands[0], 10);
    assert.equal(parsed.bands[1], -10);
    assert.equal(parsed.bands[3], 3);
    assert.equal(parsed.balance, -10);
    assert.equal(parsed.fader, 10);
  });

  test("EQ presets match exactly and any deviation yields custom", () => {
    for (const presetId of ["flat", "vocal", "rock", "electronic", "jazz"] as const) {
      assert.equal(detectMatchingEqPreset(EQ_PRESETS[presetId]), presetId);
      const patch = eqPresetPatch(presetId);
      assert.equal(patch.eqPreset, presetId);
      assert.equal(Object.keys(patch).length, EQ_BANDS.length + 1);
    }

    const modified = [...EQ_PRESETS.rock];
    modified[2] = 7;
    assert.equal(detectMatchingEqPreset(modified), "custom");
  });

  test("tone trims and loudness sum cleanly on top of EQ and clamp to ±12 dB", () => {
    const flat = computeEffectiveBandGains(DEFAULT_AUDIO_DSP);
    assert.deepEqual(flat, [0, 0, 0, 0, 0, 0, 0]);

    const boosted = computeEffectiveBandGains({
      ...DEFAULT_AUDIO_DSP,
      toneBass: 6,
      loudness: true,
      bands: [8, 0, 0, 0, 0, 0, 10],
    });
    assert.equal(boosted[0], 12); // 8 + 6 + 3 = 17 → clamped to 12
    assert.equal(boosted[1], 6);  // 0 + 4.5 + 1.5 = 6
    assert.equal(boosted[6], 12); // 10 + 0 + 2.5 = 12.5 → clamped to 12
  });

  test("2D cabin coordinates round-trip with balance/fader and speaker weights", () => {
    assert.deepEqual(pointerToSoundstage(0.5, 0.5), { balance: 0, fader: 0 });
    assert.deepEqual(pointerToSoundstage(0, 0), { balance: -10, fader: 10 });
    assert.deepEqual(pointerToSoundstage(1, 1), { balance: 10, fader: -10 });

    const driverPct = soundstageToPercent(
      SOUNDSTAGE_PRESETS.driver.balance,
      SOUNDSTAGE_PRESETS.driver.fader,
    );
    assert.deepEqual(pointerToSoundstage(driverPct.leftPct / 100, driverPct.topPct / 100), {
      balance: -5,
      fader: 5,
    });
    assert.equal(detectSoundstagePreset(-5, 5), "driver");
    assert.equal(detectSoundstagePreset(2, -3), null);

    const centerWeights = computeSpeakerWeights(0, 0);
    assert.deepEqual(centerWeights, { fl: 1, fr: 1, rl: 1, rr: 1 });

    const flOnly = computeSpeakerWeights(-10, 10);
    assert.deepEqual(flOnly, { fl: 1, fr: 0, rl: 0, rr: 0 });

    const driverCabin = cabinSoundstageToPercent(-5, 5);
    assert.deepEqual(
      cabinPointerToSoundstage(driverCabin.leftPct / 100, driverCabin.topPct / 100),
      { balance: -5, fader: 5 },
    );
    assert.deepEqual(cabinSoundstageToPercent(0, 0), { leftPct: 50, topPct: 60 });
  });

  test("buildMpvAudioFilter returns empty string at defaults and lavfi chain when active", () => {
    assert.equal(buildMpvAudioFilter(DEFAULT_AUDIO_DSP), "");

    const eqOnly = buildMpvAudioFilter({
      ...DEFAULT_AUDIO_DSP,
      bands: [4, 0, 0, -2, 0, 0, 3],
    });
    assert.match(eqOnly, /^lavfi=\[/);
    assert.match(eqOnly, /equalizer=f=63:t=q:w=1\.4:g=4\.0/);
    assert.match(eqOnly, /equalizer=f=1000:t=q:w=1\.4:g=-2\.0/);
    assert.match(eqOnly, /equalizer=f=16000:t=q:w=1\.4:g=3\.0/);
    assert.doesNotMatch(eqOnly, /pan=stereo/);

    const withBalance = buildMpvAudioFilter({
      ...DEFAULT_AUDIO_DSP,
      balance: 5,
    });
    assert.equal(withBalance, "lavfi=[pan=stereo|c0=0.50*c0|c1=1.00*c1]");
  });

  test("formatSignedDb formats positive, zero, and negative values cleanly", () => {
    assert.equal(formatSignedDb(4), "+4 dB");
    assert.equal(formatSignedDb(0), "0 dB");
    assert.equal(formatSignedDb(-3), "-3 dB");
    assert.equal(formatSignedDb(2, false), "+2");
  });
});
