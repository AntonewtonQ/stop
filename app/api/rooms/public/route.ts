import {
  createRoom,
  joinRoom,
  makeRoomCode,
} from "@/lib/game/engine";
import { PUBLIC_ROOM_MAX_PLAYERS } from "@/lib/game/constants";
import {
  enforceRateLimit,
  handleRouteError,
  jsonNoStore,
  parsePlayerSession,
  readJsonBody,
} from "@/lib/server/http";
import { RATE_LIMITS } from "@/lib/server/rate-limit";
import { publishRoomUpdate } from "@/lib/server/realtime";
import {
  createStoredRoom,
  findOpenPublicRooms,
  joinStoredRoom,
  RoomRepositoryError,
} from "@/lib/server/room-repository";
import { getRoomView } from "@/lib/server/room-view";

export const runtime = "nodejs";

const CREATE_ATTEMPTS = 5;

/**
 * Matchmaking: seats the player in an open public lobby, or opens a new one
 * for strangers to find. The player's session code is assigned here.
 */
export async function POST(request: Request) {
  try {
    enforceRateLimit(request, RATE_LIMITS.findPublicRoom);

    const body = await readJsonBody<{ player?: unknown }>(request);
    // Validate once up front so a bad profile never touches a room.
    parsePlayerSession(body.player, "");

    for (const code of await findOpenPublicRooms(PUBLIC_ROOM_MAX_PLAYERS)) {
      const session = parsePlayerSession(body.player, code);

      try {
        const room = await joinStoredRoom(code, session, joinRoom);
        publishRoomUpdate(room.code, room.updatedAt);
        return jsonNoStore({ room: getRoomView(room, session.id) });
      } catch (error) {
        // Filled up, started or vanished since the search: try the next one.
        if (isSeatTaken(error)) continue;
        throw error;
      }
    }

    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
      const code = makeRoomCode();
      const session = parsePlayerSession(body.player, code);

      try {
        const room = await createStoredRoom(
          createRoom(code, session, undefined, "public"),
          session.token,
        );
        publishRoomUpdate(room.code, room.updatedAt);
        return jsonNoStore(
          { room: getRoomView(room, session.id) },
          { status: 201 },
        );
      } catch (error) {
        if (error instanceof RoomRepositoryError && error.status === 409) {
          continue;
        }
        throw error;
      }
    }

    throw new RoomRepositoryError(
      "Não conseguimos encontrar uma sala. Tenta novamente.",
      503,
    );
  } catch (error) {
    return handleRouteError("api.rooms.public", error);
  }
}

function isSeatTaken(error: unknown) {
  return (
    error instanceof RoomRepositoryError &&
    (error.status === 404 || error.status === 409)
  );
}
