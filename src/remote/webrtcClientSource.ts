import type { IQSource, IqChunkCallback } from '../sdr/iqSource';
import type { DeviceInfo, DirectSamplingMode } from '../types/sdr';
import { PeerJsSignalingClient } from './peerJsSignaling';
import {
  DEFAULT_ICE_SERVERS,
  DEFAULT_PEERJS_SERVER,
  decodeManualSignalBlob,
  encodeManualSignalBlob,
  makeClientPeerId,
  parseJoinKey,
  unpackIqWireFrame,
  type IqWireEncoding,
  type PeerJsServerConfig,
  type RemoteCtrlMessage,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RemoteRole,
} from './remoteProtocol';

export interface RemoteLinkStats {
  mbps: number;
  rttMs: number | null;
  droppedPackets: number;
  encoding: IqWireEncoding;
  connectionState: RTCPeerConnectionState;
}

export interface WebRtcClientCallbacks {
  onHardwareState?: (hwState: RemoteHardwareState) => void;
  onRoleChange?: (role: RemoteRole) => void;
  onListenKeyChange?: (listenKey: string | null, roomId?: string) => void;
  onReaderCountChange?: (count: number) => void;
  onLinkStats?: (stats: RemoteLinkStats) => void;
  onDisconnected?: (reason: string) => void;
}

interface PendingRpc {
  resolve: (value: number | undefined) => void;
  reject: (err: Error) => void;
  timer: number;
}

export interface ManualClientOfferHandle {
  offerBlob: string;
  completeWithAnswer: (
    answerBlob: string,
    key: string,
    clientName: string,
    callbacks?: WebRtcClientCallbacks,
    onProgress?: (step: string) => void,
  ) => Promise<{ source: WebRtcIqSource; hwState: RemoteHardwareState }>;
  cancel: () => void;
}

/**
 * Drop-in `IQSource` backed by a remote WebSDR Host over WebRTC DataChannels.
 * Supports full Control mode (RPC hardware commands) and Read-Only mode (local VFO,
 * audio, waterfall, and all decoders inside the host's current passband).
 */
export class WebRtcIqSource implements IQSource {
  readonly info: DeviceInfo;
  private _roomId: string;
  private _role: RemoteRole;
  private _listenKey: string | null;
  private _readerCount: number;
  private _isStreaming = false;
  private readonly pc: RTCPeerConnection;
  private readonly ctrlDc: RTCDataChannel;
  private readonly iqDc: RTCDataChannel;
  private readonly signaling: PeerJsSignalingClient | null;
  private readonly callbacks: WebRtcClientCallbacks;
  private onChunk: IqChunkCallback | null = null;
  private onError: ((err: Error) => void) | null = null;
  private nextCmdId = 1;
  private pendingRpcs = new Map<number, PendingRpc>();
  private lastSeq: number | null = null;
  private droppedPackets = 0;
  private bytesWindow = 0;
  private encoding: IqWireEncoding;
  private rttMs: number | null = null;
  private statsTimer: number | null = null;
  private lastStatsMs = performance.now();
  private closed = false;

  private constructor(opts: {
    info: DeviceInfo;
    roomId: string;
    role: RemoteRole;
    listenKey: string | null;
    readerCount: number;
    encoding: IqWireEncoding;
    pc: RTCPeerConnection;
    ctrlDc: RTCDataChannel;
    iqDc: RTCDataChannel;
    signaling: PeerJsSignalingClient | null;
    callbacks: WebRtcClientCallbacks;
  }) {
    this.info = {
      ...opts.info,
      source: 'webrtc',
      name: `Remote · ${opts.info.name}`,
    };
    this._roomId = opts.roomId;
    this._role = opts.role;
    this._listenKey = opts.listenKey;
    this._readerCount = opts.readerCount;
    this.encoding = opts.encoding;
    this.pc = opts.pc;
    this.ctrlDc = opts.ctrlDc;
    this.iqDc = opts.iqDc;
    this.signaling = opts.signaling;
    this.callbacks = opts.callbacks;

    this.attachRuntimeHandlers();
  }

