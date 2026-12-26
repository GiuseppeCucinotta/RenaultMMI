#pragma once

#include <linux/can.h>
#include <pthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define CAN_11B_IDS 2048

/* Wire header constants (must match services/shared/vehicle-types.ts) */
#define VEHICLE_PAYLOAD_MAGIC_0 0x52u /* 'R' */
#define VEHICLE_PAYLOAD_MAGIC_1 0x4Du /* 'M' */
#define VEHICLE_PAYLOAD_VERSION 2u
#define VEHICLE_PAYLOAD_V2_SIZE 54u

/* valid_mask bit flags */
#define VALID_STEERING         (1u << 0)  /* 0x0C2 */
#define VALID_ENGINE           (1u << 1)  /* 0x181 */
#define VALID_GEARBOX          (1u << 2)  /* 0x215 */
#define VALID_ABS_FRONT        (1u << 3)  /* 0x284 */
#define VALID_ABS_REAR         (1u << 4)  /* 0x285 */
#define VALID_ABS_SPEED_BRAKE  (1u << 5)  /* 0x354 */
#define VALID_CLIMATE          (1u << 6)  /* 0x374 */
#define VALID_ENGINE_TEMP_FUEL (1u << 7)  /* 0x551 */
#define VALID_BRAKES           (1u << 8)  /* 0x5C5 */
#define VALID_LIGHTS_DOORS     (1u << 9)  /* 0x60D */
#define VALID_BATTERY          (1u << 10) /* 0x625 */
#define VALID_DASH_DIMMER      (1u << 11) /* 0x645 */
#define VALID_SAFETY           (1u << 12) /* 0x651 */

/* climate_flags bit flags */
#define CLIMATE_BIT_AC             (1u << 0)
#define CLIMATE_BIT_REAR_DEFROSTER (1u << 1)
#define CLIMATE_BIT_FAN            (1u << 2)

/* lights_flags bit flags */
#define LIGHT_BIT_POSITION    (1u << 0)
#define LIGHT_BIT_LOW_BEAM    (1u << 1)
#define LIGHT_BIT_HIGH_BEAM   (1u << 2)
#define LIGHT_BIT_FOG_FRONT   (1u << 3)
#define LIGHT_BIT_FOG_REAR    (1u << 4)
#define LIGHT_BIT_INDICATOR_L (1u << 5)
#define LIGHT_BIT_INDICATOR_R (1u << 6)

/* doors_flags bit flags */
#define DOOR_BIT_FL       (1u << 0)
#define DOOR_BIT_FR       (1u << 1)
#define DOOR_BIT_RL       (1u << 2)
#define DOOR_BIT_RR       (1u << 3)
#define DOOR_BIT_TAILGATE (1u << 4)

#pragma pack(push, 1)
typedef struct {
  uint8_t magic[2];               /* [0..1]   'R', 'M' */
  uint8_t version;                /* [2]      2 */
  uint8_t reserved;               /* [3]      0 */
  uint16_t valid_mask;            /* [4..5]   VALID_* bitmask */
  int16_t steering_angle_decideg; /* [6..7]   0.1 deg, clamped [-7200, 7200] */
  int16_t steering_velocity;      /* [8..9]   raw - 32767 clamped to int16 */
  uint16_t engine_rpm_raw;        /* [10..11] raw from 0x181, * 0.125 RPM */
  uint8_t throttle_pedal_raw;     /* [12]     0..255 */
  uint8_t clutch_pedal;           /* [13]     0 / 1 */
  uint8_t reverse_gear;           /* [14]     0 / 1 */
  uint16_t wheel_speed_fl_raw;    /* [15..16] raw * 0.005 km/h (0xFFFF invalid) */
  uint16_t wheel_speed_fr_raw;    /* [17..18] raw * 0.005 km/h (0xFFFF invalid) */
  uint16_t wheel_speed_rl_raw;    /* [19..20] raw * 0.005 km/h (0xFFFF invalid) */
  uint16_t wheel_speed_rr_raw;    /* [21..22] raw * 0.005 km/h (0xFFFF invalid) */
  uint16_t abs_vehicle_speed_raw; /* [23..24] raw * 0.01 km/h (0xFFFF invalid) */
  uint16_t distance_pulses;       /* [25..26] rolling 16-bit counter */
  uint8_t brake_pedal;            /* [27]     0 / 1 */
  uint8_t climate_flags;          /* [28]     CLIMATE_BIT_* */
  int16_t coolant_temp_c;         /* [29..30] raw - 40 deg C */
  uint8_t fuel_consumption_cnt;   /* [31]     8-bit wrapping counter (80 mm3/tick) */
  uint32_t odometer_km;           /* [32..35] 24-bit odometer in km */
  uint8_t fuel_level_raw;         /* [36]     0..255 */
  uint8_t parking_brake;          /* [37]     0 / 1 */
  uint8_t lights_flags;           /* [38]     LIGHT_BIT_* */
  uint8_t doors_flags;            /* [39]     DOOR_BIT_* */
  int16_t outside_temp_c;         /* [40..41] raw - 40 deg C */
  uint8_t engine_running;         /* [42]     0 / 1 */
  uint8_t battery_voltage_raw;    /* [43]     0..255 */
  uint8_t dash_dimmer_level;      /* [44]     0..255 */
  uint8_t seatbelt_unfastened;    /* [45]     0 / 1 */
  uint32_t frame_seq;             /* [46..49] monotonic UDP packet counter */
  uint32_t reserved_pad;          /* [50..53] 0 */
} VehiclePayloadV2;
#pragma pack(pop)

_Static_assert(sizeof(VehiclePayloadV2) == 54,
               "VehiclePayloadV2 must be 54 bytes");

typedef struct {
  VehiclePayloadV2 state;
  pthread_mutex_t mutex;
} VehicleState;

extern VehicleState global_vehicle;

/* Initialize global_vehicle state, mutex, and the 13-message CAN dispatch table. */
void decoder_init(void);

/* Decode a single CAN frame into global_vehicle.
 * Returns:
 *   0  on success
 *   1  if CAN ID is unknown or not a standard data frame
 *  -2  if frame is NULL, DLC mismatches, or cantools unpack fails
 */
int decoder_process_frame(const struct can_frame *frame);

/* Copy a thread-safe snapshot of global_vehicle.state into *out. */
void decoder_snapshot(VehiclePayloadV2 *out);

/* Thread-safe console dump of the current vehicle state (verbose mode). */
void print_vehicle_state(void);

/* Worker thread entry point: drains raw_frames_buffer and decodes frames. */
void *decoder_loop(void *b);
