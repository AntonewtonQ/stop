"use client";

import {
  createPlayerSession,
  makeRoomCode,
  normalizeRoomCode,
} from "./engine";
import {
  getDurationMs,
  getPerformanceNow,
  trackGameEvent,
} from "@/lib/analytics/game-events";
import { ROOM_VERSION_HEADER } from "./room-version";
import { DEFAULT_AVATAR_ID, isAvatarId } from "./avatars";
import { DEFAULT_PROFILE_COLOR, isProfileColor } from "./profile-colors";
import type {
  AnswerVote,
  PlayerSession,
  Room,
  RoomSettings,
  RoundAnswers,
} from "./types";

const SESSION_PREFIX = "jogastop:player:";
const LAST_ROOM_KEY = "jogastop:last-room";

export { createPlayerSession, makeRoomCode, normalizeRoomCode };

type AnalyticsProperties = Record<string, string | number | boolean | null>;

export class GameApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

function getRoomAnalytics(room: Room | null): AnalyticsProperties {
  if (!room) return {};

  return {
    categories: room.settings.categories.length,
    online_players: room.players.filter((player) => player.isOnline).length,
    players: room.players.length,
    round: room.round?.number ?? 0,
    round_duration_s: room.settings.roundDuration,
    rounds_to_play: room.settings.roundsToPlay,
    status: room.status,
  };
}

function getErrorStatus(error: unknown) {
  return error instanceof GameApiError ? error.status : null;
}

async function trackRoomRequest<T extends Room | null>(
  eventName: string,
  properties: AnalyticsProperties,
  action: () => Promise<T>,
) {
  const startedAt = getPerformanceNow();

  try {
    const result = await action();
    trackGameEvent(eventName, {
      ...properties,
      ...getRoomAnalytics(result),
      latency_ms: getDurationMs(startedAt),
      ok: true,
    });
    return result;
  } catch (error) {
    trackGameEvent(eventName, {
      ...properties,
      http_status: getErrorStatus(error),
      latency_ms: getDurationMs(startedAt),
      ok: false,
    });
    throw error;
  }
}

async function requestRoom(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const data = (await response.json()) as { room?: Room; error?: string };

  if (!response.ok || !data.room) {
    throw new GameApiError(
      data.error ?? "A ligação à sala falhou. Tenta novamente.",
      response.status,
    );
  }

  window.dispatchEvent(
    new CustomEvent<Room>("stop-room-update", { detail: data.room }),
  );
  return data.room;
}

async function requestPresence(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const data = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  };

  if (!response.ok || data.ok !== true) {
    throw new GameApiError(
      data.error ?? "Não conseguimos actualizar a tua presença.",
      response.status,
    );
  }

  return data;
}

function getActor(code: string) {
  const session = readPlayerSession(code);
  if (!session) {
    throw new GameApiError("A tua sessão expirou. Volta a entrar na sala.", 401);
  }
  return { id: session.id, token: session.token };
}

function sendAction(
  code: string,
  type: string,
  payload: Record<string, unknown> = {},
  analytics?: {
    name: string;
    properties?: AnalyticsProperties;
  },
) {
  const normalizedCode = normalizeRoomCode(code);
  const action = () =>
    requestRoom(`/api/rooms/${normalizedCode}/actions`, {
      method: "POST",
      body: JSON.stringify({
        actor: getActor(normalizedCode),
        type,
        payload,
      }),
    });

  return analytics
    ? trackRoomRequest(analytics.name, analytics.properties ?? {}, action)
    : action();
}

export type VoiceAccess = { iceServers: RTCIceServer[]; key: string };

export async function requestVoiceAccess(code: string): Promise<VoiceAccess> {
  const normalizedCode = normalizeRoomCode(code);
  const response = await fetch(`/api/rooms/${normalizedCode}/voice`, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actor: getActor(normalizedCode) }),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<
    VoiceAccess & { error: string }
  >;

  if (!response.ok || !Array.isArray(data.iceServers) || !data.key) {
    throw new GameApiError(
      data.error ?? "Não foi possível ligar o chat de voz.",
      response.status,
    );
  }

  return { iceServers: data.iceServers, key: data.key };
}

export type RoomReaction = {
  id: string;
  playerId: string;
  emoji: string;
  createdAt: number;
};

export async function sendRoomReaction(code: string, emoji: string) {
  const normalizedCode = normalizeRoomCode(code);
  const response = await fetch(`/api/rooms/${normalizedCode}/reactions`, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actor: getActor(normalizedCode), emoji }),
  });
  if (!response.ok) throw new GameApiError("Reacção não enviada.", response.status);
  return ((await response.json()) as { reaction: RoomReaction }).reaction;
}

export async function readRoomReactions(code: string, since: number) {
  const normalizedCode = normalizeRoomCode(code);
  const response = await fetch(
    `/api/rooms/${normalizedCode}/reactions?since=${since}`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new GameApiError("Reacções indisponíveis.", response.status);
  return (await response.json()) as { reactions: RoomReaction[]; serverNow: number };
}

/**
 * Reads the room. Given the copy already on screen, the server only sends
 * the room again when it changed, and that same copy is returned otherwise.
 */
export async function readRoom(code: string, current?: Room | null) {
  const normalizedCode = normalizeRoomCode(code);
  const session = readPlayerSession(normalizedCode);
  const known = current?.code === normalizedCode ? current : null;
  const headers: Record<string, string> = {};
  if (session) {
    headers["x-stop-player-id"] = session.id;
    headers["x-stop-player-token"] = session.token;
  }
  if (known) headers[ROOM_VERSION_HEADER] = String(known.updatedAt);

  const response = await fetch(`/api/rooms/${normalizedCode}`, {
    cache: "no-store",
    headers,
  });

  if (response.status === 404) return null;
  if (response.status === 204 && known) return known;

  const data = (await response.json()) as { room?: Room; error?: string };
  if (!response.ok || !data.room) {
    throw new GameApiError(
      data.error ?? "Não conseguimos carregar a sala. Tenta novamente.",
      response.status,
    );
  }

  return data.room;
}

export function createRoom(code: string, host: PlayerSession) {
  return trackRoomRequest("room_created", { source: "home" }, () =>
    requestRoom("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ code, host }),
    }),
  );
}

