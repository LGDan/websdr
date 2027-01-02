import type { IQSource, IqChunkCallback } from '../sdr/iqSource';
import type { DeviceInfo, DirectSamplingMode } from '../types/sdr';
import {
  unpackIqWireFrame,
  type IqWireEncoding,
  type RemoteCtrlMessage,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RemoteRole,
} from './remoteProtocol';
import type { RemoteLinkStats, WebRtcClientCallbacks } from './webrtcClientSource';

interface PendingRpc {
  resolve: (value: number | undefined) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Normalizes user-entered LAN WebSocket addresses:
 * - "192.168.88.35" -> "ws://192.168.88.35:8080"
 * - "192.168.88.35:8080" -> "ws://192.168.88.35:8080"
 * - "ws://192.168.88.35:8080#room:ctrl-xxx" -> { url: "ws://192.168.88.35:8080", embeddedKey: "room:ctrl-xxx" }
 */
export function parseLanWsAddress(raw: string): { url: string; embeddedKey: string | null } | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  let embeddedKey: string | null = null;
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx >= 0) {
    const tail = trimmed.slice(hashIdx + 1).trim();
    if (tail) embeddedKey = tail;
    trimmed = trimmed.slice(0, hashIdx).trim();
  }

  if (!/^wss?:\/\//i.test(trimmed)) {
    // Strip http:// or https:// if pasted
    trimmed = trimmed.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    if (!/^wss?:\/\//i.test(trimmed)) {
      trimmed = `ws://${trimmed}`;
    }
  }

  try {
    const u = new URL(trimmed);
    if (!u.hostname) return null;
    if (!u.port && u.protocol === 'ws:' && (u.pathname === '/' || u.pathname === '')) {
      u.port = '8080';
    }
    return { url: u.toString().replace(/\/$/, ''), embeddedKey };
  } catch {
    return null;
  }
}

/**
 * Drop-in `IQSource` backed by a headless WebSDR Server's Direct LAN WebSocket (`--ws-port`).
 * Runs over raw kernel TCP (bypassing userspace WebRTC DTLS/SCTP congestion control) for
 * maximum Wi-Fi throughput & sub-10 ms latency on Raspberry Pi Zero 2 W LAN setups.
 */
export class LanWsIqSource implements IQSource {
  readonly info: DeviceInfo;
  private _roomId: string;
  private _role: RemoteRole;
  private _listenKey: string | null;
  private _readerCount: number;
  private _isStreaming = false;
  private readonly ws: WebSocket;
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
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastStatsMs = performance.now();
  private closed = false;

