import { dissectAcarsFrame } from './acars/acarsDissector';
import { AcarsMultiChannelScanner, modulateAcarsFrameIq } from './acars/acarsPhy';
import { AdsbDissector } from './adsb/adsbDissector';
import {
  AdsbPhyScanner,
  computeModeSCrc24,
  modulateAdsbFrameU8,
} from './adsb/adsbPhy';
import { DabAudioSession } from './dab/dabAudioSession';
import { DabEnsembleParser } from './dab/dabFigParser';
import { DabMode1OfdmPhy, modulateSyntheticDabMode1Frame } from './dab/dabOfdmPhy';
import { DabFicDecoder } from './dab/dabViterbi';
import {
  buildDmrDataBurstDibits,
  computeDmrCrcCcitt,
  DmrSessionTracker,
} from './dmr/dmrDissector';
import { DmrPhyScanner, modulateDmrBurstsIq } from './dmr/dmrPhy';
import { dissectIsmBurst } from './ism/ismDissector';
import {
  encodeEv1527FobPulses,
  encodeFineOffsetWh2Pulses,
  encodeNexusWeatherPulses,
  IsmOokSlicer,
  modulateIsmOokIq,
} from './ism/ismPhy';
import { LoraProtocolDecoder } from './lora/loraDecoder';
import { modulateLoraPacket } from './lora/loraModulator';
import { cryptMeshtasticDefaultKey } from './lora/meshtasticDissector';
import type { DecoderWorkerInbound, DecoderWorkerOutbound } from './protocol';
import type { DecodedPacket, IqBurstCapture, IsmDecoderConfig, LoraDecoderConfig } from './types';

const workerSelf = self as unknown as DedicatedWorkerGlobalScope;
const loraDecoder = new LoraProtocolDecoder();
const adsbDissector = new AdsbDissector();
const dabFicDecoder = new DabFicDecoder();
const dabEnsembleParser = new DabEnsembleParser();
const dabAudioSession = new DabAudioSession();
const dmrTracker = new DmrSessionTracker();
let lastAircraftPostMs = 0;
let lastDabPostMs = 0;
let lastDabAudioStatusPostMs = 0;
let lastPostedDls: string | null = null;
let lastPostedAudioLock = false;
let lastPostedSlideCount = 0;

let loraConfig: LoraDecoderConfig = {
  enabled: false,
  profile: 'meshtastic_eu868',
  bandwidthHz: 250_000,
  spreadingFactors: [11],
  burstThresholdDb: 7,
  syncWordFilter: null,
};

let ismConfig: IsmDecoderConfig = {
  enabled: false,
  bandwidthHz: 120_000,
  thresholdDb: 11,
  includeUnknown: true,
};

function postOut(msg: DecoderWorkerOutbound, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerSelf.postMessage(msg, transfer);
  } else {
    workerSelf.postMessage(msg);
  }
}

