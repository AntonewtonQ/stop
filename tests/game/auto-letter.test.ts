import { describe, expect, it } from "vitest";

import {
  autoPickLetter,
  chooseRoundLetter,
  finishRound,
  prepareNextRound,
  startFirstRound,
} from "@/lib/game/engine";
import { LETTER_PICK_MS, PLAYABLE_LETTERS } from "@/lib/game/constants";
import { makeRoomWithPlayers } from "../helpers/game";

const NOW = 2_000_000;

describe("letra automática", () => {
  it("dá ao comandante um prazo para escolher a letra", () => {
    const { room, sessions } = makeRoomWithPlayers(["Ana", "Beto"]);
    const selecting = startFirstRound(room, sessions[0].id, NOW);

    expect(selecting.letterDeadlineAt).toBe(NOW + LETTER_PICK_MS);
  });

  it("sorteia uma letra quando o prazo acaba, a pedido de qualquer jogador", () => {
    const { room, sessions } = makeRoomWithPlayers(["Ana", "Beto"]);
    const selecting = startFirstRound(room, sessions[0].id, NOW);
    const deadline = selecting.letterDeadlineAt!;

    expect(autoPickLetter(selecting, sessions[1].id, deadline - 1)).toBe(
      selecting,
    );

    const picked = autoPickLetter(selecting, sessions[1].id, deadline);
    expect(picked.status).toBe("round");
    expect(PLAYABLE_LETTERS).toContain(picked.round?.letter);
    expect(picked.round?.commanderId).toBe(sessions[0].id);
    expect(picked.letterDeadlineAt).toBeNull();
  });

  it("recusa pedidos de quem não está na sala", () => {
    const { room, sessions } = makeRoomWithPlayers(["Ana", "Beto"]);
    const selecting = startFirstRound(room, sessions[0].id, NOW);

    expect(
      autoPickLetter(selecting, "intruso", selecting.letterDeadlineAt!),
    ).toBe(selecting);
  });

  it("limpa o prazo quando o comandante escolhe a tempo", () => {
    const { room, sessions } = makeRoomWithPlayers(["Ana", "Beto"]);
    const selecting = startFirstRound(room, sessions[0].id, NOW);
    const chosen = chooseRoundLetter(selecting, sessions[0].id, "A");

    expect(chosen.letterDeadlineAt).toBeNull();
    expect(autoPickLetter(chosen, sessions[1].id, NOW + LETTER_PICK_MS)).toBe(
      chosen,
    );
  });

  it("não repete letras já jogadas e volta a dar prazo na rodada seguinte", () => {
    const { room, sessions } = makeRoomWithPlayers(["Ana", "Beto"]);
    let current = startFirstRound(room, sessions[0].id, NOW);
    current = chooseRoundLetter(current, sessions[0].id, "A");
    current = finishRound(current, null, Number.MAX_SAFE_INTEGER);
    current = { ...current, settings: { ...current.settings, roundsToPlay: 2 } };
    current = prepareNextRound(current, sessions[1].id, NOW + 60_000);

    expect(current.status).toBe("letter-selection");
    expect(current.letterDeadlineAt).toBe(NOW + 60_000 + LETTER_PICK_MS);

    const picked = autoPickLetter(
      current,
      sessions[0].id,
      current.letterDeadlineAt!,
    );
    expect(picked.round?.letter).not.toBe("A");
    expect(picked.round?.commanderId).toBe(sessions[1].id);
  });
});
