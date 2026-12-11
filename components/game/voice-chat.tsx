"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Headphones,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { requestVoiceAccess } from "@/lib/game/storage";
import type { Player } from "@/lib/game/types";
import { VoiceMesh, type VoiceMember } from "@/lib/game/voice-mesh";
import { VOICE_MAX_SPEAKERS } from "@/lib/game/voice-protocol";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "./voice-chat.module.css";

type VoiceStatus = "idle" | "connecting" | "connected";

/** Loudness (RMS of the waveform) above which someone counts as speaking. */
const SPEAKING_LEVEL = 0.02;
const SPEAKING_POLL_MS = 200;
/** Set when the player left the voice chat: it then stays off. */
const OPT_OUT_KEY = "jogastop.voice.off";

type Meter = { source: MediaStreamAudioSourceNode; analyser: AnalyserNode };

/** Measures who is speaking, for the ring around their avatar. */
class SpeakingMeter {
  private readonly context: AudioContext | null;
  private readonly meters = new Map<string, Meter>();
  private readonly samples = new Float32Array(512);

  constructor() {
    const AudioContextClass =
      typeof window === "undefined"
        ? undefined
        : (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext);
    this.context = AudioContextClass ? new AudioContextClass() : null;
    this.resume();
  }

  /** Browsers start it suspended until the page is touched. */
  resume() {
    if (this.context?.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
  }

  watch(id: string, stream: MediaStream | null) {
    this.unwatch(id);
    if (!this.context || !stream || stream.getAudioTracks().length === 0) return;

    const source = this.context.createMediaStreamSource(stream);
    const analyser = this.context.createAnalyser();
    analyser.fftSize = this.samples.length;
    source.connect(analyser);
    this.meters.set(id, { source, analyser });
  }

  unwatch(id: string) {
    const meter = this.meters.get(id);
    if (!meter) return;
    meter.source.disconnect();
    this.meters.delete(id);
  }

  speaking() {
    const ids = new Set<string>();
    for (const [id, { analyser }] of this.meters) {
      analyser.getFloatTimeDomainData(this.samples);
      let sum = 0;
      for (const sample of this.samples) sum += sample * sample;
      if (Math.sqrt(sum / this.samples.length) > SPEAKING_LEVEL) ids.add(id);
    }
    return ids;
  }

  close() {
    for (const id of [...this.meters.keys()]) this.unwatch(id);
    void this.context?.close().catch(() => undefined);
  }
}

type Call = {
  mesh: VoiceMesh;
  /** Opened the first time the player turns the microphone on. */
  stream: MediaStream | null;
  meter: SpeakingMeter;
  audio: Map<string, HTMLAudioElement>;
  timer: ReturnType<typeof setInterval>;
};

async function openMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        autoGainControl: true,
        echoCancellation: true,
        noiseSuppression: true,
      },
      video: false,
    });
  } catch {
    return null;
  }
}

