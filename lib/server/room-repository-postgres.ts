import "server-only";

import type { PoolClient, QueryResult, QueryResultRow } from "pg";

import { DEFAULT_AVATAR_ID, isAvatarId } from "@/lib/game/avatars";
import { PRESENCE_DISCONNECT_GRACE } from "@/lib/game/constants";
import {
  normalizeRoom,
  reconcileRoomPresence,
} from "@/lib/game/engine";
import {
  DEFAULT_PROFILE_COLOR,
  isProfileColor,
} from "@/lib/game/profile-colors";
import type { PlayerSession, Room, RoundState } from "@/lib/game/types";
import {
  connectPostgres,
  ensurePostgresSchema,
  getPostgresPool,
  withPostgresRetry,
} from "./database-postgres";
import {
  hashToken,
  nullableNumber as number,
  parseJson,
  ROOM_SIGNATURE_SQL,
  toRoomSignature,
  type RoomSignatureRow,
} from "./repository-shared";
import { RoomRepositoryError } from "./room-repository-error";

type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
};

type RoomRow = {
  code: string;
  host_id: string;
  status: Room["status"];
  categories_json: string[] | string;
  round_duration: number;
  rounds_to_play: number;
  rounds_customized: boolean;
  commander_order_json: string[] | string;
  current_round_number: number | null;
  updated_at: string | number;
  visibility: string | null;
  auto_start_at: string | number | null;
  letter_deadline_at: string | number | null;
};

type PlayerRow = {
  id: string;
  name: string;
  initials: string;
  color: string;
  avatar_id: string;
  is_host: boolean;
  is_online: boolean;
  last_seen_at: string | number;
  joined_at: string | number;
};

type RoundRow = {
  number: number;
  commander_id: string;
  letter: string;
  started_at: string | number;
  duration: number;
  stopped_at: string | number | null;
  stopped_by: string | null;
  result_json: RoundState["result"] | string | null;
};

type AnswerRow = {
  round_number: number;
  player_id: string;
  category: string;
  answer: string;
};

type ListRoomsOptions = {
  since?: number;
  limit?: number;
};

