import { describe, expect, it } from 'vitest';
import { IqBurstDetector } from '../src/decoders/burstDetector';
import {
  decodeExplicitHeaderNibbles,
  encodeExplicitHeaderNibbles,
  grayDecode,
  grayEncode,
  hammingDecodeNibble,
  hammingEncodeNibble,
  LORA_WHITENING_SEQ,
  loraDeinterleave,
  loraInterleave,
} from '../src/decoders/lora/loraCodes';
import { LoraProtocolDecoder } from '../src/decoders/lora/loraDecoder';
import { modulateLoraPacket } from '../src/decoders/lora/loraModulator';
import { decodeLoraBurstForSf } from '../src/decoders/lora/loraPhy';
import { cryptMeshtasticDefaultKey } from '../src/decoders/lora/meshtasticDissector';

describe('LoRa PHY bit-level coding primitives', () => {
  it('generates the exact Semtech LFSR whitening prefix bytes', () => {
    expect(Array.from(LORA_WHITENING_SEQ.subarray(0, 6))).toEqual([
      0xff, 0xfe, 0xfc, 0xf8, 0xf0, 0xe1,
    ]);
  });

  it('round-trips Gray coding, diagonal interleaving, and explicit header checksums', () => {
    for (let v = 0; v < 256; v++) {
      expect(grayEncode(grayDecode(v))).toBe(v);
    }

    const cws = [0x95, 0x3a, 0xc4, 0x17, 0x6e, 0xb2, 0x0f];
    const syms = loraInterleave(cws, 7, 8);
    expect(loraDeinterleave(syms, 7, 8)).toEqual(cws);

    const hdrNibbles = encodeExplicitHeaderNibbles(42, 3, true);
    const decoded = decodeExplicitHeaderNibbles(hdrNibbles);
    expect(decoded.checksumValid).toBe(true);
    expect(decoded.payloadLen).toBe(42);
    expect(decoded.cr).toBe(3);
    expect(decoded.hasCrc).toBe(true);
  });

  it('corrects every single-bit error in Hamming(7,4) and Hamming(8,4)', () => {
    for (const cr of [3, 4] as const) {
      const cwBits = 4 + cr;
      for (let nibble = 0; nibble < 16; nibble++) {
        const encoded = hammingEncodeNibble(nibble, cr);
        expect(hammingDecodeNibble(encoded, cr).nibble).toBe(nibble);
        for (let bit = 0; bit < cwBits; bit++) {
          const corrupted = encoded ^ (1 << bit);
          const dec = hammingDecodeNibble(corrupted, cr);
          expect(dec.nibble).toBe(nibble);
        }
      }
    }
  });
});

