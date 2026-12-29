import { analyzeIqSignal } from '../dsp/signalDetective';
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
import { GeoSessionTracker } from './geo/geoDissector';
import { GeoLegatoPhyScanner, modulateGeoLegatoIq } from './geo/geoPhy';
import { GsmSessionTracker } from './gsm/gsmDissector';
import { GsmPhyScanner } from './gsm/gsmPhy';
import { modulateSyntheticGsmBcchIq } from './gsm/gsmSynth';
import { LteSessionTracker } from './lte/lteDissector';
import { LtePhyScanner } from './lte/ltePhy';
import { modulateSyntheticLteFrameIq, modulateSyntheticNbIotIq } from './lte/lteSynth';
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
import { CcsdsCaduDeframer, encodeCcsdsCadu, encodeCcsdsConv } from './lrpt/lrptCcsds';
import {
  MeteorMsuMrAssembler,
  buildSyntheticMeteorVcdus,
  type LrptStripEvent,
} from './lrpt/lrptMsuMr';
import { LrptOqpskDemodulator, modulateMeteorLrptIq } from './lrpt/lrptPhy';
import { encodeFlex1600FrameBits } from './pager/flexDecoder';
import { PagerSessionTracker } from './pager/pagerDissector';
import { modulatePager2FskIq, PagerPhyScanner } from './pager/pagerPhy';
import { encodePocsagMessageBits } from './pager/pocsagDecoder';
import type { DecoderWorkerInbound, DecoderWorkerOutbound } from './protocol';
import {
  SstvDecoder,
  synthesizeSstvAudio,
  type SstvRowEvent,
} from './sstv/sstvDecoder';
import type { SstvModeId } from './sstv/sstvModes';
import { buildTetraSyncSlotBits, TetraSessionTracker } from './tetra/tetraDissector';
import { modulateTetraSlotsIq, TetraPhyScanner } from './tetra/tetraPhy';
import {
  buildMpt1327AhyCodeword,
  buildMpt1327AlhCodeword,
  buildMpt1327BcastAdjCodeword,
  buildMpt1327GtcCodeword,
  Mpt1327SessionTracker,
} from './mpt1327/mpt1327Dissector';
import { modulateMpt1327StreamIq, Mpt1327PhyScanner } from './mpt1327/mpt1327Phy';
import {
  AprsSessionTracker,
  buildSyntheticAx25AprsFrame,
} from './aprs/aprsDissector';
import { AprsPhyScanner, modulateAprsPacketIq } from './aprs/aprsPhy';
import {
  buildSyntheticFordTpmsBits,
  buildSyntheticSchraderFskBits,
  buildSyntheticSchraderOokBits,
  buildSyntheticToyotaTpmsBits,
  TpmsSessionTracker,
} from './tpms/tpmsDissector';
import { modulateTpmsBurstIq, TpmsPhyScanner } from './tpms/tpmsPhy';
import {
  buildSyntheticVdl2AcarsAvlc,
  buildSyntheticVdl2XidAvlc,
  Vdl2SessionTracker,
} from './vdl2/vdl2Dissector';
import { modulateVdl2BurstIq, Vdl2ChannelDemodulator } from './vdl2/vdl2Phy';
import type {
  DecodedPacket,
  DmrAudioFocus,
  DmrVoiceSlotFilter,
  IqBurstCapture,
  IsmDecoderConfig,
  LoraDecoderConfig,
  TpmsDecoderConfig,
} from './types';

const workerSelf = self as unknown as DedicatedWorkerGlobalScope;
const loraDecoder = new LoraProtocolDecoder();
const adsbDissector = new AdsbDissector();
const dabFicDecoder = new DabFicDecoder();
const dabEnsembleParser = new DabEnsembleParser();
const dabAudioSession = new DabAudioSession();
const dmrTracker = new DmrSessionTracker();
/**
 * Isolated per-frequency DMR session trackers (each with its own TS1/TS2 AMBE+2 vocoders,
 * EMB accumulators, and call state) for BOTH Tier III multi-grant traffic channels AND
 * Parallel Monitor pinned DMR frequencies — zero cross-talk between simultaneous channels!
 */
const dmrChannelTrackers = new Map<string, { tracker: DmrSessionTracker; lastUsedMs: number }>();
interface DmrTrafficTapMeta {
  channelKey: string;
  siteLabel: string | null;
  freqHz: number;
  lpcn: number;
  slot: 1 | 2;
  srcId: number | null;
  dstId: number | null;
  dstIsGroup: boolean;
}
const dmrTrafficMetas = new Map<string, DmrTrafficTapMeta>();
let dmrAudioFocus: DmrAudioFocus = { mode: 'auto' };

function getOrCreateDmrChannelTracker(channelKey: string): DmrSessionTracker {
  if (channelKey === 'cc') return dmrTracker;
  const now = Date.now();
  const existing = dmrChannelTrackers.get(channelKey);
  if (existing) {
    existing.lastUsedMs = now;
    return existing.tracker;
  }
  const tracker = new DmrSessionTracker();
  dmrChannelTrackers.set(channelKey, { tracker, lastUsedMs: now });
  // Keep memory bounded if user tunes across many sites
  if (dmrChannelTrackers.size > 12) {
    let oldestKey: string | null = null;
    let oldestMs = Infinity;
    for (const [k, v] of dmrChannelTrackers) {
      if (!dmrTrafficMetas.has(k) && v.lastUsedMs < oldestMs) {
        oldestMs = v.lastUsedMs;
        oldestKey = k;
      }
    }
    if (oldestKey) dmrChannelTrackers.delete(oldestKey);
  }
  return tracker;
}

/**
 * Single-Voice-Owner Arbiter with Focus Pinning: guarantees ONLY ONE DMR voice stream
 * (channelKey + timeslot) feeds the live speaker ring buffer at a time while all other
 * simultaneous channels continue decoding and recording independently in parallel!
 */
let dmrAudioOwner: {
  source: 'cc' | 'traffic';
  channelKey: string;
  slot: 1 | 2;
  lastAudioMs: number;
} | null = null;
const DMR_AUDIO_OWNER_HOLD_MS = 950;

