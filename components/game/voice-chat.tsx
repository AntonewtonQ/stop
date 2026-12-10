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
import { VoiceMesh, type VoicePeerState } from "@/lib/game/voice-mesh";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "./voice-chat.module.css";

type VoiceStatus = "idle" | "connecting" | "connected";

/** Loudness (RMS of the waveform) above which someone counts as speaking. */
const SPEAKING_LEVEL = 0.02;
const SPEAKING_POLL_MS = 200;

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
    void this.context?.resume().catch(() => undefined);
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

function sameIds(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function VoiceChat({
  code,
  selfId,
  players,
}: {
  code: string;
  selfId: string;
  players: Player[];
}) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [micEnabled, setMicEnabled] = useState(false);
  const [hasMic, setHasMic] = useState(false);
  const [peers, setPeers] = useState<VoicePeerState[]>([]);
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set());
  const [audioBlocked, setAudioBlocked] = useState(false);
  const callRef = useRef<Call | null>(null);
  const audioContainerRef = useRef<HTMLDivElement>(null);
  const playersRef = useRef(players);
  const mountedRef = useRef(false);

  useEffect(() => {
    playersRef.current = players;
    callRef.current?.mesh.syncMembers();
  }, [players]);

  const leave = useCallback((unloading = false) => {
    const call = callRef.current;
    callRef.current = null;
    setStatus("idle");
    setMicEnabled(false);
    setHasMic(false);
    setPeers([]);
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

  useEffect(() => {
    mountedRef.current = true;
    // Closing the tab still tells the others, so they drop us at once.
    const onPageHide = () => leave(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", onPageHide);
      leave();
    };
  }, [leave]);

  async function join() {
    if (status !== "idle") return;
    setStatus("connecting");
    // Created inside the click so browsers let it run.
    const meter = new SpeakingMeter();

    try {
      const [access, stream] = await Promise.all([
        requestVoiceAccess(code),
        openMicrophone(),
      ]);
      if (!mountedRef.current) {
        // The room was left while we waited: do not keep the microphone on.
        for (const track of stream?.getTracks() ?? []) track.stop();
        meter.close();
        return;
      }
      if (!stream) toast.warning(t("voice.micBlocked"));

      const audio = new Map<string, HTMLAudioElement>();
      const mesh = new VoiceMesh({
        code,
        selfId,
        key: access.key,
        iceServers: access.iceServers,
        stream,
        isMember: (id) => playersRef.current.some((player) => player.id === id),
        events: {
          onPeersChange: setPeers,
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
            element.play().catch(() => setAudioBlocked(true));
          },
          onFull: () => {
            toast.warning(t("voice.full"));
            leave();
          },
        },
      });

      meter.watch(selfId, stream);
      const timer = setInterval(() => {
        const speaking = meter.speaking();
        if (!stream?.getAudioTracks().some((track) => track.enabled)) {
          speaking.delete(selfId);
        }
        setSpeakingIds((current) =>
          sameIds(current, speaking) ? current : speaking,
        );
      }, SPEAKING_POLL_MS);

      callRef.current = { mesh, stream, meter, audio, timer };
      await mesh.start();
      if (callRef.current?.mesh !== mesh) return;

      setHasMic(stream !== null);
      setMicEnabled(stream !== null);
      setStatus("connected");
    } catch (error) {
      console.error(error);
      if (!mountedRef.current) return;
      toast.error(t("voice.connectError"));
      if (callRef.current) leave();
      else {
        meter.close();
        setStatus("idle");
      }
    }
  }

  function toggleMic() {
    const call = callRef.current;
    if (!call || !hasMic) {
      toast.warning(t("voice.micBlocked"));
      return;
    }
    call.mesh.setMuted(micEnabled);
    setMicEnabled(!micEnabled);
  }

  async function unlockAudio() {
    const elements = [...(callRef.current?.audio.values() ?? [])];
    const results = await Promise.allSettled(
      elements.map((element) => element.play()),
    );
    setAudioBlocked(results.some((result) => result.status === "rejected"));
  }

  const playersById = new Map(players.map((player) => [player.id, player]));
  const participants = [
    { id: selfId, muted: !micEnabled, connected: true },
    ...peers,
  ];

  return (
    <div className={styles.dock}>
      <div ref={audioContainerRef} hidden />

      {status !== "connected" ? (
        <Button
          aria-label={t("voice.join")}
          className={styles.joinButton}
          disabled={status === "connecting"}
          onClick={() => void join()}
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
      ) : (
        <div className={styles.panel} role="group" aria-label={t("voice.title")}>
          <ul className={styles.people} aria-label={t("voice.inCall")}>
            {participants.map((participant) => {
              const player = playersById.get(participant.id);
              const speaking = speakingIds.has(participant.id);
              const name = player?.name ?? "?";
              const label = !participant.connected
                ? `${name} · ${t("voice.connecting")}`
                : participant.muted
                  ? `${name} · ${t("voice.muted")}`
                  : name;

              return (
                <li
                  key={participant.id}
                  className={styles.person}
                  data-speaking={(speaking && participant.connected) || undefined}
                  data-muted={participant.muted || undefined}
                  data-connecting={!participant.connected || undefined}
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

          {audioBlocked ? (
            <Button
              aria-label={t("voice.enableAudio")}
              className={styles.iconButton}
              onClick={() => void unlockAudio()}
              title={t("voice.enableAudio")}
              type="button"
              variant="outline"
            >
              <Volume2 />
            </Button>
          ) : null}

          <Button
            aria-label={t(micEnabled ? "voice.mute" : "voice.unmute")}
            aria-pressed={!micEnabled}
            className={styles.iconButton}
            data-off={!micEnabled || undefined}
            onClick={toggleMic}
            title={t(micEnabled ? "voice.mute" : "voice.unmute")}
            type="button"
            variant="outline"
          >
            {micEnabled ? <Mic /> : <MicOff />}
          </Button>

          <Button
            aria-label={t("voice.leave")}
            className={styles.leaveButton}
            onClick={() => leave()}
            title={t("voice.leave")}
            type="button"
          >
            <PhoneOff />
          </Button>
        </div>
      )}
    </div>
  );
}
