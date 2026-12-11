/**
 * Shared by server and browser: the signalling messages of the peer-to-peer
 * voice chat. Browsers find each other over the room's public Supabase
 * channel, so every message is signed with a key that our API only gives to
 * authenticated players of the room (HMAC-SHA-256). The SDP inside an offer
 * carries the sender's DTLS fingerprint, so a stranger who reads the channel
 * can neither join the call nor stand in the middle of one.
 */

/**
 * Microphones on at once in a room. Everyone else only listens, and listeners
 * do not connect to each other, so a speaker sends one stream per listener.
 */
export const VOICE_MAX_SPEAKERS = 5;

/** Signals older than this are dropped (replays, clock skew). */
export const VOICE_SIGNAL_MAX_AGE_MS = 60_000;

export const VOICE_SIGNAL_EVENT = "signal";

/** An SDP offer for one audio track is a few KB; this leaves ample room. */
const MAX_BODY_LENGTH = 64_000;

export type VoiceSignalType =
  | "hello"
  | "bye"
  | "state"
  | "description"
  | "candidates";

const SIGNAL_TYPES = new Set<VoiceSignalType>([
  "hello",
  "bye",
  "state",
  "description",
  "candidates",
]);

export type VoiceSignal = {
  /** Sending player and the page session (a reload starts a new session). */
  from: string;
  session: string;
  /** Target player and session; null for the whole call. */
  to: string | null;
  toSession: string | null;
  type: VoiceSignalType;
  data: unknown;
  ts: number;
};

/**
 * On the wire the data travels as a JSON string: the channel server re-encodes
 * payloads and may reorder object keys, which would break the signature.
 */
export type SignedVoiceSignal = Omit<VoiceSignal, "data"> & {
  body: string;
  sig: string;
};

export function voiceChannelTopic(code: string) {
  return `voice:${code}`;
}

function canonical(signal: Omit<SignedVoiceSignal, "sig">) {
  return JSON.stringify([
    signal.from,
    signal.session,
    signal.to,
    signal.toSession,
    signal.type,
    signal.ts,
    signal.body,
  ]);
}

function base64UrlToBytes(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToBase64Url(bytes: ArrayBuffer) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function importVoiceKey(key: string) {
  return crypto.subtle.importKey(
    "raw",
    base64UrlToBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signVoiceSignal(
  key: CryptoKey,
  { data, ...signal }: VoiceSignal,
): Promise<SignedVoiceSignal> {
  const unsigned = { ...signal, body: JSON.stringify(data ?? null) };
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(canonical(unsigned)),
  );
  return { ...unsigned, sig: bytesToBase64Url(sig) };
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128;

/** Returns the signal when it is well formed, fresh and signed with the key. */
export async function verifyVoiceSignal(
  key: CryptoKey,
  payload: unknown,
  now = Date.now(),
): Promise<VoiceSignal | null> {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Partial<SignedVoiceSignal>;

  if (
    !isId(value.from) ||
    !isId(value.session) ||
    !(value.to === null || isId(value.to)) ||
    !(value.toSession === null || isId(value.toSession)) ||
    !SIGNAL_TYPES.has(value.type as VoiceSignalType) ||
    typeof value.ts !== "number" ||
    Math.abs(now - value.ts) > VOICE_SIGNAL_MAX_AGE_MS ||
    typeof value.body !== "string" ||
    value.body.length > MAX_BODY_LENGTH ||
    typeof value.sig !== "string"
  ) {
    return null;
  }

  const unsigned: Omit<SignedVoiceSignal, "sig"> = {
    from: value.from,
    session: value.session,
    to: value.to,
    toSession: value.toSession,
    type: value.type as VoiceSignalType,
    ts: value.ts,
    body: value.body,
  };

  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlToBytes(value.sig),
      new TextEncoder().encode(canonical(unsigned)),
    );
    if (!valid) return null;

    const { body, ...signal } = unsigned;
    return { ...signal, data: JSON.parse(body) as unknown };
  } catch {
    return null;
  }
}
