import { RealtimeClient, type RealtimeChannel } from "@supabase/realtime-js";

import {
  readSupabaseRealtimeConfig,
  type RoomChannelEvent,
  roomChannelTopic,
} from "./room-channel-config";

/**
 * Browser side of the room channels (Supabase Realtime Broadcast). One
 * channel per room is shared by every listener on the page (room state, quick
 * chat), and left a few seconds after the last listener goes, so remounts do
 * not churn the connection.
 *
 * Messages only say that something changed: the channel is public, so the
 * listeners fetch the real state from our API instead of trusting payloads.
 */

export type RoomChannelStatus = "subscribed" | "error" | "closed";

export type RoomChannelListener = {
  onEvent?: (event: RoomChannelEvent, payload: Record<string, unknown>) => void;
  onStatus?: (status: RoomChannelStatus) => void;
};

type Entry = {
  listeners: Set<RoomChannelListener>;
  status: RoomChannelStatus | null;
  channel: RealtimeChannel | null;
  removeTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
};

const LEAVE_GRACE_MS = 5_000;
const EVENTS: RoomChannelEvent[] = ["room-updated", "reactions"];

let client: RealtimeClient | null = null;
const entries = new Map<string, Entry>();
/** Channels still leaving: a new one for the same room waits for them. */
const leaving = new Map<string, Promise<unknown>>();

export function isRoomChannelAvailable() {
  return typeof window !== "undefined" && readSupabaseRealtimeConfig() !== null;
}

/** The page's single Realtime connection, shared with the voice chat. */
export function getRealtimeClient() {
  const config = readSupabaseRealtimeConfig();
  if (!config) return null;

  client ??= new RealtimeClient(
    `${config.url.replace(/^http/, "ws")}/realtime/v1`,
    { params: { apikey: config.key } },
  );
  return client;
}

function toStatus(state: string): RoomChannelStatus {
  if (state === "SUBSCRIBED") return "subscribed";
  if (state === "CLOSED") return "closed";
  return "error";
}

function open(code: string, entry: Entry) {
  const start = () => {
    const realtime = getRealtimeClient();
    if (entry.closed || !realtime) return;

    const channel = realtime.channel(roomChannelTopic(code));
    entry.channel = channel;

    for (const event of EVENTS) {
      channel.on("broadcast", { event }, (message) => {
        const payload =
          message.payload && typeof message.payload === "object"
            ? (message.payload as Record<string, unknown>)
            : {};
        for (const listener of entry.listeners) listener.onEvent?.(event, payload);
      });
    }

    channel.subscribe((state) => {
      if (entry.closed) return;
      entry.status = toStatus(state);
      for (const listener of entry.listeners) listener.onStatus?.(entry.status);
    });
  };

  const pending = leaving.get(code);
  if (pending) void pending.then(start);
  else start();
}

function leave(code: string, entry: Entry) {
  entries.delete(code);
  entry.closed = true;

  const channel = entry.channel;
  if (!channel || !client) return;

  const removal: Promise<unknown> = client
    .removeChannel(channel)
    .catch(() => undefined)
    .finally(() => {
      if (leaving.get(code) === removal) leaving.delete(code);
    });
  leaving.set(code, removal);
}

/** Listens to a room's channel; returns the function that stops listening. */
export function joinRoomChannel(code: string, listener: RoomChannelListener) {
  if (!isRoomChannelAvailable()) return () => {};

  let entry = entries.get(code);
  if (entry) {
    if (entry.removeTimer) clearTimeout(entry.removeTimer);
    entry.removeTimer = null;
  } else {
    entry = {
      listeners: new Set(),
      status: null,
      channel: null,
      removeTimer: null,
      closed: false,
    };
    entries.set(code, entry);
    open(code, entry);
  }

  const current = entry;
  current.listeners.add(listener);
  // A late listener learns the state the channel is already in.
  if (current.status) listener.onStatus?.(current.status);

  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0 || current.closed) return;

    current.removeTimer = setTimeout(() => leave(code, current), LEAVE_GRACE_MS);
  };
}
