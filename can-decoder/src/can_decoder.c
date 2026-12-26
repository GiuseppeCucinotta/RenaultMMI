#include "can_decoder.h"
#include "grand_modus.h"
#include "ring_buffer.h"

#include <limits.h>
#include <linux/can.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern volatile sig_atomic_t keep_running;

/* Shared vehicle telemetry state */
VehicleState global_vehicle;

typedef int (*DecoderWrapper)(const uint8_t *data, size_t dlc);

typedef struct {
  DecoderWrapper wrapper;
  size_t dlc;
} CanDecoderRouter;

static CanDecoderRouter can_table[CAN_11B_IDS];

static int16_t clamp_i32_to_i16(int32_t value, int16_t min_val,
                                int16_t max_val) {
  if (value < (int32_t)min_val) {
    return min_val;
  }
  if (value > (int32_t)max_val) {
    return max_val;
  }
  return (int16_t)value;
}

static int wrapper_decode_steering(const uint8_t *data, size_t dlc) {
  struct grand_modus_steering_t msg;
  if (grand_modus_steering_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  int32_t angle_decideg = (int32_t)msg.steering_angle - 32767;
  int32_t velocity = (int32_t)msg.steering_velocity - 32767;

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.steering_angle_decideg =
      clamp_i32_to_i16(angle_decideg, -7200, 7200);
  global_vehicle.state.steering_velocity =
      clamp_i32_to_i16(velocity, INT16_MIN, INT16_MAX);
  global_vehicle.state.valid_mask |= VALID_STEERING;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_engine(const uint8_t *data, size_t dlc) {
  struct grand_modus_engine_t msg;
  if (grand_modus_engine_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.engine_rpm_raw = msg.engine_rpm;
  global_vehicle.state.throttle_pedal_raw = msg.throttle_pedal;
  global_vehicle.state.clutch_pedal = msg.clutch_pedal ? 1u : 0u;
  global_vehicle.state.valid_mask |= VALID_ENGINE;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_gearbox(const uint8_t *data, size_t dlc) {
  struct grand_modus_gearbox_t msg;
  if (grand_modus_gearbox_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.reverse_gear = msg.reverse_gear ? 1u : 0u;
  global_vehicle.state.valid_mask |= VALID_GEARBOX;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_abs_wheels_front(const uint8_t *data, size_t dlc) {
  struct grand_modus_abs_wheels_front_t msg;
  if (grand_modus_abs_wheels_front_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.wheel_speed_fl_raw = msg.wheel_speed_fl;
  global_vehicle.state.wheel_speed_fr_raw = msg.wheel_speed_fr;
  global_vehicle.state.valid_mask |= VALID_ABS_FRONT;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_abs_wheels_rear(const uint8_t *data, size_t dlc) {
  struct grand_modus_abs_wheels_rear_t msg;
  if (grand_modus_abs_wheels_rear_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.wheel_speed_rl_raw = msg.wheel_speed_rl;
  global_vehicle.state.wheel_speed_rr_raw = msg.wheel_speed_rr;
  global_vehicle.state.valid_mask |= VALID_ABS_REAR;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_abs_speed_brake(const uint8_t *data, size_t dlc) {
  struct grand_modus_abs_speed_brake_t msg;
  if (grand_modus_abs_speed_brake_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.abs_vehicle_speed_raw = msg.abs_vehicle_speed;
  global_vehicle.state.distance_pulses = msg.distance_pulses;
  global_vehicle.state.brake_pedal = msg.brake_pedal ? 1u : 0u;
  global_vehicle.state.valid_mask |= VALID_ABS_SPEED_BRAKE;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_climate(const uint8_t *data, size_t dlc) {
  struct grand_modus_climate_t msg;
  if (grand_modus_climate_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  uint8_t flags = 0;
  if (msg.air_conditioning) {
    flags |= CLIMATE_BIT_AC;
  }
  if (msg.rear_defroster) {
    flags |= CLIMATE_BIT_REAR_DEFROSTER;
  }
  if (msg.fan_active) {
    flags |= CLIMATE_BIT_FAN;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.climate_flags = flags;
  global_vehicle.state.valid_mask |= VALID_CLIMATE;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_engine_temp_fuel(const uint8_t *data, size_t dlc) {
  struct grand_modus_engine_temp_fuel_t msg;
  if (grand_modus_engine_temp_fuel_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.coolant_temp_c = (int16_t)msg.coolant_temp - 40;
  global_vehicle.state.fuel_consumption_cnt = msg.fuel_consumption_cnt;
  global_vehicle.state.valid_mask |= VALID_ENGINE_TEMP_FUEL;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_brakes(const uint8_t *data, size_t dlc) {
  struct grand_modus_brakes_t msg;
  if (grand_modus_brakes_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.odometer_km = msg.odometer_km;
  global_vehicle.state.fuel_level_raw = msg.fuel_level_raw;
  global_vehicle.state.parking_brake = msg.parking_brake ? 1u : 0u;
  global_vehicle.state.valid_mask |= VALID_BRAKES;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_lights_and_doors(const uint8_t *data, size_t dlc) {
  struct grand_modus_lights_and_doors_t msg;
  if (grand_modus_lights_and_doors_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  uint8_t lights = 0;
  if (msg.parking_lights) {
    lights |= LIGHT_BIT_POSITION;
  }
  if (msg.low_beams) {
    lights |= LIGHT_BIT_LOW_BEAM;
  }
  if (msg.high_beams) {
    lights |= LIGHT_BIT_HIGH_BEAM;
  }
  if (msg.front_fog_lights) {
    lights |= LIGHT_BIT_FOG_FRONT;
  }
  if (msg.rear_fog_light) {
    lights |= LIGHT_BIT_FOG_REAR;
  }
  if (msg.turn_signal_left) {
    lights |= LIGHT_BIT_INDICATOR_L;
  }
  if (msg.turn_signal_right) {
    lights |= LIGHT_BIT_INDICATOR_R;
  }

  uint8_t doors = 0;
  if (msg.door_driver) {
    doors |= DOOR_BIT_FL;
  }
  if (msg.door_passenger) {
    doors |= DOOR_BIT_FR;
  }
  if (msg.door_rear_left) {
    doors |= DOOR_BIT_RL;
  }
  if (msg.door_rear_right) {
    doors |= DOOR_BIT_RR;
  }
  if (msg.trunk) {
    doors |= DOOR_BIT_TAILGATE;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.lights_flags = lights;
  global_vehicle.state.doors_flags = doors;
  global_vehicle.state.outside_temp_c = (int16_t)msg.outside_temp - 40;
  global_vehicle.state.engine_running = msg.engine_running ? 1u : 0u;
  if (!(global_vehicle.state.valid_mask & VALID_ENGINE_TEMP_FUEL)) {
    global_vehicle.state.coolant_temp_c = (int16_t)msg.coolant_temp_mirror - 40;
  }
  global_vehicle.state.valid_mask |= VALID_LIGHTS_DOORS;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_battery_status(const uint8_t *data, size_t dlc) {
  struct grand_modus_battery_status_t msg;
  if (grand_modus_battery_status_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.battery_voltage_raw = msg.battery_voltage_raw;
  global_vehicle.state.valid_mask |= VALID_BATTERY;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_dash_illumination(const uint8_t *data, size_t dlc) {
  struct grand_modus_dash_illumination_t msg;
  if (grand_modus_dash_illumination_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.dash_dimmer_level = msg.dash_dimmer_level;
  global_vehicle.state.valid_mask |= VALID_DASH_DIMMER;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static int wrapper_decode_safety(const uint8_t *data, size_t dlc) {
  struct grand_modus_safety_t msg;
  if (grand_modus_safety_unpack(&msg, data, dlc) != 0) {
    return -2;
  }

  pthread_mutex_lock(&global_vehicle.mutex);
  global_vehicle.state.seatbelt_unfastened = msg.seatbelt_unfastened ? 1u : 0u;
  global_vehicle.state.valid_mask |= VALID_SAFETY;
  pthread_mutex_unlock(&global_vehicle.mutex);
  return 0;
}

static void register_decoder(uint32_t frame_id, DecoderWrapper wrapper,
                             size_t dlc) {
  if (frame_id < CAN_11B_IDS) {
    can_table[frame_id].wrapper = wrapper;
    can_table[frame_id].dlc = dlc;
  }
}

void decoder_init(void) {
  memset(can_table, 0, sizeof(can_table));
  memset(&global_vehicle.state, 0, sizeof(global_vehicle.state));
  global_vehicle.state.magic[0] = VEHICLE_PAYLOAD_MAGIC_0;
  global_vehicle.state.magic[1] = VEHICLE_PAYLOAD_MAGIC_1;
  global_vehicle.state.version = VEHICLE_PAYLOAD_VERSION;
  global_vehicle.state.reserved = 0;
  global_vehicle.state.reserved_pad = 0;

  register_decoder(GRAND_MODUS_STEERING_FRAME_ID, wrapper_decode_steering,
                   GRAND_MODUS_STEERING_LENGTH);
  register_decoder(GRAND_MODUS_ENGINE_FRAME_ID, wrapper_decode_engine,
                   GRAND_MODUS_ENGINE_LENGTH);
  register_decoder(GRAND_MODUS_GEARBOX_FRAME_ID, wrapper_decode_gearbox,
                   GRAND_MODUS_GEARBOX_LENGTH);
  register_decoder(GRAND_MODUS_ABS_WHEELS_FRONT_FRAME_ID,
                   wrapper_decode_abs_wheels_front,
                   GRAND_MODUS_ABS_WHEELS_FRONT_LENGTH);
  register_decoder(GRAND_MODUS_ABS_WHEELS_REAR_FRAME_ID,
                   wrapper_decode_abs_wheels_rear,
                   GRAND_MODUS_ABS_WHEELS_REAR_LENGTH);
  register_decoder(GRAND_MODUS_ABS_SPEED_BRAKE_FRAME_ID,
                   wrapper_decode_abs_speed_brake,
                   GRAND_MODUS_ABS_SPEED_BRAKE_LENGTH);
  register_decoder(GRAND_MODUS_CLIMATE_FRAME_ID, wrapper_decode_climate,
                   GRAND_MODUS_CLIMATE_LENGTH);
  register_decoder(GRAND_MODUS_ENGINE_TEMP_FUEL_FRAME_ID,
                   wrapper_decode_engine_temp_fuel,
                   GRAND_MODUS_ENGINE_TEMP_FUEL_LENGTH);
  register_decoder(GRAND_MODUS_BRAKES_FRAME_ID, wrapper_decode_brakes,
                   GRAND_MODUS_BRAKES_LENGTH);
  register_decoder(GRAND_MODUS_LIGHTS_AND_DOORS_FRAME_ID,
                   wrapper_decode_lights_and_doors,
                   GRAND_MODUS_LIGHTS_AND_DOORS_LENGTH);
  register_decoder(GRAND_MODUS_BATTERY_STATUS_FRAME_ID,
                   wrapper_decode_battery_status,
                   GRAND_MODUS_BATTERY_STATUS_LENGTH);
  register_decoder(GRAND_MODUS_DASH_ILLUMINATION_FRAME_ID,
                   wrapper_decode_dash_illumination,
                   GRAND_MODUS_DASH_ILLUMINATION_LENGTH);
  register_decoder(GRAND_MODUS_SAFETY_FRAME_ID, wrapper_decode_safety,
                   GRAND_MODUS_SAFETY_LENGTH);

  pthread_mutex_init(&global_vehicle.mutex, NULL);
}

int decoder_process_frame(const struct can_frame *frame) {
  if (frame == NULL) {
    return -2;
  }
  if ((frame->can_id & (CAN_EFF_FLAG | CAN_RTR_FLAG | CAN_ERR_FLAG)) != 0u) {
    return 1;
  }

  uint32_t id = frame->can_id & CAN_SFF_MASK;
  if (id >= CAN_11B_IDS || can_table[id].wrapper == NULL) {
    return 1;
  }
  if (frame->can_dlc != can_table[id].dlc) {
    return -2;
  }

  return can_table[id].wrapper(frame->data, frame->can_dlc);
}

void decoder_snapshot(VehiclePayloadV2 *out) {
  if (out == NULL) {
    return;
  }
  pthread_mutex_lock(&global_vehicle.mutex);
  memcpy(out, &global_vehicle.state, sizeof(VehiclePayloadV2));
  pthread_mutex_unlock(&global_vehicle.mutex);
}

void print_vehicle_state(void) {
  VehiclePayloadV2 s;
  decoder_snapshot(&s);

  double rpm = (double)s.engine_rpm_raw * 0.125;
  double speed = (s.abs_vehicle_speed_raw == 0xFFFFu)
                     ? -1.0
                     : ((double)s.abs_vehicle_speed_raw * 0.01);
  double steer = (double)s.steering_angle_decideg * 0.1;

  printf("[state] mask=0x%04X rpm=%.0f spd=%.2fkm/h steer=%.1fdeg "
         "thr=%u brk=%u clu=%u rev=%u hbrk=%u "
         "coolant=%dC ext=%dC odo=%ukm fuel=%u batt=0x%02X dim=0x%02X "
         "lights=0x%02X doors=0x%02X clim=0x%02X belt_unfast=%u eng=%u\n",
         s.valid_mask, rpm, speed, steer, s.throttle_pedal_raw, s.brake_pedal,
         s.clutch_pedal, s.reverse_gear, s.parking_brake, s.coolant_temp_c,
         s.outside_temp_c, s.odometer_km, s.fuel_level_raw,
         s.battery_voltage_raw, s.dash_dimmer_level, s.lights_flags,
         s.doors_flags, s.climate_flags, s.seatbelt_unfastened,
         s.engine_running);
  fflush(stdout);
}

void *decoder_loop(void *b) {
  raw_frames_buffer *ring_buffer = (raw_frames_buffer *)b;
  while (keep_running) {
    struct can_frame frame_to_decode = frame_get(ring_buffer);
    if (!keep_running) {
      break;
    }
    (void)decoder_process_frame(&frame_to_decode);
  }
  return NULL;
}
