import type { RealtimeChannel } from "@supabase/realtime-js";

import { getRealtimeClient } from "./room-channel";
import { readSupabaseRealtimeConfig } from "./room-channel-config";
import {
  importVoiceKey,
  signVoiceSignal,
  verifyVoiceSignal,
  VOICE_MAX_PEERS,
  VOICE_SIGNAL_EVENT,
  voiceChannelTopic,
  type SignedVoiceSignal,
  type VoiceSignal,
  type VoiceSignalType,
} from "./voice-protocol";

/**
 * Browser side of the peer-to-peer voice chat: every player in the call holds
 * one RTCPeerConnection to every other player (a mesh, fine for audio up to
 * six people). Offers, answers and ICE candidates travel as signed messages
 * over the room's Supabase channel; audio goes straight between browsers, or
 * through TURN when a network blocks direct connections.
 *
 * Who offers is settled with the "perfect negotiation" pattern: when two
 * peers offer at once, the polite one (the higher player id) gives way.
 */

export type VoicePeerState = { id: string; muted: boolean; connected: boolean };

export type VoiceMeshEvents = {
  onPeersChange: (peers: VoicePeerState[]) => void;
  onRemoteStream: (playerId: string, stream: MediaStream | null) => void;
  /** The call already has the maximum number of people. */
  onFull: () => void;
};

export type VoiceMeshOptions = {
  code: string;
  selfId: string;
  key: string;
  iceServers: RTCIceServer[];
  /** Null when the player only listens (no microphone). */
  stream: MediaStream | null;
  isMember: (playerId: string) => boolean;
  events: VoiceMeshEvents;
};

type Target = { id: string; session: string };

