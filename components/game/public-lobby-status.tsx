"use client";

import { Globe2, Timer } from "lucide-react";

import {
  PUBLIC_ROOM_MAX_PLAYERS,
  PUBLIC_ROOM_MIN_PLAYERS,
} from "@/lib/game/constants";
import { autoStartPublicRoom } from "@/lib/game/storage";
import type { Room } from "@/lib/game/types";
import { useDeadline } from "@/lib/game/use-deadline";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "./game.module.css";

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
  const onlinePlayers = room.players.filter((player) => player.isOnline).length;
  const counting = onlinePlayers >= PUBLIC_ROOM_MIN_PLAYERS;
  const secondsLeft = useDeadline(counting ? room.autoStartAt : null, () =>
    autoStartPublicRoom(room.code),
  );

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
