import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type BroadcastHandler = (message: { payload: unknown }) => void;

class FakeChannel {
  handlers = new Map<string, BroadcastHandler>();
  onSubscribe: ((state: string) => void) | null = null;
  constructor(public topic: string) {}
  on(_type: string, filter: { event: string }, handler: BroadcastHandler) {
    this.handlers.set(filter.event, handler);
    return this;
  }
  subscribe(callback: (state: string) => void) {
    this.onSubscribe = callback;
    return this;
  }
}

const fake = vi.hoisted(() => ({
  channels: [] as unknown[],
  removed: [] as unknown[],
  endpoints: [] as string[],
}));

vi.mock("@supabase/realtime-js", () => ({
  RealtimeClient: class {
    constructor(endpoint: string) {
      fake.endpoints.push(endpoint);
    }
    channel(topic: string) {
      const channel = new FakeChannel(`realtime:${topic}`);
      fake.channels.push(channel);
      return channel;
    }
    async removeChannel(channel: unknown) {
      fake.removed.push(channel);
      return "ok";
    }
  },
}));

async function loadModule() {
  vi.resetModules();
  return import("@/lib/game/room-channel");
}

describe("canal da sala no browser", () => {
  beforeEach(() => {
    fake.channels.length = 0;
    fake.removed.length = 0;
    fake.endpoints.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://ref.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_x");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("não abre nada sem configuração do Supabase", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const { isRoomChannelAvailable, joinRoomChannel } = await loadModule();

    expect(isRoomChannelAvailable()).toBe(false);
    joinRoomChannel("ABC123", {})();
    expect(fake.channels).toHaveLength(0);
  });

  it("partilha um canal por sala e entrega sinais e estado a todos", async () => {
    const { joinRoomChannel } = await loadModule();
    const room = { onEvent: vi.fn(), onStatus: vi.fn() };
    const chat = { onEvent: vi.fn(), onStatus: vi.fn() };

    joinRoomChannel("ABC123", room);
    joinRoomChannel("ABC123", chat);
    expect(fake.channels).toHaveLength(1);
    expect(fake.endpoints).toEqual(["wss://ref.supabase.co/realtime/v1"]);

    const channel = fake.channels[0] as FakeChannel;
    expect(channel.topic).toBe("realtime:room:ABC123");
    channel.onSubscribe?.("SUBSCRIBED");
    channel.handlers.get("reactions")?.({ payload: { code: "ABC123" } });

    for (const listener of [room, chat]) {
      expect(listener.onStatus).toHaveBeenCalledWith("subscribed");
      expect(listener.onEvent).toHaveBeenCalledWith("reactions", { code: "ABC123" });
    }

    // A listener joining later learns that the channel is already live.
    const late = { onStatus: vi.fn() };
    joinRoomChannel("ABC123", late);
    expect(late.onStatus).toHaveBeenCalledWith("subscribed");
  });

  it("sai do canal só depois de um intervalo sem ninguém a ouvir", async () => {
    const { joinRoomChannel } = await loadModule();

    const leaveFirst = joinRoomChannel("ABC123", {});
    leaveFirst();
    vi.advanceTimersByTime(1_000);
    // Rejoining within the grace period reuses the same channel.
    const leaveSecond = joinRoomChannel("ABC123", {});
    expect(fake.channels).toHaveLength(1);

    leaveSecond();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.removed).toEqual([fake.channels[0]]);

    joinRoomChannel("ABC123", {});
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.channels).toHaveLength(2);
  });
});
