import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export type CameraFeedStatus =
  | "connecting"
  | "live-video"
  | "live-stream"
  | "signal-lost"
  | "unavailable";

export interface ParkingCameraState {
  status: CameraFeedStatus;
  streamUrl: string | null;
  videoRef: RefObject<HTMLVideoElement>;
  imgRef: RefObject<HTMLImageElement>;
  onStreamLoad: () => void;
  onStreamError: () => void;
}

const CONFIGURED_STREAM_URL =
  typeof import.meta.env.VITE_REAR_CAMERA_URL === "string" &&
  import.meta.env.VITE_REAR_CAMERA_URL.trim().length > 0
    ? import.meta.env.VITE_REAR_CAMERA_URL.trim()
    : null;

const RETRY_BACKOFF_MS = [750, 1_500, 3_000] as const;
const WATCHDOG_INTERVAL_MS = 1_200;
const WATCHDOG_STALL_THRESHOLD_MS = 2_400;

type ParkingWindowApi = {
  parking?: {
    getCameraUrl?: () => Promise<string | null>;
  };
};

type RVFCVideoElement = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

async function resolveRuntimeCameraUrl(): Promise<string | null> {
  if (typeof window !== "undefined") {
    const api = (window as unknown as ParkingWindowApi).parking;
    if (typeof api?.getCameraUrl === "function") {
      try {
        const url = await api.getCameraUrl();
        if (typeof url === "string" && url.trim().length > 0) {
          return url.trim();
        }
      } catch {
        // Fall through to build-time env fallback
      }
    }
  }
  return CONFIGURED_STREAM_URL;
}

/**
 * Manages the rear-view camera feed while Park Assist is open.
 *
 * Resolution order:
 *  1. Optional runtime (`window.parking.getCameraUrl`) or env (`VITE_REAR_CAMERA_URL`)
 *     HTTP/MJPEG stream URL (e.g. Pi 5 CSI via mediamtx).
 *  2. Local USB / V4L2 video capture device via `navigator.mediaDevices.getUserMedia`
 *     with bounded retry backoff, `devicechange` hot-plug detection, `track.onended`
 *     disconnect recovery, and a `requestVideoFrameCallback` freeze watchdog.
 *  3. Clean `"unavailable"` fallback (renders the perspective grid + live steering guidelines).
 */
