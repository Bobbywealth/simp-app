import { apiFetch } from './client';

export interface LivekitConfig {
  url: string;
  recordingEnabled: boolean;
}

/**
 * Fetch the public LiveKit WebSocket URL + recording flag. Returns null
 * when the backend hasn't configured LiveKit yet. The page then reports
 * streaming unavailable rather than pretending an unsupported fallback.
 */
export async function fetchLivekitConfig(): Promise<LivekitConfig | null> {
  try {
    return await apiFetch<LivekitConfig>('/config/livekit');
  } catch (error) {
    // 204 / network failures report LiveKit unavailable.
    if ((error as { status?: number })?.status === 204) return null;
    return null;
  }
}

export interface LiveToken {
  token: string;
  url: string;
  roomName: string;
  isBroadcaster: boolean;
  // Older backend builds omit this; rollout stays compatible in either order.
  requiresPublicationConfirmation?: boolean;
}

export function requestLiveToken(streamId: string, isBroadcaster = false) {
  return apiFetch<LiveToken>('/live/token', {
    method: 'POST',
    body: JSON.stringify({ streamId, isBroadcaster }),
  });
}
