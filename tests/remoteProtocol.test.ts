import { describe, expect, it } from 'vitest';
import {
  decodeManualSignalBlob,
  encodeManualSignalBlob,
  estimateIqMbps,
  generateRoomCredentials,
  IQ_WIRE_HEADER_BYTES,
  packIqWireFrame,
  parseJoinKey,
  rotateListenCredentials,
  unpackIqWireFrame,
  verifyRoomKey,
} from '../src/remote/remoteProtocol';
import { generateQrMatrix, qrMatrixToSvgPath } from '../src/utils/qrCode';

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

    // Rotating only the Read-Only key keeps roomId & controlKey intact while invalidating old listenKey
    const rotated = rotateListenCredentials(creds);
    expect(rotated.roomId).toBe(creds.roomId);
    expect(rotated.hostPeerId).toBe(creds.hostPeerId);
    expect(rotated.controlKey).toBe(creds.controlKey);
    expect(rotated.listenKey).not.toBe(creds.listenKey);
    expect(verifyRoomKey(rotated, creds.controlKey)).toBe('control');
    expect(verifyRoomKey(rotated, creds.listenKey)).toBeNull();
    expect(verifyRoomKey(rotated, rotated.listenKey)).toBe('readonly');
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

  it('generates spec-compliant ISO/IEC 18004 QR codes (V1..V10) with matching format copies and valid RS ECC', () => {
    const samples = [
      'Hello', // Version 1 (21x21)
      'cobalt-dipole-482:rx-abcdefghij', // Version 2/3 raw key
      'https://websdr.example.org/?join=cobalt-dipole-482%3Arx-abcdefghij', // Invite URL (V4)
      'https://websdr.example.org/app/remote/receiver/?join=cobalt-dipole-482%3Arx-abcdefghij&extra=1234567890123456789012345678901234567890', // Version 7+ (45x45+)
    ];

    for (const payload of samples) {
      const qr = generateQrMatrix(payload);
      expect(qr.size).toBe(17 + qr.version * 4);
      expect(qr.modules.length).toBe(qr.size * qr.size);

      // Verify all three 7x7 finder pattern centers (3x3 solid dark core) and outer borders
      const finderOrigins: [number, number][] = [
        [0, 0],
        [0, qr.size - 7],
        [qr.size - 7, 0],
      ];
      for (const [r0, c0] of finderOrigins) {
        for (let dr = 0; dr < 7; dr++) {
          for (let dc = 0; dc < 7; dc++) {
            const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            expect(qr.modules[(r0 + dr) * qr.size + (c0 + dc)]).toBe(onBorder || inCore ? 1 : 0);
          }
        }
      }

      // Verify fixed dark module at (size - 8, 8)
      expect(qr.modules[(qr.size - 8) * qr.size + 8]).toBe(1);

      // Verify both format info copies are identical and have ECC Level M (00 after un-XORing 0x5412)
      const tlCoords: [number, number][] = [
        [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
        [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
      ];
      let fmt1 = 0;
      for (let i = 0; i < 15; i++) {
        const [r, c] = tlCoords[i];
        fmt1 = (fmt1 << 1) | qr.modules[r * qr.size + c];
      }
      let fmt2 = 0;
      for (let i = 0; i < 7; i++) {
        fmt2 = (fmt2 << 1) | qr.modules[(qr.size - 1 - i) * qr.size + 8];
      }
      for (let i = 0; i < 8; i++) {
        fmt2 = (fmt2 << 1) | qr.modules[8 * qr.size + (qr.size - 8 + i)];
      }
      expect(fmt1).toBe(fmt2);
      const rawFmt = fmt1 ^ 0x5412;
      const ecLevelBits = (rawFmt >>> 13) & 0x3;
      expect(ecLevelBits).toBe(0b00); // Level M

      // Verify SVG path output includes quiet zone
      const svg = qrMatrixToSvgPath(qr, 4);
      expect(svg.viewBoxSize).toBe(qr.size + 8);
      expect(svg.pathD.startsWith('M4,4h1v1h-1z')).toBe(true);
    }

    // Verify Version 1-M ("Hello") unmasks & decodes back to exact UTF-8 payload with zero RS syndrome
    const qrV1 = generateQrMatrix('Hello');
    expect(qrV1.version).toBe(1);
    const s = qrV1.size;
    let fmt = 0;
    const tl: [number, number][] = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (const [r, c] of tl) fmt = (fmt << 1) | qrV1.modules[r * s + c];
    const mask = ((fmt ^ 0x5412) >>> 10) & 0x7;
    const maskPred = (m: number, r: number, c: number): boolean => {
      switch (m) {
        case 0: return ((r + c) & 1) === 0;
        case 1: return (r & 1) === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (((r >>> 1) + Math.floor(c / 3)) & 1) === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return ((((r * c) % 2) + ((r * c) % 3)) & 1) === 0;
        case 7: return ((((r + c) % 2) + ((r * c) % 3)) & 1) === 0;
        default: return false;
      }
    };
    const isFn = (r: number, c: number) =>
      (r <= 8 && c <= 8) ||
      (r <= 8 && c >= s - 8) ||
      (r >= s - 8 && c <= 8) ||
      r === 6 ||
      c === 6;

    const bits: number[] = [];
    let up = true;
    for (let right = s - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < s; vert++) {
        const r = up ? s - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (isFn(r, c)) continue;
          const bit = qrV1.modules[r * s + c] ^ (maskPred(mask, r, c) ? 1 : 0);
          bits.push(bit);
        }
      }
      up = !up;
    }
    const cw: number[] = [];
    for (let i = 0; i < 26; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      cw.push(b);
    }
    // Check mode=0100 (Byte), len=5, bytes="Hello"
    const mode = cw[0] >>> 4;
    const len = ((cw[0] & 0x0f) << 4) | (cw[1] >>> 4);
    expect(mode).toBe(4);
    expect(len).toBe(5);
    const decodedChars: number[] = [];
    for (let i = 0; i < len; i++) {
      decodedChars.push(((cw[1 + i] & 0x0f) << 4) | (cw[2 + i] >>> 4));
    }
    expect(new TextDecoder().decode(new Uint8Array(decodedChars))).toBe('Hello');

    // Verify Reed-Solomon syndrome S_k = cw(alpha^k) === 0 for k = 0..9 in GF(256)
    const exp = new Uint8Array(512);
    const log = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) {
      exp[i] = x;
      log[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
    const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]]);
    for (let k = 0; k < 10; k++) {
      let syn = 0;
      const root = exp[k];
      for (let i = 0; i < cw.length; i++) {
        syn = mul(syn, root) ^ cw[i];
      }
      expect(syn).toBe(0);
    }
  });
});
