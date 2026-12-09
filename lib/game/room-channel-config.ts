/**
 * Shared by server and browser: where the Supabase Realtime room channels
 * live and what they are called. Without both public variables the game falls
 * back to its own Server-Sent Events stream.
 */

export type RoomChannelEvent = "room-updated" | "reactions";

export type SupabaseRealtimeConfig = { url: string; key: string };

export function readSupabaseRealtimeConfig(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  },
): SupabaseRealtimeConfig | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  return url && key ? { url, key } : null;
}

export function roomChannelTopic(code: string) {
  return `room:${code}`;
}
