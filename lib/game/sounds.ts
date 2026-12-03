"use client";

const SOUND_PREFERENCE_KEY = "jogastop:sounds";
const SOUND_PREFERENCE_EVENT = "stop-sound-preference";

export type GameSound = "start" | "tick" | "stop" | "message" | "nudge";

/**
 * Recorded sounds live in public/sounds/<name>.mp3. A missing file falls back
 * to the synthesised tone below, so files can be added one at a time.
 */
const SOUND_FILES: Record<GameSound, string> = {
  start: "/sounds/start.mp3",
  tick: "/sounds/tick.mp3",
  stop: "/sounds/stop.mp3",
  message: "/sounds/message.mp3",
  nudge: "/sounds/nudge.mp3",
};
const SOUND_VOLUME: Record<GameSound, number> = {
  start: 0.8,
  tick: 0.5,
  stop: 0.9,
  message: 0.6,
  nudge: 0.9,
};

let audioContext: AudioContext | null = null;
/** undefined: not loaded yet; null: no file (use the synthesised tone). */
const soundBuffers = new Map<GameSound, Promise<AudioBuffer | null>>();

function getAudioContext() {
  audioContext ??= new AudioContext();
  return audioContext;
}

export function areGameSoundsEnabled() {
  if (typeof window === "undefined") return true;
  return window.localStorage.getItem(SOUND_PREFERENCE_KEY) !== "off";
}

export function setGameSoundsEnabled(enabled: boolean) {
  window.localStorage.setItem(SOUND_PREFERENCE_KEY, enabled ? "on" : "off");
  window.dispatchEvent(
    new CustomEvent<boolean>(SOUND_PREFERENCE_EVENT, { detail: enabled }),
  );
  if (enabled) void unlockGameAudio();
}

export function subscribeToSoundPreference(listener: (enabled: boolean) => void) {
  const handlePreference = (event: Event) => {
    listener((event as CustomEvent<boolean>).detail);
  };
  window.addEventListener(SOUND_PREFERENCE_EVENT, handlePreference);
  return () => window.removeEventListener(SOUND_PREFERENCE_EVENT, handlePreference);
}

export async function unlockGameAudio() {
  if (!areGameSoundsEnabled()) return;
  const context = getAudioContext();
  if (context.state === "suspended") await context.resume();
  // Fetch the recordings early so the first STOP is not late.
  for (const sound of Object.keys(SOUND_FILES) as GameSound[]) {
    void loadSoundBuffer(context, sound);
  }
}

function loadSoundBuffer(context: AudioContext, sound: GameSound) {
  let buffer = soundBuffers.get(sound);
  if (!buffer) {
    buffer = fetch(SOUND_FILES[sound])
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .then((data) => (data ? context.decodeAudioData(data) : null))
      .catch(() => null);
    soundBuffers.set(sound, buffer);
  }
  return buffer;
}

function playBuffer(context: AudioContext, buffer: AudioBuffer, sound: GameSound) {
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = SOUND_VOLUME[sound];
  source.connect(gain);
  gain.connect(context.destination);
  source.start();
}

function tone(
  context: AudioContext,
  frequency: number,
  startsIn: number,
  duration: number,
  volume: number,
  type: OscillatorType = "sine",
) {
  const startsAt = context.currentTime + startsIn;
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, startsAt);
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(volume, startsAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);
}

function scheduleTone(context: AudioContext, sound: GameSound) {
  if (sound === "message") {
    tone(context, 987.77, 0, 0.09, 0.06);
    tone(context, 1318.51, 0.08, 0.14, 0.06);
    return;
  }

  if (sound === "nudge") {
    tone(context, 659.25, 0, 0.12, 0.1, "triangle");
    tone(context, 659.25, 0.18, 0.12, 0.1, "triangle");
    tone(context, 987.77, 0.36, 0.22, 0.11, "triangle");
    return;
  }

  if (sound === "tick") {
    tone(context, 880, 0, 0.08, 0.07, "square");
    return;
  }

  if (sound === "start") {
    tone(context, 523.25, 0, 0.15, 0.08);
    tone(context, 659.25, 0.13, 0.15, 0.08);
    tone(context, 783.99, 0.26, 0.24, 0.1);
    return;
  }

  tone(context, 783.99, 0, 0.16, 0.11, "square");
  tone(context, 523.25, 0.13, 0.18, 0.1, "square");
  tone(context, 329.63, 0.28, 0.32, 0.11, "square");
}

async function scheduleSound(context: AudioContext, sound: GameSound) {
  const buffer = await loadSoundBuffer(context, sound);
  if (buffer) playBuffer(context, buffer, sound);
  else scheduleTone(context, sound);
}

export function playGameSound(sound: GameSound) {
  if (!areGameSoundsEnabled()) return;

  const context = getAudioContext();
  if (context.state === "running") {
    void scheduleSound(context, sound);
    return;
  }

  void context.resume().then(() => scheduleSound(context, sound)).catch(() => {
    // Browsers may block audio until the player interacts with the page.
  });
}
