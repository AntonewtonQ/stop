import { normalizeRoomCode } from "@/lib/game/engine";
import { ROOM_VERSION_HEADER } from "@/lib/game/room-version";
import {
  authenticatePlayer,
  getRoom,
  getRoomSignature,
} from "@/lib/server/room-repository";
import { getRoomView } from "@/lib/server/room-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  const { code: rawCode } = await params;
  const code = normalizeRoomCode(rawCode);

  // Clients send the version they hold; while it is still current a one-row
  // lookup answers instead of reading the whole room. The answer carries no
  // room data, so it needs no session check.
  const knownVersion = Number(request.headers.get(ROOM_VERSION_HEADER));
  if (Number.isFinite(knownVersion) && knownVersion > 0) {
    const signature = await getRoomSignature(code);
    if (signature && signature.updatedAt === knownVersion) {
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
    }
  }

  const room = await getRoom(code);

  if (!room) {
    return Response.json(
      { error: "Não encontramos esta sala." },
      { status: 404 },
    );
  }

  const playerId = request.headers.get("x-stop-player-id");
  const token = request.headers.get("x-stop-player-token");
  let viewerId: string | undefined;

  if (playerId && token) {
    try {
      await authenticatePlayer(room.code, playerId, token);
      viewerId = playerId;
    } catch {
      viewerId = undefined;
    }
  }

  return Response.json({ room: getRoomView(room, viewerId) }, {
    headers: { "Cache-Control": "no-store" },
  });
}
