# ── Configurazione ────────────────────────────────────────────
CC       := gcc
CFLAGS   := -Wall -Wextra -std=c11 -pthread
CPPFLAGS := -Iinclude
LDFLAGS  := -pthread
LDLIBS   := -lm
TARGET   := can-decoder
BUILD    := build
TEST_BIN := $(BUILD)/test_decoder

# ── Sorgenti e oggetti ────────────────────────────────────────
SRCS := $(wildcard src/*.c)
OBJS := $(patsubst src/%.c, $(BUILD)/%.o, $(SRCS))
DEPS := $(OBJS:.o=.d)

# ── Regole ────────────────────────────────────────────────────
.PHONY: all clean test

all: $(TARGET)

$(TARGET): $(OBJS)
	$(CC) $(LDFLAGS) $^ -o $@ $(LDLIBS)

$(BUILD)/%.o: src/%.c | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) -MMD -MP -c $< -o $@

$(TEST_BIN): test/test_decoder.c $(BUILD)/can_decoder.o $(BUILD)/grand_modus.o $(BUILD)/ring_buffer.o | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) $(LDFLAGS) $^ -o $@ $(LDLIBS)

test: $(TEST_BIN)
	./$(TEST_BIN)

$(BUILD):
	mkdir -p $@

clean:
	rm -rf $(BUILD) $(TARGET)

-include $(DEPS)
