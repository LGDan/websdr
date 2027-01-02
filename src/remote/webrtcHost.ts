import type { DeviceInfo } from '../types/sdr';
import {
  PeerJsSignalingClient,
  type PeerJsCandidatePayload,
  type PeerJsOfferPayload,
  type PeerJsSignalingState,
} from './peerJsSignaling';
import {
  DEFAULT_ICE_SERVERS,
  DEFAULT_PEERJS_SERVER,
  decodeManualSignalBlob,
  encodeManualSignalBlob,
  generateRoomCredentials,
  packIqWireFrame,
  rotateListenCredentials,
  verifyRoomKey,
  type IqWireEncoding,
  type PeerJsServerConfig,
  type RemoteCtrlMessage,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RemoteRole,
  type RoomCredentials,
} from './remoteProtocol';

export interface ConnectedPeerSummary {
  id: string;
  name: string;
  role: RemoteRole;
  authenticated: boolean;
  connectionState: RTCPeerConnectionState;
  mbps: number;
  droppedChunks: number;
  connectedAtMs: number;
}

export interface WebRtcHostStatus {
  signalingState: PeerJsSignalingState;
  signalingDetail: string | null;
  credentials: RoomCredentials;
  encoding: IqWireEncoding;
  wakeLockActive: boolean;
  totalUploadMbps: number;
  peers: ConnectedPeerSummary[];
}

export interface WebRtcHostCallbacks {
  getDeviceInfo: () => DeviceInfo | null;
  getHardwareState: () => RemoteHardwareState;
  onExecuteCommand: (
    op: RemoteHardwareOp,
    value: number | boolean,
    peer: ConnectedPeerSummary,
  ) => Promise<number | void>;
  onStatusChange: (status: WebRtcHostStatus) => void;
  onLog?: (msg: string) => void;
}

interface ManagedPeer {
  id: string;
  connectionId: string;
  name: string;
  role: RemoteRole;
  authenticated: boolean;
  pc: RTCPeerConnection;
  ctrlDc: RTCDataChannel | null;
  iqDc: RTCDataChannel | null;
  bytesWindow: number;
  mbps: number;
  droppedChunks: number;
  connectedAtMs: number;
  pendingCandidates: RTCIceCandidateInit[];
  remoteDescSet: boolean;
}

// Keep every WebRTC DataChannel binary message <= ~16 KB payload for 100% browser compatibility
const MAX_RAW_SLICE_BYTES = 16_000;
const PEER_BACKPRESSURE_LIMIT_BYTES = 512_000;

/**
 * Multi-client WebRTC SDR Host Server.
 * Registers a memorable PeerJS room (plus supports Zero-Server manual handshakes),
 * enforces Control vs. Read-Only keys, and fans out packed 8/6/4-bit IQ over
 * unreliable DataChannels with per-peer backpressure protection.
 */
export class WebRtcSdrHost {
  private credentials: RoomCredentials;
  private readonly callbacks: WebRtcHostCallbacks;
  private signaling: PeerJsSignalingClient | null = null;
  private signalingState: PeerJsSignalingState = 'disconnected';
  private signalingDetail: string | null = null;
  private serverConfig: PeerJsServerConfig = DEFAULT_PEERJS_SERVER;
  private encoding: IqWireEncoding = 8;
  private peers = new Map<string, ManagedPeer>();
  private seq = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastStatsMs = performance.now();
  private totalUploadMbps = 0;
  private wakeLockSentinel: { release: () => Promise<void> } | null = null;
  private wakeLockActive = false;

  constructor(callbacks: WebRtcHostCallbacks, initialCredentials?: RoomCredentials) {
    this.callbacks = callbacks;
    this.credentials = initialCredentials ?? generateRoomCredentials();
  }

  getCredentials(): RoomCredentials {
    return this.credentials;
  }

  getEncoding(): IqWireEncoding {
    return this.encoding;
  }

  async startSignaling(serverConfig: PeerJsServerConfig = DEFAULT_PEERJS_SERVER): Promise<void> {
    this.stopSignalingOnly();
    this.serverConfig = serverConfig;
    this.signaling = new PeerJsSignalingClient(
      this.credentials.hostPeerId,
      {
        onStateChange: (state, detail) => {
          this.signalingState = state;
          this.signalingDetail = detail ?? null;
          this.emitStatus();
        },
        onOffer: (fromPeerId, payload) => {
          void this.handleIncomingOffer(fromPeerId, payload);
        },
        onCandidate: (fromPeerId, payload) => {
          void this.handleIncomingCandidate(fromPeerId, payload);
        },
        onError: (err) => {
          this.callbacks.onLog?.(`Signaling: ${err}`);
        },
      },
      this.serverConfig,
    );

    this.startStatsLoop();
    void this.acquireWakeLock();
    this.emitStatus();
    await this.signaling.connect(true);
  }

