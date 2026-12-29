import type { DeviceInfo, DirectSamplingMode } from '../types/sdr';
import { MONIKER_ADJECTIVES, MONIKER_NOUNS } from '../utils/buildStamp';

export type RemoteRole = 'control' | 'readonly';

/**
 * IQ wire bit-depth encoding:
 * - 8: lossless raw RTL-SDR u8 IQ (32.8 Mbps @ 2.048 MSPS)
 * - 6: 6-bit packed IQ, 4 samples -> 3 bytes (-25% bandwidth, ~36 dB dynamic range)
 * - 4: 4-bit packed IQ, 2 samples -> 1 byte (-50% bandwidth, great for mobile/multi-client)
 */
export type IqWireEncoding = 8 | 6 | 4;

export interface RemoteHardwareState {
  centerFreqHz: number;
  sampleRateHz: number;
  gainTenthsDb: number;
  autoGain: boolean;
  ppmCorrection: number;
  directSampling: DirectSamplingMode;
  biasTee: boolean;
}

export interface RoomCredentials {
  /** Human-readable room phrase, e.g. "cobalt-dipole-482". */
  roomId: string;
  /** Full PeerJS peer ID registered on signaling server, e.g. "websdr-cobalt-dipole-482". */
  hostPeerId: string;
  /** Raw secret token for Control role. */
  controlToken: string;
  /** Raw secret token for Read-Only role. */
  listenToken: string;
  /** Shareable Control key: "<roomId>:ctrl-<controlToken>". */
  controlKey: string;
  /** Shareable Read-Only key: "<roomId>:rx-<listenToken>". */
  listenKey: string;
}

export interface ParsedJoinKey {
  roomId: string;
  hostPeerId: string;
  token: string;
  hintRole: RemoteRole | null;
  fullKey: string;
}

export interface PeerJsServerConfig {
  host: string;
  port: number;
  path: string;
  key: string;
  secure: boolean;
}

export const DEFAULT_PEERJS_SERVER: PeerJsServerConfig = {
  host: '0.peerjs.com',
  port: 443,
  path: '/',
  key: 'peerjs',
  secure: true,
};

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun.cloudflare.com:3478'] },
];

export type RemoteHardwareOp =
  | 'setCenterFreq'
  | 'setSampleRate'
  | 'setGain'
  | 'setAutoGain'
  | 'setPpm'
  | 'setDirectSampling'
  | 'setBiasTee';

export type RemoteCtrlMessage =
  | { type: 'auth'; key: string; clientName: string }
  | {
      type: 'welcome';
      role: RemoteRole;
      roomId: string;
      deviceInfo: DeviceInfo;
      hwState: RemoteHardwareState;
      encoding: IqWireEncoding;
      /** Provided to authenticated Control clients so they can share Read-Only access / QR codes. */
      listenKey?: string;
      /** Current number of connected Read-Only listeners (provided to Control clients). */
      readerCount?: number;
    }
  | { type: 'authError'; reason: string }
  | { type: 'hwState'; hwState: RemoteHardwareState }
  | { type: 'roleChanged'; role: RemoteRole; listenKey?: string; readerCount?: number }
  | { type: 'listenKeyUpdated'; listenKey: string; roomId: string; readerCount?: number }
  | { type: 'readerCount'; count: number }
  | { type: 'rotateListenKey'; id: number; kickReaders: boolean }
  | { type: 'encodingChanged'; encoding: IqWireEncoding }
  | { type: 'cmd'; id: number; op: RemoteHardwareOp; value: number | boolean }
  | { type: 'cmdResult'; id: number; ok: boolean; value?: number; error?: string }
  | { type: 'ping'; t: number }
  | { type: 'pong'; t: number }
  | { type: 'kicked'; reason: string };

