import "server-only";

import { createHmac } from "node:crypto";

import { readSupabaseRealtimeConfig } from "@/lib/game/room-channel-config";

/**
 * Voice chat is peer to peer: browsers send audio straight to each other
 * (WebRTC) and find each other over the room's Supabase channel. The game
 * server only hands authenticated players two things:
 *
 * - the room's signing key, so peers can tell signals from real players
 *   apart from anything a stranger posts on the public channel;
 * - ICE servers: STUN, plus Cloudflare TURN to relay audio when two players
 *   cannot reach each other directly (common behind mobile carrier NAT).
 *
 * Audio never passes through this app and is never recorded.
 */

export type VoiceIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export type VoiceAccess = { iceServers: VoiceIceServer[]; key: string };

type Env = Record<string, string | undefined>;

/** Long enough for a whole evening of games; a new call fetches new ones. */
const TURN_CREDENTIAL_TTL_SECONDS = 12 * 60 * 60;
const TURN_REQUEST_TIMEOUT_MS = 5_000;

export const FALLBACK_ICE_SERVERS: VoiceIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

function readTurnConfig(env: Env) {
  const keyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  return keyId && apiToken ? { keyId, apiToken } : null;
}

function readSigningSecret(env: Env) {
  return (
    env.VOICE_SIGNING_SECRET?.trim() ||
    env.CLOUDFLARE_TURN_API_TOKEN?.trim() ||
    null
  );
}

export function isVoiceConfigured(env: Env = process.env) {
  return (
    readSigningSecret(env) !== null &&
    readSupabaseRealtimeConfig({
      NEXT_PUBLIC_SUPABASE_URL: env.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    }) !== null
  );
}

/** The key every authenticated player of a room signs voice signals with. */
export function getVoiceRoomKey(roomCode: string, secret: string) {
  return createHmac("sha256", secret)
    .update(`jogastop-voice:v1:${roomCode}`)
    .digest("base64url");
}

function isIceServer(value: unknown): value is VoiceIceServer {
  if (!value || typeof value !== "object") return false;
  const { urls, username, credential } = value as Record<string, unknown>;
  const validUrls =
    typeof urls === "string" ||
    (Array.isArray(urls) && urls.every((url) => typeof url === "string"));
  return (
    validUrls &&
    (username === undefined || typeof username === "string") &&
    (credential === undefined || typeof credential === "string")
  );
}

/** Browsers refuse ICE servers on port 53 and log an error for each one. */
function withoutPort53(server: VoiceIceServer): VoiceIceServer | null {
  const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter(
    (url) => !/:53(\?|$)/.test(url),
  );
  return urls.length > 0 ? { ...server, urls } : null;
}

/** Short-lived Cloudflare TURN credentials, or STUN only when unavailable. */
export async function fetchIceServers(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<VoiceIceServer[]> {
  const turn = readTurnConfig(env);
  if (!turn) return FALLBACK_ICE_SERVERS;

  try {
    const response = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(turn.keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${turn.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SECONDS }),
        signal: AbortSignal.timeout(TURN_REQUEST_TIMEOUT_MS),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      throw new Error(`Cloudflare TURN answered ${response.status}`);
    }

    const data = (await response.json()) as { iceServers?: unknown };
    const servers = Array.isArray(data.iceServers)
      ? data.iceServers.filter(isIceServer).map(withoutPort53)
      : [];
    const usable = servers.filter((server) => server !== null);
    if (usable.length === 0) throw new Error("Cloudflare TURN sent no servers");

    return usable;
  } catch (error) {
    // The call still works for most players over STUN alone.
    console.error("[voice] TURN credentials unavailable", error);
    return FALLBACK_ICE_SERVERS;
  }
}

export async function createVoiceAccess(
  roomCode: string,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<VoiceAccess | null> {
  const secret = readSigningSecret(env);
  if (!secret || !isVoiceConfigured(env)) return null;

  return {
    iceServers: await fetchIceServers(env, fetchImpl),
    key: getVoiceRoomKey(roomCode, secret),
  };
}