async function buildLoopbackBurst(kind: 'meshtastic' | 'lorawan'): Promise<{
  burst: IqBurstCapture;
  tempConfig: LoraDecoderConfig;
}> {
  if (kind === 'meshtastic') {
    // Build a genuine encrypted Meshtastic EU868 LongFast TEXT_MESSAGE packet
    const textBytes = new TextEncoder().encode('Hello LoRa Mesh from WebSDR!');
    // Protobuf Data { field 1 (portnum=1 TEXT_MESSAGE_APP), field 2 (payload=textBytes) }
    const protoData = new Uint8Array(2 + 2 + textBytes.length);
    protoData[0] = 0x08; // field 1 varint
    protoData[1] = 0x01; // TEXT_MESSAGE_APP
    protoData[2] = 0x12; // field 2 bytes
    protoData[3] = textBytes.length;
    protoData.set(textBytes, 4);

    const fromNode = 0xdeadbeef;
    const packetId = 0x12345678;
    const encrypted =
      (await cryptMeshtasticDefaultKey(protoData, packetId, fromNode)) ?? protoData;

    const payload = new Uint8Array(16 + encrypted.length);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, 0xffffffff, true); // broadcast
    dv.setUint32(4, fromNode, true);
    dv.setUint32(8, packetId, true);
    payload[12] = 0x63; // hopStart=3, hopLimit=3
    payload[13] = 0x08; // LongFast channel hash
    payload.set(encrypted, 16);

    const mod = modulateLoraPacket({
      payload,
      sf: 11,
      bandwidthHz: 250_000,
      codingRate: 1,
      syncWord: 0x2b,
      hasCrc: true,
      oversample: 2,
      cfoHz: 1_850,
      snrDb: 12,
    });

    return {
      burst: {
        id: `loopback-mesh-${Date.now()}`,
        timestampMs: Date.now(),
        centerFreqHz: 869_525_000,
        channelFreqHz: 869_525_000,
        sampleRateHz: mod.sampleRateHz,
        bandwidthHz: 250_000,
        peakSnrDb: 12,
        iq: mod.iq,
      },
      tempConfig: {
        enabled: true,
        profile: 'meshtastic_eu868',
        bandwidthHz: 250_000,
        spreadingFactors: [11],
        burstThresholdDb: 7,
        syncWordFilter: null,
      },
    };
  }

  // Build a valid LoRaWAN Unconfirmed Data Up packet (SF7, BW 125 kHz, CR 4/5, Sync 0x34)
  const wanPayload = new Uint8Array([
    0x40, // MHDR: Unconfirmed Data Up, Major=0
    0x78, 0x56, 0x34, 0x26, // DevAddr LE -> 26345678 (TTN EU868 prefix 0x26!)
    0x80, // FCtrl: ADR=1, FOptsLen=0
    0x2a, 0x00, // FCnt = 42
    0x01, // FPort = 1
    0xde, 0xad, 0xbe, 0xef, 0x42, // 5B encrypted FRMPayload
    0x11, 0x22, 0x33, 0x44, // 4B MIC
  ]);

  const mod = modulateLoraPacket({
    payload: wanPayload,
    sf: 7,
    bandwidthHz: 125_000,
    codingRate: 1,
    syncWord: 0x34,
    hasCrc: true,
    oversample: 2,
    cfoHz: -1_200,
    snrDb: 14,
  });

  return {
    burst: {
      id: `loopback-wan-${Date.now()}`,
      timestampMs: Date.now(),
      centerFreqHz: 868_100_000,
      channelFreqHz: 868_100_000,
      sampleRateHz: mod.sampleRateHz,
      bandwidthHz: 125_000,
      peakSnrDb: 14,
      iq: mod.iq,
    },
    tempConfig: {
      enabled: true,
      profile: 'lorawan_eu868_auto',
      bandwidthHz: 125_000,
      spreadingFactors: [7, 8, 9, 10, 11, 12],
      burstThresholdDb: 7,
      syncWordFilter: null,
    },
  };
}

function makeCrcFrame(data11: number[]): Uint8Array {
  const frame = new Uint8Array(14);
  for (let i = 0; i < 11; i++) frame[i] = data11[i] & 0xff;
  const crc = computeModeSCrc24(frame, 11);
  frame[11] = (crc >> 16) & 0xff;
  frame[12] = (crc >> 8) & 0xff;
  frame[13] = crc & 0xff;
  return frame;
}

function runAdsbLoopbackTest(): void {
  // Real-format Heathrow aircraft frames: ICAO 40093E (UK), Callsign BAW14K, Pos Even/Odd, Velocity
  const testFrames = [
    // TC4 Callsign "BAW14K  " (Heavy)
    makeCrcFrame([0x8d, 0x40, 0x09, 0x3e, 0x25, 0x08, 0x15, 0xc3, 0x4e, 0x0b, 0x20]),
    // TC11 Airborne Position Even (12,500 ft, London/Heathrow area)
    makeCrcFrame([0x8d, 0x40, 0x09, 0x3e, 0x58, 0x43, 0x82, 0xe8, 0x70, 0xff, 0x1a]),
    // TC11 Airborne Position Odd (12,500 ft, London/Heathrow area)
    makeCrcFrame([0x8d, 0x40, 0x09, 0x3e, 0x58, 0x43, 0x86, 0xa8, 0xa3, 0x7f, 0x26]),
    // TC19 Airborne Velocity (Ground speed ~340 kt Westbound, descending -1024 fpm)
    makeCrcFrame([0x8d, 0x40, 0x09, 0x3e, 0x99, 0x05, 0x55, 0x00, 0x38, 0x40, 0x00]),
  ];

  const scanner = new AdsbPhyScanner();
  scanner.configure(2_000_000, false, 3.0);
  const now = Date.now();
  const decoded = [];

  for (let i = 0; i < testFrames.length; i++) {
    const iq = modulateAdsbFrameU8(testFrames[i], 2_000_000, 80, 5);
    const rx = scanner.processU8Iq(iq, now + i * 50);
    for (const f of rx) {
      decoded.push(adsbDissector.dissect(f));
    }
  }

  if (decoded.length > 0) {
    postOut({ type: 'packets', packets: decoded });
    postOut({ type: 'adsbAircraft', aircraft: adsbDissector.getAircraftList() });
  }
}