  get roomId(): string {
    return this._roomId;
  }

  get role(): RemoteRole {
    return this._role;
  }

  get listenKey(): string | null {
    return this._listenKey;
  }

  get readerCount(): number {
    return this._readerCount;
  }

  get isStreaming(): boolean {
    return this._isStreaming;
  }

  /** Connects to a WebSDR Host using a PeerJS Room Key (Control or Read-Only). */
  static async connectViaPeerJs(opts: {
    joinKey: string;
    clientName: string;
    server?: PeerJsServerConfig;
    callbacks?: WebRtcClientCallbacks;
    onProgress?: (step: string) => void;
  }): Promise<{ source: WebRtcIqSource; hwState: RemoteHardwareState }> {
    const parsed = parseJoinKey(opts.joinKey);
    if (!parsed) {
      throw new Error(
        'Invalid Room Key format. Expected "<room-phrase>:ctrl-..." or "<room-phrase>:rx-..."',
      );
    }

    const clientPeerId = makeClientPeerId();
    const connectionId = `dc_${Math.random().toString(36).slice(2, 10)}`;
    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
    const ctrlDc = pc.createDataChannel('ctrl', { ordered: true });
    const iqDc = pc.createDataChannel('iq', { ordered: false, maxRetransmits: 0 });
    iqDc.binaryType = 'arraybuffer';

    let remoteDescSet = false;
    const pendingCandidates: RTCIceCandidateInit[] = [];

    let sig: PeerJsSignalingClient | null = null;

    const cleanupOnFail = () => {
      try {
        sig?.close();
      } catch {
        // ignore
      }
      try {
        pc.close();
      } catch {
        // ignore
      }
    };

    try {
      opts.onProgress?.(`Connecting to PeerJS signaling (${(opts.server ?? DEFAULT_PEERJS_SERVER).host})…`);

      let answerResolve: ((sdp: RTCSessionDescriptionInit) => void) | null = null;
      let answerReject: ((err: Error) => void) | null = null;
      const answerPromise = new Promise<RTCSessionDescriptionInit>((res, rej) => {
        answerResolve = res;
        answerReject = rej;
      });

      sig = new PeerJsSignalingClient(
        clientPeerId,
        {
          onAnswer: (_from, payload) => {
            answerResolve?.(payload.sdp);
            answerResolve = null;
            answerReject = null;
          },
          onCandidate: (_from, payload) => {
            if (!payload.candidate) return;
            if (remoteDescSet) {
              void pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
            } else {
              pendingCandidates.push(payload.candidate);
            }
          },
          onError: (err) => {
            answerReject?.(new Error(err));
            answerResolve = null;
            answerReject = null;
          },
        },
        opts.server ?? DEFAULT_PEERJS_SERVER,
      );

      await sig.connect(false);

      pc.onicecandidate = (ev) => {
        if (ev.candidate && sig) {
          sig.sendCandidate(parsed.hostPeerId, {
            candidate: ev.candidate.toJSON(),
            type: 'data',
            connectionId,
          });
        }
      };

      opts.onProgress?.(`Calling host "${parsed.roomId}" via WebRTC…`);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sig.sendOffer(parsed.hostPeerId, {
        sdp: offer,
        type: 'data',
        connectionId,
        label: 'websdr',
        reliable: true,
        serialization: 'raw',
      });

      // Await Answer with 14s timeout
      const answerSdp = await Promise.race([
        answerPromise,
        new Promise<never>((_, rej) =>
          window.setTimeout(
            () => rej(new Error(`Timed out waiting for host "${parsed.roomId}". Is Server Mode running?`)),
            14_000,
          ),
        ),
      ]);

      opts.onProgress?.('Establishing P2P WebRTC / STUN tunnel…');
      await pc.setRemoteDescription(new RTCSessionDescription(answerSdp));
      remoteDescSet = true;
      for (const c of pendingCandidates) {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      }

      const welcome = await WebRtcIqSource.authenticateChannel(
        ctrlDc,
        parsed.fullKey,
        opts.clientName,
        opts.onProgress,
      );

      // Signaling is no longer needed once P2P channels are open
      sig.close();
      sig = null;

      const source = new WebRtcIqSource({
        info: welcome.deviceInfo,
        roomId: welcome.roomId,
        role: welcome.role,
        listenKey: welcome.role === 'control' ? (welcome.listenKey ?? null) : null,
        readerCount: welcome.role === 'control' ? (welcome.readerCount ?? 0) : 0,
        encoding: welcome.encoding,
        pc,
        ctrlDc,
        iqDc,
        signaling: null,
        callbacks: opts.callbacks ?? {},
      });
      return { source, hwState: welcome.hwState };
    } catch (err) {
      cleanupOnFail();
      throw err;
    }
  }