async function withTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
) {
  await ensurePostgresSchema();
  const client = await connectPostgres();

  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("PostgreSQL rollback failed.", rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

async function getRoomFrom(database: Queryable, code: string) {
  const roomResult = await database.query<RoomRow>(
    "SELECT * FROM rooms WHERE code = $1",
    [code],
  );
  const roomRow = roomResult.rows[0];
  if (!roomRow) return null;

  // PoolClient only supports one active query at a time, so these must remain
  // sequential while getRoomFrom is used inside a transaction.
  const playerResult = await database.query<PlayerRow>(
    "SELECT * FROM players WHERE room_code = $1 ORDER BY position",
    [code],
  );
  const roundResult = await database.query<RoundRow>(
    "SELECT * FROM rounds WHERE room_code = $1 ORDER BY number",
    [code],
  );
  const answerResult = await database.query<AnswerRow>(
    `SELECT round_number, player_id, category, answer
     FROM answers WHERE room_code = $1`,
    [code],
  );

  const rounds = roundResult.rows.map((roundRow) => {
    const answers: RoundState["answers"] = {};

    for (const answerRow of answerResult.rows) {
      if (answerRow.round_number !== roundRow.number) continue;
      answers[answerRow.player_id] = {
        ...(answers[answerRow.player_id] ?? {}),
        [answerRow.category]: answerRow.answer,
      };
    }

    return {
      number: roundRow.number,
      commanderId: roundRow.commander_id,
      letter: roundRow.letter,
      startedAt: Number(roundRow.started_at),
      duration: roundRow.duration,
      stoppedAt: number(roundRow.stopped_at),
      stoppedBy: roundRow.stopped_by,
      answers,
      result: roundRow.result_json
        ? parseJson<RoundState["result"]>(roundRow.result_json)
        : null,
    } satisfies RoundState;
  });

  return normalizeRoom({
    code: roomRow.code,
    hostId: roomRow.host_id,
    status: roomRow.status,
    visibility: roomRow.visibility === "public" ? "public" : "private",
    autoStartAt: number(roomRow.auto_start_at),
    letterDeadlineAt: number(roomRow.letter_deadline_at),
    players: playerResult.rows.map((player) => ({
      id: player.id,
      name: player.name,
      initials: player.initials,
      color: isProfileColor(player.color)
        ? player.color
        : DEFAULT_PROFILE_COLOR,
      avatarId: isAvatarId(player.avatar_id)
        ? player.avatar_id
        : DEFAULT_AVATAR_ID,
      isHost: player.is_host,
      isOnline: player.is_online,
      lastSeenAt: Number(player.last_seen_at),
      joinedAt: Number(player.joined_at),
    })),
    commanderOrder: parseJson<string[]>(roomRow.commander_order_json),
    settings: {
      categories: parseJson<string[]>(roomRow.categories_json),
      roundDuration: roomRow.round_duration,
      roundsToPlay: roomRow.rounds_to_play,
      roundsCustomized: roomRow.rounds_customized,
    },
    round:
      rounds.find((round) => round.number === roomRow.current_round_number) ??
      null,
    history: rounds.filter((round) => round.result !== null),
    updatedAt: Number(roomRow.updated_at),
  });
}

export async function getRoomSignature(code: string) {
  await ensurePostgresSchema();
  const result = await withPostgresRetry(() =>
    getPostgresPool().query<RoomSignatureRow>(`${ROOM_SIGNATURE_SQL}$1`, [
      code,
    ]),
  );

  return toRoomSignature(result.rows[0]);
}

export async function getRoom(code: string) {
  await ensurePostgresSchema();
  return withPostgresRetry(() => getRoomFrom(getPostgresPool(), code));
}

export async function listRoomsForInsights({
  since,
  limit = 1000,
}: ListRoomsOptions = {}) {
  await ensurePostgresSchema();
  const safeLimit = Math.max(1, Math.min(limit, 5000));

  return withPostgresRetry(async () => {
    const database = getPostgresPool();
    const result =
      since === undefined
        ? await database.query<{ code: string }>(
            "SELECT code FROM rooms ORDER BY updated_at DESC LIMIT $1",
            [safeLimit],
          )
        : await database.query<{ code: string }>(
            `SELECT code FROM rooms
             WHERE updated_at >= $1
             ORDER BY updated_at DESC
             LIMIT $2`,
            [since, safeLimit],
          );
    const rooms: Room[] = [];

    for (const row of result.rows) {
      const room = await getRoomFrom(database, row.code);
      if (room) rooms.push(room);
    }

    return rooms;
  });
}

async function persistRoom(
  client: PoolClient,
  room: Room,
  sessionTokens: Record<string, string> = {},
) {
  // The version only ever goes up, even for two writes in the same
  // millisecond or from instances whose clocks disagree: clients skip
  // reading the room again while its version matches the one they hold.
  const persistedRoom = {
    ...room,
    updatedAt: Math.max(Date.now(), room.updatedAt + 1),
  };
  const tokenResult = await client.query<{ id: string; session_token: string }>(
    "SELECT id, session_token FROM players WHERE room_code = $1",
    [room.code],
  );
  const existingTokens = Object.fromEntries(
    tokenResult.rows.map((row) => [row.id, row.session_token]),
  );

  await client.query(
    `INSERT INTO rooms (
      code, host_id, status, categories_json, round_duration, rounds_to_play,
      rounds_customized, commander_order_json, current_round_number, updated_at,
      visibility, auto_start_at, letter_deadline_at
    ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)
    ON CONFLICT(code) DO UPDATE SET
      host_id = excluded.host_id,
      status = excluded.status,
      categories_json = excluded.categories_json,
      round_duration = excluded.round_duration,
      rounds_to_play = excluded.rounds_to_play,
      rounds_customized = excluded.rounds_customized,
      commander_order_json = excluded.commander_order_json,
      current_round_number = excluded.current_round_number,
      updated_at = excluded.updated_at,
      visibility = excluded.visibility,
      auto_start_at = excluded.auto_start_at,
      letter_deadline_at = excluded.letter_deadline_at`,
    [
      persistedRoom.code,
      persistedRoom.hostId,
      persistedRoom.status,
      JSON.stringify(persistedRoom.settings.categories),
      persistedRoom.settings.roundDuration,
      persistedRoom.settings.roundsToPlay,
      persistedRoom.settings.roundsCustomized,
      JSON.stringify(persistedRoom.commanderOrder),
      persistedRoom.round?.number ?? null,
      persistedRoom.updatedAt,
      persistedRoom.visibility,
      persistedRoom.autoStartAt,
      persistedRoom.letterDeadlineAt,
    ],
  );

  // Every child row is rewritten with one multi-row INSERT per table. The room
  // row stays locked for the whole transaction, so a row-by-row rewrite (one
  // round trip per answer) held up every other request for a busy room.
  const players = persistedRoom.players.map((player, position) => {
    const token = sessionTokens[player.id]
      ? hashToken(sessionTokens[player.id])
      : existingTokens[player.id];
    if (!token) {
      throw new RoomRepositoryError(
        "A tua sessão expirou. Volta a entrar na sala.",
        401,
      );
    }
    return { player, position, token };
  });

  await client.query("DELETE FROM players WHERE room_code = $1", [room.code]);
  if (players.length > 0) {
    await client.query(
      `INSERT INTO players (
        id, room_code, session_token, name, initials, color, avatar_id, is_host,
        is_online, last_seen_at, joined_at, position
      )
      SELECT id, $1, session_token, name, initials, color, avatar_id, is_host,
        is_online, last_seen_at, joined_at, position
      FROM unnest(
        $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
        $8::boolean[], $9::boolean[], $10::bigint[], $11::bigint[], $12::int[]
      ) AS t(
        id, session_token, name, initials, color, avatar_id, is_host,
        is_online, last_seen_at, joined_at, position
      )`,
      [
        persistedRoom.code,
        players.map(({ player }) => player.id),
        players.map(({ token }) => token),
        players.map(({ player }) => player.name),
        players.map(({ player }) => player.initials),
        players.map(({ player }) => player.color),
        players.map(({ player }) => player.avatarId),
        players.map(({ player }) => player.isHost),
        players.map(({ player }) => player.isOnline),
        players.map(({ player }) => player.lastSeenAt),
        players.map(({ player }) => player.joinedAt),
        players.map(({ position }) => position),
      ],
    );
  }

  await client.query("DELETE FROM rounds WHERE room_code = $1", [room.code]);
  const roundMap = new Map<number, RoundState>();
  for (const round of persistedRoom.history) roundMap.set(round.number, round);
  if (persistedRoom.round) {
    roundMap.set(persistedRoom.round.number, persistedRoom.round);
  }
  const rounds = [...roundMap.values()].sort((a, b) => a.number - b.number);
  if (rounds.length === 0) return persistedRoom;

  await client.query(
    `INSERT INTO rounds (
      room_code, number, commander_id, letter, started_at, duration,
      stopped_at, stopped_by, result_json
    )
    SELECT $1, number, commander_id, letter, started_at, duration,
      stopped_at, stopped_by, result_json::jsonb
    FROM unnest(
      $2::int[], $3::text[], $4::text[], $5::bigint[], $6::int[],
      $7::bigint[], $8::text[], $9::text[]
    ) AS t(
      number, commander_id, letter, started_at, duration,
      stopped_at, stopped_by, result_json
    )`,
    [
      persistedRoom.code,
      rounds.map((round) => round.number),
      rounds.map((round) => round.commanderId),
      rounds.map((round) => round.letter),
      rounds.map((round) => round.startedAt),
      rounds.map((round) => round.duration),
      rounds.map((round) => round.stoppedAt),
      rounds.map((round) => round.stoppedBy),
      rounds.map((round) => (round.result ? JSON.stringify(round.result) : null)),
    ],
  );

  const answers = rounds.flatMap((round) =>
    Object.entries(round.answers).flatMap(([playerId, playerAnswers]) =>
      Object.entries(playerAnswers).map(([category, answer]) => ({
        round: round.number,
        playerId,
        category,
        answer,
        score: round.result?.players[playerId]?.answers[category],
      })),
    ),
  );
  if (answers.length > 0) {
    await client.query(
      `INSERT INTO answers (
        room_code, round_number, player_id, category, answer, points,
        score_status, validation_status, challenge_id
      )
      SELECT $1, round_number, player_id, category, answer, points,
        score_status, validation_status, challenge_id
      FROM unnest(
        $2::int[], $3::text[], $4::text[], $5::text[], $6::int[],
        $7::text[], $8::text[], $9::text[]
      ) AS t(
        round_number, player_id, category, answer, points,
        score_status, validation_status, challenge_id
      )`,
      [
        persistedRoom.code,
        answers.map((row) => row.round),
        answers.map((row) => row.playerId),
        answers.map((row) => row.category),
        answers.map((row) => row.answer),
        answers.map((row) => row.score?.points ?? null),
        answers.map((row) => row.score?.status ?? null),
        answers.map((row) => row.score?.validation ?? null),
        answers.map((row) => row.score?.challengeId ?? null),
      ],
    );
  }

  const challenges = rounds.flatMap((round) =>
    Object.values(round.result?.challenges ?? {}).map((challenge) => ({
      round: round.number,
      challenge,
    })),
  );
  if (challenges.length > 0) {
    await client.query(
      `INSERT INTO challenges (
        room_code, round_number, id, category, answer, normalized_answer,
        status, player_ids_json
      )
      SELECT $1, round_number, id, category, answer, normalized_answer,
        status, player_ids_json::jsonb
      FROM unnest(
        $2::int[], $3::text[], $4::text[], $5::text[], $6::text[],
        $7::text[], $8::text[]
      ) AS t(
        round_number, id, category, answer, normalized_answer,
        status, player_ids_json
      )`,
      [
        persistedRoom.code,
        challenges.map((row) => row.round),
        challenges.map((row) => row.challenge.id),
        challenges.map((row) => row.challenge.category),
        challenges.map((row) => row.challenge.answer),
        challenges.map((row) => row.challenge.normalizedAnswer),
        challenges.map((row) => row.challenge.status),
        challenges.map((row) => JSON.stringify(row.challenge.playerIds)),
      ],
    );
  }

  const votes = challenges.flatMap(({ round, challenge }) =>
    Object.entries(challenge.votes).map(([playerId, vote]) => ({
      round,
      challengeId: challenge.id,
      playerId,
      vote,
    })),
  );
  if (votes.length > 0) {
    await client.query(
      `INSERT INTO votes (room_code, round_number, challenge_id, player_id, vote)
      SELECT $1, round_number, challenge_id, player_id, vote
      FROM unnest($2::int[], $3::text[], $4::text[], $5::text[])
        AS t(round_number, challenge_id, player_id, vote)`,
      [
        persistedRoom.code,
        votes.map((row) => row.round),
        votes.map((row) => row.challengeId),
        votes.map((row) => row.playerId),
        votes.map((row) => row.vote),
      ],
    );
  }

  return persistedRoom;
}

async function authenticateWith(
  database: Queryable,
  code: string,
  playerId: string,
  token: string,
) {
  const result = await database.query(
    `SELECT id FROM players
     WHERE room_code = $1 AND id = $2 AND session_token = $3`,
    [code, playerId, hashToken(token)],
  );
  if (result.rowCount === 0) {
    throw new RoomRepositoryError(
      "A tua sessão expirou. Volta a entrar na sala.",
      401,
    );
  }
}

async function lockRoom(client: PoolClient, code: string) {
  await client.query("SELECT code FROM rooms WHERE code = $1 FOR UPDATE", [code]);
}

export function createStoredRoom(room: Room, hostToken: string) {
  return withTransaction(async (client) => {
    const existing = await getRoomFrom(client, room.code);
    if (existing) {
      throw new RoomRepositoryError(
        "Este código já pertence a outra sala. Tenta novamente.",
        409,
      );
    }

    try {
      return await persistRoom(client, room, { [room.hostId]: hostToken });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new RoomRepositoryError(
          "Este código já pertence a outra sala. Tenta novamente.",
          409,
        );
      }
      throw error;
    }
  });
}

export function joinStoredRoom(
  code: string,
  session: PlayerSession,
  join: (room: Room, session: PlayerSession) => Room,
) {
  return withTransaction(async (client) => {
    await lockRoom(client, code);
    const room = await getRoomFrom(client, code);
    if (!room) throw new RoomRepositoryError("Não encontramos esta sala.", 404);

    const existingPlayer = room.players.find((player) => player.id === session.id);
    if (existingPlayer) {
      await authenticateWith(client, code, session.id, session.token);
      return room;
    }

    const nextRoom = join(room, session);
    if (nextRoom === room) {
      throw new RoomRepositoryError("Não podes entrar nesta sala agora.", 409);
    }
    return persistRoom(client, reconcileRoomPresence(nextRoom), {
      [session.id]: session.token,
    });
  });
}

export function mutateStoredRoom(
  code: string,
  playerId: string,
  token: string,
  mutate: (room: Room, playerId: string) => Room,
) {
  return withTransaction(async (client) => {
    await lockRoom(client, code);
    await authenticateWith(client, code, playerId, token);
    const room = await getRoomFrom(client, code);
    if (!room) throw new RoomRepositoryError("Não encontramos esta sala.", 404);

    const nextRoom = mutate(room, playerId);
    if (nextRoom === room) {
      throw new RoomRepositoryError("Esta acção já não está disponível.", 409);
    }
    // Presence rules (host, commander, public lobby seats) are applied on
    // every write, so heartbeats only need the room when someone's online
    // status changes.
    return persistRoom(client, reconcileRoomPresence(nextRoom));
  });
}

export async function authenticatePlayer(
  code: string,
  playerId: string,
  token: string,
) {
  await ensurePostgresSchema();
  await withPostgresRetry(() =>
    authenticateWith(getPostgresPool(), code, playerId, token),
  );
  return true;
}

export function updateStoredPresence(
  code: string,
  playerId: string,
  token: string,
  isOnline: boolean,
) {
  return withTransaction(async (client) => {
    await lockRoom(client, code);
    await authenticateWith(client, code, playerId, token);

    const previous = await client.query<{ is_online: boolean }>(
      "SELECT is_online FROM players WHERE room_code = $1 AND id = $2",
      [code, playerId],
    );
    const now = Date.now();

    if (isOnline) {
      await client.query(
        `UPDATE players SET is_online = TRUE, last_seen_at = $1
         WHERE room_code = $2 AND id = $3`,
        [now, code, playerId],
      );
    } else {
      await client.query(
        `UPDATE players SET last_seen_at = $1
         WHERE room_code = $2 AND id = $3`,
        [now, code, playerId],
      );
    }

    const stalePlayers = await client.query(
      `UPDATE players SET is_online = FALSE
       WHERE room_code = $1 AND is_online = TRUE AND last_seen_at < $2`,
      [code, now - PRESENCE_DISCONNECT_GRACE],
    );
    const room = await getRoomFrom(client, code);
    if (!room) throw new RoomRepositoryError("Não encontramos esta sala.", 404);

    const reconciledRoom = reconcileRoomPresence(room);
    const leadershipChanged = reconciledRoom !== room;
    const nextRoom = leadershipChanged
      ? await persistRoom(client, reconciledRoom)
      : room;

    return {
      room: nextRoom,
      changed:
        (isOnline && !previous.rows[0]?.is_online) ||
        Boolean(stalePlayers.rowCount) ||
        leadershipChanged,
    };
  });
}

/**
 * The heartbeat browsers send every few seconds. It only stamps the player's
 * `last_seen_at` and marks stale players offline; the whole room is read
 * (and its presence rules applied) only when someone's online status
 * changed. Reading every room on every heartbeat was most of the database's
 * outbound traffic.
 */
export function updateStoredPresenceLight(
  code: string,
  playerId: string,
  token: string,
  isOnline: boolean,
) {
  return withTransaction(async (client) => {
    // Writes to a room rewrite all of its players, so heartbeats still wait
    // their turn: otherwise one could be overwritten by an older copy.
    await lockRoom(client, code);
    await authenticateWith(client, code, playerId, token);
    const now = Date.now();

    const previous = await client.query<{ is_online: boolean }>(
      `SELECT is_online FROM players WHERE room_code = $1 AND id = $2`,
      [code, playerId],
    );
    await client.query(
      isOnline
        ? `UPDATE players SET is_online = TRUE, last_seen_at = $1
           WHERE room_code = $2 AND id = $3`
        : `UPDATE players SET last_seen_at = $1
           WHERE room_code = $2 AND id = $3`,
      [now, code, playerId],
    );
    const stalePlayers = await client.query(
      `UPDATE players SET is_online = FALSE
       WHERE room_code = $1 AND is_online = TRUE AND last_seen_at < $2`,
      [code, now - PRESENCE_DISCONNECT_GRACE],
    );

    const wentOnline = isOnline && !previous.rows[0]?.is_online;
    if (!wentOnline && !stalePlayers.rowCount) {
      return { code, changed: false, updatedAt: now };
    }

    const room = await getRoomFrom(client, code);
    if (!room) throw new RoomRepositoryError("Não encontramos esta sala.", 404);

    // Persisting also moves the room's version on, so every client fetches
    // the new online statuses even when no presence rule changed anything.
    const nextRoom = await persistRoom(client, reconcileRoomPresence(room));
    return { code, changed: true, updatedAt: nextRoom.updatedAt };
  });
}

/** Public lobbies with someone online and a free seat, fullest first. */
export async function findOpenPublicRooms(
  maxPlayers: number,
  onlineCutoff: number,
  limit = 5,
) {
  await ensurePostgresSchema();
  const result = await withPostgresRetry(() =>
    getPostgresPool().query<{ code: string }>(
      `SELECT rooms.code AS code
       FROM rooms
       JOIN players ON players.room_code = rooms.code
       WHERE rooms.visibility = 'public' AND rooms.status = 'lobby'
       GROUP BY rooms.code
       HAVING COUNT(*) < $1
         AND COUNT(*) FILTER (
           WHERE players.is_online AND players.last_seen_at >= $2
         ) > 0
       ORDER BY COUNT(*) DESC, MAX(rooms.updated_at) DESC
       LIMIT $3`,
      [maxPlayers, onlineCutoff, limit],
    ),
  );

  return result.rows.map((row) => row.code);
}

export async function deleteExpiredRooms(
  activeCutoff: number,
  finishedCutoff: number,
  onlineCutoff: number,
) {
  await ensurePostgresSchema();
  const result = await withPostgresRetry(() =>
    getPostgresPool().query(
      `DELETE FROM rooms
       WHERE (
         (status = 'finished' AND updated_at < $1)
         OR (status <> 'finished' AND updated_at < $2)
       )
       AND NOT EXISTS (
         SELECT 1
         FROM players
         WHERE players.room_code = rooms.code
           AND players.is_online = TRUE
           AND players.last_seen_at >= $3
       )`,
      [finishedCutoff, activeCutoff, onlineCutoff],
    ),
  );
  return result.rowCount ?? 0;
}