function runAcarsLoopbackTest(): void {
  // Synthesize two simultaneous Heathrow UK VHF ACARS channels (131.725 & 131.525 MHz)
  // inside a 1.024 MSPS span centered at 131.650 MHz and run them through the full multi-channel scanner.
  const centerHz = 131_650_000;
  const fs = 1_024_000;
  const enc = new TextEncoder();

  // Downlink on 131.725 MHz (+75 kHz offset): Mode '2', Reg '.G-XWBA', NAK (0x15), Label 'H1', Block '1', STX (0x02), Seq 'M42A', Flt 'BA0117', Text, ETX (0x03)
  const downlinkStr = '2.G-XWBA\x15H11\x02M42ABA0117POSN N5128.4W00027.3 FL110 ETA EGLL 1425Z\x03';
  // Uplink on 131.525 MHz (-125 kHz offset): Mode '2', Reg '.G-EUUU', ACK '0', Label 'A9', Block 'A', STX (0x02), ATIS Text, ETX (0x03)
  const uplinkStr = '2.G-EUUU0A9A\x02EGLL INFO K 1420Z RWY 27L/27R WIND 260/12KT CAVOK Q1018\x03';

  const iq1 = modulateAcarsFrameIq({
    asciiBodyWithTerminator: enc.encode(downlinkStr),
    sampleRateHz: fs,
    freqOffsetHz: 75_000,
    snrDb: 18,
  });
  const iq2 = modulateAcarsFrameIq({
    asciiBodyWithTerminator: enc.encode(uplinkStr),
    sampleRateHz: fs,
    freqOffsetHz: -125_000,
    snrDb: 16,
  });

  // Superimpose both channels simultaneously into one wideband IQ capture
  const len = Math.max(iq1.length, iq2.length);
  const combined = new Float32Array(len);
  for (let i = 0; i < iq1.length; i++) combined[i] += iq1[i];
  for (let i = 0; i < iq2.length; i++) combined[i] += iq2[i];

  const scanner = new AcarsMultiChannelScanner();
  scanner.configure(centerHz, fs, [131_525_000, 131_725_000, 131_825_000]);
  const frames = scanner.processF32Iq(combined, len >> 1, Date.now());
  if (frames.length > 0) {
    postOut({ type: 'packets', packets: frames.map(dissectAcarsFrame) });
  }
}

function runIsmLoopbackTest(): void {
  // Synthesize 3 classic UK/EU 433.92 MHz OOK devices: Fine Offset WH2, Nexus Weather, EV1527 Keyfob
  const fs = 256_000;
  const freqHz = 433_920_000;
  const now = Date.now();
  const slicer = new IsmOokSlicer();
  slicer.configure(true, fs, 8);

  const testCases = [
    encodeFineOffsetWh2Pulses({ sensorId: 0x3a, tempC: 18.6, humidityPct: 62, repeats: 3 }),
    encodeNexusWeatherPulses({
      sensorId: 0x7c,
      batteryOk: true,
      channel: 1,
      tempC: 14.2,
      humidityPct: 74,
      repeats: 4,
    }),
    encodeEv1527FobPulses({ address20: 0xa4c92, button4: 0x2, repeats: 4 }),
  ];

  const packets: DecodedPacket[] = [];
  for (let i = 0; i < testCases.length; i++) {
    slicer.reset();
    const iq = modulateIsmOokIq({
      pulsesUs: testCases[i].pulsesUs,
      gapsUs: testCases[i].gapsUs,
      sampleRateHz: fs,
      freqOffsetHz: 8_500,
      snrDb: 18,
    });
    const bursts = slicer.processBasebandIq(iq, iq.length >> 1, freqHz, now + i * 120);
    for (const b of bursts) {
      const pkt = dissectIsmBurst(b, true);
      if (pkt) packets.push(pkt);
    }
  }

  if (packets.length > 0) {
    postOut({ type: 'packets', packets });
  }
}

function runDabLoopbackTest(): void {
  // Synthesize a complete ETSI Mode I 96 ms DAB OFDM frame (+2,350 Hz CFO, 16 dB SNR)
  // and decode through OFDM PHY -> Viterbi -> FIG parser
  const iq = modulateSyntheticDabMode1Frame({
    cfoHz: 2_350,
    snrDb: 16,
    ensembleLabel: 'WebSDR Demo DAB',
    ensembleId: 0xce15,
  });

  const phy = new DabMode1OfdmPhy();
  const res = phy.processF32Iq(iq, iq.length >> 1, 225_648_000, Date.now());

  dabEnsembleParser.reset(225_648_000);
  dabEnsembleParser.updatePhyStatus({
    freqHz: 225_648_000,
    synced: res.synced,
    snrDb: res.snrDb,
    cfoHz: res.cfoHz,
  });

  for (const blk of res.ficBlocks) {
    const { fibs, crcOkCount } = dabFicDecoder.decodeFicBlock(blk.softBits);
    dabEnsembleParser.recordFibStats(crcOkCount, 3);
    for (const fib of fibs) {
      dabEnsembleParser.processFib(fib);
    }
  }

  postOut({ type: 'dabEnsemble', ensemble: dabEnsembleParser.getState() });
}