export function useParkingCamera(active: boolean): ParkingCameraState {
  const videoRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<CameraFeedStatus>("unavailable");
  const [streamUrl, setStreamUrl] = useState<string | null>(null);

  const activeRef = useRef(active);
  activeRef.current = active;
  const activeStreamUrlRef = useRef<string | null>(null);
  const streamRetryAttemptRef = useRef(0);
  const streamRetryTimerRef = useRef<number | null>(null);

  const clearStreamRetry = useCallback(() => {
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
  }, []);

  const onStreamLoad = useCallback(() => {
    if (!activeRef.current || !activeStreamUrlRef.current) return;
    clearStreamRetry();
    streamRetryAttemptRef.current = 0;
    setStatus("live-stream");
  }, [clearStreamRetry]);

  const onStreamError = useCallback(() => {
    const url = activeStreamUrlRef.current;
    if (!activeRef.current || !url) return;
    clearStreamRetry();

    const attempt = streamRetryAttemptRef.current;
    if (attempt >= RETRY_BACKOFF_MS.length) {
      setStatus("unavailable");
      return;
    }

    const delay = RETRY_BACKOFF_MS[attempt];
    streamRetryAttemptRef.current = attempt + 1;
    setStatus("signal-lost");

    streamRetryTimerRef.current = window.setTimeout(() => {
      streamRetryTimerRef.current = null;
      if (!activeRef.current || activeStreamUrlRef.current !== url) return;
      const img = imgRef.current;
      if (img) {
        img.src = "";
        setStatus("connecting");
        img.src = url;
      }
    }, delay);
  }, [clearStreamRetry]);

  // Explicitly clear `<img src>` whenever the MJPEG stream URL clears or unmounts so
  // Chromium immediately aborts the underlying HTTP multipart connection.
  useEffect(() => {
    if (!streamUrl) return;
    const imgEl = imgRef.current;
    return () => {
      if (imgEl) imgEl.src = "";
    };
  }, [streamUrl]);

  useEffect(() => {
    const videoEl = videoRef.current;

    if (!active) {
      clearStreamRetry();
      activeStreamUrlRef.current = null;
      streamRetryAttemptRef.current = 0;
      setStreamUrl(null);
      setStatus("unavailable");
      if (videoEl) videoEl.srcObject = null;
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let attachedVideo: RVFCVideoElement | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let watchdogTimer: number | null = null;
    let rvfcHandle: number | null = null;
    let rvfcVideo: RVFCVideoElement | null = null;
    let deviceChangeAttached = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const stopWatchdog = () => {
      if (watchdogTimer !== null) {
        window.clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (rvfcHandle !== null && rvfcVideo?.cancelVideoFrameCallback) {
        try {
          rvfcVideo.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore if video element already detached
        }
      }
      rvfcHandle = null;
      rvfcVideo = null;
    };

    const stopMediaStream = () => {
      stopWatchdog();
      if (stream) {
        for (const track of stream.getTracks()) {
          track.onended = null;
          track.stop();
        }
        stream = null;
      }
      if (attachedVideo) {
        attachedVideo.srcObject = null;
        attachedVideo = null;
      }
      if (videoEl) videoEl.srcObject = null;
    };

    const scheduleVideoRetry = (nextStatus: "connecting" | "signal-lost" | "unavailable") => {
      clearRetryTimer();
      if (retryAttempt >= RETRY_BACKOFF_MS.length) {
        setStatus("unavailable");
        return;
      }
      const delay = RETRY_BACKOFF_MS[retryAttempt];
      retryAttempt += 1;
      setStatus(nextStatus);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (!cancelled) void connectUserMedia();
      }, delay);
    };

    const startWatchdog = (video: RVFCVideoElement, expectedStream: MediaStream) => {
      if (typeof video.requestVideoFrameCallback !== "function") return;
      stopWatchdog();
      rvfcVideo = video;
      let lastFrameAt = performance.now();

      const onFrame = () => {
        if (cancelled || stream !== expectedStream) return;
        lastFrameAt = performance.now();
        if (rvfcVideo?.requestVideoFrameCallback) {
          rvfcHandle = rvfcVideo.requestVideoFrameCallback(onFrame);
        }
      };

      rvfcHandle = video.requestVideoFrameCallback(onFrame);
      watchdogTimer = window.setInterval(() => {
        if (cancelled || stream !== expectedStream) return;
        if (performance.now() - lastFrameAt > WATCHDOG_STALL_THRESHOLD_MS) {
          stopMediaStream();
          scheduleVideoRetry("unavailable");
        }
      }, WATCHDOG_INTERVAL_MS);
    };

    const connectUserMedia = async () => {
      if (cancelled) return;
      stopMediaStream();
      setStatus("connecting");

      try {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }

        stream = mediaStream;
        retryAttempt = 0;

        const handleTrackEnded = () => {
          if (cancelled || stream !== mediaStream) return;
          stopMediaStream();
          scheduleVideoRetry("signal-lost");
        };
        for (const track of mediaStream.getVideoTracks()) {
          track.onended = handleTrackEnded;
        }

        const target = (videoRef.current ?? videoEl) as RVFCVideoElement | null;
        if (target) {
          attachedVideo = target;
          target.srcObject = mediaStream;
          void target.play().catch(() => undefined);
          startWatchdog(target, mediaStream);
        }
        setStatus("live-video");
      } catch {
        if (cancelled) return;
        scheduleVideoRetry("connecting");
      }
    };

    const handleDeviceChange = () => {
      if (cancelled || stream !== null) return;
      retryAttempt = 0;
      clearRetryTimer();
      void connectUserMedia();
    };

    setStatus("connecting");

    void resolveRuntimeCameraUrl().then((resolvedUrl) => {
      if (cancelled) return;

      if (resolvedUrl) {
        activeStreamUrlRef.current = resolvedUrl;
        streamRetryAttemptRef.current = 0;
        setStreamUrl(resolvedUrl);
        setStatus("connecting");
        return;
      }

      activeStreamUrlRef.current = null;
      setStreamUrl(null);

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setStatus("unavailable");
        return;
      }

      if (typeof navigator.mediaDevices.addEventListener === "function") {
        navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);
        deviceChangeAttached = true;
      }

      void connectUserMedia();
    });

    return () => {
      cancelled = true;
      clearRetryTimer();
      clearStreamRetry();
      activeStreamUrlRef.current = null;
      streamRetryAttemptRef.current = 0;
      if (deviceChangeAttached && navigator.mediaDevices?.removeEventListener) {
        navigator.mediaDevices.removeEventListener("devicechange", handleDeviceChange);
      }
      stopMediaStream();
      setStreamUrl(null);
      setStatus("unavailable");
    };
  }, [active, clearStreamRetry]);

  return {
    status,
    streamUrl,
    videoRef,
    imgRef,
    onStreamLoad,
    onStreamError,
  };
}
