import { DEFAULT_PEERJS_SERVER, type PeerJsServerConfig } from './remoteProtocol';

export interface PeerJsOfferPayload {
  sdp: RTCSessionDescriptionInit;
  type: 'data';
  connectionId: string;
  label?: string;
  reliable?: boolean;
  serialization?: string;
}

export interface PeerJsAnswerPayload {
  sdp: RTCSessionDescriptionInit;
  type: 'data';
  connectionId: string;
}

export interface PeerJsCandidatePayload {
  candidate: RTCIceCandidateInit;
  type: 'data';
  connectionId: string;
}

export type PeerJsSignalingState = 'disconnected' | 'connecting' | 'open' | 'error';

export interface PeerJsSignalingCallbacks {
  onStateChange?: (state: PeerJsSignalingState, detail?: string) => void;
  onOffer?: (fromPeerId: string, payload: PeerJsOfferPayload) => void;
  onAnswer?: (fromPeerId: string, payload: PeerJsAnswerPayload) => void;
  onCandidate?: (fromPeerId: string, payload: PeerJsCandidatePayload) => void;
  onError?: (err: string) => void;
}

/**
 * Lightweight, zero-dependency WebSocket client speaking the standard PeerJS Server
 * signaling protocol (`0.peerjs.com` or any self-hosted `peerjs-server`).
 *
 * Only ~2 KB of SDP/ICE signaling messages traverse PeerJS; all RF/IQ streams and
 * control commands flow directly peer-to-peer over DTLS-encrypted WebRTC DataChannels.
 */
export class PeerJsSignalingClient {
  readonly peerId: string;
  private readonly server: PeerJsServerConfig;
  private readonly callbacks: PeerJsSignalingCallbacks;
  private readonly token: string;
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private openResolve: (() => void) | null = null;
  private openReject: ((err: Error) => void) | null = null;

  constructor(
    peerId: string,
    callbacks: PeerJsSignalingCallbacks = {},
    server: PeerJsServerConfig = DEFAULT_PEERJS_SERVER,
  ) {
    this.peerId = peerId;
    this.callbacks = callbacks;
    this.server = server;
    this.token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2, 8);
  }

  private buildWsUrl(): string {
    const proto = this.server.secure ? 'wss' : 'ws';
    const cleanPath = this.server.path.endsWith('/')
      ? this.server.path
      : `${this.server.path}/`;
    const params = new URLSearchParams({
      key: this.server.key,
      id: this.peerId,
      token: this.token,
    });
    return `${proto}://${this.server.host}:${this.server.port}${cleanPath}peerjs?${params.toString()}`;
  }

  connect(autoReconnect = true): Promise<void> {
    this.closed = false;
    return new Promise<void>((resolve, reject) => {
      this.openResolve = resolve;
      this.openReject = reject;
      this.openSocket(autoReconnect);
    });
  }

  private openSocket(autoReconnect: boolean): void {
    if (this.closed) return;
    this.cleanupSocket();
    this.callbacks.onStateChange?.('connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.buildWsUrl());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onStateChange?.('error', msg);
      this.openReject?.(new Error(msg));
      this.openResolve = null;
      this.openReject = null;
      return;
    }
    this.ws = ws;

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: { type?: string; src?: string; payload?: unknown };
      try {
        msg = JSON.parse(ev.data) as { type?: string; src?: string; payload?: unknown };
      } catch {
        return;
      }

      switch (msg.type) {
        case 'OPEN': {
          this.callbacks.onStateChange?.('open');
          this.startHeartbeat();
          this.openResolve?.();
          this.openResolve = null;
          this.openReject = null;
          break;
        }
        case 'OFFER': {
          if (msg.src && msg.payload) {
            this.callbacks.onOffer?.(msg.src, msg.payload as PeerJsOfferPayload);
          }
          break;
        }
        case 'ANSWER': {
          if (msg.src && msg.payload) {
            this.callbacks.onAnswer?.(msg.src, msg.payload as PeerJsAnswerPayload);
          }
          break;
        }
        case 'CANDIDATE': {
          if (msg.src && msg.payload) {
            this.callbacks.onCandidate?.(msg.src, msg.payload as PeerJsCandidatePayload);
          }
          break;
        }
        case 'ID-TAKEN': {
          const err = `Room ID "${this.peerId}" is already in use on the PeerJS server.`;
          this.callbacks.onStateChange?.('error', err);
          this.callbacks.onError?.(err);
          this.openReject?.(new Error(err));
          this.openResolve = null;
          this.openReject = null;
          this.closed = true;
          this.cleanupSocket();
          break;
        }
        case 'ERROR': {
          const detail =
            (msg.payload as { msg?: string } | undefined)?.msg ?? 'PeerJS signaling error';
          this.callbacks.onError?.(detail);
          if (this.openReject) {
            this.openReject(new Error(detail));
            this.openResolve = null;
            this.openReject = null;
          }
          break;
        }
        case 'LEAVE':
        case 'EXPIRE': {
          if (msg.src) {
            this.callbacks.onError?.(`Remote peer "${msg.src}" is not available or went offline.`);
          }
          break;
        }
        default:
          break;
      }
    };

    ws.onerror = () => {
      if (this.closed) return;
      const err = `Unable to reach PeerJS signaling server (${this.server.host})`;
      this.callbacks.onStateChange?.('error', err);
      this.callbacks.onError?.(err);
      if (this.openReject) {
        this.openReject(new Error(err));
        this.openResolve = null;
        this.openReject = null;
      }
    };

    ws.onclose = () => {
      this.stopHeartbeat();
      if (this.closed) {
        this.callbacks.onStateChange?.('disconnected');
        return;
      }
      if (autoReconnect) {
        this.callbacks.onStateChange?.('connecting', 'Reconnecting to PeerJS…');
        this.reconnectTimer = globalThis.setTimeout(() => {
          this.openSocket(true);
        }, 3_000);
      } else {
        this.callbacks.onStateChange?.('disconnected');
      }
    };
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = globalThis.setInterval(() => {
      this.sendRaw({ type: 'HEARTBEAT' });
    }, 20_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      globalThis.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private cleanupSocket(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private sendRaw(obj: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  sendOffer(dstPeerId: string, payload: PeerJsOfferPayload): void {
    this.sendRaw({ type: 'OFFER', dst: dstPeerId, payload });
  }

  sendAnswer(dstPeerId: string, payload: PeerJsAnswerPayload): void {
    this.sendRaw({ type: 'ANSWER', dst: dstPeerId, payload });
  }

  sendCandidate(dstPeerId: string, payload: PeerJsCandidatePayload): void {
    this.sendRaw({ type: 'CANDIDATE', dst: dstPeerId, payload });
  }

  close(): void {
    this.closed = true;
    this.cleanupSocket();
    if (this.openReject) {
      this.openReject(new Error('Signaling closed'));
      this.openResolve = null;
      this.openReject = null;
    }
    this.callbacks.onStateChange?.('disconnected');
  }
}
