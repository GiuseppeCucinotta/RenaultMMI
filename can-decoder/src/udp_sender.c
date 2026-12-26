#define _POSIX_C_SOURCE 200809L

#include "udp_sender.h"
#include "can_decoder.h"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

extern volatile sig_atomic_t keep_running;

/* Create a UDP socket; returns file descriptor or -1 on error. */
static int create_udp_socket(void) {
  int udp_fd = socket(AF_INET, SOCK_DGRAM, 0);
  if (udp_fd < 0) {
    perror("[!] Can't create UDP socket");
    return -1;
  }
  return udp_fd;
}

void *udp_loop(void *arg) {
  const UdpSenderConfig *cfg = (const UdpSenderConfig *)arg;
  const char *host =
      (cfg != NULL && cfg->host != NULL) ? cfg->host : DEFAULT_UDP_HOST;
  uint16_t port =
      (cfg != NULL && cfg->port > 0) ? cfg->port : (uint16_t)DEFAULT_UDP_PORT;
  uint32_t rate_hz =
      (cfg != NULL && cfg->rate_hz > 0) ? cfg->rate_hz : DEFAULT_UDP_RATE_HZ;
  bool verbose = (cfg != NULL) ? cfg->verbose : false;

  if (rate_hz > 60u) {
    rate_hz = 60u;
  }

  int udp_fd = create_udp_socket();
  if (udp_fd < 0) {
    exit(EXIT_FAILURE);
  }

  struct sockaddr_in dest_addr;
  memset(&dest_addr, 0, sizeof(dest_addr));
  dest_addr.sin_family = AF_INET;
  dest_addr.sin_port = htons(port);
  if (inet_pton(AF_INET, host, &dest_addr.sin_addr) <= 0) {
    fprintf(stderr, "[!] Invalid UDP target address '%s'\n", host);
    close(udp_fd);
    exit(EXIT_FAILURE);
  }

  uint64_t interval_ns = 1000000000ULL / (uint64_t)rate_hz;
  struct timespec sleep_ts;
  sleep_ts.tv_sec = (time_t)(interval_ns / 1000000000ULL);
  sleep_ts.tv_nsec = (long)(interval_ns % 1000000000ULL);

  uint32_t print_every = (rate_hz >= 2u) ? (rate_hz / 2u) : 1u;
  uint32_t frame_seq = 0;

  VehiclePayloadV2 local_snapshot;
  while (keep_running) {
    decoder_snapshot(&local_snapshot);
    local_snapshot.frame_seq = ++frame_seq;

    (void)sendto(udp_fd, &local_snapshot, sizeof(VehiclePayloadV2), 0,
                 (struct sockaddr *)&dest_addr, sizeof(dest_addr));

    if (verbose && (frame_seq % print_every == 0u)) {
      print_vehicle_state();
    }

    if (keep_running) {
      nanosleep(&sleep_ts, NULL);
    }
  }

  close(udp_fd);
  return NULL;
}