const PEER_PREFIX = 'websdr-';
const TOKEN_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out);
  } else {
    for (let i = 0; i < len; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

function randomToken(len = 10): string {
  const bytes = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) {
    s += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return s;
}

export function generateRoomCredentials(): RoomCredentials {
  const rnd = randomBytes(4);
  const adj = MONIKER_ADJECTIVES[rnd[0] % MONIKER_ADJECTIVES.length];
  const noun = MONIKER_NOUNS[rnd[1] % MONIKER_NOUNS.length];
  const num = 100 + (((rnd[2] << 8) | rnd[3]) % 900);
  const roomId = `${adj}-${noun}-${num}`;
  const hostPeerId = `${PEER_PREFIX}${roomId}`;
  const controlToken = randomToken(10);
  const listenToken = randomToken(10);
  return {
    roomId,
    hostPeerId,
    controlToken,
    listenToken,
    controlKey: `${roomId}:ctrl-${controlToken}`,
    listenKey: `${roomId}:rx-${listenToken}`,
  };
}

/**
 * Rotates ONLY the Read-Only token/key while keeping the same Room ID, PeerJS host ID,
 * and Control key intact so the active controller stays connected uninterrupted.
 */
export function rotateListenCredentials(current: RoomCredentials): RoomCredentials {
  let nextToken = randomToken(10);
  if (nextToken === current.listenToken) {
    nextToken = randomToken(10);
  }
  return {
    ...current,
    listenToken: nextToken,
    listenKey: `${current.roomId}:rx-${nextToken}`,
  };
}

export function makeClientPeerId(): string {
  return `${PEER_PREFIX}cli-${randomToken(10)}`;
}

/**
 * Parses a pasted Room Key (`cobalt-dipole-482:ctrl-abc123...`),
 * Read-Only Key (`cobalt-dipole-482:rx-xyz789...`),
 * or full invite URL (`https://.../?join=cobalt-dipole-482:rx-xyz789...`).
 */
export function parseJoinKey(rawInput: string): ParsedJoinKey | null {
  let trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Support pasting full invite URLs containing ?join=... or #join=...
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const q = u.searchParams.get('join');
      if (q) trimmed = q.trim();
    }
  } catch {
    // treat as raw key
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0 || colonIdx >= trimmed.length - 1) return null;
  const roomId = trimmed
    .slice(0, colonIdx)
    .trim()
    .toLowerCase()
    .replace(/^websdr-/, '');
  const tokenPart = trimmed.slice(colonIdx + 1).trim();
  if (!/^[a-z0-9][a-z0-9-]{2,48}$/.test(roomId) || tokenPart.length < 4) return null;

  let hintRole: RemoteRole | null = null;
  if (tokenPart.startsWith('ctrl-')) hintRole = 'control';
  else if (tokenPart.startsWith('rx-')) hintRole = 'readonly';

  return {
    roomId,
    hostPeerId: `${PEER_PREFIX}${roomId}`,
    token: tokenPart,
    hintRole,
    fullKey: `${roomId}:${tokenPart}`,
  };
}

export function verifyRoomKey(
  creds: RoomCredentials,
  submittedKey: string,
): RemoteRole | null {
  const clean = submittedKey.trim();
  if (clean === creds.controlKey || clean === `ctrl-${creds.controlToken}`) return 'control';
  if (clean === creds.listenKey || clean === `rx-${creds.listenToken}`) return 'readonly';
  return null;
}

export function buildInviteUrl(key: string): string {
  if (typeof window === 'undefined') return `?join=${encodeURIComponent(key)}`;
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set('join', key);
  return url.toString();
}

export function estimateIqMbps(sampleRateHz: number, encoding: IqWireEncoding): number {
  const bitsPerByteSample = encoding;
  const bitsPerSec = sampleRateHz * 2 * bitsPerByteSample;
  return Number((bitsPerSec / 1_000_000).toFixed(1));
}

// ---------------------------------------------------------------------------
// Compact binary framing + 8/6/4-bit IQ packing for WebRTC DataChannels
// Header (12 bytes):
//   [0..3]  uint32 LE  sequence number
//   [4]     uint8      encoding (8 | 6 | 4)
//   [5]     uint8      flags (0)
//   [6..7]  uint16 LE  reserved
//   [8..11] uint32 LE  raw u8 byte length (2 * numComplex)
// ---------------------------------------------------------------------------

export const IQ_WIRE_HEADER_BYTES = 12;

/**
 * Packs a slice of raw RTL-SDR u8 IQ bytes into a compact WebRTC DataChannel frame.
 * Safe chunk size: <= 16 KB payload to avoid SCTP fragmentation limits across browsers.
 */
