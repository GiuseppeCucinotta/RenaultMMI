#include "receiver_can.h"
#include "ring_buffer.h"

#include <errno.h>
#include <linux/can.h>
#include <net/if.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

extern volatile sig_atomic_t keep_running;

/* Open a raw AF_CAN socket bound to intf_name with a 200 ms receive timeout. */
static int init_can_socket(const char *intf_name) {
  int fd = socket(AF_CAN, SOCK_RAW, CAN_RAW);
  if (fd < 0) {
    perror("[!] Can't create CAN socket");
    exit(EXIT_FAILURE);
  }

  unsigned int can_if_index = if_nametoindex(intf_name);
  if (can_if_index == 0) {
    fprintf(stderr, "[!] Unable to get CAN interface index for '%s': %s\n",
            intf_name, strerror(errno));
    close(fd);
    exit(EXIT_FAILURE);
  }

  struct timeval tv;
  tv.tv_sec = 0;
  tv.tv_usec = 200000; /* 200 ms: avoids idle CPU spin on Raspberry Pi 5 */
  if (setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv)) < 0) {
    perror("[!] Can't set SO_RCVTIMEO on CAN socket");
    close(fd);
    exit(EXIT_FAILURE);
  }

  struct sockaddr_can addr_can = {
      .can_family = AF_CAN,
      .can_ifindex = (int)can_if_index,
  };

  if (bind(fd, (struct sockaddr *)&addr_can, sizeof(addr_can)) < 0) {
    perror("[!] Can't bind CAN socket");
    close(fd);
    exit(EXIT_FAILURE);
  }

  return fd;
}

static int get_can_frame(int socket_fd, struct can_frame *cf) {
  ssize_t bytes_received = read(socket_fd, cf, sizeof(struct can_frame));

  if (bytes_received < 0) {
    return -1;
  }
  if ((size_t)bytes_received < sizeof(struct can_frame)) {
    return -2;
  }

  return 0;
}

void *receiver_loop(void *arg) {
  const ReceiverConfig *cfg = (const ReceiverConfig *)arg;
  const char *iface =
      (cfg != NULL && cfg->iface != NULL) ? cfg->iface : DEFAULT_CAN_IFACE;
  raw_frames_buffer *ring_buffer = (cfg != NULL) ? cfg->ring_buffer : NULL;

  if (ring_buffer == NULL) {
    fprintf(stderr, "[!] receiver_loop started with NULL ring_buffer\n");
    return NULL;
  }

  int can_fd = init_can_socket(iface);

  while (keep_running) {
    struct can_frame cf;
    int status = get_can_frame(can_fd, &cf);

    if (status == -1) {
      if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
        continue;
      }
      perror("[!] CAN read error");
      continue;
    }
    if (status == -2) {
      fprintf(stderr, "[!] Incomplete CAN frame detected!\n");
      continue;
    }

    frame_put(ring_buffer, cf);
  }

  close(can_fd);
  return NULL;
}
