#pragma once

#include "ring_buffer.h"

#define DEFAULT_CAN_IFACE "vcan0"

typedef struct {
  raw_frames_buffer *ring_buffer;
  const char *iface;
} ReceiverConfig;

/* Receiver thread entry point: reads raw CAN frames and pushes to ring_buffer. */
void *receiver_loop(void *arg);
