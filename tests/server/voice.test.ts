import { describe, expect, it, vi } from "vitest";

import {
  importVoiceKey,
  signVoiceSignal,
  verifyVoiceSignal,
  type VoiceSignal,
} from "@/lib/game/voice-protocol";
import {
  createVoiceAccess,
  FALLBACK_ICE_SERVERS,
  fetchIceServers,
  getVoiceRoomKey,
  isVoiceConfigured,
} from "@/lib/server/voice";

const SUPABASE = {
  NEXT_PUBLIC_SUPABASE_URL: "https://ref.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
};
const TURN = {
  CLOUDFLARE_TURN_KEY_ID: "turn-key-id",
  CLOUDFLARE_TURN_API_TOKEN: "turn-api-token",
};

function signal(overrides: Partial<VoiceSignal> = {}): VoiceSignal {
  return {
    from: "player-a",
    session: "session-a",
    to: "player-b",
    toSession: "session-b",
    type: "description",
    data: { sdp: { type: "offer", sdp: "v=0" }, muted: false },
    ts: 1_000_000,
    ...overrides,
  };
}

describe("sinais do chat de voz", () => {
  it("aceita sinais assinados com a chave da sala, mesmo com chaves reordenadas", async () => {
    const key = await importVoiceKey(getVoiceRoomKey("ABCDE", "secret"));
    const signed = await signVoiceSignal(key, signal());

    // The channel server may re-encode the payload with other key order.
    const reordered = JSON.parse(
      JSON.stringify(Object.fromEntries(Object.entries(signed).reverse())),
    ) as unknown;

    await expect(verifyVoiceSignal(key, reordered, 1_000_500)).resolves.toEqual(
      signal(),
    );
  });

  it("rejeita sinais de outra sala, alterados ou antigos", async () => {
    const key = await importVoiceKey(getVoiceRoomKey("ABCDE", "secret"));
    const otherRoom = await importVoiceKey(getVoiceRoomKey("ZZZZZ", "secret"));
    const signed = await signVoiceSignal(key, signal());

    await expect(verifyVoiceSignal(otherRoom, signed, 1_000_000)).resolves.toBeNull();
    await expect(
      verifyVoiceSignal(key, { ...signed, from: "intruder" }, 1_000_000),
    ).resolves.toBeNull();
    await expect(
      verifyVoiceSignal(key, { ...signed, body: '{"sdp":null}' }, 1_000_000),
    ).resolves.toBeNull();
    await expect(verifyVoiceSignal(key, signed, 1_000_000 + 120_000)).resolves.toBeNull();
    await expect(verifyVoiceSignal(key, { nope: true }, 1_000_000)).resolves.toBeNull();
  });

  it("a chave depende do segredo e do código da sala", () => {
    expect(getVoiceRoomKey("ABCDE", "secret")).toBe(getVoiceRoomKey("ABCDE", "secret"));
    expect(getVoiceRoomKey("ABCDE", "secret")).not.toBe(getVoiceRoomKey("ABCDF", "secret"));
    expect(getVoiceRoomKey("ABCDE", "secret")).not.toBe(getVoiceRoomKey("ABCDE", "other"));
  });
});

describe("configuração da voz", () => {
  it("precisa do Supabase e de um segredo para assinar", () => {
    expect(isVoiceConfigured({})).toBe(false);
    expect(isVoiceConfigured(TURN)).toBe(false);
    expect(isVoiceConfigured(SUPABASE)).toBe(false);
    expect(isVoiceConfigured({ ...SUPABASE, ...TURN })).toBe(true);
    expect(isVoiceConfigured({ ...SUPABASE, VOICE_SIGNING_SECRET: "s" })).toBe(true);
  });

  it("pede credenciais TURN de curta duração à Cloudflare", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            iceServers: [
              { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
              {
                urls: [
                  "turn:turn.cloudflare.com:3478?transport=udp",
                  "turn:turn.cloudflare.com:53?transport=udp",
                  "turns:turn.cloudflare.com:443?transport=tcp",
                ],
                username: "user",
                credential: "pass",
              },
            ],
          }),
          { status: 201 },
        ),
    );

    const servers = await fetchIceServers(TURN, fetchImpl as typeof fetch);

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://rtc.live.cloudflare.com/v1/turn/keys/turn-key-id/credentials/generate-ice-servers",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer turn-api-token" }),
      }),
    );
    // Port 53 is dropped: browsers refuse it.
    expect(servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turns:turn.cloudflare.com:443?transport=tcp",
        ],
        username: "user",
        credential: "pass",
      },
    ]);
  });

  it("usa só STUN quando o TURN falha ou não está configurado", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.fn(async () => new Response("nope", { status: 401 }));

    await expect(fetchIceServers(TURN, failing as typeof fetch)).resolves.toEqual(
      FALLBACK_ICE_SERVERS,
    );
    await expect(fetchIceServers({}, failing as typeof fetch)).resolves.toEqual(
      FALLBACK_ICE_SERVERS,
    );
    expect(failing).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("entrega a chave da sala e os servidores ICE", async () => {
    const env = { ...SUPABASE, VOICE_SIGNING_SECRET: "secret" };
    await expect(createVoiceAccess("ABCDE", env)).resolves.toEqual({
      iceServers: FALLBACK_ICE_SERVERS,
      key: getVoiceRoomKey("ABCDE", "secret"),
    });
    await expect(createVoiceAccess("ABCDE", {})).resolves.toBeNull();
  });
});
