import { beforeEach, describe, expect, it } from "vitest";

import { GET as getRoomRoute } from "@/app/api/rooms/[code]/route";
import { GET as adminSummaryRoute } from "@/app/api/admin/summary/route";
import { POST as actionRoute } from "@/app/api/rooms/[code]/actions/route";
import { GET as eventsRoute } from "@/app/api/rooms/[code]/events/route";
import { POST as joinRoute } from "@/app/api/rooms/[code]/join/route";
import { POST as voiceRoute } from "@/app/api/rooms/[code]/voice/route";
import {
  GET as reactionsListRoute,
  POST as reactionsRoute,
} from "@/app/api/rooms/[code]/reactions/route";
import { GET as dailyRoute } from "@/app/api/desafio/route";
import { POST as dailyStartRoute } from "@/app/api/desafio/start/route";
import { POST as dailyFinishRoute } from "@/app/api/desafio/finish/route";
import { POST as presenceRoute } from "@/app/api/rooms/[code]/presence/route";
import { POST as createRoute } from "@/app/api/rooms/route";
import { POST as publicRoomRoute } from "@/app/api/rooms/public/route";
import { GET as healthRoute } from "@/app/api/health/route";
import { GET as rankingRoute } from "@/app/api/ranking/weekly/route";
import {
  GET as cleanupCronRoute,
  POST as cleanupRoute,
} from "@/app/api/maintenance/cleanup/route";
import type { PlayerSession, Room } from "@/lib/game/types";
import type {
  AdminDashboardStats,
  WeeklyRankingSnapshot,
} from "@/lib/admin/types";
import { getDatabase } from "@/lib/server/database-sqlite";
import { resetRateLimits } from "@/lib/server/rate-limit";
import { deleteDailyAttemptsBefore } from "@/lib/server/daily-repository";
import { clearTestDatabase, makeSession } from "../helpers/game";

type RouteResponse = { room?: Room; error?: string };

function jsonRequest(url: string, body: unknown, headers?: HeadersInit) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function context(code: string) {
  return { params: Promise.resolve({ code }) };
}

async function json(response: Response) {
  return (await response.json()) as RouteResponse;
}

function actor(session: PlayerSession) {
  return { id: session.id, token: session.token };
}