  private constructor(opts: {
    info: DeviceInfo;
    roomId: string;
    role: RemoteRole;
    listenKey: string | null;
    readerCount: number;
    encoding: IqWireEncoding;
    ws: WebSocket;
    callbacks: WebRtcClientCallbacks;
  }) {
    this.info = {
      ...opts.info,
      source: 'webrtc',
      name: `LAN · ${opts.info.name}`,
    };
    this._roomId = opts.roomId;
    this._role = opts.role;
    this._listenKey = opts.listenKey;
    this._readerCount = opts.readerCount;
    this.encoding = opts.encoding;
    this.ws = opts.ws;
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

  static async connect(opts: {
    wsUrl: string;
    joinKey: string;
    clientName: string;
    callbacks?: WebRtcClientCallbacks;
    onProgress?: (step: string) => void;
  }): Promise<{ source: LanWsIqSource; hwState: RemoteHardwareState }> {
    const parsedAddr = parseLanWsAddress(opts.wsUrl);
    if (!parsedAddr) {
      throw new Error('Invalid LAN WebSocket address (example: ws://192.168.88.35:8080).');
    }
    const keyToUse = (opts.joinKey.trim() || parsedAddr.embeddedKey || '').trim();
    if (!keyToUse) {
      throw new Error('Enter the host Control or Read-Only Key.');
    }

    if (
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      parsedAddr.url.startsWith('ws://')
    ) {
      throw new Error(
        `Browser blocks insecure ws:// from an https:// page. Open WebSDR on http://localhost (or use wss:// behind a TLS proxy), or connect via the PeerJS WebRTC tab.`,
      );
    }

    opts.onProgress?.(`Opening Direct LAN WebSocket to ${parsedAddr.url}…`);

    let ws: WebSocket;
    try {
      ws = new WebSocket(parsedAddr.url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      throw new Error(
        `Failed to open WebSocket (${parsedAddr.url}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = globalThis.setTimeout(() => {
          reject(
            new Error(
              `Timed out connecting to ${parsedAddr.url}. Is websdr-server running with --ws-port?`,
            ),
          );
        }, 7_000);
        ws.onopen = () => {
          globalThis.clearTimeout(timer);
          resolve();
        };
        ws.onerror = () => {
          globalThis.clearTimeout(timer);
          reject(
            new Error(
              `Could not connect to ${parsedAddr.url}. Check the Pi IP/port and firewall.`,
            ),
          );
        };
      });

      opts.onProgress?.('Authenticating Control / Read-Only key…');
      const welcome = await new Promise<{
        role: RemoteRole;
        roomId: string;
        deviceInfo: DeviceInfo;
        hwState: RemoteHardwareState;
        encoding: IqWireEncoding;
        listenKey: string | null;
        readerCount: number;
      }>((resolve, reject) => {
        const timer = globalThis.setTimeout(() => {
          reject(new Error('Host did not respond to authentication handshake.'));
        }, 8_000);

        ws.onmessage = (ev) => {
          if (typeof ev.data !== 'string') return;
          let msg: RemoteCtrlMessage;
          try {
            msg = JSON.parse(ev.data) as RemoteCtrlMessage;
          } catch {
            return;
          }
          if (msg.type === 'welcome') {
            globalThis.clearTimeout(timer);
            resolve({
              role: msg.role,
              roomId: msg.roomId,
              deviceInfo: msg.deviceInfo,
              hwState: msg.hwState,
              encoding: msg.encoding,
              listenKey: msg.listenKey ?? null,
              readerCount: msg.readerCount ?? 0,
            });
          } else if (msg.type === 'authError') {
            globalThis.clearTimeout(timer);
            reject(new Error(msg.reason));
          }
        };

        ws.onclose = () => {
          globalThis.clearTimeout(timer);
          reject(new Error('LAN WebSocket closed during authentication.'));
        };

        ws.send(
          JSON.stringify({
            type: 'auth',
            key: keyToUse,
            clientName: opts.clientName || 'WebSDR Client',
          } satisfies RemoteCtrlMessage),
        );
      });

      const source = new LanWsIqSource({
        info: welcome.deviceInfo,
        roomId: welcome.roomId,
        role: welcome.role,
        listenKey: welcome.listenKey,
        readerCount: welcome.readerCount,
        encoding: welcome.encoding,
        ws,
        callbacks: opts.callbacks ?? {},
      });

      return { source, hwState: welcome.hwState };
    } catch (err) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private attachRuntimeHandlers(): void {
    this.ws.binaryType = 'arraybuffer';
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.handleCtrlJson(ev.data);
        return;
      }
      if (!this._isStreaming || !this.onChunk) return;
      if (ev.data instanceof ArrayBuffer) {
        this.handleBinaryIq(ev.data);
      } else if (ev.data instanceof Blob) {
        void ev.data.arrayBuffer().then((ab) => {
          if (this._isStreaming && this.onChunk) this.handleBinaryIq(ab);
        });
      }
    };

    this.ws.onclose = () => {
      if (!this.closed) {
        this._isStreaming = false;
        this.callbacks.onDisconnected?.('LAN WebSocket connection closed');
        this.onError?.(new Error('LAN WebSocket connection closed'));
      }
    };

    this.ws.onerror = () => {
      if (!this.closed) {
        this.callbacks.onDisconnected?.('LAN WebSocket error');
      }
    };

    this.lastStatsMs = performance.now();
    this.statsTimer = globalThis.setInterval(() => {
      const now = performance.now();
      const dtSec = Math.max(0.25, (now - this.lastStatsMs) / 1000);
      this.lastStatsMs = now;
      const mbps = Number(((this.bytesWindow * 8) / (dtSec * 1_000_000)).toFixed(2));
      this.bytesWindow = 0;

      if (this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', t: Date.now() } satisfies RemoteCtrlMessage));
        } catch {
          // ignore
        }
      }

      const stats: RemoteLinkStats = {
        mbps,
        rttMs: this.rttMs,
        droppedPackets: this.droppedPackets,
        encoding: this.encoding,
        connectionState: this.ws.readyState === WebSocket.OPEN ? 'connected' : 'disconnected',
      };
      this.callbacks.onLinkStats?.(stats);
    }, 1_000);
  }

  private handleBinaryIq(buf: ArrayBuffer): void {
    this.bytesWindow += buf.byteLength;
    const frame = unpackIqWireFrame(buf);
    if (!frame) return;
    this.encoding = frame.encoding;
    if (this.lastSeq !== null) {
      const gap = (frame.seq - this.lastSeq - 1) >>> 0;
      if (gap > 0 && gap < 10_000) {
        this.droppedPackets += gap;
      }
    }
    this.lastSeq = frame.seq;
    this.onChunk?.(frame.rawU8Iq);
  }

  private handleCtrlJson(raw: string): void {
    let msg: RemoteCtrlMessage;
    try {
      msg = JSON.parse(raw) as RemoteCtrlMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'hwState':
        this.callbacks.onHardwareState?.(msg.hwState);
        break;
      case 'roleChanged':
        this._role = msg.role;
        this._listenKey = msg.role === 'control' ? (msg.listenKey ?? this._listenKey) : null;
        if (typeof msg.readerCount === 'number') {
          this._readerCount = msg.readerCount;
          this.callbacks.onReaderCountChange?.(msg.readerCount);
        }
        this.callbacks.onRoleChange?.(msg.role);
        this.callbacks.onListenKeyChange?.(this._listenKey, this._roomId);
        break;
      case 'listenKeyUpdated':
        this._roomId = msg.roomId || this._roomId;
        this._listenKey = msg.listenKey;
        if (typeof msg.readerCount === 'number') {
          this._readerCount = msg.readerCount;
          this.callbacks.onReaderCountChange?.(msg.readerCount);
        }
        this.callbacks.onListenKeyChange?.(msg.listenKey, this._roomId);
        break;
      case 'readerCount':
        this._readerCount = msg.count;
        this.callbacks.onReaderCountChange?.(msg.count);
        break;
      case 'encodingChanged':
        this.encoding = msg.encoding;
        break;
      case 'pong':
        this.rttMs = Math.max(0, Math.round(Date.now() - msg.t));
        break;
      case 'kicked':
        this.closed = true;
        this.callbacks.onDisconnected?.(msg.reason || 'Disconnected by host');
        void this.close();
        break;
      case 'cmdResult': {
        const pending = this.pendingRpcs.get(msg.id);
        if (pending) {
          globalThis.clearTimeout(pending.timer);
          this.pendingRpcs.delete(msg.id);
          if (msg.ok) pending.resolve(msg.value);
          else pending.reject(new Error(msg.error || 'Remote hardware command failed'));
        }
        break;
      }
      default:
        break;
    }
  }

  private sendHwCmd(op: RemoteHardwareOp, value: number | boolean): Promise<number | undefined> {
    if (this._role !== 'control') {
      return Promise.reject(new Error('Read-Only session: hardware controls are locked.'));
    }
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('LAN WebSocket is not open.'));
    }
    const id = this.nextCmdId++;
    return new Promise<number | undefined>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`Remote command "${op}" timed out.`));
      }, 6_000);
      this.pendingRpcs.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: 'cmd', id, op, value } satisfies RemoteCtrlMessage));
    });
  }

  async rotateListenKeyAndKickReaders(kickReaders = true): Promise<number> {
    if (this._role !== 'control') {
      throw new Error('Only Control clients can kick readers or rotate the Read-Only key.');
    }
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('LAN WebSocket is not open.');
    }
    const id = this.nextCmdId++;
    const kicked = await new Promise<number | undefined>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error('Timed out waiting for host to rotate Read-Only key.'));
      }, 6_000);
      this.pendingRpcs.set(id, { resolve, reject, timer });
      this.ws.send(
        JSON.stringify({
          type: 'rotateListenKey',
          id,
          kickReaders,
        } satisfies RemoteCtrlMessage),
      );
    });
    return kicked ?? 0;
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    const res = await this.sendHwCmd('setCenterFreq', freqHz);
    return res ?? freqHz;
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    const res = await this.sendHwCmd('setSampleRate', sampleRateHz);
    return res ?? sampleRateHz;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    const res = await this.sendHwCmd('setGain', gainTenthsDb);
    return res ?? gainTenthsDb;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    await this.sendHwCmd('setAutoGain', enabled);
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    await this.sendHwCmd('setPpm', ppm);
  }

  async setDirectSampling(mode: DirectSamplingMode): Promise<void> {
    await this.sendHwCmd('setDirectSampling', mode);
  }

  async setBiasTee(enabled: boolean): Promise<void> {
    await this.sendHwCmd('setBiasTee', enabled);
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
      globalThis.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const p of this.pendingRpcs.values()) {
      globalThis.clearTimeout(p.timer);
      p.reject(new Error('LAN WebSocket session closed'));
    }
    this.pendingRpcs.clear();
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}
