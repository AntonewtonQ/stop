import { describe, expect, it } from "vitest";

import {
  autoStartPublicRoom,
  createRoom,
  joinRoom,
  reconcileRoomPresence,
  startFirstRound,
} from "@/lib/game/engine";
import {
  PUBLIC_AUTO_START_MS,
  PUBLIC_LATE_JOIN_GRACE_MS,
  PUBLIC_ROOM_MAX_PLAYERS,
} from "@/lib/game/constants";
import { makeSession, setPlayerOnline } from "../helpers/game";

const NOW = 1_000_000;

function publicRoom(names: string[], now = NOW) {
  const code = "PUB01";
  const sessions = names.map((name) => makeSession(name, code));
  let room = createRoom(code, sessions[0], undefined, "public");
  for (const session of sessions.slice(1)) {
    room = joinRoom(room, session, now);
  }
  return { room, sessions };
}

describe("salas públicas", () => {
  it("só começa a contagem quando há dois jogadores", () => {
    const alone = publicRoom(["Ana"]);
    const pair = publicRoom(["Ana", "Beto"]);

    expect(alone.room.autoStartAt).toBeNull();
    expect(pair.room.autoStartAt).toBe(NOW + PUBLIC_AUTO_START_MS);
  });

  it("não mexe no prazo quando entra alguém com tempo de sobra", () => {
    const { room } = publicRoom(["Ana", "Beto"]);
    const joined = joinRoom(room, makeSession("Carla", room.code), NOW + 1_000);

    expect(joined.autoStartAt).toBe(NOW + PUBLIC_AUTO_START_MS);
  });

  it("dá uns segundos a quem entra mesmo no fim da contagem", () => {
    const { room } = publicRoom(["Ana", "Beto"]);
    const late = NOW + PUBLIC_AUTO_START_MS - 1_000;
    const joined = joinRoom(room, makeSession("Carla", room.code), late);

    expect(joined.autoStartAt).toBe(late + PUBLIC_LATE_JOIN_GRACE_MS);
  });

  it("fecha a sala pública quando está cheia", () => {
    const names = ["Ana", "Beto", "Carla", "Dino", "Eva", "Fábio"];
    const { room } = publicRoom(names);
    const extra = joinRoom(room, makeSession("Gil", room.code), NOW);

    expect(room.players).toHaveLength(PUBLIC_ROOM_MAX_PLAYERS);
    expect(extra).toBe(room);
  });

  it("arranca sozinha depois do prazo, a pedido de qualquer jogador", () => {
    const { room, sessions } = publicRoom(["Ana", "Beto"]);
    const deadline = room.autoStartAt!;

    expect(autoStartPublicRoom(room, sessions[1].id, deadline - 1)).toBe(room);

    const started = autoStartPublicRoom(room, sessions[1].id, deadline);
    expect(started.status).toBe("letter-selection");
    expect(started.autoStartAt).toBeNull();
    expect(started.commanderOrder).toEqual([sessions[0].id, sessions[1].id]);
  });

  it("recusa o arranque automático em salas privadas e a estranhos", () => {
    const { room } = publicRoom(["Ana", "Beto"]);
    const deadline = room.autoStartAt!;
    const privateRoom = { ...room, visibility: "private" as const };

    expect(autoStartPublicRoom(privateRoom, room.hostId, deadline)).toBe(
      privateRoom,
    );
    expect(autoStartPublicRoom(room, "intruso", deadline)).toBe(room);
  });

  it("tira da sala quem saiu e cancela a contagem se ficar um só", () => {
    const { room, sessions } = publicRoom(["Ana", "Beto"]);
    const hostLeft = setPlayerOnline(room, sessions[0].id, false);
    const reconciled = reconcileRoomPresence(hostLeft, NOW + 5_000);

    expect(reconciled.players.map((player) => player.id)).toEqual([
      sessions[1].id,
    ]);
    expect(reconciled.hostId).toBe(sessions[1].id);
    expect(reconciled.autoStartAt).toBeNull();
  });

  it("não adia um prazo já expirado quando chega um sinal de presença", () => {
    const { room } = publicRoom(["Ana", "Beto"]);
    const later = room.autoStartAt! + 5_000;

    expect(reconcileRoomPresence(room, later)).toBe(room);
  });

  it("o anfitrião pode começar antes do fim da contagem", () => {
    const { room, sessions } = publicRoom(["Ana", "Beto"]);
    const started = startFirstRound(room, sessions[0].id);

    expect(started.status).toBe("letter-selection");
    expect(started.autoStartAt).toBeNull();
  });

  it("não deixa começar uma sala pública com um só jogador", () => {
    const { room, sessions } = publicRoom(["Ana"]);

    expect(startFirstRound(room, sessions[0].id)).toBe(room);
  });

  it("as salas privadas continuam sem contagem", () => {
    const code = "PRV01";
    const room = joinRoom(
      createRoom(code, makeSession("Ana", code)),
      makeSession("Beto", code),
      NOW,
    );

    expect(room.visibility).toBe("private");
    expect(room.autoStartAt).toBeNull();
  });
});
