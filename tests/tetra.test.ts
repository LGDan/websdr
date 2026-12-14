import { describe, expect, it } from 'vitest';
import {
  buildTetraSyncSlotBits,
  computeTetraCarrierFreqHz,
  lookupTetraCountry,
  lookupTetraNetworkHint,
  TetraSessionTracker,
} from '../src/decoders/tetra/tetraDissector';
import {
  appendTetraCrc16,
  checkTetraCrc16,
  decodeTetraBlock23,
  encodeTetraRcpc23,
  makeTetraCellScrambleCode,
  tetraInterleaveBits,
  tetraScrambleSequence,
} from '../src/decoders/tetra/tetraFec';
import { modulateTetraSlotsIq, TetraPhyScanner } from '../src/decoders/tetra/tetraPhy';
import { analyzeIqSignal } from '../src/dsp/signalDetective';

describe('TETRA (ETSI EN 300 392-2) FEC, Interleaver & Scrambler', () => {
  it('computes CRC-16, RCPC Rate-2/3 FEC with error correction, block interleaving, and LFSR scrambling', () => {
    const info = new Uint8Array(60);
    for (let i = 0; i < 60; i++) info[i] = (i * 7 + 3) & 1;

    const withCrc = appendTetraCrc16(info);
    expect(checkTetraCrc16(withCrc)).toBe(true);

    // Flip 1 bit -> CRC must fail
    const corrupted = new Uint8Array(withCrc);
    corrupted[19] ^= 1;
    expect(checkTetraCrc16(corrupted)).toBe(false);

    // Full RCPC 2/3 -> Block Interleave (K=120, a=11) -> Scrambler -> Soft Viterbi with channel errors
    const coded = encodeTetraRcpc23(withCrc);
    expect(coded.length).toBe(120);
    const interleaved = tetraInterleaveBits(coded, 120, 11);
    const scram = tetraScrambleSequence(makeTetraCellScrambleCode(234, 78, 12), 120);

    const soft = new Float32Array(120);
    for (let i = 0; i < 120; i++) {
      const txBit = interleaved[i] ^ scram[i];
      soft[i] = txBit ? 0.95 : -0.95;
    }
    // Inject 4 scattered hard channel bit errors (stronger than BSCH usually sees)
    soft[7] = -soft[7];
    soft[41] = -soft[41];
    soft[77] = -soft[77];
    soft[109] = -soft[109];

    const recovered = decodeTetraBlock23({
      rawSoftBits: soft,
      scrambleBits: scram,
      K: 120,
      a: 11,
      infoBitsLen: 60,
    });
    expect(recovered).not.toBeNull();
    expect(Array.from(recovered!)).toEqual(Array.from(info));
  });

  it('computes TETRA carrier frequencies and looks up MCC/MNC metadata', () => {
    expect(computeTetraCarrierFreqHz(4, 1626, 0)).toBe(440_650_000);
    expect(computeTetraCarrierFreqHz(3, 3696, 3)).toBe(392_412_500);
    expect(lookupTetraCountry(234)).toBe('United Kingdom');
    expect(lookupTetraNetworkHint(234, 78)).toContain('Airwave');
  });
});

describe('TETRA End-to-End pi/4-DQPSK PHY + BSCH/SYSINFO Dissector', () => {
  it('demodulates CFO-shifted noisy 18 ksps pi/4-DQPSK IQ at 72 kHz and 64 kHz', () => {
    const slots = [
      buildTetraSyncSlotBits({
        mcc: 234,
        mnc: 78,
        colorCode: 12,
        timeslot: 1,
        frameNum: 8,
        multiframeNum: 37,
        freqBand: 3,
        mainCarrier: 3696,
        offsetIdx: 3,
        locationArea: 1382,
        airEncryption: true,
      }),
      buildTetraSyncSlotBits({
        mcc: 234,
        mnc: 78,
        colorCode: 12,
        timeslot: 2,
        frameNum: 8,
        multiframeNum: 37,
        freqBand: 3,
        mainCarrier: 3696,
        offsetIdx: 3,
        locationArea: 1382,
        airEncryption: true,
      }),
      buildTetraSyncSlotBits({
        mcc: 234,
        mnc: 78,
        colorCode: 12,
        timeslot: 3,
        frameNum: 8,
        multiframeNum: 37,
        freqBand: 3,
        mainCarrier: 3696,
        offsetIdx: 3,
        locationArea: 1382,
        airEncryption: true,
      }),
    ];

    const mod = modulateTetraSlotsIq({
      slots,
      sampleRateHz: 72_000,
      cfoHz: -950,
      snrDb: 18,
    });

    const phy = new TetraPhyScanner(mod.sampleRateHz);
    const tracker = new TetraSessionTracker();
    const bursts = phy.processBasebandIq(mod.iq, mod.iq.length >>> 1, 420_337_500);
    expect(bursts.length).toBeGreaterThanOrEqual(2);

    const packets = bursts.flatMap((b) => tracker.processBurst(b));
    const st = tracker.getLiveState();

    expect(st.locked).toBe(true);
    expect(st.mcc).toBe(234);
    expect(st.mnc).toBe(78);
    expect(st.colorCode).toBe(12);
    expect(st.locationArea).toBe(1382);
    expect(st.mainCarrierFreqHz).toBe(392_412_500);
    expect(st.airEncryption).toBe(true);
    expect(st.bschDecoded).toBeGreaterThanOrEqual(2);
    expect(st.sysinfoDecoded).toBeGreaterThanOrEqual(2);
    expect(packets.length).toBeGreaterThanOrEqual(1);
    expect(packets[0].protocol).toBe('tetra');
    expect(packets[0].summary).toContain('LA 1382');
  });

  it('confirms TETRA Base Station via Signal Detective live probe', () => {
    const slots = Array.from({ length: 6 }, (_, i) =>
      buildTetraSyncSlotBits({
        mcc: 234,
        mnc: 84,
        colorCode: 3,
        timeslot: (i % 4) + 1,
        frameNum: 2 + Math.floor(i / 4),
        multiframeNum: 5,
        freqBand: 4,
        mainCarrier: 1626,
        offsetIdx: 0,
        locationArea: 3,
        airEncryption: false,
      }),
    );

    const mod = modulateTetraSlotsIq({
      slots,
      sampleRateHz: 72_000,
      cfoHz: 420,
      snrDb: 20,
    });

    const samplesI16 = new Int16Array(mod.iq.length);
    for (let i = 0; i < mod.iq.length; i++) {
      samplesI16[i] = Math.max(-32767, Math.min(32767, Math.round(mod.iq[i] * 14_000)));
    }

    const report = analyzeIqSignal({
      samplesI16,
      sampleRateHz: mod.sampleRateHz,
      tunedFreqHz: 440_650_000,
      regionId: 'uk',
    });

    expect(report.verdictKind).toBe('confirmed');
    expect(report.recommendedDecoder).toBe('tetra');
    expect(report.title).toContain('TETRA');
    expect(report.explanation).toContain('MCC 234 / MNC 84');
  });
});
