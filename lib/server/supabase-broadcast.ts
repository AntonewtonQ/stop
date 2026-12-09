import "server-only";

import { after } from "next/server";

import {
  readSupabaseRealtimeConfig,
  type RoomChannelEvent,
  roomChannelTopic,
} from "@/lib/game/room-channel-config";

/**
 * Server side of the room channels on Supabase Realtime Broadcast.
 *
 * Messages are only "something changed, fetch again" signals: the channels are
 * public, so clients never trust their payload and read the real state from
 * our API. Sending happens after the response, so a slow or failing Realtime
 * service never delays a game action.
 */

const BROADCAST_TIMEOUT_MS = 3_000;

type BroadcastConfig = { url: string; key: string };

export function getBroadcastConfig(
  env: Record<string, string | undefined> = process.env,
): BroadcastConfig | null {
  const config = readSupabaseRealtimeConfig(env);
  if (!config) return null;

  return { url: config.url, key: env.SUPABASE_SECRET_KEY?.trim() || config.key };
}

export async function sendRoomBroadcast(
  code: string,
  event: RoomChannelEvent,
  payload: Record<string, unknown>,
  config = getBroadcastConfig(),
  fetchImpl: typeof fetch = fetch,
) {
  if (!config) return false;

  const response = await fetchImpl(`${config.url}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: { apikey: config.key, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ topic: roomChannelTopic(code), event, payload }],
    }),
    signal: AbortSignal.timeout(BROADCAST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Supabase broadcast failed with HTTP ${response.status}.`);
  }
  return true;
}

/** Sends the signal once the response is out; never throws. */
export function broadcastRoomEvent(
  code: string,
  event: RoomChannelEvent,
  payload: Record<string, unknown> = {},
) {
  if (!getBroadcastConfig()) return;

  const task = () =>
    sendRoomBroadcast(code, event, { code, ...payload }).catch((error) => {
      console.error(`Realtime broadcast failed for room ${code}.`, error);
    });

  try {
    after(task);
  } catch {
    // Outside a request (tests, scripts): send right away instead.
    void task();
  }
}
