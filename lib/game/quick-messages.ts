/**
 * Ready-made phrases players can send during a game. Free text is left out on
 * purpose: public rooms mix strangers (often kids), and fixed phrases need no
 * moderation and read in each player's own language.
 *
 * They travel through the room reactions feed as "msg:<id>".
 */
export const QUICK_MESSAGE_IDS = [
  "your-turn",
  "mic-on",
  "hurry",
  "hello",
  "nice",
  "again",
] as const;

export type QuickMessageId = (typeof QUICK_MESSAGE_IDS)[number];

const PREFIX = "msg:";

export function toQuickMessageSignal(id: QuickMessageId) {
  return `${PREFIX}${id}`;
}

export function parseQuickMessageSignal(value: unknown): QuickMessageId | null {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return null;
  const id = value.slice(PREFIX.length);
  return QUICK_MESSAGE_IDS.includes(id as QuickMessageId)
    ? (id as QuickMessageId)
    : null;
}
