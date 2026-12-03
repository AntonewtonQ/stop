"use client";

import { FormEvent, useEffect, useState } from "react";
import { ChevronDown, Globe2, History, Plus, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { AvatarPicker } from "@/components/game/avatar-picker";
import { GameLoading } from "@/components/game/game-loading";
import { PlayerAvatar } from "@/components/game/player-avatar";
import { ProfileColorPicker } from "@/components/game/profile-color-picker";
import { ThemePicker } from "@/components/game/theme-picker";
import { trackGameEvent } from "@/lib/analytics/game-events";
import { DEFAULT_AVATAR_ID, type AvatarId } from "@/lib/game/avatars";
import {
  DEFAULT_PROFILE_COLOR,
  type ProfileColor,
} from "@/lib/game/profile-colors";
import {
  createPlayerSession,
  createRoom,
  findPublicRoom,
  joinRoom,
  makeRoomCode,
  normalizeRoomCode,
  readLastPlayerSession,
  readRoom,
  savePlayerSession,
} from "@/lib/game/storage";
import type { PlayerSession } from "@/lib/game/types";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "./room-actions.module.css";

export function RoomActions() {
  const { errorMessage, t } = useLanguage();
  const router = useRouter();
  const [playerName, setPlayerName] = useState("");
  const [avatarId, setAvatarId] = useState<AvatarId>(DEFAULT_AVATAR_ID);
  const [profileColor, setProfileColor] =
    useState<ProfileColor>(DEFAULT_PROFILE_COLOR);
  const [roomCode, setRoomCode] = useState("");
  const [message, setMessage] = useState("");
  const [recentSession, setRecentSession] = useState<PlayerSession | null>(null);
  const [pendingAction, setPendingAction] = useState<
    "creating" | "joining" | "matching" | null
  >(null);

  useEffect(() => {
    trackGameEvent("landing_viewed");
    const timeout = window.setTimeout(
      () => setRecentSession(readLastPlayerSession()),
      0,
    );
    return () => window.clearTimeout(timeout);
  }, []);

  function validateName() {
    const name = playerName.trim();
    if (name.length >= 2) return name;

    const feedback = t("entry.nameFeedback");
    setMessage(feedback);
    trackGameEvent("player_name_invalid", {
      source: "home",
      length: name.length,
    });
    toast.error(t("entry.nameMissing"), { description: feedback });
    return null;
  }

  async function handleCreateRoom() {
    if (pendingAction) return;
    const name = validateName();
    if (!name) return;

    const code = makeRoomCode();
    const session = createPlayerSession(name, code, avatarId, profileColor);
    setPendingAction("creating");
    trackGameEvent("room_create_intent", {
      has_recent_room: Boolean(recentSession),
      custom_avatar: avatarId !== DEFAULT_AVATAR_ID,
      custom_color: profileColor !== DEFAULT_PROFILE_COLOR,
    });

    try {
      await createRoom(code, session);
      savePlayerSession(session);
      toast.success(t("entry.roomCreated"), {
        description: t("entry.code", { code }),
      });
      router.push(`/sala/${code}`);
    } catch (error) {
      toast.error(t("entry.createFailed"), {
        description: errorMessage(error),
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handlePlayWithStrangers() {
    if (pendingAction) return;
    const name = validateName();
    if (!name) return;

    // The server picks the room; the session gets its code afterwards.
    const player = createPlayerSession(name, "", avatarId, profileColor);
    setPendingAction("matching");
    trackGameEvent("public_room_intent", {
      custom_avatar: avatarId !== DEFAULT_AVATAR_ID,
      custom_color: profileColor !== DEFAULT_PROFILE_COLOR,
    });

    try {
      const { room } = await findPublicRoom(player);
      toast.success(
        room.players.length > 1
          ? t("entry.strangersFound")
          : t("entry.strangersWaiting"),
        { description: t("entry.code", { code: room.code }) },
      );
      router.push(`/sala/${room.code}`);
    } catch (error) {
      toast.error(t("entry.strangersFailed"), {
        description: errorMessage(error),
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleJoinRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingAction) return;
    const name = validateName();
    if (!name) return;

    const code = normalizeRoomCode(roomCode);
    if (code.length < 4) {
      const feedback = t("entry.invalidCodeFeedback");
      setMessage(feedback);
      trackGameEvent("room_join_blocked", {
        reason: "invalid_code",
        code_length: code.length,
      });
      toast.error(t("entry.invalidCode"), { description: feedback });
      return;
    }

    let room;
    setPendingAction("joining");
    trackGameEvent("room_join_intent", {
      code_length: code.length,
      custom_avatar: avatarId !== DEFAULT_AVATAR_ID,
      custom_color: profileColor !== DEFAULT_PROFILE_COLOR,
    });
    try {
      room = await readRoom(code);
    } catch (error) {
      toast.error(t("entry.findFailed"), {
        description: errorMessage(error),
      });
      setPendingAction(null);
      return;
    }
    if (!room) {
      const feedback = t("entry.roomUnavailableFeedback");
      setMessage(feedback);
      trackGameEvent("room_join_blocked", {
        reason: "not_found",
        code_length: code.length,
      });
      toast.error(t("entry.roomUnavailable"), { description: feedback });
      setPendingAction(null);
      return;
    }

    if (room.status !== "lobby") {
      const feedback = t("entry.gameStartedFeedback");
      setMessage(feedback);
      trackGameEvent("room_join_blocked", {
        reason: "already_started",
        status: room.status,
      });
      toast.error(t("entry.gameStarted"), { description: feedback });
      setPendingAction(null);
      return;
    }

    const session = createPlayerSession(name, code, avatarId, profileColor);

    try {
      await joinRoom(code, session);
      savePlayerSession(session);
      toast.success(t("entry.joined"), { description: code });
      router.push(`/sala/${code}`);
    } catch (error) {
      toast.error(t("entry.joinFailed"), {
        description: errorMessage(error),
      });
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <div className={styles.actions} aria-busy={Boolean(pendingAction)}>
      {pendingAction && (
        <div className={styles.loadingOverlay}>
          <GameLoading
            detail={`${t("landing.heroTitle")} ${t("landing.heroTitleAccent")}`}
            message={
              pendingAction === "creating"
                ? t("entry.creatingRoom")
                : pendingAction === "matching"
                  ? t("entry.findingStrangers")
                  : t("entry.joiningRoom")
            }
          />
        </div>
      )}

      <label className={styles.nameField} htmlFor="player-name">
        <span>{t("entry.nameQuestion")}</span>
        <div>
          <UserRound aria-hidden="true" />
          <Input
            id="player-name"
            value={playerName}
            onChange={(event) => setPlayerName(event.target.value)}
            placeholder={t("entry.namePlaceholder")}
            maxLength={24}
            autoComplete="nickname"
            disabled={Boolean(pendingAction)}
          />
        </div>
      </label>

      <div className={styles.mainAction}>
        <Button
          className={styles.createButton}
          type="button"
          onClick={handleCreateRoom}
          disabled={Boolean(pendingAction)}
        >
          <Plus data-icon="inline-start" />
          {t("entry.createRoom")}
        </Button>
        <Button
          className={styles.strangersButton}
          type="button"
          variant="outline"
          onClick={handlePlayWithStrangers}
          disabled={Boolean(pendingAction)}
        >
          <Globe2 data-icon="inline-start" />
          <span>
            {t("entry.playWithStrangers")}
            <small>{t("entry.playWithStrangersHint")}</small>
          </span>
        </Button>
      </div>

      <details className={styles.customize}>
        <summary>
          <PlayerAvatar
            avatarId={avatarId}
            className={styles.customizeAvatar}
            color={profileColor}
          />
          <span>{t("entry.customize")}</span>
          <small>{t("entry.customizeHint")}</small>
          <ChevronDown aria-hidden="true" className={styles.customizeChevron} />
        </summary>
        <div className={styles.customizeBody}>
          <AvatarPicker
            value={avatarId}
            color={profileColor}
            onChange={setAvatarId}
          />
          <ProfileColorPicker value={profileColor} onChange={setProfileColor} />
          <ThemePicker />
        </div>
      </details>

      {recentSession && (
        <Button
          className={styles.resumeButton}
          type="button"
          variant="outline"
          onClick={() => {
            trackGameEvent("room_resume_clicked");
            router.push(`/sala/${recentSession.roomCode}`);
          }}
          disabled={Boolean(pendingAction)}
        >
          <History />
          {t("entry.resumeRoom", { code: recentSession.roomCode })}
        </Button>
      )}

      <div className={styles.divider}>
        <Separator className={styles.dividerLine} />
        <span>{t("entry.orJoin")}</span>
        <Separator className={styles.dividerLine} />
      </div>

      <form className={styles.joinForm} onSubmit={handleJoinRoom}>
        <label className={styles.srOnly} htmlFor="room-code">
          {t("entry.roomCode")}
        </label>
        <Input
          id="room-code"
          value={roomCode}
          onChange={(event) => setRoomCode(event.target.value)}
          placeholder={t("entry.codePlaceholder")}
          maxLength={8}
          autoComplete="off"
          disabled={Boolean(pendingAction)}
        />
        <Button type="submit" disabled={Boolean(pendingAction)}>
          {t("entry.joinRoom")}
        </Button>
      </form>

      <p className={styles.feedback} aria-live="polite">
        {message || t("entry.noInstall")}
      </p>
    </div>
  );
}