  private stopSignalingOnly(): void {
    if (this.signaling) {
      this.signaling.close();
      this.signaling = null;
    }
  }

  async rotateCredentials(): Promise<RoomCredentials> {
    this.credentials = generateRoomCredentials();
    this.callbacks.onLog?.(`Rotated room keys → ${this.credentials.roomId}`);
    const readerCount = this.getReaderCount();
    for (const peer of this.peers.values()) {
      if (peer.authenticated && peer.role === 'control') {
        this.sendCtrl(peer, {
          type: 'listenKeyUpdated',
          listenKey: this.credentials.listenKey,
          roomId: this.credentials.roomId,
          readerCount,
        });
      }
    }
    if (this.signaling) {
      await this.startSignaling(this.serverConfig);
    } else {
      this.emitStatus();
    }
    return this.credentials;
  }

  /**
   * Rotates only the Read-Only key (preserving Room ID & Control access) and optionally
   * kicks all currently connected Read-Only listeners.
   */
  rotateListenKeyOnly(
    kickReaders = true,
    actorName = 'Host',
  ): { listenKey: string; kickedCount: number } {
    this.credentials = rotateListenCredentials(this.credentials);
    let kickedCount = 0;
    if (kickReaders) {
      for (const peer of Array.from(this.peers.values())) {
        if (peer.authenticated && peer.role === 'readonly') {
          kickedCount++;
          this.kickPeer(peer.id, 'Read-Only key rotated by controller');
        }
      }
    }
    const remainingReaders = kickReaders ? 0 : this.getReaderCount();
    for (const peer of this.peers.values()) {
      if (peer.authenticated && peer.role === 'control') {
        this.sendCtrl(peer, {
          type: 'listenKeyUpdated',
          listenKey: this.credentials.listenKey,
          roomId: this.credentials.roomId,
          readerCount: remainingReaders,
        });
      }
    }
    this.callbacks.onLog?.(
      kickReaders
        ? `${actorName} rotated Read-Only key & kicked ${kickedCount} listener${kickedCount === 1 ? '' : 's'}`
        : `${actorName} rotated Read-Only key`,
    );
    this.emitStatus();
    return { listenKey: this.credentials.listenKey, kickedCount };
  }

  private getReaderCount(): number {
    let count = 0;
    for (const peer of this.peers.values()) {
      if (peer.authenticated && peer.role === 'readonly') count++;
    }
    return count;
  }

  private broadcastReaderCount(): void {
    const count = this.getReaderCount();
    for (const peer of this.peers.values()) {
      if (peer.authenticated && peer.role === 'control') {
        this.sendCtrl(peer, { type: 'readerCount', count });
      }
    }
  }

  setEncoding(encoding: IqWireEncoding): void {
    this.encoding = encoding;
    for (const peer of this.peers.values()) {
      if (peer.authenticated) {
        this.sendCtrl(peer, { type: 'encodingChanged', encoding });
      }
    }
    this.emitStatus();
  }

  broadcastHardwareState(hwState?: RemoteHardwareState): void {
    const state = hwState ?? this.callbacks.getHardwareState();
    for (const peer of this.peers.values()) {
      if (peer.authenticated) {
        this.sendCtrl(peer, { type: 'hwState', hwState: state });
      }
    }
  }

  setPeerRole(peerId: string, role: RemoteRole): void {
    const peer = this.peers.get(peerId);
    if (!peer || !peer.authenticated) return;
    peer.role = role;
    const readerCount = this.getReaderCount();
    this.sendCtrl(peer, {
      type: 'roleChanged',
      role,
      ...(role === 'control' ? { listenKey: this.credentials.listenKey, readerCount } : {}),
    });
    this.broadcastReaderCount();
    this.callbacks.onLog?.(
      `${peer.name} role changed to ${role === 'control' ? 'CONTROL' : 'READ-ONLY'}`,
    );
    this.emitStatus();
  }

