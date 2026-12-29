import { describe, expect, it } from 'vitest';
import {
  decodeManualSignalBlob,
  encodeManualSignalBlob,
  estimateIqMbps,
  generateRoomCredentials,
  IQ_WIRE_HEADER_BYTES,
  packIqWireFrame,
  parseJoinKey,
  unpackIqWireFrame,
  verifyRoomKey,
} from '../src/remote/remoteProtocol';

describe('Remote WebRTC Protocol & IQ Packing', () => {
  it('generates distinct Control and Read-Only keys and verifies roles accurately', () => {
    const creds = generateRoomCredentials();
    expect(creds.roomId).toContain('-');
    expect(creds.hostPeerId).toBe(`websdr-${creds.roomId}`);
    expect(creds.controlKey).toContain(':ctrl-');
    expect(creds.listenKey).toContain(':rx-');
    expect(creds.controlKey).not.toBe(creds.listenKey);

    expect(verifyRoomKey(creds, creds.controlKey)).toBe('control');
    expect(verifyRoomKey(creds, creds.listenKey)).toBe('readonly');
    expect(verifyRoomKey(creds, `${creds.roomId}:ctrl-wrongtoken`)).toBeNull();
  });

  it('parses raw room keys and full invite URLs with role hints', () => {
    const creds = generateRoomCredentials();
    const pCtrl = parseJoinKey(creds.controlKey);
    expect(pCtrl).toBeDefined();
    expect(pCtrl!.roomId).toBe(creds.roomId);
    expect(pCtrl!.hostPeerId).toBe(creds.hostPeerId);
    expect(pCtrl!.hintRole).toBe('control');

    const url = `https://example.com/websdr/?join=${encodeURIComponent(creds.listenKey)}`;
    const pUrl = parseJoinKey(url);
    expect(pUrl).toBeDefined();
    expect(pUrl!.roomId).toBe(creds.roomId);
    expect(pUrl!.hintRole).toBe('readonly');
    expect(verifyRoomKey(creds, pUrl!.fullKey)).toBe('readonly');

    expect(parseJoinKey('invalid-no-colon')).toBeNull();
  });

  it('round-trips 8-bit lossless, 6-bit packed (-25%), and 4-bit packed (-50%) IQ frames', () => {
    const raw = new Uint8Array(1024);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = (i * 37 + 19) & 0xff;
    }

    // 8-bit lossless
    const w8 = packIqWireFrame(raw, 42, 8);
    expect(w8.byteLength).toBe(IQ_WIRE_HEADER_BYTES + 1024);
    const u8 = unpackIqWireFrame(w8);
    expect(u8).toBeDefined();
    expect(u8!.seq).toBe(42);
    expect(u8!.encoding).toBe(8);
    expect(u8!.rawU8Iq).toEqual(raw);

    // 6-bit packed (4 samples -> 3 bytes, max quantization error <= 2)
    const w6 = packIqWireFrame(raw, 43, 6);
    expect(w6.byteLength).toBe(IQ_WIRE_HEADER_BYTES + 768);
    const u6 = unpackIqWireFrame(w6);
    expect(u6).toBeDefined();
    expect(u6!.seq).toBe(43);
    expect(u6!.encoding).toBe(6);
    expect(u6!.rawU8Iq.length).toBe(1024);
    let maxErr6 = 0;
    for (let i = 0; i < raw.length; i++) {
      maxErr6 = Math.max(maxErr6, Math.abs(raw[i] - u6!.rawU8Iq[i]));
    }
    expect(maxErr6).toBeLessThan(3);

    // 4-bit packed (2 samples -> 1 byte, max quantization error <= 8)
    const w4 = packIqWireFrame(raw, 44, 4);
    expect(w4.byteLength).toBe(IQ_WIRE_HEADER_BYTES + 512);
    const u4 = unpackIqWireFrame(w4);
    expect(u4).toBeDefined();
    expect(u4!.seq).toBe(44);
    expect(u4!.encoding).toBe(4);
    let maxErr4 = 0;
    for (let i = 0; i < raw.length; i++) {
      maxErr4 = Math.max(maxErr4, Math.abs(raw[i] - u4!.rawU8Iq[i]));
    }
    expect(maxErr4).toBeLessThan(9);

    expect(estimateIqMbps(2_048_000, 8)).toBe(32.8);
    expect(estimateIqMbps(2_048_000, 6)).toBe(24.6);
    expect(estimateIqMbps(2_048_000, 4)).toBe(16.4);
  });

  it('encodes and decodes Zero-Server manual Offer/Answer blobs', () => {
    const blob = encodeManualSignalBlob({ kind: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n' });
    expect(blob.startsWith('WSDR1.')).toBe(true);
    const decoded = decodeManualSignalBlob(blob);
    expect(decoded).toEqual({ kind: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n' });
    expect(decodeManualSignalBlob('not-a-blob')).toBeNull();
  });
});