function readOptOut() {
  try {
    return window.localStorage.getItem(OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOptOut(off: boolean) {
  try {
    if (off) window.localStorage.setItem(OPT_OUT_KEY, "1");
    else window.localStorage.removeItem(OPT_OUT_KEY);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

function sameIds(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * The room's voice chat. Everyone joins on entering the room, listening with
 * the microphone off; turning it on is always the player's own tap. The
 * commander of the round gets a prominent button for it.
 */
export function VoiceChat({
  code,
  selfId,
  players,
  commanderId,
}: {
  code: string;
  selfId: string;
  players: Player[];
  commanderId: string | null;
}) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [micEnabled, setMicEnabled] = useState(false);
  const [micOpening, setMicOpening] = useState(false);
  const [members, setMembers] = useState<VoiceMember[]>([]);
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set());
  const [audioBlocked, setAudioBlocked] = useState(false);
  const callRef = useRef<Call | null>(null);
  const audioContainerRef = useRef<HTMLDivElement>(null);
  const playersRef = useRef(players);
  /** Bumped by every join and leave, so a stale join gives up. */
  const attemptRef = useRef(0);

  useEffect(() => {
    playersRef.current = players;
    callRef.current?.mesh.syncMembers();
  }, [players]);

  const leave = useCallback((unloading = false) => {
    attemptRef.current += 1;
    const call = callRef.current;
    callRef.current = null;
    setStatus("idle");
    setMicEnabled(false);
    setMicOpening(false);
    setMembers([]);
    setSpeakingIds(new Set());
    setAudioBlocked(false);
    if (!call) return;

    clearInterval(call.timer);
    call.mesh.stop({ unloading });
    for (const track of call.stream?.getTracks() ?? []) track.stop();
    for (const element of call.audio.values()) {
      element.srcObject = null;
      element.remove();
    }
    call.meter.close();
  }, []);

  const join = useCallback(
    async ({ automatic }: { automatic: boolean }) => {
      if (callRef.current) return;
      const attempt = ++attemptRef.current;
      setStatus("connecting");
      const meter = new SpeakingMeter();

      try {
        const access = await requestVoiceAccess(code);
        if (attempt !== attemptRef.current) {
          meter.close();
          return;
        }

        const audio = new Map<string, HTMLAudioElement>();
        const mesh = new VoiceMesh({
          code,
          selfId,
          key: access.key,
          iceServers: access.iceServers,
          isMember: (id) => playersRef.current.some((player) => player.id === id),
          events: {
            onMembersChange: setMembers,
            onRemoteStream: (id, remote) => {
              audio.get(id)?.remove();
              audio.delete(id);
              meter.watch(id, remote);
              if (!remote) return;

              const element = new Audio();
              element.autoplay = true;
              element.srcObject = remote;
              audioContainerRef.current?.append(element);
              audio.set(id, element);
              // Blocked until the page is touched when it opened from a link.
              element.play().catch(() => setAudioBlocked(true));
            },
          },
        });

        const call: Call = {
          mesh,
          stream: null,
          meter,
          audio,
          timer: setInterval(() => {
            const speaking = meter.speaking();
            if (!call.stream?.getAudioTracks().some((track) => track.enabled)) {
              speaking.delete(selfId);
            }
            setSpeakingIds((current) =>
              sameIds(current, speaking) ? current : speaking,
            );
          }, SPEAKING_POLL_MS),
        };

        callRef.current = call;
        await mesh.start();
        if (callRef.current !== call) return;
        setStatus("connected");
      } catch (error) {
        console.error(error);
        if (attempt !== attemptRef.current) return;
        if (!automatic) toast.error(t("voice.connectError"));
        if (callRef.current) leave();
        else {
          meter.close();
          setStatus("idle");
        }
      }
    },
    [code, leave, selfId, t],
  );

  useEffect(() => {
    // Closing the tab still tells the others, so they drop us at once.
    const onPageHide = () => leave(true);
    window.addEventListener("pagehide", onPageHide);
    // Everyone listens from the start unless they left the voice before.
    const start = setTimeout(() => {
      if (!readOptOut()) void join({ automatic: true });
    }, 0);
    return () => {
      clearTimeout(start);
      window.removeEventListener("pagehide", onPageHide);
      leave();
    };
  }, [join, leave]);

  const unlockAudio = useCallback(async () => {
    const call = callRef.current;
    if (!call) return;
    call.meter.resume();
    const results = await Promise.allSettled(
      [...call.audio.values()].map((element) => element.play()),
    );
    if (callRef.current !== call) return;
    setAudioBlocked(results.some((result) => result.status === "rejected"));
  }, []);

  useEffect(() => {
    if (status !== "connected") return;
    // Any tap on the page lets the browser play the call.
    const onGesture = () => {
      callRef.current?.meter.resume();
      if (audioBlocked) void unlockAudio();
    };
    window.addEventListener("pointerdown", onGesture);
    window.addEventListener("keydown", onGesture);
    return () => {
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
  }, [audioBlocked, status, unlockAudio]);

  async function speak() {
    const call = callRef.current;
    if (!call || micOpening) return;
    if (call.mesh.speakerCount() >= VOICE_MAX_SPEAKERS) {
      toast.warning(t("voice.tooManySpeakers", { count: VOICE_MAX_SPEAKERS }));
      return;
    }

    if (!call.stream) {
      setMicOpening(true);
      const stream = await openMicrophone();
      setMicOpening(false);
      if (callRef.current !== call) {
        for (const track of stream?.getTracks() ?? []) track.stop();
        return;
      }
      if (!stream) {
        toast.warning(t("voice.micBlocked"));
        return;
      }
      call.stream = stream;
      call.meter.watch(selfId, stream);
      call.mesh.setMicrophone(stream);
    }

    call.meter.resume();
    call.mesh.setMuted(false);
    setMicEnabled(true);
  }

  function mute() {
    callRef.current?.mesh.setMuted(true);
    setMicEnabled(false);
  }

  function rejoin() {
    writeOptOut(false);
    void join({ automatic: false });
  }

  function leaveForGood() {
    writeOptOut(true);
    leave();
  }

  if (status !== "connected") {
    return (
      <div className={styles.dock}>
        <div ref={audioContainerRef} hidden />
        <Button
          aria-label={t("voice.join")}
          className={styles.joinButton}
          disabled={status === "connecting"}
          onClick={rejoin}
          type="button"
          variant="outline"
        >
          {status === "connecting" ? (
            <Loader2 className={styles.spin} />
          ) : (
            <Headphones />
          )}
          <span>
            {t(status === "connecting" ? "voice.connecting" : "voice.join")}
          </span>
        </Button>
      </div>
    );
  }

  const playersById = new Map(players.map((player) => [player.id, player]));
  const others = members.filter((member) => playersById.has(member.id));
  // Avatars for whoever can be heard; the rest are only counted.
  const shown = [
    { id: selfId, muted: !micEnabled, connecting: false },
    ...others.filter((member) => !member.muted),
  ];
  const listeners = others.filter((member) => member.muted).length;
  const isCommander = commanderId === selfId;

  return (
    <div className={styles.dock}>
      <div ref={audioContainerRef} hidden />

      <div className={styles.panel} role="group" aria-label={t("voice.title")}>
        <ul className={styles.people} aria-label={t("voice.inCall")}>
          {shown.map((participant) => {
            const player = playersById.get(participant.id);
            const speaking = speakingIds.has(participant.id);
            const name = player?.name ?? "?";
            const label = participant.connecting
              ? `${name} · ${t("voice.connecting")}`
              : participant.muted
                ? `${name} · ${t("voice.muted")}`
                : name;

            return (
              <li
                key={participant.id}
                className={styles.person}
                data-speaking={(speaking && !participant.connecting) || undefined}
                data-muted={participant.muted || undefined}
                data-connecting={participant.connecting || undefined}
                style={{ background: player?.color }}
                title={label}
              >
                {player?.initials ?? "?"}
                {participant.muted ? (
                  <MicOff className={styles.mutedBadge} aria-hidden />
                ) : null}
              </li>
            );
          })}
        </ul>

        {listeners > 0 ? (
          <span
            className={styles.listeners}
            title={t("voice.listeners", { count: listeners })}
          >
            <Headphones aria-hidden />
            <span aria-hidden>{listeners}</span>
            <span className={styles.srOnly}>
              {t("voice.listeners", { count: listeners })}
            </span>
          </span>
        ) : null}

        {audioBlocked ? (
          <Button
            className={styles.wideButton}
            onClick={() => void unlockAudio()}
            type="button"
            variant="outline"
          >
            <Volume2 />
            <span>{t("voice.tapToListen")}</span>
          </Button>
        ) : null}

        {!micEnabled && isCommander ? (
          <Button
            className={styles.speakButton}
            disabled={micOpening}
            onClick={() => void speak()}
            type="button"
          >
            {micOpening ? <Loader2 className={styles.spin} /> : <Mic />}
            <span>{t("voice.speak")}</span>
          </Button>
        ) : (
          <Button
            aria-label={t(micEnabled ? "voice.mute" : "voice.unmute")}
            aria-pressed={!micEnabled}
            className={styles.iconButton}
            data-off={!micEnabled || undefined}
            disabled={micOpening}
            onClick={() => (micEnabled ? mute() : void speak())}
            title={t(micEnabled ? "voice.mute" : "voice.unmute")}
            type="button"
            variant="outline"
          >
            {micOpening ? (
              <Loader2 className={styles.spin} />
            ) : micEnabled ? (
              <Mic />
            ) : (
              <MicOff />
            )}
          </Button>
        )}

        <Button
          aria-label={t("voice.leave")}
          className={styles.leaveButton}
          onClick={leaveForGood}
          title={t("voice.leave")}
          type="button"
        >
          <PhoneOff />
        </Button>
      </div>
    </div>
  );
}
