import type { RealtimeChannel } from "@supabase/realtime-js";

import { getRealtimeClient } from "./room-channel";
import { readSupabaseRealtimeConfig } from "./room-channel-config";
import {
  importVoiceKey,
  signVoiceSignal,
  verifyVoiceSignal,
  VOICE_SIGNAL_EVENT,
  voiceChannelTopic,
  type SignedVoiceSignal,
  type VoiceSignal,
  type VoiceSignalType,
} from "./voice-protocol";

/**
 * Browser side of the peer-to-peer voice chat. Every player of the room is in
 * the call, listening; only those with the microphone on are connected to the
 * others. Two browsers hold an RTCPeerConnection only while at least one of
 * them is live (microphone on), so a room of twenty listeners with one
 * speaker is twenty connections, not a full mesh.
 *
 * Offers, answers and ICE candidates travel as signed messages over the
 * room's Supabase channel; audio goes straight between browsers, or through
 * TURN when a network blocks direct connections. When two peers offer at once
 * the "perfect negotiation" pattern settles it: the polite one (the higher
 * player id) gives way.
 */

export type VoiceMember = {
  id: string;
  muted: boolean;
  /** A connection to this member is needed but not up yet. */
  connecting: boolean;
};

export type VoiceMeshEvents = {
  onMembersChange: (members: VoiceMember[]) => void;
  onRemoteStream: (playerId: string, stream: MediaStream | null) => void;
};

export type VoiceMeshOptions = {
  code: string;
  selfId: string;
  key: string;
  iceServers: RTCIceServer[];
  isMember: (playerId: string) => boolean;
  events: VoiceMeshEvents;
};

type Target = { id: string; session: string };

type RosterEntry = { session: string; muted: boolean };