describe("Route Handlers", () => {
  beforeEach(async () => {
    clearTestDatabase();
    await deleteDailyAttemptsBefore("9999-12-31");
    resetRateLimits();
  });

  it("expõe um health check que valida a base de dados", async () => {
    const response = await healthRoute();
    const data = (await response.json()) as {
      status: string;
      service: string;
      database: string;
    };

    expect(response.status).toBe(200);
    expect(data).toEqual({
      status: "ok",
      service: "jogastop",
      database: "sqlite",
      timestamp: expect.any(String),
    });
  });

  it("protege a limpeza de salas antigas com um segredo", async () => {
    const code = "OLD01";
    const host = makeSession("Ana", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    await new Promise((resolve) => setImmediate(resolve));
    getDatabase()
      .prepare("UPDATE rooms SET updated_at = 0 WHERE code = ?")
      .run(code);
    getDatabase()
      .prepare("UPDATE players SET is_online = 0 WHERE room_code = ?")
      .run(code);
    process.env.MAINTENANCE_SECRET = "maintenance-test-secret";

    const unauthorized = await cleanupRoute(
      new Request("http://jogastop.test/api/maintenance/cleanup", {
        method: "POST",
      }),
    );
    const authorized = await cleanupRoute(
      new Request("http://jogastop.test/api/maintenance/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer maintenance-test-secret" },
      }),
    );
    const result = (await authorized.json()) as { deletedRooms: number };

    expect(unauthorized.status).toBe(401);
    expect(result.deletedRooms).toBe(1);
  });

  it("aceita o segredo enviado pelo Vercel Cron", async () => {
    process.env.CRON_SECRET = "vercel-cron-test-secret";

    const response = await cleanupCronRoute(
      new Request("http://jogastop.test/api/maintenance/cleanup", {
        headers: { authorization: "Bearer vercel-cron-test-secret" },
      }),
    );

    expect(response.status).toBe(200);
    delete process.env.CRON_SECRET;
  });

  it("protege o admin e expõe ranking semanal sem login", async () => {
    const code = "RNK01";
    const host = makeSession("Ana", code);
    const answers = {
      Nome: "Ana",
      País: "Angola",
      Comida: "Arroz",
      Profissão: "Actor",
      Animal: "Antílope",
    };

    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    for (const [type, payload] of [
      ["start-game", {}],
      ["choose-letter", { letter: "A" }],
      ["finish-round", { answers }],
    ] as const) {
      await actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(host),
          type,
          payload,
        }),
        context(code),
      );
    }

    const rankingResponse = await rankingRoute();
    const ranking = (await rankingResponse.json()) as WeeklyRankingSnapshot;
    process.env.ADMIN_PASSWORD = "admin-test-password";
    const unauthorized = await adminSummaryRoute(
      new Request("http://jogastop.test/api/admin/summary"),
    );
    const authorized = await adminSummaryRoute(
      new Request("http://jogastop.test/api/admin/summary", {
        headers: { authorization: "Bearer admin-test-password" },
      }),
    );
    const cleanupWithAdminPassword = await cleanupRoute(
      new Request("http://jogastop.test/api/maintenance/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer admin-test-password" },
      }),
    );
    const summary = (await authorized.json()) as AdminDashboardStats;

    expect(rankingResponse.status).toBe(200);
    expect(ranking.ranking[0]).toMatchObject({
      name: "Ana",
      gamesCompleted: 1,
      wins: 1,
    });
    expect(ranking.ranking[0]?.points).toBeGreaterThan(0);
    expect(unauthorized.status).toBe(401);
    expect(authorized.status).toBe(200);
    expect(cleanupWithAdminPassword.status).toBe(401);
    expect(summary.usage.finishedRooms).toBe(1);
    expect(summary.weeklyRanking[0]?.name).toBe("Ana");
    delete process.env.ADMIN_PASSWORD;
  });

  it("executa criação, entrada e acções autenticadas", async () => {
    const code = "API01";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);

    const created = await createRoute(
      jsonRequest("http://jogastop.test/api/rooms", { code, host }),
    );
    const joined = await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, {
        session: guest,
      }),
      context(code),
    );
    const configured = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "update-settings",
        payload: { roundsToPlay: 4 },
      }),
      context(code),
    );
    const started = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "start-game",
        payload: {},
      }),
      context(code),
    );

    expect(created.status).toBe(201);
    expect((await json(joined)).room?.players).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: host.id, avatarId: "spark" }),
        expect.objectContaining({ id: guest.id, avatarId: "spark" }),
      ]),
    );
    expect((await json(configured)).room?.settings).toMatchObject({
      roundsToPlay: 4,
      roundsCustomized: true,
    });
    expect((await json(started)).room?.status).toBe("letter-selection");

    const unauthorized = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: { id: host.id, token: "errado" },
        type: "choose-letter",
        payload: { letter: "A" },
      }),
      context(code),
    );
    expect(unauthorized.status).toBe(401);
  });

  it("junta desconhecidos numa sala pública e arranca depois da contagem", async () => {
    const findRoom = (name: string) =>
      publicRoomRoute(
        jsonRequest("http://jogastop.test/api/rooms/public", {
          player: makeSession(name, ""),
        }),
      );

    const first = await findRoom("Ana");
    const firstRoom = (await json(first)).room!;
    const second = await findRoom("Beto");
    const secondRoom = (await json(second)).room!;

    expect(first.status).toBe(201);
    expect(firstRoom.visibility).toBe("public");
    expect(firstRoom.autoStartAt).toBeNull();
    expect(second.status).toBe(200);
    expect(secondRoom.code).toBe(firstRoom.code);
    expect(secondRoom.players).toHaveLength(2);
    expect(secondRoom.autoStartAt).toEqual(expect.any(Number));

    const code = secondRoom.code;
    const guest = makeSession("Beto", "");
    const autoStart = () =>
      actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(guest),
          type: "auto-start",
        }),
        context(code),
      );

    expect((await autoStart()).status).toBe(409);

    getDatabase()
      .prepare("UPDATE rooms SET auto_start_at = 1 WHERE code = ?")
      .run(code);
    const started = await autoStart();
    expect(started.status).toBe(200);
    expect((await json(started)).room?.status).toBe("letter-selection");

    const third = await findRoom("Carla");
    expect(third.status).toBe(201);
    expect((await json(third)).room?.code).not.toBe(code);
  });

  it("sorteia a letra pela API quando o comandante não escolhe", async () => {
    const code = "LET01";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, { session: guest }),
      context(code),
    );
    await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "start-game",
      }),
      context(code),
    );
    const autoLetter = () =>
      actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(guest),
          type: "auto-letter",
        }),
        context(code),
      );

    expect((await autoLetter()).status).toBe(409);

    getDatabase()
      .prepare("UPDATE rooms SET letter_deadline_at = 1 WHERE code = ?")
      .run(code);
    const picked = await autoLetter();
    const pickedRoom = (await json(picked)).room;

    expect(picked.status).toBe(200);
    expect(pickedRoom?.status).toBe("round");
    expect(pickedRoom?.round?.letter).toMatch(/^[A-Z]$/);
    expect(pickedRoom?.letterDeadlineAt).toBeNull();
  });

  it("não junta desconhecidos a salas privadas", async () => {
    const code = "PRV02";
    await createRoute(
      jsonRequest("http://jogastop.test/api/rooms", {
        code,
        host: makeSession("Ana", code),
      }),
    );
    const response = await publicRoomRoute(
      jsonRequest("http://jogastop.test/api/rooms/public", {
        player: makeSession("Beto", ""),
      }),
    );

    expect(response.status).toBe(201);
    expect((await json(response)).room?.code).not.toBe(code);
  });

  it("recusa um avatar que não pertence ao catálogo", async () => {
    const code = "AVT01";
    const host = { ...makeSession("Ana", code), avatarId: "desconhecido" };
    const response = await createRoute(
      jsonRequest("http://jogastop.test/api/rooms", { code, host }),
    );

    expect(response.status).toBe(400);
  });

  it("recusa uma cor de perfil fora da paleta", async () => {
    const code = "CLR01";
    const host = { ...makeSession("Ana", code), color: "red" };
    const response = await createRoute(
      jsonRequest("http://jogastop.test/api/rooms", { code, host }),
    );

    expect(response.status).toBe(400);
  });

  it("esconde respostas durante a rodada para público e outros jogadores", async () => {
    const code = "API02";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);

    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, { session: guest }),
      context(code),
    );
    for (const [session, type, payload] of [
      [host, "start-game", {}],
      [host, "choose-letter", { letter: "A" }],
      [host, "save-answers", { answers: { Nome: "Ana" } }],
      [guest, "save-answers", { answers: { Nome: "Abel" } }],
    ] as const) {
      await actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(session),
          type,
          payload,
        }),
        context(code),
      );
    }

    const publicRoom = await json(
      await getRoomRoute(
        new Request(`http://jogastop.test/api/rooms/${code}`),
        context(code),
      ),
    );
    const hostRoom = await json(
      await getRoomRoute(
        new Request(`http://jogastop.test/api/rooms/${code}`, {
          headers: {
            "x-stop-player-id": host.id,
            "x-stop-player-token": host.token,
          },
        }),
        context(code),
      ),
    );

    expect(publicRoom.room?.round?.answers).toEqual({});
    expect(publicRoom.room?.round?.answerProgress).toMatchObject({
      [host.id]: { answered: 1, total: 5, completed: false },
      [guest.id]: { answered: 1, total: 5, completed: false },
    });
    expect(hostRoom.room?.round?.answers).toEqual({
      [host.id]: { Nome: "Ana" },
    });
  });

  it("guarda as respostas finais e aceita o primeiro STOP de qualquer jogador", async () => {
    const code = "STOP1";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);

    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, { session: guest }),
      context(code),
    );
    for (const [session, type, payload] of [
      [host, "start-game", {}],
      [host, "choose-letter", { letter: "A" }],
    ] as const) {
      await actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(session),
          type,
          payload,
        }),
        context(code),
      );
    }

    const answers = {
      Nome: "Ana",
      País: "Angola",
      Comida: "Arroz",
      Profissão: "Actor",
      Animal: "Antílope",
    };
    const stopped = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(guest),
        type: "finish-round",
        payload: { answers },
      }),
      context(code),
    );
    const lateStop = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "finish-round",
        payload: { answers },
      }),
      context(code),
    );
    const stoppedRoom = await json(stopped);

    expect(stopped.status).toBe(200);
    expect(stoppedRoom.room?.status).toBe("results");
    expect(stoppedRoom.room?.round?.stoppedBy).toBe(guest.id);
    expect(stoppedRoom.room?.round?.answers[guest.id]).toEqual(answers);
    expect(lateStop.status).toBe(409);
  });

  it("inicia uma revanche mantendo os jogadores da sala", async () => {
    const code = "RVN01";
    const host = makeSession("Ana", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));

    for (const [type, payload] of [
      ["start-game", {}],
      ["choose-letter", { letter: "A" }],
      [
        "finish-round",
        {
          answers: {
            Nome: "Ana",
            País: "Angola",
            Comida: "Arroz",
            Profissão: "Actor",
            Animal: "Antílope",
          },
        },
      ],
    ] as const) {
      await actionRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
          actor: actor(host),
          type,
          payload,
        }),
        context(code),
      );
    }

    const response = await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "rematch",
        payload: {},
      }),
      context(code),
    );
    const rematch = await json(response);

    expect(response.status).toBe(200);
    expect(rematch.room).toMatchObject({
      status: "lobby",
      round: null,
      history: [],
      players: [{ id: host.id, name: host.name }],
    });
  });

  it("aplica graça antes de transferir liderança através da API de presença", async () => {
    const code = "API03";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);

    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, { session: guest }),
      context(code),
    );
    await actionRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/actions`, {
        actor: actor(host),
        type: "start-game",
        payload: {},
      }),
      context(code),
    );
    const response = await presenceRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/presence`, {
        actor: actor(host),
        online: false,
      }),
      context(code),
    );
    const duringGrace = await json(response);

    expect(duringGrace.room?.hostId).toBe(host.id);
    expect(
      duringGrace.room?.players.find((player) => player.id === host.id)?.isOnline,
    ).toBe(true);

    getDatabase()
      .prepare(
        "UPDATE players SET last_seen_at = 0 WHERE room_code = ? AND id = ?",
      )
      .run(code, host.id);
    const afterGrace = await presenceRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/presence`, {
        actor: actor(guest),
        online: true,
      }),
      context(code),
    );
    const transferred = await json(afterGrace);

    expect(transferred.room?.hostId).toBe(guest.id);
    expect(transferred.room?.round?.commanderId).toBe(guest.id);
  });

  it("publica actualizações através do endpoint SSE", async () => {
    const code = "SSE01";
    const host = makeSession("Ana", code);
    const guest = makeSession("Beto", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));

    const abort = new AbortController();
    const response = await eventsRoute(
      new Request(`http://jogastop.test/api/rooms/${code}/events`, {
        signal: abort.signal,
      }),
      context(code),
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const initial = decoder.decode((await reader.read()).value);

    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(initial).toContain("event: connected");

    await joinRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/join`, { session: guest }),
      context(code),
    );
    const update = decoder.decode((await reader.read()).value);

    expect(update).toContain("event: room-updated");
    expect(update).toContain(`"code":"${code}"`);
    abort.abort();
    await reader.cancel();
  });

  it("recusa nomes demasiado longos", async () => {
    const code = "LONG1";
    const host = { ...makeSession("Ana", code), name: "A".repeat(25) };
    const response = await createRoute(
      jsonRequest("http://jogastop.test/api/rooms", { code, host }),
    );

    expect(response.status).toBe(400);
  });

  it("detecta mudanças feitas por outra instância através do SSE", async () => {
    process.env.ROOM_REALTIME_WATCH_INTERVAL_MS = "250";
    const code = "SSE02";
    const host = makeSession("Ana", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));

    const abort = new AbortController();
    const response = await eventsRoute(
      new Request(`http://jogastop.test/api/rooms/${code}/events`, {
        signal: abort.signal,
      }),
      context(code),
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    decoder.decode((await reader.read()).value);

    // Let the watcher take its first snapshot, then mutate the database
    // directly, bypassing publishRoomUpdate, like another instance would.
    await new Promise((resolve) => setTimeout(resolve, 400));
    getDatabase()
      .prepare("UPDATE rooms SET updated_at = updated_at + 1000 WHERE code = ?")
      .run(code);

    const update = decoder.decode((await reader.read()).value);
    expect(update).toContain("event: room-updated");

    abort.abort();
    await reader.cancel();
    delete process.env.ROOM_REALTIME_WATCH_INTERVAL_MS;
  });

  describe("chat de voz", () => {
    const env = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"] as const;

    function configureVoice() {
      process.env.LIVEKIT_URL = "wss://jogastop-test.livekit.cloud";
      process.env.LIVEKIT_API_KEY = "test-key";
      process.env.LIVEKIT_API_SECRET = "test-secret-with-enough-length-123";
    }

    function clearVoice() {
      for (const key of env) delete process.env[key];
    }

    it("responde 503 quando a LiveKit não está configurada", async () => {
      clearVoice();
      const code = "VOX01";
      const host = makeSession("Ana", code);
      await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));

      const response = await voiceRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/voice`, {
          actor: actor(host),
        }),
        context(code),
      );

      expect(response.status).toBe(503);
    });

    it("emite token apenas para jogadores autenticados da sala", async () => {
      configureVoice();
      try {
        const code = "VOX02";
        const host = makeSession("Ana", code);
        await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));

        const denied = await voiceRoute(
          jsonRequest(`http://jogastop.test/api/rooms/${code}/voice`, {
            actor: { id: host.id, token: "wrong-token" },
          }),
          context(code),
        );
        expect(denied.status).toBe(401);

        const allowed = await voiceRoute(
          jsonRequest(`http://jogastop.test/api/rooms/${code}/voice`, {
            actor: actor(host),
          }),
          context(code),
        );
        const data = (await allowed.json()) as { url: string; token: string };

        expect(allowed.status).toBe(200);
        expect(data.url).toBe("wss://jogastop-test.livekit.cloud");

        const claims = JSON.parse(
          Buffer.from(data.token.split(".")[1]!, "base64url").toString(),
        ) as { sub: string; name: string; video: { room: string } };
        expect(claims.sub).toBe(host.id);
        expect(claims.name).toBe("Ana");
        expect(claims.video.room).toBe(`jogastop-${code}`);
      } finally {
        clearVoice();
      }
    });
  });

  describe("desafio diário", () => {
    const key = "device-key-0123456789abcdef";
    const otherKey = "device-key-fedcba9876543210";

    async function overview(playerKey?: string) {
      const response = await dailyRoute(
        new Request("http://jogastop.test/api/desafio", {
          headers: playerKey ? { "x-jogastop-daily-key": playerKey } : {},
        }),
      );
      return (await response.json()) as {
        challenge: { letter?: string; categories: string[] };
        leaderboard: { name: string; score: number }[];
        players: number;
        me: { status: string } | null;
      };
    }

    it("esconde a letra até começar e só aceita uma tentativa por dia", async () => {
      const before = await overview(key);
      expect(before.challenge.letter).toBeUndefined();
      expect(before.me).toBeNull();

      const start = await dailyStartRoute(
        jsonRequest("http://jogastop.test/api/desafio/start", {
          playerKey: key,
          name: "Ana",
        }),
      );
      const started = (await start.json()) as {
        challenge: { letter: string; categories: string[] };
        me: { status: string; attemptId: string };
      };
      expect(started.challenge.letter).toMatch(/^[A-Z]$/);
      expect(started.me.status).toBe("playing");

      const answers = Object.fromEntries(
        started.challenge.categories.map((category) => [
          category,
          `${started.challenge.letter}aaaa`,
        ]),
      );
      const finish = await dailyFinishRoute(
        jsonRequest("http://jogastop.test/api/desafio/finish", {
          playerKey: key,
          attemptId: started.me.attemptId,
          answers,
        }),
      );
      const finished = (await finish.json()) as {
        me: { status: string; rank: number; streak: number; result: { base: number } };
      };
      expect(finished.me.status).toBe("finished");
      // 5 × "por confirmar" (+5), the category of the week counts double.
      expect(finished.me.result.base).toBe(30);
      // Submitted during the countdown: counted as the full minute.
      expect(
        (finished.me.result as unknown as { elapsedMs: number }).elapsedMs,
      ).toBe(60_000);
      expect(finished.me.rank).toBe(1);
      expect(finished.me.streak).toBe(1);

      // A second start returns the same finished attempt instead of a new one.
      const again = await dailyStartRoute(
        jsonRequest("http://jogastop.test/api/desafio/start", {
          playerKey: key,
          name: "Ana",
        }),
      );
      expect(((await again.json()) as { me: { status: string } }).me.status).toBe(
        "finished",
      );

      const after = await overview();
      expect(after.players).toBe(1);
      expect(after.leaderboard[0]).toMatchObject({ name: "Ana" });

      const mine = (await (
        await dailyRoute(
          new Request("http://jogastop.test/api/desafio", {
            headers: { "x-jogastop-daily-key": key },
          }),
        )
      ).json()) as {
        week: { leaderboard: { name: string; total: number }[]; me: { rank: number } };
        profile: { daysPlayed: number; letters: Record<string, number> };
      };
      expect(mine.week.leaderboard[0]).toMatchObject({ name: "Ana", total: 30 });
      expect(mine.week.me.rank).toBe(1);
      expect(mine.profile.daysPlayed).toBe(1);
      expect(Object.values(mine.profile.letters)).toEqual([30]);
    });

    it("recusa terminar a tentativa de outro dispositivo", async () => {
      const start = await dailyStartRoute(
        jsonRequest("http://jogastop.test/api/desafio/start", {
          playerKey: key,
          name: "Ana",
        }),
      );
      const { me } = (await start.json()) as { me: { attemptId: string } };

      const response = await dailyFinishRoute(
        jsonRequest("http://jogastop.test/api/desafio/finish", {
          playerKey: otherKey,
          attemptId: me.attemptId,
          answers: {},
        }),
      );
      expect(response.status).toBe(404);
    });
  });

  it("aceita só mensagens rápidas da lista, nunca texto livre", async () => {
    const code = "MSG01";
    const host = makeSession("Ana", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    const before = Date.now() - 1;
    const send = (emoji: string) =>
      reactionsRoute(
        jsonRequest(`http://jogastop.test/api/rooms/${code}/reactions`, {
          actor: actor(host),
          emoji,
        }),
        context(code),
      );

    expect((await send("msg:your-turn")).status).toBe(201);
    expect((await send("msg:liga-me 923000000")).status).toBe(400);
    expect((await send("olá, liga-me")).status).toBe(400);

    const list = await reactionsListRoute(
      new Request(`http://jogastop.test/api/rooms/${code}/reactions?since=${before}`),
      context(code),
    );
    const data = (await list.json()) as { reactions: { emoji: string }[] };
    expect(data.reactions.map((reaction) => reaction.emoji)).toEqual([
      "msg:your-turn",
    ]);
  });

  it("partilha reacções com emojis só de jogadores da sala", async () => {
    const code = "REA01";
    const host = makeSession("Ana", code);
    await createRoute(jsonRequest("http://jogastop.test/api/rooms", { code, host }));
    const before = Date.now() - 1;

    const invalid = await reactionsRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/reactions`, {
        actor: actor(host),
        emoji: "🍕",
      }),
      context(code),
    );
    expect(invalid.status).toBe(400);

    const stranger = await reactionsRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/reactions`, {
        actor: { id: host.id, token: "wrong-token" },
        emoji: "🔥",
      }),
      context(code),
    );
    expect(stranger.status).toBe(401);

    const created = await reactionsRoute(
      jsonRequest(`http://jogastop.test/api/rooms/${code}/reactions`, {
        actor: actor(host),
        emoji: "🔥",
      }),
      context(code),
    );
    expect(created.status).toBe(201);

    const list = await reactionsListRoute(
      new Request(`http://jogastop.test/api/rooms/${code}/reactions?since=${before}`),
      context(code),
    );
    const data = (await list.json()) as {
      reactions: { playerId: string; emoji: string }[];
    };
    expect(data.reactions).toEqual([
      expect.objectContaining({ playerId: host.id, emoji: "🔥" }),
    ]);
  });
});