type Peer = Target & {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  muted: boolean;
  connected: boolean;
  candidates: RTCIceCandidateInit[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  failTimer: ReturnType<typeof setTimeout> | null;
};

/** Candidates are sent in small batches to keep the channel quiet. */
const CANDIDATE_BATCH_MS = 150;
/** How long a lost connection gets to recover before it is dropped. */
const LOST_PEER_GRACE_MS = 15_000;
/** The goodbye is signed ahead of time: a closing tab cannot wait for it. */
const BYE_REFRESH_MS = 20_000;
const SUBSCRIBE_TIMEOUT_MS = 10_000;

/** A call that is still leaving its channel delays the next one. */
let leavingChannel: Promise<unknown> | null = null;

const readMuted = (data: unknown) =>
  Boolean(data && typeof data === "object" && (data as { muted?: unknown }).muted);

function readDescription(data: unknown): RTCSessionDescriptionInit | null {
  const sdp = data && typeof data === "object" ? (data as { sdp?: unknown }).sdp : null;
  if (!sdp || typeof sdp !== "object") return null;
  const { type, sdp: text } = sdp as { type?: unknown; sdp?: unknown };
  if ((type !== "offer" && type !== "answer") || typeof text !== "string") return null;
  return { type, sdp: text };
}

function readCandidates(data: unknown): RTCIceCandidateInit[] {
  if (!Array.isArray(data)) return [];
  return data.filter(
    (candidate): candidate is RTCIceCandidateInit =>
      Boolean(candidate) &&
      typeof candidate === "object" &&
      typeof (candidate as { candidate?: unknown }).candidate === "string",
  );
}

export class VoiceMesh {
  private readonly session = crypto.randomUUID();
  private readonly peers = new Map<string, Peer>();
  private channel: RealtimeChannel | null = null;
  private key: CryptoKey | null = null;
  private queue: Promise<void> = Promise.resolve();
  private bye: SignedVoiceSignal | null = null;
  private byeTimer: ReturnType<typeof setInterval> | null = null;
  private muted: boolean;
  private closed = false;

  constructor(private readonly options: VoiceMeshOptions) {
    this.muted = options.stream === null;
  }

  /** Joins the call; resolves once this page can hear and be heard. */
  async start() {
    this.key = await importVoiceKey(this.options.key);
    if (leavingChannel) await leavingChannel;

    const realtime = getRealtimeClient();
    if (!realtime) throw new Error("Realtime channel unavailable");
    if (this.closed) return;

    const channel = realtime.channel(voiceChannelTopic(this.options.code), {
      config: { broadcast: { self: false } },
    });
    this.channel = channel;

    channel.on("broadcast", { event: VOICE_SIGNAL_EVENT }, ({ payload }) => {
      // One at a time and in order: an offer must land before its candidates.
      this.queue = this.queue
        .then(() => this.receive(payload))
        .catch((error: unknown) => console.warn("[voice] signal failed", error));
    });

    void this.refreshBye();
    this.byeTimer = setInterval(() => void this.refreshBye(), BYE_REFRESH_MS);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Voice channel timed out"));
      }, SUBSCRIBE_TIMEOUT_MS);

      channel.subscribe((state) => {
        if (this.closed) return;
        if (state === "SUBSCRIBED") {
          // Also after a reconnect: whoever lost us connects again.
          void this.send("hello", null, { muted: this.muted });
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        } else if (!settled && state !== "CLOSED") {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Voice channel ${state}`));
        }
      });
    });
  }

  setMuted(muted: boolean) {
    if (!this.options.stream) return;
    this.muted = muted;
    for (const track of this.options.stream.getAudioTracks()) track.enabled = !muted;
    void this.send("state", null, { muted });
  }

  /** Drops peers who are no longer players of the room. */
  syncMembers() {
    for (const peer of [...this.peers.values()]) {
      if (!this.options.isMember(peer.id)) this.closePeer(peer);
    }
  }

  /**
   * Leaves the call. Synchronous, so it also works while the tab closes: the
   * browser drops the websocket first then, so the goodbye goes as a
   * keepalive request that outlives the page.
   */
  stop({ unloading = false } = {}) {
    if (this.closed) return;
    this.closed = true;
    if (this.byeTimer) clearInterval(this.byeTimer);

    const channel = this.channel;
    const realtime = getRealtimeClient();
    this.channel = null;

    if (this.bye && unloading) {
      this.sendKeepalive(this.bye);
    } else if (channel && this.bye) {
      void channel
        .send({ type: "broadcast", event: VOICE_SIGNAL_EVENT, payload: this.bye })
        .catch(() => undefined);
    }
    for (const peer of [...this.peers.values()]) this.closePeer(peer, false);

    if (channel && realtime) {
      const removal: Promise<unknown> = realtime
        .removeChannel(channel)
        .catch(() => undefined)
        .finally(() => {
          if (leavingChannel === removal) leavingChannel = null;
        });
      leavingChannel = removal;
    }
  }

  private sign(type: VoiceSignalType, to: Target | null, data: unknown) {
    if (!this.key) return Promise.resolve(null);
    const signal: VoiceSignal = {
      from: this.options.selfId,
      session: this.session,
      to: to?.id ?? null,
      toSession: to?.session ?? null,
      type,
      data,
      ts: Date.now(),
    };
    return signVoiceSignal(this.key, signal);
  }

  private sendKeepalive(payload: SignedVoiceSignal) {
    const config = readSupabaseRealtimeConfig();
    if (!config) return;
    void fetch(`${config.url}/realtime/v1/api/broadcast`, {
      method: "POST",
      keepalive: true,
      headers: { apikey: config.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            topic: voiceChannelTopic(this.options.code),
            event: VOICE_SIGNAL_EVENT,
            payload,
          },
        ],
      }),
    }).catch(() => undefined);
  }

  private async refreshBye() {
    this.bye = await this.sign("bye", null, null);
  }

  private async send(type: VoiceSignalType, to: Target | null, data: unknown) {
    const payload = await this.sign(type, to, data);
    // Read after signing: the call may have ended in the meantime.
    const channel = this.channel;
    if (!channel || !payload) return;
    await channel.send({ type: "broadcast", event: VOICE_SIGNAL_EVENT, payload });
  }

  private async receive(payload: unknown) {
    if (this.closed || !this.key) return;

    const signal = await verifyVoiceSignal(this.key, payload);
    if (!signal || signal.from === this.options.selfId) return;
    if (
      signal.to !== null &&
      (signal.to !== this.options.selfId || signal.toSession !== this.session)
    ) {
      return;
    }
    // Signed by a room key, but the sender must still be a player right now.
    if (!this.options.isMember(signal.from)) return;

    const sender: Target = { id: signal.from, session: signal.session };
    let peer = this.peers.get(signal.from);

    if (peer && peer.session !== signal.session) {
      // A new page session (reload) replaces the old one; stragglers from an
      // old session are ignored.
      if (signal.type !== "hello") return;
      this.closePeer(peer);
      peer = undefined;
    }

    switch (signal.type) {
      case "hello": {
        if (peer) return;
        if (this.peers.size >= VOICE_MAX_PEERS) {
          await this.send("full", sender, null);
          return;
        }
        // Adding our track fires negotiationneeded, which sends the offer.
        this.createPeer(sender, readMuted(signal.data), true);
        return;
      }

      case "full": {
        if (this.peers.size === 0) this.options.events.onFull();
        return;
      }

      case "bye": {
        if (peer) this.closePeer(peer);
        return;
      }

      case "state": {
        if (!peer) return;
        peer.muted = readMuted(signal.data);
        this.emitPeers();
        return;
      }

      case "description": {
        const description = readDescription(signal.data);
        if (!description) return;

        if (!peer) {
          if (description.type !== "offer") return;
          if (this.peers.size >= VOICE_MAX_PEERS) {
            await this.send("full", sender, null);
            return;
          }
          peer = this.createPeer(sender, readMuted(signal.data), false);
        }
        peer.muted = readMuted(signal.data);
        await this.acceptDescription(peer, description);
        this.emitPeers();
        return;
      }

      case "candidates": {
        if (!peer) return;
        for (const candidate of readCandidates(signal.data)) {
          try {
            await peer.pc.addIceCandidate(candidate);
          } catch (error) {
            if (!peer.ignoreOffer) console.warn("[voice] candidate rejected", error);
          }
        }
        return;
      }
    }
  }

  private createPeer(target: Target, muted: boolean, initiator: boolean) {
    const pc = new RTCPeerConnection({ iceServers: this.options.iceServers });
    const peer: Peer = {
      ...target,
      pc,
      polite: this.options.selfId > target.id,
      makingOffer: false,
      ignoreOffer: false,
      muted,
      connected: false,
      candidates: [],
      flushTimer: null,
      failTimer: null,
    };
    this.peers.set(target.id, peer);

    const stream = this.options.stream;
    const track = stream?.getAudioTracks()[0];
    if (stream && track) {
      pc.addTrack(track, stream);
    } else if (initiator) {
      // Listening only: still offer a line to receive the other's audio.
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        await this.sendDescription(peer);
      } catch (error) {
        console.warn("[voice] offer failed", error);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      peer.candidates.push(candidate.toJSON());
      peer.flushTimer ??= setTimeout(() => {
        peer.flushTimer = null;
        const batch = peer.candidates.splice(0);
        if (batch.length > 0 && this.peers.get(peer.id) === peer) {
          void this.send("candidates", peer, batch);
        }
      }, CANDIDATE_BATCH_MS);
    };

    pc.ontrack = ({ streams, track: remoteTrack }) => {
      this.options.events.onRemoteStream(
        peer.id,
        streams[0] ?? new MediaStream([remoteTrack]),
      );
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      peer.connected = state === "connected";

      if (state === "connected" && peer.failTimer) {
        clearTimeout(peer.failTimer);
        peer.failTimer = null;
      }
      // One side restarts ICE so both do not offer at once.
      if (state === "failed" && !peer.polite) pc.restartIce();
      if (state === "disconnected" || state === "failed") {
        // Gone without a goodbye (lost network, killed tab) unless it heals.
        peer.failTimer ??= setTimeout(() => {
          peer.failTimer = null;
          if (this.peers.get(peer.id) !== peer || peer.connected) return;
          this.closePeer(peer);
          // Whoever is still around answers the hello with a fresh offer.
          void this.send("hello", null, { muted: this.muted });
        }, LOST_PEER_GRACE_MS);
      }
      this.emitPeers();
    };

    this.emitPeers();
    return peer;
  }

  private async acceptDescription(
    peer: Peer,
    description: RTCSessionDescriptionInit,
  ) {
    const { pc } = peer;
    const collision =
      description.type === "offer" &&
      (peer.makingOffer || pc.signalingState !== "stable");

    peer.ignoreOffer = !peer.polite && collision;
    if (peer.ignoreOffer) return;

    // A polite peer's own pending offer is rolled back implicitly.
    await pc.setRemoteDescription(description);
    if (description.type === "offer") {
      await pc.setLocalDescription();
      await this.sendDescription(peer);
    }
  }

  private async sendDescription(peer: Peer) {
    const description = peer.pc.localDescription;
    if (!description) return;
    await this.send("description", peer, {
      sdp: { type: description.type, sdp: description.sdp },
      muted: this.muted,
    });
  }

  private closePeer(peer: Peer, notify = true) {
    if (peer.flushTimer) clearTimeout(peer.flushTimer);
    if (peer.failTimer) clearTimeout(peer.failTimer);
    peer.pc.onnegotiationneeded = null;
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();

    if (this.peers.get(peer.id) === peer) this.peers.delete(peer.id);
    this.options.events.onRemoteStream(peer.id, null);
    if (notify) this.emitPeers();
  }

  private emitPeers() {
    if (this.closed) return;
    this.options.events.onPeersChange(
      [...this.peers.values()].map(({ id, muted, connected }) => ({
        id,
        muted,
        connected,
      })),
    );
  }
}
