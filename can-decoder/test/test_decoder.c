#include "can_decoder.h"

#include <assert.h>
#include <linux/can.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* Required by ring_buffer.c / can_decoder.c extern linkage */
volatile sig_atomic_t keep_running = 1;

static struct can_frame make_frame(uint32_t id, uint8_t dlc,
                                   const uint8_t data[8]) {
  struct can_frame f;
  memset(&f, 0, sizeof(f));
  f.can_id = id;
  f.can_dlc = dlc;
  if (data != NULL) {
    memcpy(f.data, data, dlc <= 8 ? dlc : 8);
  }
  return f;
}

static void test_wire_layout(void) {
  assert(sizeof(VehiclePayloadV2) == 54);
  assert(offsetof(VehiclePayloadV2, magic) == 0);
  assert(offsetof(VehiclePayloadV2, version) == 2);
  assert(offsetof(VehiclePayloadV2, reserved) == 3);
  assert(offsetof(VehiclePayloadV2, valid_mask) == 4);
  assert(offsetof(VehiclePayloadV2, steering_angle_decideg) == 6);
  assert(offsetof(VehiclePayloadV2, steering_velocity) == 8);
  assert(offsetof(VehiclePayloadV2, engine_rpm_raw) == 10);
  assert(offsetof(VehiclePayloadV2, throttle_pedal_raw) == 12);
  assert(offsetof(VehiclePayloadV2, clutch_pedal) == 13);
  assert(offsetof(VehiclePayloadV2, reverse_gear) == 14);
  assert(offsetof(VehiclePayloadV2, wheel_speed_fl_raw) == 15);
  assert(offsetof(VehiclePayloadV2, wheel_speed_fr_raw) == 17);
  assert(offsetof(VehiclePayloadV2, wheel_speed_rl_raw) == 19);
  assert(offsetof(VehiclePayloadV2, wheel_speed_rr_raw) == 21);
  assert(offsetof(VehiclePayloadV2, abs_vehicle_speed_raw) == 23);
  assert(offsetof(VehiclePayloadV2, distance_pulses) == 25);
  assert(offsetof(VehiclePayloadV2, brake_pedal) == 27);
  assert(offsetof(VehiclePayloadV2, climate_flags) == 28);
  assert(offsetof(VehiclePayloadV2, coolant_temp_c) == 29);
  assert(offsetof(VehiclePayloadV2, fuel_consumption_cnt) == 31);
  assert(offsetof(VehiclePayloadV2, odometer_km) == 32);
  assert(offsetof(VehiclePayloadV2, fuel_level_raw) == 36);
  assert(offsetof(VehiclePayloadV2, parking_brake) == 37);
  assert(offsetof(VehiclePayloadV2, lights_flags) == 38);
  assert(offsetof(VehiclePayloadV2, doors_flags) == 39);
  assert(offsetof(VehiclePayloadV2, outside_temp_c) == 40);
  assert(offsetof(VehiclePayloadV2, engine_running) == 42);
  assert(offsetof(VehiclePayloadV2, battery_voltage_raw) == 43);
  assert(offsetof(VehiclePayloadV2, dash_dimmer_level) == 44);
  assert(offsetof(VehiclePayloadV2, seatbelt_unfastened) == 45);
  assert(offsetof(VehiclePayloadV2, frame_seq) == 46);
  assert(offsetof(VehiclePayloadV2, reserved_pad) == 50);
}

static void test_initial_state(void) {
  decoder_init();
  VehiclePayloadV2 snap;
  decoder_snapshot(&snap);

  assert(snap.magic[0] == 'R');
  assert(snap.magic[1] == 'M');
  assert(snap.version == 2);
  assert(snap.reserved == 0);
  assert(snap.valid_mask == 0);
  assert(snap.reserved_pad == 0);
}