function decideDmrPlayLive(opts: {
  wantLive: boolean;
  source: 'cc' | 'traffic';
  channelKey: string;
  siteLabel?: string | null;
  slot: 1 | 2;
  srcId: number | null;
  dstId: number | null;
  dstIsGroup: boolean;
  now: number;
}): boolean {
  if (!opts.wantLive) return false;

  if (dmrAudioFocus.mode === 'channel') {
    const chMatch = opts.channelKey === dmrAudioFocus.channelKey;
    const slotMatch = dmrAudioFocus.slot === undefined || opts.slot === dmrAudioFocus.slot;
    if (!chMatch || !slotMatch) return false;
    dmrAudioOwner = {
      source: opts.source,
      channelKey: opts.channelKey,
      slot: opts.slot,
      lastAudioMs: opts.now,
    };
    return true;
  }

  if (dmrAudioFocus.mode === 'site') {
    if (!opts.siteLabel || opts.siteLabel !== dmrAudioFocus.siteLabel) return false;
    const ownerExpired =
      !dmrAudioOwner || opts.now - dmrAudioOwner.lastAudioMs > DMR_AUDIO_OWNER_HOLD_MS;
    if (
      ownerExpired ||
      (dmrAudioOwner!.channelKey === opts.channelKey && dmrAudioOwner!.slot === opts.slot)
    ) {
      dmrAudioOwner = {
        source: opts.source,
        channelKey: opts.channelKey,
        slot: opts.slot,
        lastAudioMs: opts.now,
      };
      return true;
    }
    return false;
  }

  if (dmrAudioFocus.mode === 'tg') {
    if (!opts.dstIsGroup || opts.dstId !== dmrAudioFocus.tgId) return false;
    const ownerExpired =
      !dmrAudioOwner || opts.now - dmrAudioOwner.lastAudioMs > DMR_AUDIO_OWNER_HOLD_MS;
    if (
      ownerExpired ||
      (dmrAudioOwner!.channelKey === opts.channelKey && dmrAudioOwner!.slot === opts.slot)
    ) {
      dmrAudioOwner = {
        source: opts.source,
        channelKey: opts.channelKey,
        slot: opts.slot,
        lastAudioMs: opts.now,
      };
      return true;
    }
    return false;
  }

  if (dmrAudioFocus.mode === 'radio') {
    const matched =
      opts.srcId === dmrAudioFocus.radioId ||
      (!opts.dstIsGroup && opts.dstId === dmrAudioFocus.radioId);
    if (!matched) return false;
    const ownerExpired =
      !dmrAudioOwner || opts.now - dmrAudioOwner.lastAudioMs > DMR_AUDIO_OWNER_HOLD_MS;
    if (
      ownerExpired ||
      (dmrAudioOwner!.channelKey === opts.channelKey && dmrAudioOwner!.slot === opts.slot)
    ) {
      dmrAudioOwner = {
        source: opts.source,
        channelKey: opts.channelKey,
        slot: opts.slot,
        lastAudioMs: opts.now,
      };
      return true;
    }
    return false;
  }

  if (dmrAudioFocus.mode === 'private') {
    if (opts.dstIsGroup) return false;
    const ids = dmrAudioFocus.radioIds;
    if (ids.length === 0) return false;
    const matched =
      ids.length >= 2 && opts.srcId !== null && opts.dstId !== null
        ? ids.includes(opts.srcId) && ids.includes(opts.dstId)
        : (opts.srcId !== null && ids.includes(opts.srcId)) ||
          (opts.dstId !== null && ids.includes(opts.dstId));
    if (!matched) return false;
    const ownerExpired =
      !dmrAudioOwner || opts.now - dmrAudioOwner.lastAudioMs > DMR_AUDIO_OWNER_HOLD_MS;
    if (
      ownerExpired ||
      (dmrAudioOwner!.channelKey === opts.channelKey && dmrAudioOwner!.slot === opts.slot)
    ) {
      dmrAudioOwner = {
        source: opts.source,
        channelKey: opts.channelKey,
        slot: opts.slot,
        lastAudioMs: opts.now,
      };
      return true;
    }
    return false;
  }

  // Auto mode: active Tier III traffic channels take speaker priority over TSCC control channels
  const isControlChannel = opts.channelKey === 'cc' || opts.channelKey.startsWith('tscc:');
  if (opts.source === 'cc' && isControlChannel && dmrTrafficMetas.size > 0) {
    return false;
  }
  const ownerExpired =
    !dmrAudioOwner || opts.now - dmrAudioOwner.lastAudioMs > DMR_AUDIO_OWNER_HOLD_MS;
  if (
    ownerExpired ||
    (dmrAudioOwner!.channelKey === opts.channelKey && dmrAudioOwner!.slot === opts.slot)
  ) {
    dmrAudioOwner = {
      source: opts.source,
      channelKey: opts.channelKey,
      slot: opts.slot,
      lastAudioMs: opts.now,
    };
    return true;
  }
  return false;
}

function buildMergedDmrState() {
  const cc = dmrTracker.getLiveState();
  const now = Date.now();
  const ownerLive =
    dmrAudioOwner !== null && now - dmrAudioOwner.lastAudioMs <= DMR_AUDIO_OWNER_HOLD_MS;

  cc.activeAudioSlot = ownerLive ? dmrAudioOwner!.slot : null;
  cc.activeAudioSource = ownerLive ? dmrAudioOwner!.source : null;
  cc.activeAudioChannelKey = ownerLive ? dmrAudioOwner!.channelKey : null;
  cc.activeParallelCount = dmrChannelTrackers.size;

  // Collect ONLY genuine Tier III TSCC sites (must have C_ALOHA / SysCode / Grants — never
  // traffic channels that merely sent P_CLEAR / P_PROTECT / C_ACK).
  const isGenuineTscc = (
    t3: NonNullable<typeof cc.tier3> | null | undefined,
    chKey: string,
  ): t3 is NonNullable<typeof cc.tier3> => {
    if (!t3?.detected) return false;
    // Traffic-channel taps ('f:...') are only TSCCs if they actually broadcast C_ALOHA with a SysCode
    if (chKey.startsWith('f:')) {
      return t3.alohaCount > 0 && t3.sysCodeHex !== null;
    }
    return t3.alohaCount > 0 || t3.grantCount > 0 || t3.sysCodeHex !== null;
  };

  const siteMap = new Map<string, NonNullable<typeof cc.tier3>>();
  if (isGenuineTscc(cc.tier3, 'cc')) {
    const k = cc.tier3.siteLabel ?? `cc:${Math.round(cc.tier3.ccFreqHz / 1_000)}`;
    siteMap.set(k, { ...cc.tier3, channelKey: 'cc' });
  }

  const byRadioId = new Map(cc.seenRadios.map((r) => [r.id, r]));
  const seenMsgIds = new Set(cc.recentMessages.map((m) => m.id));
  let radiosMerged = false;
  let msgsMerged = false;

  for (const [chKey, entry] of dmrChannelTrackers.entries()) {
    const tr = entry.tracker.getLiveState();
    if (tr.active) cc.active = true;
    if (tr.voiceAudioActive) cc.voiceAudioActive = true;
    cc.voiceFramesDecoded += tr.voiceFramesDecoded;
    if (chKey.startsWith('tscc:')) {
      cc.framesDecoded += tr.framesDecoded;
    }

    if (isGenuineTscc(tr.tier3, chKey)) {
      const sKey = tr.tier3.siteLabel ?? `${chKey}:${Math.round(tr.tier3.ccFreqHz / 1_000)}`;
      const existingSite = siteMap.get(sKey);
      if (
        !existingSite ||
        tr.tier3.alohaCount + tr.tier3.grantCount > existingSite.alohaCount + existingSite.grantCount
      ) {
        siteMap.set(sKey, { ...tr.tier3, channelKey: chKey });
      }
    }

    if (tr.seenRadios.length > 0) {
      radiosMerged = true;
      for (const r of tr.seenRadios) {
        const prev = byRadioId.get(r.id);
        if (!prev) {
          byRadioId.set(r.id, r);
        } else {
          const newer = r.lastSeenMs >= prev.lastSeenMs ? r : prev;
          const older = newer === r ? prev : r;
          byRadioId.set(r.id, {
            ...newer,
            talkerAlias: newer.talkerAlias ?? older.talkerAlias ?? null,
            lastGps: newer.lastGps ?? older.lastGps ?? null,
            lastText: newer.lastText ?? older.lastText ?? null,
            callsCount: prev.callsCount + r.callsCount,
          });
        }
      }
    }
    if (tr.recentMessages.length > 0) {
      msgsMerged = true;
      for (const m of tr.recentMessages) {
        if (!seenMsgIds.has(m.id)) {
          seenMsgIds.add(m.id);
          cc.recentMessages.push(m);
        }
      }
    }
  }

  const tier3Sites = Array.from(siteMap.values());
  cc.tier3Sites = tier3Sites;
  if (!isGenuineTscc(cc.tier3, 'cc')) {
    cc.tier3 = tier3Sites[0] ?? null;
  } else {
    cc.tier3 = { ...cc.tier3, channelKey: 'cc' };
  }

  if (radiosMerged) {
    cc.seenRadios = Array.from(byRadioId.values())
      .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
      .slice(0, 48);
  }
  if (msgsMerged) {
    cc.recentMessages.sort((a, b) => b.timestampMs - a.timestampMs);
    if (cc.recentMessages.length > 25) cc.recentMessages.length = 25;
  }

  return cc;
}