describe('LoRa CSS Modulator -> PHY Demodulator -> Dissectors', () => {
  it('decodes a noisy, CFO-shifted EU868 LoRaWAN SF7/125k packet with CRC OK', async () => {
    const wanPayload = new Uint8Array([
      0x40, // Unconfirmed Data Up
      0x78, 0x56, 0x34, 0x26, // DevAddr 26345678
      0x80, // FCtrl ADR=1
      0x2a, 0x00, // FCnt = 42
      0x01, // FPort = 1
      0xaa, 0xbb, 0xcc, 0xdd, // encrypted payload
      0x01, 0x02, 0x03, 0x04, // MIC
    ]);

    const mod = modulateLoraPacket({
      payload: wanPayload,
      sf: 7,
      bandwidthHz: 125_000,
      codingRate: 1,
      syncWord: 0x34,
      hasCrc: true,
      oversample: 2,
      cfoHz: -1_450,
      snrDb: 12,
    });

    const decoder = new LoraProtocolDecoder();
    const packets = await decoder.decodeBurst(
      {
        id: 'test-wan',
        timestampMs: Date.now(),
        centerFreqHz: 868_300_000,
        channelFreqHz: 868_100_000,
        sampleRateHz: mod.sampleRateHz,
        bandwidthHz: 125_000,
        peakSnrDb: 12,
        iq: mod.iq,
      },
      {
        enabled: true,
        profile: 'lorawan_eu868_auto',
        bandwidthHz: 125_000,
        spreadingFactors: [7, 8, 9, 10],
        burstThresholdDb: 7,
        syncWordFilter: null,
      },
    );

    expect(packets).toHaveLength(1);
    const pkt = packets[0];
    expect(pkt.protocol).toBe('lorawan');
    expect(pkt.sf).toBe(7);
    expect(pkt.syncWord).toBe(0x34);
    expect(pkt.crcValid).toBe(true);
    expect(pkt.payloadBytes).toEqual(Array.from(wanPayload));
    expect(pkt.details.devAddr).toBe('26345678');
    expect(pkt.details.fcnt).toBe(42);
    expect(pkt.details.fport).toBe(1);
  });

  it('decodes & decrypts a noisy CFO-shifted Meshtastic EU868 SF11/250k text packet', async () => {
    const msgText = 'SW London 868 test';
    const textBytes = new TextEncoder().encode(msgText);
    const protoData = new Uint8Array(4 + textBytes.length);
    protoData[0] = 0x08;
    protoData[1] = 0x01; // TEXT_MESSAGE_APP
    protoData[2] = 0x12;
    protoData[3] = textBytes.length;
    protoData.set(textBytes, 4);

    const fromNode = 0x1a2b3c4d;
    const packetId = 0x99887766;
    const encrypted = (await cryptMeshtasticDefaultKey(protoData, packetId, fromNode))!;

    const meshPayload = new Uint8Array(16 + encrypted.length);
    const dv = new DataView(meshPayload.buffer);
    dv.setUint32(0, 0xffffffff, true);
    dv.setUint32(4, fromNode, true);
    dv.setUint32(8, packetId, true);
    meshPayload[12] = 0x63;
    meshPayload[13] = 0x08;
    meshPayload.set(encrypted, 16);

    const mod = modulateLoraPacket({
      payload: meshPayload,
      sf: 11,
      bandwidthHz: 250_000,
      codingRate: 1,
      syncWord: 0x2b,
      hasCrc: true,
      oversample: 2,
      cfoHz: 2_100,
      snrDb: 10,
    });

    const decoder = new LoraProtocolDecoder();
    const packets = await decoder.decodeBurst(
      {
        id: 'test-mesh',
        timestampMs: Date.now(),
        centerFreqHz: 868_600_000,
        channelFreqHz: 869_525_000,
        sampleRateHz: mod.sampleRateHz,
        bandwidthHz: 250_000,
        peakSnrDb: 10,
        iq: mod.iq,
      },
      {
        enabled: true,
        profile: 'meshtastic_eu868',
        bandwidthHz: 250_000,
        spreadingFactors: [11],
        burstThresholdDb: 7,
        syncWordFilter: null,
      },
    );

    expect(packets).toHaveLength(1);
    const pkt = packets[0];
    expect(pkt.protocol).toBe('meshtastic');
    expect(pkt.sf).toBe(11);
    expect(pkt.syncWord).toBe(0x2b);
    expect(pkt.crcValid).toBe(true);
    expect(pkt.details.decrypted).toBe(true);
    expect(pkt.details.text).toBe(msgText);
    expect(pkt.sourceLabel).toBe('!1a2b3c4d');
  });

  it('decodes LDRO SF11/125k packets cleanly', () => {
    const payload = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a]);
    const mod = modulateLoraPacket({
      payload,
      sf: 11,
      bandwidthHz: 125_000, // symbol duration 16.384 ms -> LDRO active
      codingRate: 2,
      syncWord: 0x34,
      hasCrc: true,
      oversample: 2,
      cfoHz: 500,
      snrDb: 12,
    });

    const frame = decodeLoraBurstForSf(mod.iq, mod.sampleRateHz, 11, 125_000);
    expect(frame).not.toBeNull();
    expect(frame?.crcValid).toBe(true);
    expect(Array.from(frame!.payload)).toEqual(Array.from(payload));
  });

  it('captures a LoRa burst end-to-end through IqBurstDetector and decodes it', () => {
    const payload = new Uint8Array([0x40, 0x11, 0x22, 0x33, 0x26, 0x00, 0x01, 0x00, 0x05, 0xaa, 0xbb, 0xcc, 0xdd]);
    const mod = modulateLoraPacket({
      payload,
      sf: 7,
      bandwidthHz: 125_000,
      codingRate: 1,
      syncWord: 0x34,
      hasCrc: true,
      oversample: 2,
      snrDb: 16,
      leadingSilenceSamples: 4000,
      trailingSilenceSamples: 4000,
    });

    const det = new IqBurstDetector();
    det.configure(true, mod.sampleRateHz, 125_000, 7);

    // Feed quiet noise chunks first, then the modulated packet, then trailing quiet chunks
    const quiet = new Float32Array(2048 * 2);
    for (let i = 0; i < quiet.length; i++) quiet[i] = ((i % 7) - 3) * 0.01;

    let captured = null;
    for (let k = 0; k < 5; k++) {
      det.feed(quiet, 2048, 868_300_000, 868_100_000);
    }

    const totalSamples = mod.iq.length >> 1;
    for (let offset = 0; offset < totalSamples; offset += 2048) {
      const len = Math.min(2048, totalSamples - offset);
      const slice = mod.iq.subarray(offset * 2, (offset + len) * 2);
      const b = det.feed(slice, len, 868_300_000, 868_100_000);
      if (b) captured = b;
    }

    for (let k = 0; k < 15 && !captured; k++) {
      const b = det.feed(quiet, 2048, 868_300_000, 868_100_000);
      if (b) captured = b;
    }

    expect(captured).not.toBeNull();
    const frame = decodeLoraBurstForSf(captured!.iq, captured!.sampleRateHz, 7, 125_000);
    expect(frame).not.toBeNull();
    expect(frame?.crcValid).toBe(true);
    expect(Array.from(frame!.payload)).toEqual(Array.from(payload));
  });
});