static void test_all_13_messages(void) {
  decoder_init();
  VehiclePayloadV2 s;

  /* 1. 0x0C2 STEERING (6 B): centered 0x7FFF, then left -533.9 deg, right +242.8 deg */
  {
    const uint8_t center[8] = {0x7F, 0xFF, 0x7F, 0xFF, 0x00, 0x00, 0, 0};
    struct can_frame f = make_frame(0x0C2, 6, center);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_STEERING) != 0);
    assert(s.steering_angle_decideg == 0);
    assert(s.steering_velocity == 0);

    /* -533.9 deg -> 32767 - 5339 = 27428 = 0x6B24; vel -120 -> 32647 = 0x7F87 */
    const uint8_t left[8] = {0x6B, 0x24, 0x7F, 0x87, 0x00, 0x00, 0, 0};
    f = make_frame(0x0C2, 6, left);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.steering_angle_decideg == -5339);
    assert(s.steering_velocity == -120);

    /* +242.8 deg -> 32767 + 2428 = 35195 = 0x897B; vel +500 -> 33267 = 0x81F3 */
    const uint8_t right[8] = {0x89, 0x7B, 0x81, 0xF3, 0x00, 0x00, 0, 0};
    f = make_frame(0x0C2, 6, right);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.steering_angle_decideg == 2428);
    assert(s.steering_velocity == 500);

    /* Clamp bounds: 0x0000 -> -7200, 0xFFFF -> +7200 and velocity -> INT16_MAX */
    const uint8_t clamp_lo[8] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0, 0};
    f = make_frame(0x0C2, 6, clamp_lo);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.steering_angle_decideg == -7200);
    assert(s.steering_velocity == -32767);

    const uint8_t clamp_hi[8] = {0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0, 0};
    f = make_frame(0x0C2, 6, clamp_hi);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.steering_angle_decideg == 7200);
    assert(s.steering_velocity == 32767);
  }

  /* 2. 0x181 ENGINE (8 B): 3569 RPM (28552 = 0x6F88), throttle 0x58, clutch pressed (0x2D) */
  {
    const uint8_t data[8] = {0x6F, 0x88, 0x00, 0x58, 0x00, 0x2D, 0x00, 0x00};
    struct can_frame f = make_frame(0x181, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_ENGINE) != 0);
    assert(s.engine_rpm_raw == 28552);
    assert(s.throttle_pedal_raw == 0x58);
    assert(s.clutch_pedal == 1);

    /* Idle + clutch released (0x2C) */
    const uint8_t idle[8] = {0x1A, 0x00, 0x00, 0x10, 0x00, 0x2C, 0x00, 0x00};
    f = make_frame(0x181, 8, idle);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.engine_rpm_raw == 0x1A00);
    assert(s.throttle_pedal_raw == 0x10);
    assert(s.clutch_pedal == 0);
  }

  /* 3. 0x215 GEARBOX (6 B): reverse gear B1 b6 (0x40) */
  {
    const uint8_t rev_on[8] = {0x00, 0x40, 0x00, 0x00, 0x00, 0x00, 0, 0};
    struct can_frame f = make_frame(0x215, 6, rev_on);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_GEARBOX) != 0);
    assert(s.reverse_gear == 1);

    const uint8_t rev_off[8] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0, 0};
    f = make_frame(0x215, 6, rev_off);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.reverse_gear == 0);
  }

  /* 4. 0x284 ABS_WHEELS_FRONT (8 B): B0..B1 = FR, B2..B3 = FL, plus 0xFFFF sentinel */
  {
    const uint8_t data[8] = {0x07, 0xD0, 0x07, 0x6C, 0x03, 0xD4, 0x00, 0x00};
    struct can_frame f = make_frame(0x284, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_ABS_FRONT) != 0);
    assert(s.wheel_speed_fr_raw == 2000);
    assert(s.wheel_speed_fl_raw == 1900);

    const uint8_t cranking[8] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00};
    f = make_frame(0x284, 8, cranking);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.wheel_speed_fl_raw == 0xFFFF);
    assert(s.wheel_speed_fr_raw == 0xFFFF);
  }

  /* 5. 0x285 ABS_WHEELS_REAR (8 B): B0..B1 = RR, B2..B3 = RL, plus 0xFFFF sentinel */
  {
    const uint8_t data[8] = {0x07, 0xB2, 0x07, 0x4E, 0x00, 0x00, 0x00, 0x00};
    struct can_frame f = make_frame(0x285, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_ABS_REAR) != 0);
    assert(s.wheel_speed_rr_raw == 1970);
    assert(s.wheel_speed_rl_raw == 1870);

    const uint8_t cranking[8] = {0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00};
    f = make_frame(0x285, 8, cranking);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.wheel_speed_rl_raw == 0xFFFF);
    assert(s.wheel_speed_rr_raw == 0xFFFF);
  }

  /* 6. 0x354 ABS_SPEED_BRAKE (8 B): 8.83 km/h (0x0373), distance 0x1234, brake 0x14 */
  {
    const uint8_t data[8] = {0x03, 0x73, 0x12, 0x34, 0x00, 0x00, 0x14, 0x00};
    struct can_frame f = make_frame(0x354, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_ABS_SPEED_BRAKE) != 0);
    assert(s.abs_vehicle_speed_raw == 883);
    assert(s.distance_pulses == 0x1234);
    assert(s.brake_pedal == 1);

    /* Preserve 0xFFFF sentinel during cranking; brake released (0x04) */
    const uint8_t cranking[8] = {0xFF, 0xFF, 0x12, 0x35, 0x00, 0x00, 0x04, 0x00};
    f = make_frame(0x354, 8, cranking);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.abs_vehicle_speed_raw == 0xFFFF);
    assert(s.distance_pulses == 0x1235);
    assert(s.brake_pedal == 0);
  }

  /* 7. 0x374 CLIMATE (3 B): B1 b3=rear_defrost, b4=AC, b5=fan */
  {
    const uint8_t ac_fan[8] = {0x00, 0x30, 0x00, 0, 0, 0, 0, 0};
    struct can_frame f = make_frame(0x374, 3, ac_fan);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_CLIMATE) != 0);
    assert(s.climate_flags == (CLIMATE_BIT_AC | CLIMATE_BIT_FAN));

    const uint8_t all_on[8] = {0x00, 0x38, 0x00, 0, 0, 0, 0, 0};
    f = make_frame(0x374, 3, all_on);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.climate_flags ==
           (CLIMATE_BIT_AC | CLIMATE_BIT_REAR_DEFROSTER | CLIMATE_BIT_FAN));
  }

  /* 8. 0x60D LIGHTS_AND_DOORS (8 B) BEFORE 0x551:
   * B0 = 0x8E (low_beam + parking + driver door + trunk)
   * B1 = 0x29 (front_fog + high_beam + turn_left)
   * B2 = 0x04 (rear_fog)
   * B4 = 0x2F (outside temp = 47 - 40 = 7 C)
   * B5 = 0x4B (coolant mirror = 75 - 40 = 35 C -> used since 0x551 not seen yet)
   * B6 = 0x91 (engine_running = 1)
   */
  {
    const uint8_t data[8] = {0x8E, 0x29, 0x04, 0x00, 0x2F, 0x4B, 0x91, 0x00};
    struct can_frame f = make_frame(0x60D, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_LIGHTS_DOORS) != 0);
    assert(s.lights_flags ==
           (LIGHT_BIT_POSITION | LIGHT_BIT_LOW_BEAM | LIGHT_BIT_HIGH_BEAM |
            LIGHT_BIT_FOG_FRONT | LIGHT_BIT_FOG_REAR | LIGHT_BIT_INDICATOR_L));
    assert(s.doors_flags == (DOOR_BIT_FL | DOOR_BIT_TAILGATE));
    assert(s.outside_temp_c == 7);
    assert(s.coolant_temp_c == 35);
    assert(s.engine_running == 1);
  }

  /* 9. 0x551 ENGINE_TEMP_FUEL (7 B): coolant 38 C (0x4E), fuel counter 0xA5 */
  {
    const uint8_t data[8] = {0x4E, 0xA5, 0x00, 0x00, 0x00, 0x00, 0x00, 0};
    struct can_frame f = make_frame(0x551, 7, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_ENGINE_TEMP_FUEL) != 0);
    assert(s.coolant_temp_c == 38);
    assert(s.fuel_consumption_cnt == 0xA5);

    /* Subsequent 0x60D mirror MUST NOT overwrite authoritative 0x551 coolant */
    const uint8_t ld2[8] = {0x70, 0x40, 0x00, 0x00, 0x2F, 0x64, 0x11, 0x00};
    f = make_frame(0x60D, 8, ld2);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.coolant_temp_c == 38);
    assert(s.lights_flags == LIGHT_BIT_INDICATOR_R);
    assert(s.doors_flags == (DOOR_BIT_FR | DOOR_BIT_RL | DOOR_BIT_RR));
    assert(s.engine_running == 0);
  }

  /* 10. 0x5C5 BRAKES (8 B): parking brake=1, odo=0x02F2EB (193259), fuel=0x1E */
  {
    const uint8_t data[8] = {0x04, 0x02, 0xF2, 0xEB, 0x00, 0x00, 0x00, 0x1E};
    struct can_frame f = make_frame(0x5C5, 8, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_BRAKES) != 0);
    assert(s.parking_brake == 1);
    assert(s.odometer_km == 193259u);
    assert(s.fuel_level_raw == 0x1E);
  }

  /* 11. 0x625 BATTERY_STATUS (6 B): B2 = 0xB3 (~12.1 V) then 0xEF (~14.0 V) */
  {
    const uint8_t ign_on[8] = {0x00, 0x00, 0xB3, 0x00, 0x00, 0x00, 0, 0};
    struct can_frame f = make_frame(0x625, 6, ign_on);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_BATTERY) != 0);
    assert(s.battery_voltage_raw == 0xB3);

    const uint8_t charging[8] = {0x00, 0x00, 0xEF, 0x00, 0x00, 0x00, 0, 0};
    f = make_frame(0x625, 6, charging);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert(s.battery_voltage_raw == 0xEF);
  }

  /* 12. 0x645 DASH_ILLUMINATION (5 B): B1 = 0x4F */
  {
    const uint8_t data[8] = {0x00, 0x4F, 0x00, 0x00, 0x00, 0, 0, 0};
    struct can_frame f = make_frame(0x645, 5, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_DASH_DIMMER) != 0);
    assert(s.dash_dimmer_level == 0x4F);
  }

  /* 13. 0x651 SAFETY (2 B): B1 b0 = seatbelt unfastened */
  {
    const uint8_t data[8] = {0x00, 0x01, 0, 0, 0, 0, 0, 0};
    struct can_frame f = make_frame(0x651, 2, data);
    assert(decoder_process_frame(&f) == 0);
    decoder_snapshot(&s);
    assert((s.valid_mask & VALID_SAFETY) != 0);
    assert(s.seatbelt_unfastened == 1);
  }

  /* All 13 valid_mask bits set (0x1FFF) */
  decoder_snapshot(&s);
  assert(s.valid_mask == 0x1FFFu);
}