export function packIqWireFrame(
  rawSlice: Uint8Array,
  seq: number,
  encoding: IqWireEncoding,
): Uint8Array<ArrayBuffer> {
  const n = rawSlice.byteLength;
  let payloadBytes: number;
  if (encoding === 8) {
    payloadBytes = n;
  } else if (encoding === 6) {
    payloadBytes = Math.ceil((n * 3) / 4);
  } else {
    payloadBytes = Math.ceil(n / 2);
  }

  const out = new Uint8Array(new ArrayBuffer(IQ_WIRE_HEADER_BYTES + payloadBytes));
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(0, seq >>> 0, true);
  out[4] = encoding;
  out[5] = 0;
  dv.setUint16(6, 0, true);
  dv.setUint32(8, n >>> 0, true);

  let dst = IQ_WIRE_HEADER_BYTES;
  if (encoding === 8) {
    out.set(rawSlice, dst);
  } else if (encoding === 6) {
    // Pack 4 x 6-bit values (top 6 bits of each u8) into 3 bytes
    let i = 0;
    while (i < n) {
      const a = (rawSlice[i] ?? 128) >>> 2;
      const b = (rawSlice[i + 1] ?? 128) >>> 2;
      const c = (rawSlice[i + 2] ?? 128) >>> 2;
      const d = (rawSlice[i + 3] ?? 128) >>> 2;
      out[dst++] = (a << 2) | (b >>> 4);
      if (dst < out.length) out[dst++] = ((b & 0x0f) << 4) | (c >>> 2);
      if (dst < out.length) out[dst++] = ((c & 0x03) << 6) | d;
      i += 4;
    }
  } else {
    // Pack 2 x 4-bit values (top 4 bits of each u8) into 1 byte
    let i = 0;
    while (i < n) {
      const hi = (rawSlice[i] ?? 128) >>> 4;
      const lo = (rawSlice[i + 1] ?? 128) >>> 4;
      out[dst++] = (hi << 4) | lo;
      i += 2;
    }
  }
  return out;
}

export interface UnpackedIqWireFrame {
  seq: number;
  encoding: IqWireEncoding;
  rawU8Iq: Uint8Array;
}

/** Unpacks a binary WebRTC IQ DataChannel frame back into standard RTL-SDR u8 IQ. */
export function unpackIqWireFrame(buf: ArrayBuffer | Uint8Array): UnpackedIqWireFrame | null {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < IQ_WIRE_HEADER_BYTES + 2) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = dv.getUint32(0, true);
  const enc = bytes[4];
  if (enc !== 8 && enc !== 6 && enc !== 4) return null;
  const rawLen = dv.getUint32(8, true);
  if (rawLen === 0 || rawLen > 262_144) return null;

  const rawU8Iq = new Uint8Array(rawLen);
  let src = IQ_WIRE_HEADER_BYTES;
  if (enc === 8) {
    const avail = Math.min(rawLen, bytes.byteLength - src);
    rawU8Iq.set(bytes.subarray(src, src + avail), 0);
  } else if (enc === 6) {
    let dst = 0;
    while (dst < rawLen && src < bytes.byteLength) {
      const b0 = bytes[src++];
      const b1 = src < bytes.byteLength ? bytes[src++] : 0;
      const b2 = src < bytes.byteLength ? bytes[src++] : 0;
      const a = (b0 >>> 2) & 0x3f;
      const b = ((b0 & 0x03) << 4) | (b1 >>> 4);
      const c = ((b1 & 0x0f) << 2) | (b2 >>> 6);
      const d = b2 & 0x3f;
      // Reconstruct centered midpoint inside each 6-bit bin (+2) to minimize DC bias
      if (dst < rawLen) rawU8Iq[dst++] = (a << 2) | 0x02;
      if (dst < rawLen) rawU8Iq[dst++] = (b << 2) | 0x02;
      if (dst < rawLen) rawU8Iq[dst++] = (c << 2) | 0x02;
      if (dst < rawLen) rawU8Iq[dst++] = (d << 2) | 0x02;
    }
  } else {
    let dst = 0;
    while (dst < rawLen && src < bytes.byteLength) {
      const packed = bytes[src++];
      // Midpoint reconstruction (+8) keeps zero-mean centered near 127.5
      if (dst < rawLen) rawU8Iq[dst++] = ((packed >>> 4) << 4) | 0x08;
      if (dst < rawLen) rawU8Iq[dst++] = ((packed & 0x0f) << 4) | 0x08;
    }
  }

  return { seq, encoding: enc, rawU8Iq };
}

/** Encodes a Zero-Server manual WebRTC SDP/ICE blob into a compact copy/paste token. */
export function encodeManualSignalBlob(payload: {
  kind: 'offer' | 'answer';
  sdp: string;
  key?: string;
}): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `WSDR1.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export function decodeManualSignalBlob(
  raw: string,
): { kind: 'offer' | 'answer'; sdp: string; key?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('WSDR1.')) return null;
  try {
    const b64 = trimmed
      .slice(6)
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      kind?: string;
      sdp?: string;
      key?: string;
    };
    if ((parsed.kind === 'offer' || parsed.kind === 'answer') && typeof parsed.sdp === 'string') {
      return parsed.key !== undefined
        ? { kind: parsed.kind, sdp: parsed.sdp, key: parsed.key }
        : { kind: parsed.kind, sdp: parsed.sdp };
    }
  } catch {
    // invalid blob
  }
  return null;
}