type Peer = Target & {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  connected: boolean;
  candidates: RTCIceCandidateInit[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  failTimer: ReturnType<typeof setTimeout> | null;
  lingerTimer: ReturnType<typeof setTimeout> | null;
};

/** Candidates are sent in small batches to keep the channel quiet. */
const CANDIDATE_BATCH_MS = 150;
/** How long a lost connection gets to recover before it is dropped. */
const LOST_PEER_GRACE_MS = 15_000;
/**
 * A connection nobody needs any more (both sides muted) is kept this long,
 * so a quick mute and unmute does not reconnect.
 */
const IDLE_LINK_LINGER_MS = 30_000;
/** The goodbye is signed ahead of time: a closing tab cannot wait for it. */
const BYE_REFRESH_MS = 20_000;
const SUBSCRIBE_TIMEOUT_MS = 10_000;

/** A call that is still leaving its channel delays the next one. */
let leavingChannel: Promise<unknown> | null = null;

/** Anything but an explicit `muted: false` counts as muted. */
const readMuted = (data: unknown) =>
  !data ||
  typeof data !== "object" ||
  (data as { muted?: unknown }).muted !== false;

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
  /** Everyone else in the call, connected to us or not. */
  private readonly roster = new Map<string, RosterEntry>();
  private readonly peers = new Map<string, Peer>();
  private channel: RealtimeChannel | null = null;
  private key: CryptoKey | null = null;
  private queue: Promise<void> = Promise.resolve();
  private bye: SignedVoiceSignal | null = null;
  private byeTimer: ReturnType<typeof setInterval> | null = null;
  private stream: MediaStream | null = null;
  private muted = true;
  private closed = false;

  constructor(private readonly options: VoiceMeshOptions) {}

  /** Microphone on and not muted. */
  private get live() {
    return this.stream !== null && !this.muted;
  }

  /** Joins the call as a listener; resolves once the channel is up. */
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
          // Also after a reconnect: everyone answers with their state.
          void this.send("hello", null, { muted: !this.live });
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

  /** Others in the call with the microphone on. */
  speakerCount() {
    let count = 0;
    for (const [id, entry] of this.roster) {
      if (!entry.muted && this.options.isMember(id)) count += 1;
    }
    return count;
  }

  /** Gives the call a microphone, which keeps the current mute state. */
  setMicrophone(stream: MediaStream) {
    if (this.closed) return;
    this.stream = stream;
    for (const track of stream.getAudioTracks()) track.enabled = !this.muted;
    for (const peer of this.peers.values()) this.attachMicrophone(peer);
  }

  setMuted(muted: boolean) {
    if (!this.stream || this.closed) return;
    this.muted = muted;
    for (const track of this.stream.getAudioTracks()) track.enabled = !muted;
    void this.send("state", null, { muted: !this.live });
    this.reconcile();
  }

  /** Drops people who are no longer players of the room. */
  syncMembers() {
    for (const id of [...this.roster.keys()]) {
      if (!this.options.isMember(id)) this.forget(id);
    }
    this.emitMembers();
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
    for (const peer of [...this.peers.values()]) this.closePeer(peer);
    this.roster.clear();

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
    const known = this.roster.get(signal.from);

    if (known && known.session !== signal.session) {
      // A new page session (reload) replaces the old one; stragglers from an
      // old session are ignored.
      if (signal.type !== "hello" && signal.type !== "state") return;
      this.forget(signal.from);
    }

    switch (signal.type) {
      case "hello": {
        this.remember(sender, readMuted(signal.data));
        // Tell the newcomer we are here; it has no other way to know.
        await this.send("state", sender, { muted: !this.live });
        this.reconcile();
        return;
      }

      case "state": {
        this.remember(sender, readMuted(signal.data));
        this.reconcile();
        return;
      }

      case "bye": {
        this.forget(signal.from);
        this.emitMembers();
        return;
      }

      case "description": {
        const description = readDescription(signal.data);
        if (!description) return;
        this.remember(sender, readMuted(signal.data));

        let peer = this.peers.get(signal.from);
        if (!peer) {
          if (description.type !== "offer") return;
          peer = this.createPeer(sender, false);
        }
        await this.acceptDescription(peer, description);
        this.reconcile();
        return;
      }

      case "candidates": {
        const peer = this.peers.get(signal.from);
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

  private remember(target: Target, muted: boolean) {
    this.roster.set(target.id, { session: target.session, muted });
  }

  private forget(id: string) {
    this.roster.delete(id);
    const peer = this.peers.get(id);
    if (peer) this.closePeer(peer);
  }

  private linkNeeded(id: string) {
    const entry = this.roster.get(id);
    return entry !== undefined && (this.live || !entry.muted);
  }

  /**
   * Opens the connections someone live needs and lets the others go. The
   * live side offers; when both are live, the lower player id does.
   */
  private reconcile() {
    if (this.closed) return;

    for (const [id, entry] of this.roster) {
      const peer = this.peers.get(id);

      if (this.linkNeeded(id)) {
        if (peer?.lingerTimer) {
          clearTimeout(peer.lingerTimer);
          peer.lingerTimer = null;
        }
        if (!peer && this.live && (entry.muted || this.options.selfId < id)) {
          this.createPeer({ id, session: entry.session }, true);
        }
      } else if (peer && !peer.lingerTimer) {
        peer.lingerTimer = setTimeout(() => {
          peer.lingerTimer = null;
          if (this.peers.get(id) === peer && !this.linkNeeded(id)) {
            this.closePeer(peer);
            this.emitMembers();
          }
        }, IDLE_LINK_LINGER_MS);
      }
    }

    this.emitMembers();
  }

  /** Sends our microphone on a connection that does not carry it yet. */
  private attachMicrophone(peer: Peer) {
    const stream = this.stream;
    const track = stream?.getAudioTracks()[0];
    if (!stream || !track) return;
    if (peer.pc.getSenders().some((sender) => sender.track === track)) return;
    // Reuses the audio line the other side offered; fires negotiationneeded.
    peer.pc.addTrack(track, stream);
  }

  /**
   * Puts our microphone on the audio line of an offer we are answering, so
   * the answer already carries it and no second negotiation is needed.
   */
  private async answerWithMicrophone(peer: Peer) {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    const { pc } = peer;
    if (pc.getSenders().some((sender) => sender.track === track)) return;

    const line = pc
      .getTransceivers()
      .find(
        (transceiver) =>
          transceiver.receiver.track.kind === "audio" && !transceiver.sender.track,
      );
    if (!line) return;
    line.direction = "sendrecv";
    await line.sender.replaceTrack(track);
  }

  private createPeer(target: Target, initiator: boolean) {
    const pc = new RTCPeerConnection({ iceServers: this.options.iceServers });
    const peer: Peer = {
      ...target,
      pc,
      polite: this.options.selfId > target.id,
      makingOffer: false,
      ignoreOffer: false,
      connected: false,
      candidates: [],
      flushTimer: null,
      failTimer: null,
      lingerTimer: null,
    };
    this.peers.set(target.id, peer);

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

    // The answering side adds its microphone to the answer instead.
    if (initiator && this.stream) {
      this.attachMicrophone(peer);
    } else if (initiator) {
      // Listening only: still offer a line to receive the other's audio.
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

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
          const wanted = this.linkNeeded(peer.id);
          this.forget(peer.id);
          this.emitMembers();
          // Whoever is still around answers the hello and links up again.
          if (wanted) void this.send("hello", null, { muted: !this.live });
        }, LOST_PEER_GRACE_MS);
      }
      this.emitMembers();
    };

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
      await this.answerWithMicrophone(peer);
      await pc.setLocalDescription();
      await this.sendDescription(peer);
    }
  }

  private async sendDescription(peer: Peer) {
    const description = peer.pc.localDescription;
    if (!description) return;
    await this.send("description", peer, {
      sdp: { type: description.type, sdp: description.sdp },
      muted: !this.live,
    });
  }

  private closePeer(peer: Peer) {
    if (peer.flushTimer) clearTimeout(peer.flushTimer);
    if (peer.failTimer) clearTimeout(peer.failTimer);
    if (peer.lingerTimer) clearTimeout(peer.lingerTimer);
    peer.pc.onnegotiationneeded = null;
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();

    if (this.peers.get(peer.id) === peer) this.peers.delete(peer.id);
    this.options.events.onRemoteStream(peer.id, null);
  }

  private emitMembers() {
    if (this.closed) return;
    this.options.events.onMembersChange(
      [...this.roster.entries()].map(([id, entry]) => ({
        id,
        muted: entry.muted,
        connecting: this.linkNeeded(id) && !this.peers.get(id)?.connected,
      })),
    );
  }
}
