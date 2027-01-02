import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import {
  packIqWireFrame,
  rotateListenCredentials,
  verifyRoomKey,
  type IqWireEncoding,
  type RemoteCtrlMessage,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RemoteRole,
  type RoomCredentials,
} from '../../src/remote/remoteProtocol';
import type { ConnectedPeerSummary } from '../../src/remote/webrtcHost';
import type { DeviceInfo } from '../../src/types/sdr';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_MAX_SLICE_BYTES = 32_768;
// Keep socket send buffer <= 256 KB so latency stays ~5-20 ms instead of bufferbloating!
const WS_BACKPRESSURE_LIMIT_BYTES = 262_144;
const WS_MAX_CLIENT_FRAME_BYTES = 65_536;

export interface LanWsHostCallbacks {
  getDeviceInfo: () => DeviceInfo | null;
  getHardwareState: () => RemoteHardwareState;
  getCredentials: () => RoomCredentials;
  setCredentials: (next: RoomCredentials) => void;
  onExecuteCommand: (
    op: RemoteHardwareOp,
    value: number | boolean,
    peer: ConnectedPeerSummary,
  ) => Promise<number | void>;
  onClientsChanged?: () => void;
  onLog?: (msg: string) => void;
}

interface WsPeer {
  id: string;
  name: string;
  remoteAddr: string;
  role: RemoteRole;
  authenticated: boolean;
  socket: net.Socket;
  rxBuf: Buffer;
  fragOpcode: number;
  fragParts: Buffer[];
  bytesWindow: number;
  mbps: number;
  droppedChunks: number;
  connectedAtMs: number;
  closed: boolean;
}

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let hdrLen = 2;
  if (len >= 126 && len <= 65_535) hdrLen = 4;
  else if (len > 65_535) hdrLen = 10;

  const frame = Buffer.allocUnsafe(hdrLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = len;
  } else if (len <= 65_535) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeUInt32BE(0, 2);
    frame.writeUInt32BE(len >>> 0, 6);
  }
  frame.set(payload, hdrLen);
  return frame;
}

export function getLanIpv4Addresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        out.push(info.address);
      }
    }
  }
  return out;
}

/**
 * Zero-dependency RFC 6455 LAN WebSocket SDR Host running directly on Node's
 * kernel TCP stack (`TCP_NODELAY` + Linux CUBIC) — bypasses userspace WebRTC
 * DTLS/SCTP overhead for full-speed Wi-Fi streaming on Raspberry Pi Zero 2 W.
 */
export class LanWsSdrHost {
  private readonly callbacks: LanWsHostCallbacks;
  private readonly server: http.Server;
  private readonly peers = new Map<string, WsPeer>();
  private encoding: IqWireEncoding = 8;
  private seq = 0;
  private nextPeerNum = 1;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastStatsMs = performance.now();
  private totalUploadMbps = 0;
  private boundPort = 0;
  private boundHost = '0.0.0.0';

  constructor(callbacks: LanWsHostCallbacks) {
    this.callbacks = callbacks;
    this.server = http.createServer((req, res) => {
      if (req.url === '/health') {
        const hw = this.callbacks.getHardwareState();
        const creds = this.callbacks.getCredentials();
        const body = JSON.stringify({
          ok: true,
          transport: 'lan-ws',
          roomId: creds.roomId,
          encoding: this.encoding,
          centerFreqHz: hw.centerFreqHz,
          sampleRateHz: hw.sampleRateHz,
          clients: this.getAuthenticatedCount(),
          uploadMbps: this.totalUploadMbps,
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(body);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('WebSDR Direct LAN WebSocket Server — connect using WebSDR Client Mode.\n');
    });

    this.server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket as net.Socket, head);
    });
  }

