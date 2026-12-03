"use client";

import { useEffect, useRef, useState } from "react";
import { Globe2, Timer } from "lucide-react";

import {
  PUBLIC_ROOM_MAX_PLAYERS,
  PUBLIC_ROOM_MIN_PLAYERS,
} from "@/lib/game/constants";
import { autoStartPublicRoom } from "@/lib/game/storage";
import type { Room } from "@/lib/game/types";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "./game.module.css";

/** Gap between start requests once the countdown is over (clock skew). */
const START_RETRY_MS = 2_000;

/**
 * Countdown for a stranger (public) lobby. When it reaches zero every client
 * asks the server to start; the first request wins and the rest are ignored.
 */
export function PublicLobbyStatus({
  room,
  isHost,
}: {
  room: Room;
  isHost: boolean;
}) {
  const { t } = useLanguage();
  const [now, setNow] = useState(() => Date.now());
  const lastRequestRef = useRef(0);
  const onlinePlayers = room.players.filter((player) => player.isOnline).length;
  const counting =
    room.autoStartAt !== null && onlinePlayers >= PUBLIC_ROOM_MIN_PLAYERS;
  const secondsLeft = counting
    ? Math.max(0, Math.ceil((room.autoStartAt! - now) / 1000))
    : null;

  useEffect(() => {
    if (!counting) return;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [counting]);

  useEffect(() => {
    if (secondsLeft !== 0) return;
    if (Date.now() - lastRequestRef.current < START_RETRY_MS) return;

    lastRequestRef.current = Date.now();
    // Another player usually wins the race; the room update arrives anyway.
    autoStartPublicRoom(room.code).catch(() => undefined);
  }, [now, room.code, secondsLeft]);

  return (
    <aside className={styles.publicLobbyStatus} aria-live="polite">
      <div className={styles.publicLobbyBadge}>
        <Globe2 />
        <span>{t("lobby.publicBadge")}</span>
        <strong>
          {t("lobby.publicSeats", {
            count: room.players.length,
            max: PUBLIC_ROOM_MAX_PLAYERS,
          })}
        </strong>
      </div>
      <div className={styles.publicLobbyMessage}>
        {secondsLeft === null ? (
          <>
            <span className={styles.publicLobbyPulse} />
            <p>{t("lobby.publicWaiting")}</p>
          </>
        ) : (
          <>
            <Timer />
            <p>
              <strong>
                {secondsLeft > 0
                  ? t("lobby.publicCountdown", { count: secondsLeft })
                  : t("lobby.publicStarting")}
              </strong>
              {isHost && secondsLeft > 0 && (
                <small>{t("lobby.publicHostHint")}</small>
              )}
            </p>
          </>
        )}
      </div>
    </aside>
  );
}
