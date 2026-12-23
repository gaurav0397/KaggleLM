import { useCallback, useEffect, useRef, useState } from 'react';
import { formatFriendlyError, getStatus } from '../services/api';
import type { StatusResponse, ToastTone } from '../types/api';

const POLL_INTERVAL_MS = 5000;
export const MAX_SESSION_SECONDS = 12 * 60 * 60; // Kaggle max session = 12 hours

interface UseWorkerStatusOptions {
  onNotify: (tone: ToastTone, title: string, message: string, detail?: string) => void;
}

interface SnapshotTimestamps {
  capturedAtMs: number;
  uptimeSeconds: number | null;
  idleSecondsRemaining: number | null;
}

export function useWorkerStatus({ onNotify }: UseWorkerStatusOptions) {
  const [status, setStatus] = useState<StatusResponse>({
    state: 'Offline',
    kernelId: null,
    kaggleStatus: null,
    tunnelUrl: null,
    model: null,
    uptimeSeconds: null,
    idleSecondsRemaining: null,
    lastDeployedAtUtc: null,
    message: 'Connecting to local backend…',
    rawKaggleOutput: null,
  });
  const [backendConnected, setBackendConnected] = useState<boolean>(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [displayUptimeSeconds, setDisplayUptimeSeconds] = useState<number | null>(null);
  const [displayIdleSeconds, setDisplayIdleSeconds] = useState<number | null>(null);

  const snapshotRef = useRef<SnapshotTimestamps>({
    capturedAtMs: Date.now(),
    uptimeSeconds: null,
    idleSecondsRemaining: null,
  });
  const lastErrorKeyRef = useRef<string | null>(null);
  const mountedRef = useRef<boolean>(true);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getStatus();
      if (!mountedRef.current) return;

      setStatus(next);
      setBackendConnected(true);
      setLastUpdatedAt(Date.now());

      snapshotRef.current = {
        capturedAtMs: Date.now(),
        uptimeSeconds: next.uptimeSeconds,
        idleSecondsRemaining: next.idleSecondsRemaining,
      };
      setDisplayUptimeSeconds(next.uptimeSeconds);
      setDisplayIdleSeconds(next.idleSecondsRemaining);

      if (next.state === 'Error') {
        const errorKey = `${next.state}:${next.rawKaggleOutput ?? next.message}`;
        if (lastErrorKeyRef.current !== errorKey) {
          lastErrorKeyRef.current = errorKey;
          const lower = `${next.message} ${next.rawKaggleOutput ?? ''}`.toLowerCase();
          const title = lower.includes('not found on path')
            ? 'Kaggle CLI Missing'
            : lower.includes('quota')
              ? 'GPU Quota Exhausted'
              : lower.includes('401') || lower.includes('unauthorized')
                ? 'Invalid Kaggle Credentials'
                : 'Worker Error';
          onNotify('error', title, next.message, next.rawKaggleOutput ?? undefined);
        }
      } else {
        lastErrorKeyRef.current = null;
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setBackendConnected(false);
      const formatted = formatFriendlyError(err);
      const errorKey = `unreachable:${formatted.message}`;
      if (lastErrorKeyRef.current !== errorKey) {
        lastErrorKeyRef.current = errorKey;
        onNotify('error', formatted.title, formatted.message, formatted.detail);
      }
    }
  }, [onNotify]);

  // Poll GET /api/status every 5 seconds
  useEffect(() => {
    mountedRef.current = true;
    void refreshStatus();
    const pollId = window.setInterval(() => {
      void refreshStatus();
    }, POLL_INTERVAL_MS);

    return () => {
      mountedRef.current = false;
      window.clearInterval(pollId);
    };
  }, [refreshStatus]);

  // Smooth 1-second local countdown/uptime ticks synced to the latest poll snapshot
  useEffect(() => {
    const tickId = window.setInterval(() => {
      const snap = snapshotRef.current;
      const elapsedSec = Math.max(0, Math.floor((Date.now() - snap.capturedAtMs) / 1000));

      if (snap.uptimeSeconds !== null) {
        setDisplayUptimeSeconds(snap.uptimeSeconds + elapsedSec);
      }

      if (snap.idleSecondsRemaining !== null && snap.idleSecondsRemaining >= 0) {
        setDisplayIdleSeconds(Math.max(0, snap.idleSecondsRemaining - elapsedSec));
      }
    }, 1000);

    return () => window.clearInterval(tickId);
  }, []);

  return {
    status,
    backendConnected,
    lastUpdatedAt,
    displayUptimeSeconds,
    displayIdleSeconds,
    refreshStatus,
  };
}