  async listen(port: number, host = '0.0.0.0'): Promise<number> {
    this.boundHost = host;
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        this.server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this.server.off('error', onErr);
        const addr = this.server.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      };
      this.server.once('error', onErr);
      this.server.once('listening', onListen);
      this.server.listen(port, host);
    });

    this.startStatsLoop();
    return this.boundPort;
  }

  get port(): number {
    return this.boundPort;
  }

  get host(): string {
    return this.boundHost;
  }

  getUploadMbps(): number {
    return this.totalUploadMbps;
  }

  getPeers(): ConnectedPeerSummary[] {
    return Array.from(this.peers.values()).map((p) => this.summarizePeer(p));
  }

  getAuthenticatedCount(): number {
    let n = 0;
    for (const p of this.peers.values()) {
      if (p.authenticated) n++;
    }
    return n;
  }

  getReaderCount(): number {
    let n = 0;
    for (const p of this.peers.values()) {
      if (p.authenticated && p.role === 'readonly') n++;
    }
    return n;
  }

  setEncoding(encoding: IqWireEncoding): void {
    this.encoding = encoding;
    for (const p of this.peers.values()) {
      if (p.authenticated) {
        this.sendCtrl(p, { type: 'encodingChanged', encoding });
      }
    }
  }

  broadcastHardwareState(hwState?: RemoteHardwareState): void {
    const state = hwState ?? this.callbacks.getHardwareState();
    for (const p of this.peers.values()) {
      if (p.authenticated) {
        this.sendCtrl(p, { type: 'hwState', hwState: state });
      }
    }
  }

  notifyListenKeyUpdated(listenKey: string, roomId: string, readerCount: number): void {
    for (const p of this.peers.values()) {
      if (p.authenticated && p.role === 'control') {
        this.sendCtrl(p, {
          type: 'listenKeyUpdated',
          listenKey,
          roomId,
          readerCount,
        });
      }
    }
  }

  kickReadOnlyPeers(reason = 'Read-Only key rotated'): number {
    let count = 0;
    for (const p of Array.from(this.peers.values())) {
      if (p.authenticated && p.role === 'readonly') {
        count++;
        this.kickPeer(p.id, reason);
      }
    }
    return count;
  }

  kickPeer(peerId: string, reason = 'Disconnected by host'): void {
    const p = this.peers.get(peerId);
    if (!p) return;
    this.sendCtrl(p, { type: 'kicked', reason });
    globalThis.setTimeout(() => this.removePeer(peerId), 60);
  }

  /** Fans out raw u8 IQ to all authenticated LAN WebSocket peers over kernel TCP. */
  broadcastIq(rawU8Iq: Uint8Array): void {
    if (this.peers.size === 0) return;
    let activeCount = 0;
    for (const p of this.peers.values()) {
      if (p.authenticated && !p.closed) activeCount++;
    }
    if (activeCount === 0) return;

    const total = rawU8Iq.byteLength;
    for (let off = 0; off < total; off += WS_MAX_SLICE_BYTES) {
      const end = Math.min(total, off + WS_MAX_SLICE_BYTES);
      const slice = rawU8Iq.subarray(off, end);
      const seq = (this.seq = (this.seq + 1) >>> 0);
      const wire = packIqWireFrame(slice, seq, this.encoding);
      const wsFrame = encodeWsFrame(0x02, wire);

      for (const p of this.peers.values()) {
        if (!p.authenticated || p.closed || p.socket.destroyed) continue;
        if (p.socket.writableLength > WS_BACKPRESSURE_LIMIT_BYTES) {
          p.droppedChunks++;
          continue;
        }
        try {
          p.socket.write(wsFrame);
          p.bytesWindow += wsFrame.byteLength;
        } catch {
          p.droppedChunks++;
        }
      }
    }
  }

  private handleUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !key.trim()) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key.trim() + WS_MAGIC_GUID)
      .digest('base64');

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const id = `ws-${this.nextPeerNum++}`;
    const remoteAddr = socket.remoteAddress?.replace(/^::ffff:/, '') || 'lan';
    const peer: WsPeer = {
      id,
      name: `LAN ${remoteAddr}`,
      remoteAddr,
      role: 'readonly',
      authenticated: false,
      socket,
      rxBuf: head && head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0),
      fragOpcode: 0,
      fragParts: [],
      bytesWindow: 0,
      mbps: 0,
      droppedChunks: 0,
      connectedAtMs: Date.now(),
      closed: false,
    };
    this.peers.set(id, peer);

    socket.on('data', (chunk: Buffer) => {
      if (peer.closed) return;
      peer.rxBuf = peer.rxBuf.byteLength > 0 ? Buffer.concat([peer.rxBuf, chunk]) : chunk;
      this.drainClientFrames(peer);
    });
    socket.on('error', () => {
      this.removePeer(id);
    });
    socket.on('close', () => {
      this.removePeer(id);
    });

    if (peer.rxBuf.byteLength > 0) {
      this.drainClientFrames(peer);
    }
  }

  private drainClientFrames(peer: WsPeer): void {
    while (!peer.closed && peer.rxBuf.byteLength >= 2) {
      const b0 = peer.rxBuf[0];
      const b1 = peer.rxBuf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (peer.rxBuf.byteLength < 4) return;
        payloadLen = peer.rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (peer.rxBuf.byteLength < 10) return;
        const hi = peer.rxBuf.readUInt32BE(2);
        const lo = peer.rxBuf.readUInt32BE(6);
        payloadLen = hi * 0x1_0000_0000 + lo;
        offset = 10;
      }

      if (payloadLen > WS_MAX_CLIENT_FRAME_BYTES) {
        this.removePeer(peer.id);
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameTotal = offset + maskLen + payloadLen;
      if (peer.rxBuf.byteLength < frameTotal) return;

      let payload = Buffer.from(peer.rxBuf.subarray(offset + maskLen, frameTotal));
      if (masked) {
        const mask = peer.rxBuf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.byteLength; i++) {
          payload[i] ^= mask[i & 3];
        }
      }
      peer.rxBuf = peer.rxBuf.subarray(frameTotal);

      if (opcode === 0x08) {
        // Close
        try {
          peer.socket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
        } catch {
          // ignore
        }
        this.removePeer(peer.id);
        return;
      }
      if (opcode === 0x09) {
        // Ping -> Pong
        try {
          peer.socket.write(encodeWsFrame(0x0a, payload));
        } catch {
          // ignore
        }
        continue;
      }
      if (opcode === 0x0a) {
        // Pong
        continue;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (fin) {
          if (opcode === 0x01) {
            void this.handleCtrlMessage(peer, payload.toString('utf8'));
          }
        } else {
          peer.fragOpcode = opcode;
          peer.fragParts = [payload];
        }
      } else if (opcode === 0x00 && peer.fragOpcode !== 0) {
        peer.fragParts.push(payload);
        if (fin) {
          const full = Buffer.concat(peer.fragParts);
          const op = peer.fragOpcode;
          peer.fragOpcode = 0;
          peer.fragParts = [];
          if (op === 0x01) {
            void this.handleCtrlMessage(peer, full.toString('utf8'));
          }
        }
      }
    }
  }

  private async handleCtrlMessage(peer: WsPeer, rawJson: string): Promise<void> {
    let msg: RemoteCtrlMessage;
    try {
      msg = JSON.parse(rawJson) as RemoteCtrlMessage;
    } catch {
      return;
    }

    if (msg.type === 'auth') {
      const creds = this.callbacks.getCredentials();
      const role = verifyRoomKey(creds, msg.key);
      if (!role) {
        this.sendCtrl(peer, { type: 'authError', reason: 'Invalid Control or Read-Only Key.' });
        this.callbacks.onLog?.(`LAN WS rejected invalid key from ${peer.remoteAddr}`);
        globalThis.setTimeout(() => this.removePeer(peer.id), 120);
        return;
      }
      const dev = this.callbacks.getDeviceInfo();
      if (!dev) {
        this.sendCtrl(peer, {
          type: 'authError',
          reason: 'Host has no SDR or Simulator connected yet.',
        });
        globalThis.setTimeout(() => this.removePeer(peer.id), 120);
        return;
      }
      peer.authenticated = true;
      peer.role = role;
      peer.name = (msg.clientName || `LAN ${peer.remoteAddr}`).trim().slice(0, 28);
      this.sendCtrl(peer, {
        type: 'welcome',
        role,
        roomId: creds.roomId,
        deviceInfo: dev,
        hwState: this.callbacks.getHardwareState(),
        encoding: this.encoding,
        ...(role === 'control'
          ? { listenKey: creds.listenKey, readerCount: this.getReaderCount() }
          : {}),
      });
      if (role === 'readonly') {
        this.broadcastReaderCount();
      }
      this.callbacks.onLog?.(
        `${peer.name} joined via LAN WS (${role === 'control' ? 'CONTROL' : 'READ-ONLY'})`,
      );
      this.callbacks.onClientsChanged?.();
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
      const nextCreds = rotateListenCredentials(this.callbacks.getCredentials());
      this.callbacks.setCredentials(nextCreds);
      const kickedCount = msg.kickReaders
        ? this.kickReadOnlyPeers('Read-Only key rotated by controller')
        : 0;
      this.notifyListenKeyUpdated(
        nextCreds.listenKey,
        nextCreds.roomId,
        msg.kickReaders ? 0 : this.getReaderCount(),
      );
      this.sendCtrl(peer, {
        type: 'cmdResult',
        id: msg.id,
        ok: true,
        value: kickedCount,
      });
      this.callbacks.onLog?.(
        `${peer.name} rotated Read-Only key via LAN WS (${kickedCount} kicked)`,
      );
      this.callbacks.onClientsChanged?.();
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

  private broadcastReaderCount(): void {
    const count = this.getReaderCount();
    for (const p of this.peers.values()) {
      if (p.authenticated && p.role === 'control') {
        this.sendCtrl(p, { type: 'readerCount', count });
      }
    }
  }

  private sendCtrl(peer: WsPeer, msg: RemoteCtrlMessage): void {
    if (peer.closed || peer.socket.destroyed) return;
    try {
      const payload = Buffer.from(JSON.stringify(msg), 'utf8');
      peer.socket.write(encodeWsFrame(0x01, payload));
    } catch {
      // ignore closed socket
    }
  }

  private removePeer(peerId: string): void {
    const p = this.peers.get(peerId);
    if (!p) return;
    p.closed = true;
    const wasAuth = p.authenticated;
    const wasReader = p.authenticated && p.role === 'readonly';
    this.peers.delete(peerId);
    try {
      p.socket.destroy();
    } catch {
      // ignore
    }
    if (wasReader) {
      this.broadcastReaderCount();
    }
    if (wasAuth) {
      this.callbacks.onLog?.(`${p.name} disconnected (LAN WS)`);
      this.callbacks.onClientsChanged?.();
    }
  }

  private summarizePeer(p: WsPeer): ConnectedPeerSummary {
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      authenticated: p.authenticated,
      connectionState: p.closed ? 'closed' : 'connected',
      mbps: p.mbps,
      droppedChunks: p.droppedChunks,
      connectedAtMs: p.connectedAtMs,
    };
  }

  private startStatsLoop(): void {
    if (this.statsTimer !== null) return;
    this.lastStatsMs = performance.now();
    this.statsTimer = globalThis.setInterval(() => {
      const now = performance.now();
      const dtSec = Math.max(0.25, (now - this.lastStatsMs) / 1000);
      this.lastStatsMs = now;
      let total = 0;
      for (const p of this.peers.values()) {
        const mbps = (p.bytesWindow * 8) / (dtSec * 1_000_000);
        p.mbps = Number(mbps.toFixed(2));
        p.bytesWindow = 0;
        total += p.mbps;
      }
      this.totalUploadMbps = Number(total.toFixed(2));
    }, 1_000);
  }

  close(): void {
    if (this.statsTimer !== null) {
      globalThis.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }
    try {
      this.server.close();
    } catch {
      // ignore
    }
  }
}
