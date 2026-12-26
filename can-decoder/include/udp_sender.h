#pragma once

#include <stdbool.h>
#include <stdint.h>

#define DEFAULT_UDP_HOST "127.0.0.1"
#define DEFAULT_UDP_PORT 4000u
#define DEFAULT_UDP_RATE_HZ 20u

typedef struct {
  const char *host;
  uint16_t port;
  uint32_t rate_hz;
  bool verbose;
} UdpSenderConfig;

/* UDP publisher thread: periodically sends 54-byte VehiclePayloadV2 packets. */
void *udp_loop(void *arg);
