import { useEffect, useRef, useState, type RefObject } from "react";

export type CameraFeedStatus = "connecting" | "live-video" | "live-stream" | "unavailable";

export interface ParkingCameraState {
  status: CameraFeedStatus;
  streamUrl: string | null;
  videoRef: RefObject<HTMLVideoElement>;
}

const CONFIGURED_STREAM_URL =
  typeof import.meta.env.VITE_REAR_CAMERA_URL === "string" &&
  import.meta.env.VITE_REAR_CAMERA_URL.trim().length > 0
    ? import.meta.env.VITE_REAR_CAMERA_URL.trim()
    : null;

/**
 * Manages the rear-view camera feed while Park Assist is open.
 *
 * Resolution order:
 *  1. Optional HTTP/MJPEG stream URL (`VITE_REAR_CAMERA_URL`, e.g. Pi 5 CSI via mediamtx).
 *  2. Local USB / V4L2 video capture device via `navigator.mediaDevices.getUserMedia`.
 *  3. Clean `"unavailable"` fallback (renders the perspective grid + live steering guidelines).
 */
export function useParkingCamera(active: boolean): ParkingCameraState {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<CameraFeedStatus>(() =>
    CONFIGURED_STREAM_URL ? "live-stream" : "unavailable",
  );

  useEffect(() => {
    if (!active) return;

    if (CONFIGURED_STREAM_URL) {
      setStatus("live-stream");
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setStatus("unavailable");
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    const videoEl = videoRef.current;
    setStatus("connecting");

    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      })
      .then((mediaStream) => {
        if (cancelled) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = mediaStream;
        const target = videoRef.current ?? videoEl;
        if (target) {
          target.srcObject = mediaStream;
          void target.play().catch(() => undefined);
        }
        setStatus("live-video");
      })
      .catch(() => {
        if (!cancelled) setStatus("unavailable");
      });

    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
      if (videoEl) videoEl.srcObject = null;
    };
  }, [active]);

  return {
    status,
    streamUrl: CONFIGURED_STREAM_URL,
    videoRef,
  };
}
