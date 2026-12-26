#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#include "can_decoder.h"
#include "receiver_can.h"
#include "ring_buffer.h"
#include "udp_sender.h"

#define WORKERS 4

volatile sig_atomic_t keep_running = 1;

static void handle_signal(int sig) {
  (void)sig;
  keep_running = 0;
}

static void print_intro(void) {
  puts(" ____                        _ _   __  __ __  __ ___ ");
  puts("|  _ \\ ___ _ __   __ _ _   _| | |_|  \\/  |  \\/  |_ _|");
  puts("| |_) / _ \\ '_ \\ / _` | | | | | __| |\\/| | |\\/| || | ");
  puts("|  _ <  __/ | | | (_| | |_| | | |_| |  | | |  | || |");
  puts("|_| \\_\\___|_| |_|\\__,_|\\__,_|_|\\__|_|  |_|_|  |_|___|");
  puts("-------------------------------------------------------------");
  puts("© 2026 - Giuseppe Cucinotta\n");
}

static void print_usage(const char *prog) {
  fprintf(stderr,
          "Usage: %s [-i <iface>] [-p <port>] [-r <hz>] [-v] [-h]\n"
          "  -i <iface>  CAN interface name (default: %s)\n"
          "  -p <port>   UDP target port 1..65535 (default: %u)\n"
          "  -r <hz>     UDP publish rate 1..60 Hz (default: %u)\n"
          "  -v          Print decoded vehicle state to console (~2 Hz)\n"
          "  -h          Show this help message\n",
          prog, DEFAULT_CAN_IFACE, DEFAULT_UDP_PORT, DEFAULT_UDP_RATE_HZ);
}

static bool parse_u32_range(const char *str, uint32_t min_val, uint32_t max_val,
                            uint32_t *out) {
  if (str == NULL || *str == '\0') {
    return false;
  }
  char *end = NULL;
  errno = 0;
  unsigned long val = strtoul(str, &end, 10);
  if (errno != 0 || end == str || *end != '\0') {
    return false;
  }
  if (val < min_val || val > max_val) {
    return false;
  }
  *out = (uint32_t)val;
  return true;
}

int main(int argc, char *argv[]) {
  const char *iface = DEFAULT_CAN_IFACE;
  uint32_t port = DEFAULT_UDP_PORT;
  uint32_t rate_hz = DEFAULT_UDP_RATE_HZ;
  bool verbose = false;

  int opt;
  while ((opt = getopt(argc, argv, "i:p:r:vh")) != -1) {
    switch (opt) {
    case 'i':
      iface = optarg;
      break;
    case 'p':
      if (!parse_u32_range(optarg, 1u, 65535u, &port)) {
        fprintf(stderr, "[!] Invalid port '%s' (expected 1..65535)\n", optarg);
        print_usage(argv[0]);
        return EXIT_FAILURE;
      }
      break;
    case 'r':
      if (!parse_u32_range(optarg, 1u, 60u, &rate_hz)) {
        fprintf(stderr, "[!] Invalid rate '%s' (expected 1..60 Hz)\n", optarg);
        print_usage(argv[0]);
        return EXIT_FAILURE;
      }
      break;
    case 'v':
      verbose = true;
      break;
    case 'h':
      print_usage(argv[0]);
      return EXIT_SUCCESS;
    default:
      print_usage(argv[0]);
      return EXIT_FAILURE;
    }
  }

  struct sigaction sa;
  sa.sa_handler = handle_signal;
  sigemptyset(&sa.sa_mask);
  sa.sa_flags = 0;
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);

  print_intro();
  printf("[*] Initializing system (iface=%s, udp=%s:%u @ %u Hz, verbose=%s)...\n",
         iface, DEFAULT_UDP_HOST, port, rate_hz, verbose ? "on" : "off");

  decoder_init();
  raw_frames_buffer *ring_buffer = buf_init();
  if (ring_buffer == NULL) {
    fprintf(stderr, "[!] Unable to allocate ring buffer.\n");
    return EXIT_FAILURE;
  }

  ReceiverConfig receiver_cfg = {
      .ring_buffer = ring_buffer,
      .iface = iface,
  };
  UdpSenderConfig udp_cfg = {
      .host = DEFAULT_UDP_HOST,
      .port = (uint16_t)port,
      .rate_hz = rate_hz,
      .verbose = verbose,
  };

  pthread_t receiver_thread;
  pthread_t udp_sender;
  pthread_t decoders[WORKERS];

  if (pthread_create(&receiver_thread, NULL, receiver_loop, &receiver_cfg) !=
      0) {
    perror("[!] Unable to create the receiver thread");
    free(ring_buffer);
    return EXIT_FAILURE;
  }

  for (int i = 0; i < WORKERS; i++) {
    if (pthread_create(&decoders[i], NULL, decoder_loop, ring_buffer) != 0) {
      perror("[!] Unable to create decoder thread");
      keep_running = 0;
      buf_shutdown(ring_buffer);
      pthread_join(receiver_thread, NULL);
      for (int j = 0; j < i; j++) {
        pthread_join(decoders[j], NULL);
      }
      free(ring_buffer);
      return EXIT_FAILURE;
    }
  }

  if (pthread_create(&udp_sender, NULL, udp_loop, &udp_cfg) != 0) {
    perror("[!] Unable to create UDP thread");
    keep_running = 0;
    buf_shutdown(ring_buffer);
    pthread_join(receiver_thread, NULL);
    for (int i = 0; i < WORKERS; i++) {
      pthread_join(decoders[i], NULL);
    }
    free(ring_buffer);
    return EXIT_FAILURE;
  }

  printf("[*] Ready! Press CTRL + C to exit.\n");
  while (keep_running) {
    pause();
  }

  printf("[!] Shutdown...\n");
  buf_shutdown(ring_buffer);

  pthread_join(udp_sender, NULL);
  pthread_join(receiver_thread, NULL);
  for (int i = 0; i < WORKERS; i++) {
    pthread_join(decoders[i], NULL);
  }

  free(ring_buffer);
  printf("Bye!\n");

  return EXIT_SUCCESS;
}
