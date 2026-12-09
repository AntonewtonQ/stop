import { describe, expect, it, vi } from "vitest";

import { readSupabaseRealtimeConfig } from "@/lib/game/room-channel-config";
import {
  getBroadcastConfig,
  sendRoomBroadcast,
} from "@/lib/server/supabase-broadcast";

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://ref.supabase.co/",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
};

describe("canais Supabase Realtime", () => {
  it("só activa os canais com URL e chave publicável", () => {
    expect(readSupabaseRealtimeConfig({})).toBeNull();
    expect(
      readSupabaseRealtimeConfig({ NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL }),
    ).toBeNull();
    expect(readSupabaseRealtimeConfig(ENV)).toEqual({
      url: "https://ref.supabase.co",
      key: "sb_publishable_x",
    });
  });

  it("no servidor prefere a chave secreta quando existe", () => {
    expect(getBroadcastConfig(ENV)?.key).toBe("sb_publishable_x");
    expect(
      getBroadcastConfig({ ...ENV, SUPABASE_SECRET_KEY: "sb_secret_y" })?.key,
    ).toBe("sb_secret_y");
    expect(getBroadcastConfig({})).toBeNull();
  });

  it("envia o sinal da sala pela API REST de Broadcast", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 202 }));

    await expect(
      sendRoomBroadcast(
        "ABC123",
        "room-updated",
        { code: "ABC123", updatedAt: 42 },
        getBroadcastConfig(ENV),
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toBe(true);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ref.supabase.co/realtime/v1/api/broadcast");
    expect((init.headers as Record<string, string>).apikey).toBe("sb_publishable_x");
    expect(JSON.parse(String(init.body))).toEqual({
      messages: [
        {
          topic: "room:ABC123",
          event: "room-updated",
          payload: { code: "ABC123", updatedAt: 42 },
        },
      ],
    });
  });

  it("falha quando o Supabase recusa e não envia nada sem configuração", async () => {
    const refused = vi.fn(async () => new Response("", { status: 401 }));
    await expect(
      sendRoomBroadcast(
        "ABC123",
        "reactions",
        {},
        getBroadcastConfig(ENV),
        refused as unknown as typeof fetch,
      ),
    ).rejects.toThrow("HTTP 401");

    const unused = vi.fn();
    await expect(
      sendRoomBroadcast("ABC123", "reactions", {}, null, unused as unknown as typeof fetch),
    ).resolves.toBe(false);
    expect(unused).not.toHaveBeenCalled();
  });
});