workerSelf.onmessage = async (event: MessageEvent<DecoderWorkerInbound>) => {
  const msg = event.data;

  if (msg.type === 'config') {
    loraConfig = { ...msg.lora };
    if (msg.ism) {
      ismConfig = { ...msg.ism };
    }
    return;
  }

  if (msg.type === 'setRefPos') {
    adsbDissector.setReferencePosition(msg.pos);
    return;
  }

  if (msg.type === 'clearAdsb') {
    adsbDissector.reset();
    postOut({ type: 'adsbAircraft', aircraft: [] });
    return;
  }

  if (msg.type === 'clearDab') {
    dabEnsembleParser.reset(msg.freqHz ?? 0);
    await dabAudioSession.selectSubchannel(null);
    lastPostedDls = null;
    lastPostedAudioLock = false;
    lastPostedSlideCount = 0;
    postOut({ type: 'dabEnsemble', ensemble: dabEnsembleParser.getState() });
    postOut({ type: 'dabAudioStatus', status: dabAudioSession.getStatus() });
    return;
  }

  if (msg.type === 'selectDabService') {
    if (msg.audioSampleRateHz) {
      dabAudioSession.setTargetSampleRate(msg.audioSampleRateHz);
    }
    await dabAudioSession.selectSubchannel(msg.service);
    const st = dabAudioSession.getStatus();
    lastPostedDls = st.dlsText;
    lastPostedAudioLock = st.audioLocked;
    lastPostedSlideCount = st.motSlideCount;
    lastDabAudioStatusPostMs = performance.now();
    postOut({ type: 'dabAudioStatus', status: st });
    return;
  }

  if (msg.type === 'dabFic') {
    dabEnsembleParser.updatePhyStatus({
      freqHz: msg.freqHz,
      synced: msg.synced,
      snrDb: msg.snrDb,
      cfoHz: msg.cfoHz,
      tiiTransmitters: msg.tiiTransmitters,
    });
    for (const blk of msg.blocks) {
      const { fibs, crcOkCount } = dabFicDecoder.decodeFicBlock(blk.softBits);
      dabEnsembleParser.recordFibStats(crcOkCount, 3);
      for (const fib of fibs) {
        dabEnsembleParser.processFib(fib);
      }
    }

    if (msg.mscCifs && msg.mscCifs.length > 0) {
      for (const cif of msg.mscCifs) {
        const audioChunks = dabAudioSession.processMscCif(cif.subChId, cif.softBits);
        for (const chunk of audioChunks) {
          postOut(
            {
              type: 'dabAudio',
              left: chunk.left,
              right: chunk.right,
              sampleRateHz: chunk.sampleRateHz,
            },
            [chunk.left.buffer, chunk.right.buffer],
          );
        }
      }

      const st = dabAudioSession.getStatus();
      const nowAudio = performance.now();
      if (
        st.dlsText !== lastPostedDls ||
        st.audioLocked !== lastPostedAudioLock ||
        st.motSlideCount !== lastPostedSlideCount ||
        nowAudio - lastDabAudioStatusPostMs >= 250
      ) {
        lastPostedDls = st.dlsText;
        lastPostedAudioLock = st.audioLocked;
        lastPostedSlideCount = st.motSlideCount;
        lastDabAudioStatusPostMs = nowAudio;
        postOut({ type: 'dabAudioStatus', status: st });
      }
    }

    const now = performance.now();
    if (msg.blocks.length > 0 || now - lastDabPostMs >= 250) {
      lastDabPostMs = now;
      postOut({ type: 'dabEnsemble', ensemble: dabEnsembleParser.getState() });
    }
    return;
  }

  if (msg.type === 'adsbFrames') {
    const packets = msg.frames.map((f) => adsbDissector.dissect(f));
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
      const now = performance.now();
      if (now - lastAircraftPostMs >= 200) {
        lastAircraftPostMs = now;
        postOut({ type: 'adsbAircraft', aircraft: adsbDissector.getAircraftList() });
      }
    }
    return;
  }

  if (msg.type === 'acarsFrames') {
    const packets = msg.frames.map(dissectAcarsFrame);
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    return;
  }

  if (msg.type === 'ismBursts') {
    const packets: DecodedPacket[] = [];
    for (const b of msg.bursts) {
      const pkt = dissectIsmBurst(b, ismConfig.includeUnknown);
      if (pkt) packets.push(pkt);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    return;
  }

  if (msg.type === 'dmrBursts') {
    const packets: DecodedPacket[] = [];
    for (const b of msg.bursts) {
      const pkt = dmrTracker.processBurst(b);
      if (pkt) packets.push(pkt);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'dmrState', state: dmrTracker.getLiveState() });
    return;
  }

  if (msg.type === 'clearDmr') {
    dmrTracker.reset();
    postOut({ type: 'dmrState', state: dmrTracker.getLiveState() });
    return;
  }

  if (msg.type === 'runLoopback') {
    if (msg.kind === 'dmr') {
      // Synthesize a BS Voice LC Header + CSBK Radio Check + Terminator with LC over 4-FSK IQ
      const voiceHeaderInfo = new Uint8Array([
        0x00, 0x00, 0x00, // Group Voice Call (FLCO=0), Clear
        0x00, 0x00, 0x5b, // Talkgroup 91 (Worldwide)
        0x23, 0xca, 0x01, // Source Radio 2345473
        0x00, 0x00, 0x00,
      ]);
      const csbkInfo = new Uint8Array([
        0x24, 0x00, 0x00, 0x00, // Radio Check CSBK (opcode 0x24)
        0x01, 0xb6, 0xb5, // Target 112309
        0x01, 0xa2, 0x4a, // Source 107082
        0x00, 0x00,
      ]);
      const csbkCrc = computeDmrCrcCcitt(csbkInfo, 10, 0xa5a5);
      csbkInfo[10] = (csbkCrc >>> 8) & 0xff;
      csbkInfo[11] = csbkCrc & 0xff;

      const b1 = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D', // BS Data
        colorCode: 1,
        dataType: 1, // Voice LC Header
        infoBytes12: voiceHeaderInfo,
      });
      const b2 = buildDmrDataBurstDibits({
        syncHex: 'D5D7F77FD757', // MS Data
        colorCode: 0,
        dataType: 3, // CSBK
        infoBytes12: csbkInfo,
      });

      const mod = modulateDmrBurstsIq({
        bursts: [
          { dibits: b1, offsetSymbols: 20 },
          { dibits: b2, offsetSymbols: 320 },
        ],
        sampleRateHz: 48_000,
        cfoHz: -520,
        snrDb: 16,
      });

      const scanner = new DmrPhyScanner(mod.sampleRateHz);
      const bursts = scanner.processBasebandIq(mod.iq, mod.iq.length / 2, 148_593_750);
      const packets: DecodedPacket[] = [];
      for (const burst of bursts) {
        const pkt = dmrTracker.processBurst(burst);
        if (pkt) packets.push(pkt);
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'dmrState', state: dmrTracker.getLiveState() });
      return;
    }
    if (msg.kind === 'adsb') {
      runAdsbLoopbackTest();
      return;
    }
    if (msg.kind === 'acars') {
      runAcarsLoopbackTest();
      return;
    }
    if (msg.kind === 'ism') {
      runIsmLoopbackTest();
      return;
    }
    if (msg.kind === 'dab') {
      runDabLoopbackTest();
      return;
    }
    const t0 = performance.now();
    const { burst, tempConfig } = await buildLoopbackBurst(msg.kind);
    const { packets, diagnostic } = await loraDecoder.decodeBurstWithDiagnostics(burst, tempConfig);
    const durationMs = Math.round(performance.now() - t0);
    if (packets.length > 0) {
      postOut({ type: 'packets', packets, burstId: burst.id, durationMs });
    }
    postOut({
      type: 'burstEvaluated',
      burstId: burst.id,
      decodedCount: packets.length,
      durationMs,
      diagnostic,
    });
    return;
  }

  if (msg.type === 'burst') {
    const t0 = performance.now();
    const { packets, diagnostic } = await loraDecoder.decodeBurstWithDiagnostics(
      msg.burst,
      loraConfig,
    );
    const durationMs = Math.round(performance.now() - t0);
    if (packets.length > 0) {
      postOut({ type: 'packets', packets, burstId: msg.burst.id, durationMs });
    }
    postOut({
      type: 'burstEvaluated',
      burstId: msg.burst.id,
      decodedCount: packets.length,
      durationMs,
      diagnostic,
    });
  }
};