/**
 * Matchmaking with strangers. The server picks (or opens) the room, so the
 * returned session carries the room code it assigned.
 */
export async function findPublicRoom(player: PlayerSession) {
  const room = await trackRoomRequest("public_room_found", {}, () =>
    requestRoom("/api/rooms/public", {
      method: "POST",
      body: JSON.stringify({ player }),
    }),
  );
  const session: PlayerSession = { ...player, roomCode: room.code };
  savePlayerSession(session);
  return { room, session };
}

export function joinRoom(
  code: string,
  session: PlayerSession,
  source = "home",
) {
  return trackRoomRequest("room_joined", { source }, () =>
    requestRoom(`/api/rooms/${normalizeRoomCode(code)}/join`, {
      method: "POST",
      body: JSON.stringify({ session }),
    }),
  );
}

export function updateRoomSettings(
  code: string,
  settings: Partial<
    Pick<RoomSettings, "categories" | "roundDuration" | "roundsToPlay">
  >,
) {
  return sendAction(code, "update-settings", settings);
}

export function startFirstRound(code: string) {
  return sendAction(code, "start-game", {}, { name: "round_started" });
}

export function autoStartPublicRoom(code: string) {
  return sendAction(code, "auto-start", {}, { name: "public_room_auto_started" });
}

export function autoPickLetter(code: string) {
  return sendAction(code, "auto-letter", {}, { name: "letter_auto_picked" });
}

export function chooseRoundLetter(code: string, letter: string) {
  return sendAction(
    code,
    "choose-letter",
    { letter },
    { name: "letter_chosen", properties: { letter } },
  );
}

export function saveRoundAnswers(code: string, answers: RoundAnswers) {
  return sendAction(code, "save-answers", { answers });
}

export function finishRound(
  code: string,
  timedOut = false,
  answers?: RoundAnswers,
) {
  return sendAction(
    code,
    "finish-round",
    { timedOut, answers },
    {
      name: timedOut ? "round_timeout" : "stop_pressed",
      properties: {
        answers: answers ? Object.keys(answers).length : null,
        timed_out: timedOut,
      },
    },
  );
}

export function castAnswerVote(
  code: string,
  challengeId: string,
  vote: AnswerVote,
) {
  return sendAction(
    code,
    "vote",
    { challengeId, vote },
    { name: "vote_cast", properties: { vote } },
  );
}

export function prepareNextRound(code: string) {
  return sendAction(
    code,
    "prepare-next-round",
    {},
    { name: "next_round_prepared" },
  );
}

export function finishGame(code: string) {
  return sendAction(code, "finish-game", {}, { name: "game_finished" });
}

export function startRematch(code: string) {
  return sendAction(code, "rematch", {}, { name: "rematch_started" });
}

export function syncPlayerPresence(
  code: string,
  online = true,
) {
  const normalizedCode = normalizeRoomCode(code);
  return requestPresence(`/api/rooms/${normalizedCode}/presence?light=1`, {
    method: "POST",
    body: JSON.stringify({
      actor: getActor(normalizedCode),
      online,
    }),
  });
}

export function signalPlayerDisconnect(code: string) {
  const normalizedCode = normalizeRoomCode(code);
  const session = readPlayerSession(normalizedCode);
  if (!session || typeof navigator === "undefined" || !navigator.sendBeacon) {
    return false;
  }

  return navigator.sendBeacon(
    `/api/rooms/${normalizedCode}/presence?light=1`,
    new Blob(
      [
        JSON.stringify({
          actor: { id: session.id, token: session.token },
          online: false,
        }),
      ],
      { type: "application/json" },
    ),
  );
}

export function savePlayerSession(session: PlayerSession) {
  const key = `${SESSION_PREFIX}${session.roomCode}`;
  const value = JSON.stringify(session);
  window.localStorage.setItem(key, value);
  window.localStorage.setItem(LAST_ROOM_KEY, session.roomCode);
  window.sessionStorage.setItem(key, value);
}

export function readPlayerSession(code: string): PlayerSession | null {
  if (typeof window === "undefined") return null;

  const key = `${SESSION_PREFIX}${normalizeRoomCode(code)}`;
  const rawSession =
    window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
  if (!rawSession) return null;

  try {
    const session = JSON.parse(rawSession) as PlayerSession;
    if (!session.token) return null;
    session.avatarId = isAvatarId(session.avatarId)
      ? session.avatarId
      : DEFAULT_AVATAR_ID;
    session.color = isProfileColor(session.color)
      ? session.color
      : DEFAULT_PROFILE_COLOR;

    const normalizedSession = JSON.stringify(session);
    window.localStorage.setItem(key, normalizedSession);
    window.sessionStorage.setItem(key, normalizedSession);
    window.localStorage.setItem(LAST_ROOM_KEY, session.roomCode);
    return session;
  } catch {
    return null;
  }
}

export function readLastPlayerSession() {
  if (typeof window === "undefined") return null;
  const code = window.localStorage.getItem(LAST_ROOM_KEY);
  return code ? readPlayerSession(code) : null;
}