  kickPeer(peerId: string, reason = 'Disconnected by host'): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.sendCtrl(peer, { type: 'kicked', reason });
    globalThis.setTimeout(() => {
      this.removePeer(peerId);
    }, 80);
  }

  /**
   * Zero-Server fallback: accepts a client's pasted `WSDR1.` Offer blob,
   * gathers all local ICE candidates, and returns a `WSDR1.` Answer blob.
   */
  async acceptManualOffer(offerBlob: string): Promise<string> {
    const parsed = decodeManualSignalBlob(offerBlob);
    if (!parsed || parsed.kind !== 'offer') {
      throw new Error('Invalid Zero-Server Offer code.');
    }

    const peerId = `manual-${Math.random().toString(36).slice(2, 8)}`;
    const peer = this.createPeerRecord(peerId, peerId, false);
    this.startStatsLoop();
    void this.acquireWakeLock();

    await peer.pc.setRemoteDescription({ type: 'offer', sdp: parsed.sdp });
    peer.remoteDescSet = true;
    const answer = await peer.pc.createAnswer();
    await peer.pc.setLocalDescription(answer);

    // Wait for ICE gathering to finish (up to 3.5 s) so the answer blob is self-contained
    await new Promise<void>((resolve) => {
      if (peer.pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = globalThis.setTimeout(resolve, 3_500);
      peer.pc.onicegatheringstatechange = () => {
        if (peer.pc.iceGatheringState === 'complete') {
          globalThis.clearTimeout(timer);
          resolve();
        }
      };
    });

    const finalSdp = peer.pc.localDescription?.sdp;
    if (!finalSdp) throw new Error('Failed to generate WebRTC answer SDP.');
    this.callbacks.onLog?.(`Generated Zero-Server answer for ${peerId}`);
    return encodeManualSignalBlob({ kind: 'answer', sdp: finalSdp });
  }

  /** Fans out raw RTL-SDR u8 IQ bytes to all authenticated peers over their unreliable DataChannel. */
  broadcastIq(rawU8Iq: Uint8Array): void {
    // Quick exit if no authenticated peer has an open IQ channel
    let activeCount = 0;
    for (const p of this.peers.values()) {
      if (p.authenticated && p.iqDc && p.iqDc.readyState === 'open') {
        activeCount++;
      }
    }
    if (activeCount === 0) return;

    const total = rawU8Iq.byteLength;
    for (let off = 0; off < total; off += MAX_RAW_SLICE_BYTES) {
      const end = Math.min(total, off + MAX_RAW_SLICE_BYTES);
      const slice = rawU8Iq.subarray(off, end);
      const seq = (this.seq = (this.seq + 1) >>> 0);
      const wire = packIqWireFrame(slice, seq, this.encoding);

      for (const p of this.peers.values()) {
        if (!p.authenticated || !p.iqDc || p.iqDc.readyState !== 'open') continue;
        if (p.iqDc.bufferedAmount > PEER_BACKPRESSURE_LIMIT_BYTES) {
          p.droppedChunks++;
          continue;
        }
        try {
          p.iqDc.send(wire);
          p.bytesWindow += wire.byteLength;
        } catch {
          p.droppedChunks++;
        }
      }
    }
  }

  private createPeerRecord(
    peerId: string,
    connectionId: string,
    useSignalingTrickle: boolean,
  ): ManagedPeer {
    // Clean up any stale peer with the same ID
    if (this.peers.has(peerId)) {
      this.removePeer(peerId);
    }

    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
    const peer: ManagedPeer = {
      id: peerId,
      connectionId,
      name: `Client ${peerId.slice(-4)}`,
      role: 'readonly',
      authenticated: false,
      pc,
      ctrlDc: null,
      iqDc: null,
      bytesWindow: 0,
      mbps: 0,
      droppedChunks: 0,
      connectedAtMs: Date.now(),
      pendingCandidates: [],
      remoteDescSet: false,
    };
    this.peers.set(peerId, peer);

    if (useSignalingTrickle) {
      pc.onicecandidate = (ev) => {
        if (ev.candidate && this.signaling) {
          const candObj =
            typeof ev.candidate.toJSON === 'function' ? ev.candidate.toJSON() : ev.candidate;
          this.signaling.sendCandidate(peerId, {
            candidate: candObj,
            type: 'data',
            connectionId,
          });
        }
      };
    }

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        this.callbacks.onLog?.(`${peer.name} ${st}`);
        if (st === 'failed' || st === 'closed') {
          this.removePeer(peerId);
          return;
        }
      }
      this.emitStatus();
    };

    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      if (dc.label === 'ctrl') {
        peer.ctrlDc = dc;
        dc.onmessage = (mEv) => {
          if (typeof mEv.data === 'string') {
            void this.handleCtrlMessage(peer, mEv.data);
          }
        };
        dc.onclose = () => {
          this.removePeer(peerId);
        };
      } else if (dc.label === 'iq') {
        dc.binaryType = 'arraybuffer';
        peer.iqDc = dc;
      }
    };

    this.emitStatus();
    return peer;
  }

  private async handleIncomingOffer(
    fromPeerId: string,
    payload: PeerJsOfferPayload,
  ): Promise<void> {
    try {
      const peer = this.createPeerRecord(fromPeerId, payload.connectionId, true);
      const remoteDesc =
        typeof RTCSessionDescription !== 'undefined'
          ? new RTCSessionDescription(payload.sdp)
          : payload.sdp;
      await peer.pc.setRemoteDescription(remoteDesc);
      peer.remoteDescSet = true;
      for (const cand of peer.pendingCandidates) {
        const c = typeof RTCIceCandidate !== 'undefined' ? new RTCIceCandidate(cand) : cand;
        await peer.pc.addIceCandidate(c);
      }
      peer.pendingCandidates = [];

      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const answerSdp: RTCSessionDescriptionInit = {
        type: answer.type,
        sdp: peer.pc.localDescription?.sdp ?? answer.sdp,
      };
      this.signaling?.sendAnswer(fromPeerId, {
        sdp: answerSdp,
        type: 'data',
        connectionId: payload.connectionId,
      });
      this.callbacks.onLog?.(`Handshake started with ${fromPeerId.slice(-6)}`);
    } catch (err) {
      this.callbacks.onLog?.(
        `Offer handling failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.removePeer(fromPeerId);
    }
  }

  private async handleIncomingCandidate(
    fromPeerId: string,
    payload: PeerJsCandidatePayload,
  ): Promise<void> {
    const peer = this.peers.get(fromPeerId);
    if (!peer || !payload.candidate) return;
    try {
      if (peer.remoteDescSet) {
        const c =
          typeof RTCIceCandidate !== 'undefined'
            ? new RTCIceCandidate(payload.candidate)
            : payload.candidate;
        await peer.pc.addIceCandidate(c);
      } else {
        peer.pendingCandidates.push(payload.candidate);
      }
    } catch {
      // ignore stale ICE candidate
    }
  }

  private async handleCtrlMessage(peer: ManagedPeer, rawJson: string): Promise<void> {
    let msg: RemoteCtrlMessage;
    try {
      msg = JSON.parse(rawJson) as RemoteCtrlMessage;
    } catch {
      return;
    }

    if (msg.type === 'auth') {
      const role = verifyRoomKey(this.credentials, msg.key);
      if (!role) {
        this.sendCtrl(peer, { type: 'authError', reason: 'Invalid Control or Read-Only Key.' });
        this.callbacks.onLog?.(`Rejected invalid key from ${peer.id.slice(-6)}`);
        globalThis.setTimeout(() => this.removePeer(peer.id), 150);
        return;
      }
      const dev = this.callbacks.getDeviceInfo();
      if (!dev) {
        this.sendCtrl(peer, {
          type: 'authError',
          reason: 'Host has no SDR or Simulator connected yet.',
        });
        globalThis.setTimeout(() => this.removePeer(peer.id), 150);
        return;
      }
      peer.authenticated = true;
      peer.role = role;
      peer.name = (msg.clientName || `Client ${peer.id.slice(-4)}`).trim().slice(0, 28);
      this.sendCtrl(peer, {
        type: 'welcome',
        role,
        roomId: this.credentials.roomId,
        deviceInfo: dev,
        hwState: this.callbacks.getHardwareState(),
        encoding: this.encoding,
        ...(role === 'control'
          ? { listenKey: this.credentials.listenKey, readerCount: this.getReaderCount() }
          : {}),
      });
      if (role === 'readonly') {
        this.broadcastReaderCount();
      }
      this.callbacks.onLog?.(
        `${peer.name} joined (${role === 'control' ? 'CONTROL' : 'READ-ONLY'})`,
      );
      this.emitStatus();
      return;
    }

    if (!peer.authenticated) return;

    if (msg.type === 'ping') {
      this.sendCtrl(peer, { type: 'pong', t: msg.t });
      return;
    }

    if (msg.type === 'rotateListenKey') {
      if (peer.role !== 'control') {
        this.sendCtrl(peer, {
          type: 'cmdResult',
          id: msg.id,
          ok: false,
          error: 'Only Control clients can kick readers or rotate the Read-Only key.',
        });
        return;
      }
      const { kickedCount } = this.rotateListenKeyOnly(msg.kickReaders, peer.name);
      this.sendCtrl(peer, {
        type: 'cmdResult',
        id: msg.id,
        ok: true,
        value: kickedCount,
      });
      return;
    }

    if (msg.type === 'cmd') {
      if (peer.role !== 'control') {
        this.sendCtrl(peer, {
          type: 'cmdResult',
          id: msg.id,
          ok: false,
          error: 'Read-only key cannot change host SDR hardware settings.',
        });
        return;
      }
      try {
        const resVal = await this.callbacks.onExecuteCommand(
          msg.op,
          msg.value,
          this.summarizePeer(peer),
        );
        this.sendCtrl(peer, {
          type: 'cmdResult',
          id: msg.id,
          ok: true,
          value: typeof resVal === 'number' ? resVal : undefined,
        });
        this.broadcastHardwareState();
      } catch (err) {
        this.sendCtrl(peer, {
          type: 'cmdResult',
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private sendCtrl(peer: ManagedPeer, msg: RemoteCtrlMessage): void {
    if (peer.ctrlDc && peer.ctrlDc.readyState === 'open') {
      try {
        peer.ctrlDc.send(JSON.stringify(msg));
      } catch {
        // ignore closed channel
      }
    }
  }

  private removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const wasReader = peer.authenticated && peer.role === 'readonly';
    this.peers.delete(peerId);
    try {
      peer.ctrlDc?.close();
    } catch {
      // ignore
    }
    try {
      peer.iqDc?.close();
    } catch {
      // ignore
    }
    try {
      peer.pc.close();
    } catch {
      // ignore
    }
    if (wasReader) {
      this.broadcastReaderCount();
    }
    this.emitStatus();
  }

  private startStatsLoop(): void {
    if (this.statsTimer !== null) return;
    this.lastStatsMs = performance.now();
    this.statsTimer = globalThis.setInterval(() => {
      const now = performance.now();
      const dtSec = Math.max(0.25, (now - this.lastStatsMs) / 1000);
      this.lastStatsMs = now;
      let total = 0;
      for (const peer of this.peers.values()) {
        const mbps = (peer.bytesWindow * 8) / (dtSec * 1_000_000);
        peer.mbps = Number(mbps.toFixed(2));
        peer.bytesWindow = 0;
        total += peer.mbps;
      }
      this.totalUploadMbps = Number(total.toFixed(2));
      this.emitStatus();
    }, 1_000);
  }

  private summarizePeer(p: ManagedPeer): ConnectedPeerSummary {
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      authenticated: p.authenticated,
      connectionState: p.pc.connectionState,
      mbps: p.mbps,
      droppedChunks: p.droppedChunks,
      connectedAtMs: p.connectedAtMs,
    };
  }

  getStatus(): WebRtcHostStatus {
    return {
      signalingState: this.signalingState,
      signalingDetail: this.signalingDetail,
      credentials: this.credentials,
      encoding: this.encoding,
      wakeLockActive: this.wakeLockActive,
      totalUploadMbps: this.totalUploadMbps,
      peers: Array.from(this.peers.values()).map((p) => this.summarizePeer(p)),
    };
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange(this.getStatus());
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      if (typeof navigator === 'undefined') return;
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
      };
      if (nav.wakeLock && !this.wakeLockSentinel) {
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
        this.wakeLockActive = true;
        this.emitStatus();
      }
    } catch {
      this.wakeLockActive = false;
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (this.wakeLockSentinel) {
      try {
        await this.wakeLockSentinel.release();
      } catch {
        // ignore
      }
      this.wakeLockSentinel = null;
    }
    this.wakeLockActive = false;
  }

  close(): void {
    this.stopSignalingOnly();
    if (this.statsTimer !== null) {
      globalThis.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }
    void this.releaseWakeLock();
    this.emitStatus();
  }
}