const tetraTracker = new TetraSessionTracker();
const mpt1327Tracker = new Mpt1327SessionTracker();
const vdl2Tracker = new Vdl2SessionTracker();
const aprsTracker = new AprsSessionTracker();
const tpmsTracker = new TpmsSessionTracker();
const geoTracker = new GeoSessionTracker();
const gsmTracker = new GsmSessionTracker();
const lteTracker = new LteSessionTracker();
const pagerTracker = new PagerSessionTracker();
let lastGsmStatePostMs = 0;
let lastTetraStatePostMs = 0;
let lastMpt1327StatePostMs = 0;
const sstvDecoder = new SstvDecoder(12_000);
const lrptDeframer = new CcsdsCaduDeframer();
const lrptMsu = new MeteorMsuMrAssembler();
let lastSstvStatusPostMs = 0;
let lastLrptStatusPostMs = 0;
let lrptLastSnrDb = 0;
let lrptLastCfoHz = 0;
let lrptLastLocked = false;
let lrptLastConstellation: Float32Array = new Float32Array(0);
let dmrVoiceSlot: DmrVoiceSlotFilter = 'off';
let dmrRecordEnabled = false;
let dmrAudioRateHz = 48_000;
let dmrLogControlPackets = true;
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

let tpmsConfig: TpmsDecoderConfig = {
  enabled: false,
  unit: 'psi',
  includeUnknown: false,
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

function emitSstvRows(rows: SstvRowEvent[]): void {
  const status = sstvDecoder.getStatus();
  if (rows.length > 0) {
    const transfers: Transferable[] = rows.map((r) => r.rgba.buffer);
    postOut({ type: 'sstvRows', rows, status }, transfers);
    for (const r of rows) {
      if (r.complete) {
        postOut({
          type: 'packets',
          packets: [
            {
              id: r.imageId,
              timestampMs: r.timestampMs,
              freqHz: r.freqHz,
              protocol: 'sstv',
              phyLabel: `${r.modeName} · ${r.width}×${r.height}`,
              sf: 7,
              bandwidthHz: 12_500,
              codingRate: 'VIS',
              syncWord: 0,
              snrDb: 15,
              cfoHz: 0,
              crcValid: true,
              payloadHex: '',
              payloadBytes: [],
              sourceLabel: r.modeName,
              summary: `SSTV ${r.modeName} image decoded (${r.width}×${r.height})`,
              details: {
                Protocol: 'SSTV',
                Mode: r.modeName,
                Resolution: `${r.width} × ${r.height}`,
                Frequency: `${(r.freqHz / 1_000_000).toFixed(4)} MHz`,
              },
            },
          ],
        });
      }
    }
  } else {
    const now = performance.now();
    if (now - lastSstvStatusPostMs >= 180) {
      lastSstvStatusPostMs = now;
      postOut({ type: 'sstvStatus', status });
    }
  }
}

async function runSstvLoopbackTest(modeId: SstvModeId): Promise<void> {
  const synth = synthesizeSstvAudio({
    modeId,
    sampleRateHz: 12_000,
    noiseStd: 0.025,
  });
  sstvDecoder.configure({ sampleRateHz: synth.sampleRateHz });
  sstvDecoder.reset();
  const freqHz = modeId === 'pd120' ? 145_800_000 : 144_500_000;
  // Stream in ~24 slices so the user watches the image paint live onto the canvas!
  const chunkSize = Math.max(4096, Math.ceil(synth.audio.length / 24));
  for (let off = 0; off < synth.audio.length; off += chunkSize) {
    const slice = synth.audio.subarray(off, Math.min(synth.audio.length, off + chunkSize));
    const rows = sstvDecoder.processAudio(slice, freqHz);
    emitSstvRows(rows);
    await new Promise((resolve) => setTimeout(resolve, 24));
  }
  postOut({ type: 'sstvStatus', status: sstvDecoder.getStatus() });
}

function buildLrptLiveState(): import('./types').LrptLiveState {
  const ccsdsStats = lrptDeframer.stats;
  const msuStats = lrptMsu.stats;
  return {
    locked: lrptLastLocked,
    snrDb: lrptLastSnrDb,
    cfoHz: lrptLastCfoHz,
    caduFrames: ccsdsStats.frames,
    rsCorrected: ccsdsStats.rsCorrected,
    rsFailed: ccsdsStats.rsFailed,
    packetsDecoded: msuStats.packetsDecoded,
    stripsDecoded: msuStats.stripsDecoded,
    activeApids: msuStats.activeApids,
    onboardTime: msuStats.onboardTime,
    constellation: new Float32Array(lrptLastConstellation),
  };
}

function postLrptUpdate(strips: LrptStripEvent[], force = false): void {
  const now = performance.now();
  if (!force && strips.length === 0 && now - lastLrptStatusPostMs < 180) return;
  lastLrptStatusPostMs = now;
  const state = buildLrptLiveState();
  const transfers: Transferable[] = [
    state.constellation.buffer,
    ...strips.map((s) => s.rgba.buffer),
  ];
  postOut({ type: 'lrptUpdate', state, strips }, transfers);
}

async function runLrptLoopbackTest(): Promise<void> {
  lrptDeframer.reset();
  lrptMsu.reset();

  // Build 12 full 8-row Earth strips (1568 x 96 RGB coastline + clouds) through real CCSDS + OQPSK 72k
  const vcdus = buildSyntheticMeteorVcdus(12);
  const allCadus = new Uint8Array((vcdus.length + 1) * 1024);
  for (let i = 0; i < vcdus.length; i++) {
    allCadus.set(encodeCcsdsCadu(vcdus[i]), i * 1024);
  }
  allCadus.set(encodeCcsdsCadu(new Uint8Array(892)), vcdus.length * 1024);

  const { bits: codedBits } = encodeCcsdsConv(allCadus, 0);
  const { iq, sampleRateHz } = modulateMeteorLrptIq({
    codedBits,
    sampleRateHz: 288_000,
    modMode: 'oqpsk',
    cfoHz: 1_380,
    snrDb: 13.5,
  });

  const phy = new LrptOqpskDemodulator();
  phy.configure(sampleRateHz, 'oqpsk');
  const chunkComplex = Math.max(16_384, Math.ceil(iq.length / 2 / 14));

  for (let off = 0; off < iq.length; off += chunkComplex * 2) {
    const slice = iq.subarray(off, Math.min(iq.length, off + chunkComplex * 2));
    const phyRes = phy.processBasebandIq(slice, slice.length >>> 1);
    lrptLastSnrDb = phyRes.snrDb;
    lrptLastCfoHz = phyRes.cfoHz;
    lrptLastLocked = phyRes.locked;
    lrptLastConstellation = phyRes.constellation;

    const cadus = lrptDeframer.processSoftBits(phyRes.softBits);
    const strips: LrptStripEvent[] = [];
    for (const c of cadus) {
      strips.push(...lrptMsu.processVcdu(c.vcdu));
    }
    postLrptUpdate(strips, true);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  const tail = lrptMsu.flushPendingStrip();
  postLrptUpdate(tail ? [tail] : [], true);

  const st = buildLrptLiveState();
  postOut({
    type: 'packets',
    packets: [
      {
        id: `lrpt-${Date.now()}`,
        timestampMs: Date.now(),
        freqHz: 137_900_000,
        protocol: 'lrpt',
        phyLabel: 'OQPSK 72k · RS(255,223)',
        sf: 7,
        bandwidthHz: 145_000,
        codingRate: 'K=7 R=1/2',
        syncWord: 0x1acf,
        snrDb: st.snrDb,
        cfoHz: st.cfoHz,
        crcValid: st.rsFailed === 0,
        payloadHex: '',
        payloadBytes: [],
        sourceLabel: 'METEOR-M2-4',
        summary: `Meteor-M2-4 LRPT: ${st.caduFrames} CADUs, ${st.stripsDecoded * 8} image rows (APID ${st.activeApids.join('/')})`,
        details: {
          Protocol: 'Meteor-M2-4 LRPT',
          CADUs: st.caduFrames,
          'RS Corrected Bytes': st.rsCorrected,
          'MSU-MR Packets': st.packetsDecoded,
          'Image Size': `1568 × ${st.stripsDecoded * 8} px`,
          APIDs: st.activeApids.join(', '),
        },
      },
    ],
  });
}

workerSelf.onmessage = async (event: MessageEvent<DecoderWorkerInbound>) => {
  const msg = event.data;

  if (msg.type === 'config') {
    loraConfig = { ...msg.lora };
    if (msg.ism) {
      ismConfig = { ...msg.ism };
    }
    if (msg.tpms) {
      tpmsConfig = { ...msg.tpms };
    }
    if (msg.geo) {
      geoTracker.setCalibration(msg.geo.wattsPerUnit, msg.geo.whPerUnit);
      postOut({ type: 'geoState', state: geoTracker.getState() });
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

  if (msg.type === 'sstvAudio') {
    sstvDecoder.configure({ sampleRateHz: msg.sampleRateHz });
    const rows = sstvDecoder.processAudio(msg.samples, msg.freqHz);
    emitSstvRows(rows);
    return;
  }

  if (msg.type === 'sstvConfig') {
    sstvDecoder.configure({
      slantMsPerLine: msg.slantMsPerLine,
      autoSync: msg.autoSync,
    });
    return;
  }

  if (msg.type === 'sstvForceStart') {
    sstvDecoder.forceStart(msg.modeId, msg.freqHz);
    postOut({ type: 'sstvStatus', status: sstvDecoder.getStatus() });
    return;
  }

  if (msg.type === 'sstvStop') {
    sstvDecoder.stopCurrent();
    postOut({ type: 'sstvStatus', status: sstvDecoder.getStatus() });
    return;
  }

  if (msg.type === 'clearSstv') {
    sstvDecoder.reset();
    postOut({ type: 'sstvStatus', status: sstvDecoder.getStatus() });
    return;
  }

  if (msg.type === 'lrptSoftBits') {
    lrptLastSnrDb = msg.snrDb;
    lrptLastCfoHz = msg.cfoHz;
    lrptLastLocked = msg.locked;
    lrptLastConstellation = msg.constellation;
    const cadus = lrptDeframer.processSoftBits(msg.softBits);
    const strips: LrptStripEvent[] = [];
    for (const c of cadus) {
      strips.push(...lrptMsu.processVcdu(c.vcdu));
    }
    postLrptUpdate(strips, strips.length > 0);
    return;
  }

  if (msg.type === 'lrptSetComposite') {
    lrptMsu.setCompositeMode(msg.compositeMode);
    return;
  }

  if (msg.type === 'clearLrpt') {
    lrptDeframer.reset();
    lrptMsu.reset();
    lrptLastSnrDb = 0;
    lrptLastCfoHz = 0;
    lrptLastLocked = false;
    lrptLastConstellation = new Float32Array(0);
    postLrptUpdate([], true);
    return;
  }

  if (msg.type === 'analyzeSignal') {
    const report = analyzeIqSignal({
      samplesI16: msg.samplesI16,
      sampleRateHz: msg.sampleRateHz,
      tunedFreqHz: msg.tunedFreqHz,
      regionId: msg.regionId,
    });
    postOut({ type: 'signalReport', report });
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

  if (msg.type === 'vdl2Frames') {
    if (msg.activeChannelsHz) {
      vdl2Tracker.setActiveChannels(msg.activeChannelsHz);
    }
    const packets: DecodedPacket[] = [];
    for (const f of msg.frames) {
      const pkt = vdl2Tracker.processFrame(f);
      if (pkt) packets.push(pkt);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
      postOut({ type: 'vdl2State', state: vdl2Tracker.getLiveState() });
    }
    return;
  }

  if (msg.type === 'clearVdl2') {
    vdl2Tracker.reset();
    postOut({ type: 'vdl2State', state: vdl2Tracker.getLiveState() });
    return;
  }

  if (msg.type === 'aprsFrames') {
    const packets: DecodedPacket[] = [];
    for (const f of msg.frames) {
      const pkt = aprsTracker.processFrame(f);
      if (pkt) packets.push(pkt);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
      postOut({ type: 'aprsState', state: aprsTracker.getLiveState() });
    }
    return;
  }

  if (msg.type === 'clearAprs') {
    aprsTracker.reset();
    postOut({ type: 'aprsState', state: aprsTracker.getLiveState() });
    return;
  }

  if (msg.type === 'tpmsBursts') {
    const packets: DecodedPacket[] = [];
    for (const b of msg.bursts) {
      const pkt = tpmsTracker.processBurst(b, tpmsConfig.includeUnknown);
      if (pkt) packets.push(pkt);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'tpmsState', state: tpmsTracker.getLiveState() });
    return;
  }

  if (msg.type === 'clearTpms') {
    tpmsTracker.reset();
    postOut({ type: 'tpmsState', state: tpmsTracker.getLiveState() });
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
    const effectiveSlot: DmrVoiceSlotFilter =
      dmrVoiceSlot !== 'off' ? dmrVoiceSlot : dmrRecordEnabled ? 'any' : 'off';
    const wantLive = dmrVoiceSlot !== 'off';
    const now = Date.now();

    for (const b of msg.bursts) {
      // Route Main VFO bursts ('cc') and Parallel Monitor pinned DMR channels ('f:<hz>')
      // to their own completely isolated DmrSessionTracker + AMBE+2 vocoders!
      const channelKey = b.channelKey ?? 'cc';
      const tracker = getOrCreateDmrChannelTracker(channelKey);
      const { packet, audioPcm, timeslot, callEnded, audioMeta } =
        tracker.processBurstWithVoice(b, effectiveSlot, dmrAudioRateHz, dmrLogControlPackets);
      if (packet) packets.push(packet);
      if (audioPcm && audioPcm.length > 0 && audioMeta) {
        const isControl = channelKey === 'cc' || channelKey.startsWith('tscc:');
        const trackerSiteLabel = tracker.getLiveState().tier3?.siteLabel ?? null;
        const playLive = decideDmrPlayLive({
          wantLive,
          source: isControl ? 'cc' : 'traffic',
          channelKey,
          siteLabel: trackerSiteLabel,
          slot: audioMeta.timeslot,
          srcId: audioMeta.srcId,
          dstId: audioMeta.dstId,
          dstIsGroup: audioMeta.dstIsGroup,
          now,
        });
        postOut(
          {
            type: 'dmrAudio',
            samples: audioPcm,
            sampleRateHz: dmrAudioRateHz,
            channelKey,
            siteLabel: trackerSiteLabel,
            lpcn: null,
            timeslot: audioMeta.timeslot,
            colorCode: audioMeta.colorCode,
            freqHz: audioMeta.freqHz,
            srcId: audioMeta.srcId,
            dstId: audioMeta.dstId,
            dstIsGroup: audioMeta.dstIsGroup,
            talkerAlias: audioMeta.talkerAlias,
            playLive,
          },
          [audioPcm.buffer],
        );
      }
      if (callEnded) {
        if (
          dmrAudioOwner &&
          dmrAudioOwner.channelKey === channelKey &&
          dmrAudioOwner.slot === timeslot
        ) {
          dmrAudioOwner = null;
        }
        postOut({ type: 'dmrCallEnded', channelKey, timeslot });
      }
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'dmrState', state: buildMergedDmrState() });
    return;
  }

  if (msg.type === 'dmrTrafficBursts') {
    const packets: DecodedPacket[] = [];
    const wantAudio = dmrVoiceSlot !== 'off' || dmrRecordEnabled;
    const wantLive = dmrVoiceSlot !== 'off';
    const now = Date.now();

    for (const b of msg.bursts) {
      const channelKey = b.channelKey ?? `f:${Math.round(b.freqHz / 500) * 500}`;
      const meta = dmrTrafficMetas.get(channelKey) ?? null;
      const tracker = getOrCreateDmrChannelTracker(channelKey);
      // Decode both TS1 and TS2 simultaneously on followed traffic channels when voiceSlot === 'any'
      // (a single LCN frequently carries two concurrent calls on TS1 and TS2 at the same time!).
      const slotFilter: DmrVoiceSlotFilter = !wantAudio
        ? 'off'
        : dmrVoiceSlot !== 'off'
          ? dmrVoiceSlot
          : 'any';
      const { packet, audioPcm, timeslot, callEnded, audioMeta } =
        tracker.processBurstWithVoice(b, slotFilter, dmrAudioRateHz, dmrLogControlPackets);
      if (packet) packets.push(packet);
      if (audioPcm && audioPcm.length > 0 && audioMeta) {
        const metaMatchesSlot = !meta || audioMeta.timeslot === meta.slot;
        const resolvedSrcId = audioMeta.srcId ?? (metaMatchesSlot ? meta?.srcId ?? null : null);
        const resolvedDstId = audioMeta.dstId ?? (metaMatchesSlot ? meta?.dstId ?? null : null);
        const resolvedDstIsGroup =
          audioMeta.dstId !== null
            ? audioMeta.dstIsGroup
            : metaMatchesSlot
              ? meta?.dstIsGroup ?? false
              : false;
        const playLive = decideDmrPlayLive({
          wantLive,
          source: 'traffic',
          channelKey,
          siteLabel: meta?.siteLabel ?? null,
          slot: audioMeta.timeslot,
          srcId: resolvedSrcId,
          dstId: resolvedDstId,
          dstIsGroup: resolvedDstIsGroup,
          now,
        });
        postOut(
          {
            type: 'dmrAudio',
            samples: audioPcm,
            sampleRateHz: dmrAudioRateHz,
            channelKey,
            siteLabel: meta?.siteLabel ?? null,
            lpcn: meta?.lpcn ?? null,
            timeslot: audioMeta.timeslot,
            colorCode: audioMeta.colorCode,
            freqHz: meta?.freqHz ?? audioMeta.freqHz,
            srcId: audioMeta.srcId ?? meta?.srcId ?? null,
            dstId: resolvedDstId,
            dstIsGroup: resolvedDstIsGroup,
            talkerAlias: audioMeta.talkerAlias,
            playLive,
            fromTrafficTap: true,
          },
          [audioPcm.buffer],
        );
      }
      if (callEnded && (!meta || timeslot === meta.slot)) {
        if (dmrAudioOwner && dmrAudioOwner.channelKey === channelKey) {
          dmrAudioOwner = null;
        }
        postOut({ type: 'dmrCallEnded', channelKey, timeslot, fromTrafficTap: true });
      }
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'dmrState', state: buildMergedDmrState() });
    return;
  }

  if (msg.type === 'setDmrTrafficTaps') {
    const nextKeys = new Set<string>();
    for (const t of msg.taps) {
      nextKeys.add(t.channelKey);
      const prev = dmrTrafficMetas.get(t.channelKey);
      if (!prev) {
        // Fresh frequency -> ensure clean tracker state
        dmrChannelTrackers.set(t.channelKey, {
          tracker: new DmrSessionTracker(),
          lastUsedMs: Date.now(),
        });
      }
      dmrTrafficMetas.set(t.channelKey, {
        channelKey: t.channelKey,
        siteLabel: t.siteLabel ?? null,
        freqHz: t.freqHz,
        lpcn: t.lpcn,
        slot: t.slot,
        srcId: t.srcId ?? null,
        dstId: t.dstId ?? null,
        dstIsGroup: t.dstIsGroup ?? false,
      });
    }
    for (const key of Array.from(dmrTrafficMetas.keys())) {
      if (!nextKeys.has(key)) {
        dmrTrafficMetas.delete(key);
        if (dmrAudioOwner?.channelKey === key) dmrAudioOwner = null;
      }
    }
    return;
  }

  if (msg.type === 'setDmrAudioFocus') {
    dmrAudioFocus = msg.focus;
    dmrAudioOwner = null;
    postOut({ type: 'dmrState', state: buildMergedDmrState() });
    return;
  }

  if (msg.type === 'setDmrTrafficTap') {
    dmrTrafficMetas.clear();
    if (msg.freqHz === null || msg.slot === null) {
      if (dmrAudioOwner?.source === 'traffic') dmrAudioOwner = null;
    } else {
      const channelKey = `f:${Math.round(msg.freqHz / 500) * 500}`;
      dmrTrafficMetas.set(channelKey, {
        channelKey,
        siteLabel: null,
        freqHz: msg.freqHz,
        lpcn: 0,
        slot: msg.slot,
        srcId: msg.srcId ?? null,
        dstId: msg.dstId ?? null,
        dstIsGroup: msg.dstIsGroup ?? false,
      });
    }
    return;
  }

  if (msg.type === 'setDmrVoice') {
    dmrVoiceSlot = msg.voiceSlot;
    if (msg.voiceSlot === 'off') dmrAudioOwner = null;
    if (msg.recordEnabled !== undefined) {
      dmrRecordEnabled = msg.recordEnabled;
    }
    if (msg.audioSampleRateHz && msg.audioSampleRateHz > 0) {
      dmrAudioRateHz = msg.audioSampleRateHz;
    }
    postOut({ type: 'dmrState', state: buildMergedDmrState() });
    return;
  }

  if (msg.type === 'setDmrLogControl') {
    dmrLogControlPackets = msg.enabled;
    return;
  }

  if (msg.type === 'clearDmr') {
    dmrTracker.reset();
    dmrChannelTrackers.clear();
    dmrTrafficMetas.clear();
    dmrAudioOwner = null;
    dmrAudioFocus = { mode: 'auto' };
    postOut({ type: 'dmrState', state: buildMergedDmrState() });
    return;
  }

  if (msg.type === 'tetraBursts') {
    const packets: DecodedPacket[] = [];
    for (const b of msg.bursts) {
      const pkts = tetraTracker.processBurst(b);
      for (const p of pkts) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    const now = performance.now();
    if (packets.length > 0 || now - lastTetraStatePostMs >= 200) {
      lastTetraStatePostMs = now;
      postOut({ type: 'tetraState', state: tetraTracker.getLiveState() });
    }
    return;
  }

  if (msg.type === 'clearTetra') {
    tetraTracker.reset();
    postOut({ type: 'tetraState', state: tetraTracker.getLiveState() });
    return;
  }

  if (msg.type === 'gsmBursts') {
    const packets: DecodedPacket[] = [];
    for (const b of msg.bursts) {
      const pkts = gsmTracker.ingestBurst(b);
      for (const p of pkts) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    const now = performance.now();
    if (packets.length > 0 || now - lastGsmStatePostMs >= 180) {
      lastGsmStatePostMs = now;
      postOut({ type: 'gsmState', state: gsmTracker.getState() });
    }
    return;
  }

  if (msg.type === 'clearGsm') {
    gsmTracker.reset();
    postOut({ type: 'gsmState', state: gsmTracker.getState() });
    return;
  }

  if (msg.type === 'lteDetections') {
    const packets: DecodedPacket[] = [];
    for (const d of msg.detections) {
      const pkts = lteTracker.ingestDetection(d);
      for (const p of pkts) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'lteState', state: lteTracker.getState() });
    return;
  }

  if (msg.type === 'clearLte') {
    lteTracker.reset();
    postOut({ type: 'lteState', state: lteTracker.getState() });
    return;
  }

  if (msg.type === 'mpt1327Frames') {
    const packets: DecodedPacket[] = [];
    for (const f of msg.frames) {
      const pkts = mpt1327Tracker.processFrame(f);
      for (const p of pkts) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    const now = performance.now();
    if (packets.length > 0 || now - lastMpt1327StatePostMs >= 200) {
      lastMpt1327StatePostMs = now;
      postOut({ type: 'mpt1327State', state: mpt1327Tracker.getLiveState() });
    }
    return;
  }

  if (msg.type === 'clearMpt1327') {
    mpt1327Tracker.reset();
    postOut({ type: 'mpt1327State', state: mpt1327Tracker.getLiveState() });
    return;
  }

  if (msg.type === 'pagerEvents') {
    const packets: DecodedPacket[] = [];
    for (const ev of msg.events) {
      const pkts = pagerTracker.processEvent(ev);
      for (const p of pkts) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'pagerState', state: pagerTracker.getLiveState() });
    return;
  }

  if (msg.type === 'clearPager') {
    pagerTracker.reset();
    postOut({ type: 'pagerState', state: pagerTracker.getLiveState() });
    return;
  }

  if (msg.type === 'geoFrames') {
    const packets: DecodedPacket[] = [];
    for (const f of msg.frames) {
      const p = geoTracker.processFrame(f);
      if (p) packets.push(p);
    }
    if (packets.length > 0) {
      postOut({ type: 'packets', packets });
    }
    postOut({ type: 'geoState', state: geoTracker.getState() });
    return;
  }

  if (msg.type === 'clearGeo') {
    geoTracker.reset();
    postOut({ type: 'geoState', state: geoTracker.getState() });
    return;
  }

  if (msg.type === 'runLoopback') {
    if (msg.kind === 'geo') {
      const scanner = new GeoLegatoPhyScanner(512_000);
      const samples = [
        { rawPowerUnits: 62, cumulativeRaw: 100_000, dtMs: 0 },
        { rawPowerUnits: 64, cumulativeRaw: 100_001, dtMs: 2854 },
        { rawPowerUnits: 333, cumulativeRaw: 100_004, dtMs: 5708 },
        { rawPowerUnits: 334, cumulativeRaw: 100_007, dtMs: 8562 },
      ];
      const baseNow = Date.now() - 9000;
      const packets: DecodedPacket[] = [];
      for (const s of samples) {
        scanner.reset();
        const mod = modulateGeoLegatoIq({
          idHex: 'A1B2C3D4',
          rawPowerUnits: s.rawPowerUnits,
          cumulativeRaw: s.cumulativeRaw,
          sampleRateHz: 512_000,
          freqOffsetHz: -3_000,
          snrDb: 26,
        });
        const frames = scanner.processBasebandIq(
          mod.iq,
          mod.iq.length >>> 1,
          868_300_000,
          baseNow + s.dtMs,
        );
        for (const f of frames) {
          const p = geoTracker.processFrame(f);
          if (p) packets.push(p);
        }
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'geoState', state: geoTracker.getState() });
      return;
    }

    if (msg.kind === 'pocsag') {
      const bits = encodePocsagMessageBits({
        ric: 1234567,
        func: 3,
        text: 'POCSAG 1200 LOOPBACK: ALL SYSTEMS OK',
        kind: 'alpha',
      });
      const mod = modulatePager2FskIq({
        bits,
        baud: 1200,
        deviationHz: 4_500,
        sampleRateHz: 32_000,
        cfoHz: -650,
        snrDb: 18,
      });
      const scanner = new PagerPhyScanner(mod.sampleRateHz);
      const events = scanner.processBasebandIq(mod.iq, mod.iq.length / 2, 153_350_000);
      const packets: DecodedPacket[] = [];
      for (const ev of events) packets.push(...pagerTracker.processEvent(ev));
      if (packets.length > 0) postOut({ type: 'packets', packets });
      postOut({ type: 'pagerState', state: pagerTracker.getLiveState() });
      return;
    }

    if (msg.kind === 'flex') {
      const bits = encodeFlex1600FrameBits({
        capcode: 482910,
        text: 'FLEX 1600 TEST: SYSTEM NOMINAL',
        cycle: 4,
        frame: 57,
      });
      const mod = modulatePager2FskIq({
        bits,
        baud: 1600,
        deviationHz: 3_200,
        sampleRateHz: 32_000,
        cfoHz: -625,
        snrDb: 20,
      });
      const scanner = new PagerPhyScanner(mod.sampleRateHz);
      const events = scanner.processBasebandIq(mod.iq, mod.iq.length / 2, 153_025_000);
      const packets: DecodedPacket[] = [];
      for (const ev of events) packets.push(...pagerTracker.processEvent(ev));
      if (packets.length > 0) postOut({ type: 'packets', packets });
      postOut({ type: 'pagerState', state: pagerTracker.getLiveState() });
      return;
    }
    if (msg.kind === 'dmr') {
      // Synthesize BS Voice LC Header + MS CSBK Radio Check + 2-block SMS Data Packet over 4-FSK IQ
      const voiceHeaderInfo = new Uint8Array([
        0x00, 0x00, 0x00, // Group Voice Call (FLCO=0), Clear
        0x00, 0x00, 0x5b, // Talkgroup 91 (Worldwide)
        0x23, 0xca, 0x01, // Source Radio 2345473 (UK prefix 234)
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

      // Unconfirmed Short Data SMS Header (2 blocks to follow) + 2 Rate 1/2 blocks
      const smsHdr = new Uint8Array([
        0x82, // Group=1, DPF=2 (Unconfirmed Data), pad=0
        0xa0, // SAP=10 (Short Data / SMS), pad=0
        0x00, 0x00, 0x5b, // Dst TG 91
        0x23, 0xca, 0x01, // Src 2345473
        0x02, 0x00, // 2 blocks to follow
        0x00, 0x00,
      ]);
      const smsHdrCrc = computeDmrCrcCcitt(smsHdr, 10, 0xcccc);
      smsHdr[10] = (smsHdrCrc >>> 8) & 0xff;
      smsHdr[11] = smsHdrCrc & 0xff;

      const smsText = new TextEncoder().encode('Hello from WebSDR DMR!');
      const blk1 = new Uint8Array(12);
      const blk2 = new Uint8Array(12);
      blk1.set(smsText.subarray(0, 12), 0);
      blk2.set(smsText.subarray(12, 20), 0);

      const b1 = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 1,
        dataType: 1, // Voice LC Header
        infoBytes12: voiceHeaderInfo,
      });
      const b2 = buildDmrDataBurstDibits({
        syncHex: 'D5D7F77FD757',
        colorCode: 0,
        dataType: 3, // CSBK
        infoBytes12: csbkInfo,
      });
      const b3 = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 1,
        dataType: 6, // Data Header
        infoBytes12: smsHdr,
      });
      const b4 = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 1,
        dataType: 7, // Rate 1/2 Data blk 1
        infoBytes12: blk1,
      });
      const b5 = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 1,
        dataType: 7, // Rate 1/2 Data blk 2
        infoBytes12: blk2,
      });

      const mod = modulateDmrBurstsIq({
        bursts: [
          { dibits: b1, offsetSymbols: 20 },
          { dibits: b2, offsetSymbols: 320 },
          { dibits: b3, offsetSymbols: 620 },
          { dibits: b4, offsetSymbols: 920 },
          { dibits: b5, offsetSymbols: 1220 },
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
    if (msg.kind === 'vdl2') {
      const gsif = buildSyntheticVdl2XidAvlc({
        groundIcao24: 0x2088a1,
        airportIcao: 'EGLL',
      });
      const acarsAvlc = buildSyntheticVdl2AcarsAvlc({
        srcIcao24: 0x40093e,
        dstIcao24: 0x2088a1,
        acarsBodyAscii: '2.G-XWBA\x15H11\x02M42ABA0117POSN N5128.4W00027.3 FL280 CLIMBING\x03',
      });
      const mod = modulateVdl2BurstIq({
        avlcFrames: [gsif, acarsAvlc],
        sampleRateHz: 63_000,
        freqOffsetHz: -620,
        snrDb: 21,
      });
      const demod = new Vdl2ChannelDemodulator(mod.sampleRateHz);
      const rawFrames = demod.processBasebandIq(mod.iq, mod.iq.length >>> 1, 136_975_000);
      vdl2Tracker.setActiveChannels([136_975_000]);
      const packets: DecodedPacket[] = [];
      for (const f of rawFrames) {
        const pkt = vdl2Tracker.processFrame(f);
        if (pkt) packets.push(pkt);
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'vdl2State', state: vdl2Tracker.getLiveState() });
      return;
    }
    if (msg.kind === 'aprs') {
      const f1 = buildSyntheticAx25AprsFrame({
        src: 'M0SDR-9',
        dst: 'APRS',
        digis: ['WIDE1-1*', 'WIDE2-1'],
        info: '!5128.42N/00018.65W>085/032/A=000120 WebSDR Mobile Test',
      });
      const f2 = buildSyntheticAx25AprsFrame({
        src: 'MB7UWX',
        dst: 'APRS',
        digis: ['WIDE2-1*'],
        info: '!5130.10N/00007.60W_240/008g014t058r000h68b10152',
      });
      const f3 = buildSyntheticAx25AprsFrame({
        src: 'G4ABC-7',
        dst: 'APRS',
        digis: ['WIDE1-1*'],
        info: ':M0SDR-9  :Good copy on 144.800 via WebSDR!{42',
      });
      const mod = modulateAprsPacketIq({
        ax25Frames: [f1, f2, f3],
        sampleRateHz: 32_000,
        freqOffsetHz: -580,
        snrDb: 20,
        preEmphasisTilt: 1.25,
      });
      const phy = new AprsPhyScanner(mod.sampleRateHz);
      const rawFrames = phy.processBasebandIq(mod.iq, mod.iq.length >>> 1, 144_800_000);
      const packets: DecodedPacket[] = [];
      for (const f of rawFrames) {
        const pkt = aprsTracker.processFrame(f);
        if (pkt) packets.push(pkt);
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'aprsState', state: aprsTracker.getLiveState() });
      return;
    }
    if (msg.kind === 'tpms') {
      const testCases = [
        modulateTpmsBurstIq({
          bits: buildSyntheticSchraderFskBits({
            sensorId32: 0x1a2b3c4d,
            pressureKpa: 235,
            tempC: 24,
            moving: true,
          }),
          modulation: 'FSK',
          baudHz: 10_000,
          freqOffsetHz: 12_000,
          snrDb: 22,
        }),
        modulateTpmsBurstIq({
          bits: buildSyntheticToyotaTpmsBits({
            sensorId32: 0x5f88012c,
            pressurePsi: 33.5,
            tempC: 21,
          }),
          modulation: 'FSK',
          encoding: 'diff_manchester',
          baudHz: 10_000,
          freqOffsetHz: -14_000,
          snrDb: 22,
        }),
        modulateTpmsBurstIq({
          bits: buildSyntheticFordTpmsBits({
            sensorId32: 0x09c417a2,
            pressurePsi: 35.0,
            tempC: 19,
          }),
          modulation: 'FSK',
          baudHz: 19_200,
          freqOffsetHz: 6_000,
          snrDb: 22,
        }),
        modulateTpmsBurstIq({
          bits: buildSyntheticSchraderOokBits({
            sensorId24: 0x84c219,
            pressureKpa: 220,
            tempC: 22,
          }),
          modulation: 'OOK',
          baudHz: 8_192,
          freqOffsetHz: -8_000,
          snrDb: 22,
        }),
      ];
      const phy = new TpmsPhyScanner(256_000);
      const packets: DecodedPacket[] = [];
      const now = Date.now();
      for (let i = 0; i < testCases.length; i++) {
        phy.reset();
        const m = testCases[i];
        const bursts = phy.processBasebandIq(m.iq, m.iq.length >>> 1, 433_920_000, now + i * 80);
        for (const b of bursts) {
          const pkt = tpmsTracker.processBurst(b, tpmsConfig.includeUnknown);
          if (pkt) packets.push(pkt);
        }
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'tpmsState', state: tpmsTracker.getLiveState() });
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
    if (msg.kind === 'sstv_pd120' || msg.kind === 'sstv_martin1') {
      await runSstvLoopbackTest(msg.kind === 'sstv_pd120' ? 'pd120' : 'martin1');
      return;
    }
    if (msg.kind === 'lrpt') {
      await runLrptLoopbackTest();
      return;
    }
    if (msg.kind === 'mpt1327') {
      const slots: Uint8Array[][] = [
        [buildMpt1327AlhCodeword({ waitTime: 6, m: 0, n: 0 })],
        [
          buildMpt1327BcastAdjCodeword({
            sysDef: 5,
            adjSysId: 0x2a4e,
            channel: 312,
            adjSite: 1,
          }),
        ],
        [
          buildMpt1327GtcCodeword({
            prefix: 20,
            ident1: 2401,
            ident2: 1105,
            channel: 412,
            isGroup: true,
          }),
        ],
        [buildMpt1327AhyCodeword({ prefix: 20, ident1: 3042, ident2: 1105 })],
      ];
      const mod = modulateMpt1327StreamIq({
        sysId: 0x2a4f,
        slots,
        sampleRateHz: 32_000,
        freqOffsetHz: -740,
        snrDb: 22,
      });
      const phy = new Mpt1327PhyScanner(mod.sampleRateHz);
      const frames = phy.processBasebandIq(mod.iq, mod.iq.length >>> 1, 163_000_000);
      const packets: DecodedPacket[] = [];
      for (const f of frames) {
        packets.push(...mpt1327Tracker.processFrame(f));
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'mpt1327State', state: mpt1327Tracker.getLiveState() });
      return;
    }
    if (msg.kind === 'gsm') {
      const iq = modulateSyntheticGsmBcchIq({
        sampleRateHz: 512_000,
        cfoHz: 11_750, // +12.5 ppm @ 940.0 MHz
        snrDb: 18,
        ncc: 3,
        bcc: 5,
        fn: 1_234_558,
        mcc: 234,
        mnc: 15,
        lac: 4102,
        cellId: 18432,
      });
      const phy = new GsmPhyScanner();
      phy.configure(512_000);
      const bursts = phy.processBasebandIq(iq, iq.length >>> 1, 940_000_000, Date.now());
      const packets: DecodedPacket[] = [];
      for (const b of bursts) {
        packets.push(...gsmTracker.ingestBurst(b));
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'gsmState', state: gsmTracker.getState() });
      return;
    }
    if (msg.kind === 'lte') {
      const iq = modulateSyntheticLteFrameIq({
        sampleRateHz: 2_048_000,
        pci: 347,
        dlBandwidthMhz: 10,
        txPorts: 2,
        sfn: 516,
        cfoHz: -1_850,
        snrDb: 16,
      });
      const phy = new LtePhyScanner();
      phy.configure(2_048_000, 'lte');
      const dets = phy.processIq(iq, iq.length >>> 1, 806_000_000, Date.now());
      const packets: DecodedPacket[] = [];
      for (const d of dets) {
        packets.push(...lteTracker.ingestDetection(d));
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'lteState', state: lteTracker.getState() });
      return;
    }
    if (msg.kind === 'nbiot') {
      const iq = modulateSyntheticNbIotIq({
        sampleRateHz: 256_000,
        ncellId: 284,
        txPorts: 2,
        sfnMsb4: 6,
        hyperSfnLsb2: 2,
        schedulingInfoSIB1: 5,
        systemInfoValueTag: 17,
        operationMode: 'guardband',
        rasterOffsetKhz: 2.5,
        mcc: 262,
        mnc: 1,
        tac: 12345,
        cellIdentity: 31_604_737, // eNB 123456, Sector 1
        freqBandIndicator: 20,
        cfoHz: 420,
        snrDb: 16,
      });
      const phy = new LtePhyScanner();
      phy.configure(256_000, 'nbiot');
      const dets = phy.processIq(iq, iq.length >>> 1, 800_000_000, Date.now());
      const packets: DecodedPacket[] = [];
      for (const d of dets) {
        packets.push(...lteTracker.ingestDetection(d));
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'lteState', state: lteTracker.getState() });
      return;
    }
    if (msg.kind === 'tetra') {
      const slots = [
        buildTetraSyncSlotBits({
          mcc: 234,
          mnc: 84,
          colorCode: 3,
          timeslot: 1,
          frameNum: 1,
          multiframeNum: 5,
          freqBand: 4,
          mainCarrier: 1626,
          locationArea: 3,
          airEncryption: false,
        }),
        buildTetraSyncSlotBits({
          mcc: 234,
          mnc: 84,
          colorCode: 3,
          timeslot: 2,
          frameNum: 1,
          multiframeNum: 5,
          freqBand: 4,
          mainCarrier: 1626,
          locationArea: 3,
          airEncryption: false,
        }),
        buildTetraSyncSlotBits({
          mcc: 234,
          mnc: 84,
          colorCode: 3,
          timeslot: 3,
          frameNum: 1,
          multiframeNum: 5,
          freqBand: 4,
          mainCarrier: 1626,
          locationArea: 3,
          airEncryption: false,
        }),
      ];
      const mod = modulateTetraSlotsIq({ slots, sampleRateHz: 72_000, cfoHz: -680, snrDb: 18 });
      const phy = new TetraPhyScanner(mod.sampleRateHz);
      const bursts = phy.processBasebandIq(mod.iq, mod.iq.length >>> 1, 440_650_000);
      const packets: DecodedPacket[] = [];
      for (const b of bursts) {
        packets.push(...tetraTracker.processBurst(b));
      }
      if (packets.length > 0) {
        postOut({ type: 'packets', packets });
      }
      postOut({ type: 'tetraState', state: tetraTracker.getLiveState() });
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