static void test_reject_invalid_frames(void) {
  VehiclePayloadV2 before, after;
  decoder_snapshot(&before);

  /* Wrong DLC on ENGINE (expects 8) */
  const uint8_t bad_engine[8] = {0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0};
  struct can_frame f = make_frame(0x181, 4, bad_engine);
  assert(decoder_process_frame(&f) == -2);

  /* Wrong DLC on SAFETY (expects 2) */
  const uint8_t bad_safety[8] = {0x00, 0x00, 0, 0, 0, 0, 0, 0};
  f = make_frame(0x651, 8, bad_safety);
  assert(decoder_process_frame(&f) == -2);

  /* Unknown CAN ID */
  f = make_frame(0x123, 8, bad_engine);
  assert(decoder_process_frame(&f) == 1);

  /* Extended frame ID matching a known 11-bit ID */
  f = make_frame(0x181u | CAN_EFF_FLAG, 8, bad_engine);
  assert(decoder_process_frame(&f) == 1);

  /* NULL frame pointer */
  assert(decoder_process_frame(NULL) == -2);

  decoder_snapshot(&after);
  assert(memcmp(&before, &after, sizeof(VehiclePayloadV2)) == 0);
}

int main(void) {
  test_wire_layout();
  test_initial_state();
  test_all_13_messages();
  test_reject_invalid_frames();
  printf("test_decoder: all assertions passed.\n");
  return 0;
}