  /** Zero-Server fallback: creates a self-contained Offer blob to paste into the Host. */
  static async createManualOffer(): Promise<ManualClientOfferHandle> {
    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
    const ctrlDc = pc.createDataChannel('ctrl', { ordered: true });
    const iqDc = pc.createDataChannel('iq', { ordered: false, maxRetransmits: 0 });
    iqDc.binaryType = 'arraybuffer';

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = window.setTimeout(resolve, 3_500);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          window.clearTimeout(timer);
          resolve();
        }
      };
    });

    const sdp = pc.localDescription?.sdp;
    if (!sdp) {
      pc.close();
      throw new Error('Failed to create Zero-Server Offer SDP.');
    }

    return {
      offerBlob: encodeManualSignalBlob({ kind: 'offer', sdp }),
      completeWithAnswer: async (answerBlob, key, clientName, callbacks, onProgress) => {
        const parsed = decodeManualSignalBlob(answerBlob);
        if (!parsed || parsed.kind !== 'answer') {
          throw new Error('Invalid Zero-Server Answer code.');
        }
        onProgress?.('Establishing direct P2P WebRTC tunnel…');
        await pc.setRemoteDescription({ type: 'answer', sdp: parsed.sdp });
        const welcome = await WebRtcIqSource.authenticateChannel(
          ctrlDc,
          key.trim(),
          clientName,
          onProgress,
        );
        const source = new WebRtcIqSource({
          info: welcome.deviceInfo,
          roomId: welcome.roomId,
          role: welcome.role,
          listenKey: welcome.role === 'control' ? (welcome.listenKey ?? null) : null,
          readerCount: welcome.role === 'control' ? (welcome.readerCount ?? 0) : 0,
          encoding: welcome.encoding,
          pc,
          ctrlDc,
          iqDc,
          signaling: null,
          callbacks: callbacks ?? {},
        });
        return { source, hwState: welcome.hwState };
      },
      cancel: () => {
        try {
          pc.close();
        } catch {
          // ignore
        }
      },
    };
  }

  private static authenticateChannel(
    ctrlDc: RTCDataChannel,
    key: string,
    clientName: string,
    onProgress?: (step: string) => void,
  ): Promise<Extract<RemoteCtrlMessage, { type: 'welcome' }>> {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('WebRTC DataChannel handshake timed out (possible symmetric NAT / firewall).'));
      }, 14_000);

      const finish = (fn: () => void) => {
        window.clearTimeout(timeout);
        ctrlDc.onopen = null;
        ctrlDc.onmessage = null;
        ctrlDc.onerror = null;
        fn();
      };

      const sendAuth = () => {
        onProgress?.('Authenticating Room Key…');
        ctrlDc.send(
          JSON.stringify({
            type: 'auth',
            key,
            clientName: clientName.trim() || 'WebSDR Client',
          } satisfies RemoteCtrlMessage),
        );
      };

      ctrlDc.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: RemoteCtrlMessage;
        try {
          msg = JSON.parse(ev.data) as RemoteCtrlMessage;
        } catch {
          return;
        }
        if (msg.type === 'welcome') {
          onProgress?.(`Connected (${msg.role === 'control' ? 'Control' : 'Read-Only'})!`);
          finish(() => resolve(msg));
        } else if (msg.type === 'authError') {
          finish(() => reject(new Error(msg.reason)));
        }
      };

      ctrlDc.onerror = () => {
        finish(() => reject(new Error('WebRTC control channel error.')));
      };

      if (ctrlDc.readyState === 'open') {
        sendAuth();
      } else {
        ctrlDc.onopen = sendAuth;
      }
    });
  }

  private attachRuntimeHandlers(): void {
    this.ctrlDc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: RemoteCtrlMessage;
      try {
        msg = JSON.parse(ev.data) as RemoteCtrlMessage;
      } catch {
        return;
      }

      if (msg.type === 'hwState') {
        this.callbacks.onHardwareState?.(msg.hwState);
      } else if (msg.type === 'roleChanged') {
        this._role = msg.role;
        this._listenKey = msg.role === 'control' ? (msg.listenKey ?? null) : null;
        this._readerCount = msg.role === 'control' ? (msg.readerCount ?? 0) : 0;
        this.callbacks.onRoleChange?.(msg.role);
        this.callbacks.onListenKeyChange?.(this._listenKey, this._roomId);
        this.callbacks.onReaderCountChange?.(this._readerCount);
      } else if (msg.type === 'listenKeyUpdated') {
        if (this._role === 'control') {
          this._roomId = msg.roomId;
          this._listenKey = msg.listenKey;
          this.callbacks.onListenKeyChange?.(this._listenKey, this._roomId);
          if (typeof msg.readerCount === 'number') {
            this._readerCount = msg.readerCount;
            this.callbacks.onReaderCountChange?.(this._readerCount);
          }
        }
      } else if (msg.type === 'readerCount') {
        if (this._role === 'control') {
          this._readerCount = msg.count;
          this.callbacks.onReaderCountChange?.(msg.count);
        }
      } else if (msg.type === 'encodingChanged') {
        this.encoding = msg.encoding;
      } else if (msg.type === 'pong') {
        this.rttMs = Math.max(1, Math.round(performance.now() - msg.t));
      } else if (msg.type === 'cmdResult') {
        const pending = this.pendingRpcs.get(msg.id);
        if (pending) {
          this.pendingRpcs.delete(msg.id);
          window.clearTimeout(pending.timer);
          if (msg.ok) pending.resolve(msg.value);
          else pending.reject(new Error(msg.error ?? 'Host rejected hardware command'));
        }
      } else if (msg.type === 'kicked') {
        const err = new Error(msg.reason || 'Disconnected by host');
        this.onError?.(err);
        this.callbacks.onDisconnected?.(err.message);
        void this.close();
      }
    };

    this.iqDc.onmessage = (ev) => {
      if (!this._isStreaming || !this.onChunk) return;
      const data = ev.data;
      if (!(data instanceof ArrayBuffer)) return;
      this.bytesWindow += data.byteLength;
      const unpacked = unpackIqWireFrame(data);
      if (!unpacked) return;
      this.encoding = unpacked.encoding;
      if (this.lastSeq !== null) {
        const expected = (this.lastSeq + 1) >>> 0;
        const delta = (unpacked.seq - expected) >>> 0;
        if (delta > 0 && delta < 5_000) {
          this.droppedPackets += delta;
        }
      }
      this.lastSeq = unpacked.seq;
      this.onChunk(unpacked.rawU8Iq);
    };

    this.pc.onconnectionstatechange = () => {
      const st = this.pc.connectionState;
      if ((st === 'failed' || st === 'closed' || st === 'disconnected') && !this.closed) {
        this.callbacks.onDisconnected?.(`Remote WebRTC link ${st}`);
        if (st === 'failed' || st === 'closed') {
          this.onError?.(new Error(`Remote WebRTC link ${st}`));
        }
      }
    };

    this.lastStatsMs = performance.now();
    this.statsTimer = window.setInterval(() => {
      if (this.closed) return;
      const now = performance.now();
      const dtSec = Math.max(0.25, (now - this.lastStatsMs) / 1000);
      this.lastStatsMs = now;
      const mbps = Number(((this.bytesWindow * 8) / (dtSec * 1_000_000)).toFixed(2));
      this.bytesWindow = 0;

      if (this.ctrlDc.readyState === 'open') {
        try {
          this.ctrlDc.send(JSON.stringify({ type: 'ping', t: now } satisfies RemoteCtrlMessage));
        } catch {
          // ignore
        }
      }
      this.callbacks.onLinkStats?.({
        mbps,
        rttMs: this.rttMs,
        droppedPackets: this.droppedPackets,
        encoding: this.encoding,
        connectionState: this.pc.connectionState,
      });
    }, 1_000);
  }

  private sendHardwareCommand(op: RemoteHardwareOp, value: number | boolean): Promise<number | undefined> {
    if (this._role !== 'control') {
      return Promise.reject(
        new Error('Read-only remote session — hardware control requires a Control Key.'),
      );
    }
    if (this.ctrlDc.readyState !== 'open') {
      return Promise.reject(new Error('Remote WebRTC control channel is not open.'));
    }

    const id = this.nextCmdId++;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`Remote hardware command "${op}" timed out.`));
      }, 6_000);
      this.pendingRpcs.set(id, { resolve, reject, timer });
      this.ctrlDc.send(
        JSON.stringify({ type: 'cmd', id, op, value } satisfies RemoteCtrlMessage),
      );
    });
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    const actual = await this.sendHardwareCommand('setCenterFreq', freqHz);
    return actual ?? freqHz;
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    const actual = await this.sendHardwareCommand('setSampleRate', sampleRateHz);
    return actual ?? sampleRateHz;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    const actual = await this.sendHardwareCommand('setGain', gainTenthsDb);
    return actual ?? gainTenthsDb;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    await this.sendHardwareCommand('setAutoGain', enabled);
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    await this.sendHardwareCommand('setPpm', ppm);
  }

  async setDirectSampling(mode: DirectSamplingMode): Promise<void> {
    await this.sendHardwareCommand('setDirectSampling', mode);
  }

  async setBiasTee(enabled: boolean): Promise<void> {
    await this.sendHardwareCommand('setBiasTee', enabled);
  }

  /**
   * Asks the host to disconnect all Read-Only listeners and mint a brand-new Read-Only key
   * while keeping this Control session connected.
   */
  async rotateListenKeyAndKickReaders(kickReaders = true): Promise<number> {
    if (this._role !== 'control') {
      throw new Error('Only Control clients can kick readers or rotate the Read-Only key.');
    }
    if (this.ctrlDc.readyState !== 'open') {
      throw new Error('Remote WebRTC control channel is not open.');
    }
    const id = this.nextCmdId++;
    const kicked = await new Promise<number | undefined>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error('Rotate Read-Only key request timed out.'));
      }, 6_000);
      this.pendingRpcs.set(id, { resolve, reject, timer });
      this.ctrlDc.send(
        JSON.stringify({
          type: 'rotateListenKey',
          id,
          kickReaders,
        } satisfies RemoteCtrlMessage),
      );
    });
    return kicked ?? 0;
  }

  async startStreaming(onChunk: IqChunkCallback, onError?: (err: Error) => void): Promise<void> {
    this.onChunk = onChunk;
    this.onError = onError ?? null;
    this._isStreaming = true;
  }

  async stopStreaming(): Promise<void> {
    this._isStreaming = false;
    this.onChunk = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    this._isStreaming = false;
    this.onChunk = null;
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const p of this.pendingRpcs.values()) {
      window.clearTimeout(p.timer);
      p.reject(new Error('Remote connection closed.'));
    }
    this.pendingRpcs.clear();
    try {
      this.signaling?.close();
    } catch {
      // ignore
    }
    try {
      this.ctrlDc.close();
    } catch {
      // ignore
    }
    try {
      this.iqDc.close();
    } catch {
      // ignore
    }
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }
}
