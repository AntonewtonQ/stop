import { describe, expect, it } from "vitest";

import {
  parseQuickMessageSignal,
  QUICK_MESSAGE_IDS,
  toQuickMessageSignal,
} from "@/lib/game/quick-messages";
import { en, fr, pt } from "@/lib/i18n/dictionaries";

describe("mensagens rápidas", () => {
  it("converte ida e volta todas as mensagens da lista", () => {
    for (const id of QUICK_MESSAGE_IDS) {
      expect(parseQuickMessageSignal(toQuickMessageSignal(id))).toBe(id);
    }
  });

  it("recusa emojis, texto livre e mensagens desconhecidas", () => {
    expect(parseQuickMessageSignal("🔥")).toBeNull();
    expect(parseQuickMessageSignal("olá")).toBeNull();
    expect(parseQuickMessageSignal("msg:outra-coisa")).toBeNull();
    expect(parseQuickMessageSignal(42)).toBeNull();
  });

  it("tem texto nos três idiomas", () => {
    for (const dictionary of [pt, en, fr]) {
      expect(dictionary["chat.yourTurn"]).toBeTruthy();
      expect(dictionary["chat.micOn"]).toBeTruthy();
    }
  });
});
