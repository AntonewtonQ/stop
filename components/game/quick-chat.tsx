"use client";

import { useEffect, useRef, useState } from "react";
import { MessageCircleMore, X } from "lucide-react";

import {
  parseQuickMessageSignal,
  QUICK_MESSAGE_IDS,
  toQuickMessageSignal,
  type QuickMessageId,
} from "@/lib/game/quick-messages";
import { playGameSound } from "@/lib/game/sounds";
import {
  readRoomReactions,
  sendRoomReaction,
  type RoomReaction,
} from "@/lib/game/storage";
import type { Player, PlayerSession } from "@/lib/game/types";
import { useLanguage } from "@/lib/i18n/language-provider";
import type { TranslationKey } from "@/lib/i18n/dictionaries";
import styles from "./quick-chat.module.css";

/** Emoji reactions from the shared feed, for the results screen to show. */
export const ROOM_REACTION_EVENT = "stop-room-reaction";

const POLL_MS = 5_000;
const HIDDEN_POLL_MS = 30_000;
const ERROR_POLL_MS = 20_000;
const MESSAGE_MS = 4_500;
const MAX_VISIBLE = 3;
/** Short pause between sends so one player cannot flood the screen. */
const SEND_COOLDOWN_MS = 1_500;

const MESSAGE_KEYS: Record<QuickMessageId, TranslationKey> = {
  "your-turn": "chat.yourTurn",
  "mic-on": "chat.micOn",
  hurry: "chat.hurry",
  hello: "chat.hello",
  nice: "chat.nice",
  again: "chat.again",
};

type Bubble = {
  id: string;
  playerId: string;
  message: QuickMessageId;
};

/**
 * Ready-made messages everyone in the room sees for a few seconds. It is the
 * room's only reactions poller (one request per player, even on CGNAT), and
 * hands emoji reactions on to the results screen through a window event.
 */
export function QuickChat({
  roomCode,
  players,
  session,
}: {
  roomCode: string;
  players: Player[];
  session: PlayerSession;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [coolingDown, setCoolingDown] = useState(false);
  const sinceRef = useRef(0);
  const seenRef = useRef(new Set<string>());
  const names = new Map(players.map((player) => [player.id, player.name]));

  function show(bubble: Bubble) {
    if (seenRef.current.has(bubble.id)) return;
    seenRef.current.add(bubble.id);
    setBubbles((current) => [...current, bubble].slice(-MAX_VISIBLE));
    window.setTimeout(
      () => setBubbles((current) => current.filter((item) => item.id !== bubble.id)),
      MESSAGE_MS,
    );
  }

  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });

  useEffect(() => {
    let cancelled = false;
    let timeout: number | undefined;

    function receive(reaction: RoomReaction) {
      if (reaction.playerId === session.id) return;

      const message = parseQuickMessageSignal(reaction.emoji);
      if (!message) {
        window.dispatchEvent(
          new CustomEvent<RoomReaction>(ROOM_REACTION_EVENT, { detail: reaction }),
        );
        return;
      }

      showRef.current({ id: reaction.id, playerId: reaction.playerId, message });
      if (message === "your-turn") {
        playGameSound("nudge");
        navigator.vibrate?.([120, 80, 120]);
      } else {
        playGameSound("message");
      }
    }

    async function poll() {
      let delay = POLL_MS;
      if (document.visibilityState === "hidden") {
        if (!cancelled) timeout = window.setTimeout(poll, HIDDEN_POLL_MS);
        return;
      }
      try {
        const data = await readRoomReactions(roomCode, sinceRef.current);
        if (cancelled) return;
        // Skip the backlog on first load; show only what arrives from now on.
        if (sinceRef.current > 0) data.reactions.forEach(receive);
        sinceRef.current = data.reactions.at(-1)?.createdAt ?? data.serverNow;
      } catch {
        // Messages are a nice-to-have; back off instead of hammering the
        // server while it or the database is struggling.
        delay = ERROR_POLL_MS;
      }
      if (!cancelled) timeout = window.setTimeout(poll, delay);
    }

    void poll();
    return () => {
      cancelled = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [roomCode, session.id]);

  async function send(message: QuickMessageId) {
    if (coolingDown) return;
    setOpen(false);
    setCoolingDown(true);
    window.setTimeout(() => setCoolingDown(false), SEND_COOLDOWN_MS);
    showRef.current({
      id: `local-${crypto.randomUUID()}`,
      playerId: session.id,
      message,
    });

    try {
      await sendRoomReaction(roomCode, toQuickMessageSignal(message));
    } catch {
      // Already shown locally; the others simply miss this one.
    }
  }

  return (
    <>
      <div className={styles.feed} aria-live="polite">
        {bubbles.map((bubble) => (
          <p
            className={`${styles.bubble} ${
              bubble.message === "your-turn" ? styles.urgent : ""
            }`}
            key={bubble.id}
          >
            <strong>
              {bubble.playerId === session.id
                ? t("chat.you")
                : (names.get(bubble.playerId) ?? "")}
            </strong>
            <span>{t(MESSAGE_KEYS[bubble.message])}</span>
          </p>
        ))}
      </div>

      <div className={styles.dock}>
        {open && (
          <div
            className={styles.menu}
            role="menu"
            aria-label={t("chat.label")}
          >
            {QUICK_MESSAGE_IDS.map((message) => (
              <button
                key={message}
                role="menuitem"
                type="button"
                disabled={coolingDown}
                onClick={() => void send(message)}
              >
                {t(MESSAGE_KEYS[message])}
              </button>
            ))}
          </div>
        )}
        <button
          aria-expanded={open}
          aria-label={open ? t("chat.close") : t("chat.label")}
          className={styles.toggle}
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          {open ? <X /> : <MessageCircleMore />}
        </button>
      </div>
    </>
  );
}
