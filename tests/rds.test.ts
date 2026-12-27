import { describe, expect, it } from 'vitest';
import { WfmDemodulator } from '../src/dsp/demodulators/wfm';
import {
  computeRdsSyndrome,
  decodeRbdsCallsign,
  encodeRdsBlock,
  getRdsPtyName,
  RDS_OFFSET_A,
  RDS_OFFSET_B,
  RDS_OFFSET_C,
  RDS_OFFSET_D,
  RdsParser,
} from '../src/dsp/rds/rdsParser';
import { RdsPhy } from '../src/dsp/rds/rdsPhy';

/** Builds a 4-block (104-bit) RDS group bit array. */
function encodeGroupBits(a: number, b: number, c: number, d: number): number[] {
  const blocks = [
    encodeRdsBlock(a, RDS_OFFSET_A),
    encodeRdsBlock(b, RDS_OFFSET_B),
    encodeRdsBlock(c, RDS_OFFSET_C),
    encodeRdsBlock(d, RDS_OFFSET_D),
  ];
  const bits: number[] = [];
  for (const blk of blocks) {
    for (let i = 25; i >= 0; i--) {
      bits.push((blk >>> i) & 1);
    }
  }
  return bits;
}

/** Synthesizes a realistic broadcast FM MPX stream containing mono audio, 19 kHz pilot, 38 kHz stereo, and 57 kHz RDS. */
function synthesizeFmMpxWithRds(options: {
  bits: number[];
  sampleRateHz: number;
  rdsCarrierOffsetHz?: number;
  rdsPhaseRad?: number;
  includeStereoPilot?: boolean;
  rdsAmplitude?: number;
}): Float32Array {
  const {
    bits,
    sampleRateHz,
    rdsCarrierOffsetHz = 0,
    rdsPhaseRad = 0,
    includeStereoPilot = true,
    rdsAmplitude = 0.055,
  } = options;

  // Differential encode -> bi-phase half-symbols at 2375 Hz
  const halfSymbols: number[] = [];
  let prevDiff = 0;
  for (const b of bits) {
    const diff = prevDiff ^ (b & 1);
    prevDiff = diff;
    if (diff === 1) {
      halfSymbols.push(1, -1);
    } else {
      halfSymbols.push(-1, 1);
    }
  }

  const samplesPerHalf = sampleRateHz / 2_375;
  const totalSamples = Math.ceil(halfSymbols.length * samplesPerHalf);
  const mpx = new Float32Array(totalSamples);

  // Smooth half-symbol pulse shaping (raised-cosine-like half-sine / boxcar filtered)
  const rdsBaseband = new Float32Array(totalSamples);
  for (let n = 0; n < totalSamples; n++) {
    const idx = Math.floor(n / samplesPerHalf);
    rdsBaseband[n] = idx < halfSymbols.length ? halfSymbols[idx] : 0;
  }

  // Apply gentle 2-pass moving average (~0.35 * T_half) to emulate IEC 62106 band-limiting
  const win = Math.max(1, Math.round(samplesPerHalf * 0.4));
  const shaped = new Float32Array(totalSamples);
  let acc = 0;
  for (let n = 0; n < totalSamples; n++) {
    acc += rdsBaseband[n];
    if (n >= win) acc -= rdsBaseband[n - win];
    shaped[n] = acc / win;
  }

  const twoPiOverFs = (2 * Math.PI) / sampleRateHz;
  const rdsFreq = 57_000 + rdsCarrierOffsetHz;

  for (let n = 0; n < totalSamples; n++) {
    // 1 kHz mono (L+R) audio
    let s = 0.45 * Math.sin(twoPiOverFs * 1_000 * n);
    if (includeStereoPilot) {
      // 19 kHz stereo pilot (9% deviation)
      s += 0.09 * Math.sin(twoPiOverFs * 19_000 * n);
      // 38 kHz stereo (L-R) DSB-SC modulated with 12 kHz audio (sidebands at 26 & 50 kHz)
      s +=
        0.25 *
        Math.sin(twoPiOverFs * 12_000 * n) *
        Math.sin(twoPiOverFs * 38_000 * n);
    }
    // 57 kHz BPSK RDS subcarrier
    s += rdsAmplitude * shaped[n] * Math.cos(twoPiOverFs * rdsFreq * n + rdsPhaseRad);
    mpx[n] = s;
  }

  return mpx;
}

describe('RDS / RBDS decoder', () => {
  it('computes exact syndromes and decodes PS, RT, PTY, TP/TA, AF, and Clock Time from bitstreams', () => {
    const blkA = encodeRdsBlock(0xc201, RDS_OFFSET_A);
    expect(computeRdsSyndrome(blkA)).toBe(RDS_OFFSET_A);

    const parser = new RdsParser();
    const pi = 0xc201;
    const ps = 'WEBSDRFM';
    const rt = 'Now Playing: Signal Test\r       ';

    const stream: number[] = [];
    // Repeat groups to confirm stability & 2-hit PS filtering
    for (let rep = 0; rep < 3; rep++) {
      // Group 0A: 4 segments of PS + AFs (95.8 MHz = 83, 100.1 MHz = 126)
      for (let seg = 0; seg < 4; seg++) {
        const b =
          (0 << 12) | // Group 0A
          (1 << 10) | // TP = 1
          (10 << 5) | // PTY = 10 (Pop Music)
          (1 << 4) | // TA = 1
          (1 << 3) | // Music = 1
          seg;
        const c = seg === 0 ? (83 << 8) | 126 : (205 << 8) | 205;
        const d = (ps.charCodeAt(seg * 2) << 8) | ps.charCodeAt(seg * 2 + 1);
        stream.push(...encodeGroupBits(pi, b, c, d));
      }

      // Group 2A: RadioText (4 chars per segment)
      for (let seg = 0; seg < 8; seg++) {
        const b = (2 << 12) | (1 << 10) | (10 << 5) | (0 << 4) | seg;
        const base = seg * 4;
        const c = (rt.charCodeAt(base) << 8) | rt.charCodeAt(base + 1);
        const d = (rt.charCodeAt(base + 2) << 8) | rt.charCodeAt(base + 3);
        stream.push(...encodeGroupBits(pi, b, c, d));
      }

      // Group 4A: 14:30 UTC with +01:00 local offset (2 half-hours) => 15:30 UTC+01:00
      const utcHour = 14;
      const utcMin = 30;
      const offsetHalfHours = 2;
      const b4 = (4 << 12) | (1 << 10) | (10 << 5);
      const c4 = (utcHour >>> 4) & 0x01;
      const d4 = ((utcHour & 0x0f) << 12) | (utcMin << 6) | offsetHalfHours;
      stream.push(...encodeGroupBits(pi, b4, c4, d4));
    }

    // Feed with a leading garbage prefix to verify bit-level sync acquisition
    for (let i = 0; i < 19; i++) parser.pushBit(i & 1);
    for (const bit of stream) parser.pushBit(bit);

    const snap = parser.getSnapshot(true);
    expect(snap.synced).toBe(true);
    expect(snap.stereoPilot).toBe(true);
    expect(snap.qualityPct).toBe(100);
    expect(snap.pi).toBe(0xc201);
    expect(snap.ps).toBe('WEBSDRFM');
    expect(snap.rt).toBe('Now Playing: Signal Test');
    expect(snap.pty).toBe(10);
    expect(snap.tp).toBe(true);
    expect(snap.ta).toBe(true);
    expect(snap.isMusic).toBe(true);
    expect(snap.afListHz).toEqual([95_800_000, 100_100_000]);
    expect(snap.clockTime).toBe('15:30 UTC+01:00');
  });

  it('decodes North American RBDS callsigns and switches RDS vs RBDS PTY tables', () => {
    expect(decodeRbdsCallsign(0x54a8)).toBe('WAAA');
    expect(decodeRbdsCallsign(0x1000)).toBe('KAAA');
    // WNYC = 0x54A8 + (13*676 + 24*26 + 2) = 0x54A8 + 9414 = 0x796E
    expect(decodeRbdsCallsign(0x796e)).toBe('WNYC');
    expect(decodeRbdsCallsign(0xc201)).toBeNull();

    expect(getRdsPtyName(10, false)).toBe('Pop Music');
    expect(getRdsPtyName(10, true)).toBe('Country');
    expect(getRdsPtyName(0, false)).toBeNull();
  });

  it('demodulates 57 kHz RDS & 19 kHz stereo pilot from a full composite FM MPX signal with phase/freq offset', () => {
    const sampleRateHz = 256_000;
    const pi = 0x5a3b;
    const ps = 'TEST FM ';
    const rt = 'Live 57kHz Costas Lock!\r        ';

    const bits: number[] = [];
    // Repeat enough groups (~1.8 seconds of RDS) for Costas + Gardner + sync + PS + RT
    for (let rep = 0; rep < 6; rep++) {
      for (let seg = 0; seg < 4; seg++) {
        const b = (0 << 12) | (1 << 10) | (11 << 5) | (1 << 3) | seg;
        const c = (113 << 8) | 125; // 98.8 & 100.0 MHz
        const d = (ps.charCodeAt(seg * 2) << 8) | ps.charCodeAt(seg * 2 + 1);
        bits.push(...encodeGroupBits(pi, b, c, d));
      }
      for (let seg = 0; seg < 8; seg++) {
        const b = (2 << 12) | (1 << 10) | (11 << 5) | seg;
        const base = seg * 4;
        const c = (rt.charCodeAt(base) << 8) | rt.charCodeAt(base + 1);
        const d = (rt.charCodeAt(base + 2) << 8) | rt.charCodeAt(base + 3);
        bits.push(...encodeGroupBits(pi, b, c, d));
      }
    }

    const mpx = synthesizeFmMpxWithRds({
      bits,
      sampleRateHz,
      rdsCarrierOffsetHz: 2.5, // ~44 ppm crystal offset
      rdsPhaseRad: 1.15, // Arbitrary ~66° phase offset
      includeStereoPilot: true,
      rdsAmplitude: 0.055,
    });

    const phy = new RdsPhy(sampleRateHz);
    const parser = new RdsParser();
    phy.processMpx(mpx, mpx.length, (bit) => parser.pushBit(bit));

    const snap = parser.getSnapshot(phy.stereoPilot);
    expect(snap.stereoPilot).toBe(true);
    expect(snap.synced).toBe(true);
    expect(snap.pi).toBe(0x5a3b);
    expect(snap.ps).toBe('TEST FM');
    expect(snap.rt).toBe('Live 57kHz Costas Lock!');
    expect(snap.pty).toBe(11);
    expect(snap.afListHz).toEqual([98_800_000, 100_000_000]);
  });

  it('decodes RDS end-to-end through WfmDemodulator from FM-modulated complex baseband IQ', () => {
    const fs = 256_000;
    const pi = 0x2468;
    const ps = 'RADIO 42';
    const bits: number[] = [];

    for (let rep = 0; rep < 8; rep++) {
      for (let seg = 0; seg < 4; seg++) {
        const b = (0 << 12) | (1 << 10) | (1 << 5) | seg;
        const c = (205 << 8) | 205;
        const d = (ps.charCodeAt(seg * 2) << 8) | ps.charCodeAt(seg * 2 + 1);
        bits.push(...encodeGroupBits(pi, b, c, d));
      }
    }

    const mpx = synthesizeFmMpxWithRds({
      bits,
      sampleRateHz: fs,
      rdsCarrierOffsetHz: -1.8,
      rdsPhaseRad: 2.4,
      includeStereoPilot: true,
      rdsAmplitude: 0.06,
    });

    // FM modulate MPX at ±75 kHz deviation into complex baseband IQ
    const iq = new Float32Array(mpx.length * 2);
    const kf = (2 * Math.PI * 75_000) / fs;
    let phase = 0;
    for (let n = 0; n < mpx.length; n++) {
      phase += kf * mpx[n];
      if (phase > Math.PI) phase -= 2 * Math.PI;
      else if (phase < -Math.PI) phase += 2 * Math.PI;
      iq[n * 2] = Math.cos(phase);
      iq[n * 2 + 1] = Math.sin(phase);
    }

    const wfm = new WfmDemodulator();
    wfm.configure(fs, 200_000, 48_000);
    const audioOut = new Float32Array(Math.ceil(mpx.length * 0.25) + 128);

    // Feed in realistic 8192-sample chunks
    const chunkSize = 8192;
    for (let offset = 0; offset < mpx.length; offset += chunkSize) {
      const count = Math.min(chunkSize, mpx.length - offset);
      wfm.process(iq.subarray(offset * 2, (offset + count) * 2), count, audioOut);
    }

    const snap = wfm.getRdsSnapshot();
    expect(snap.stereoPilot).toBe(true);
    expect(snap.synced).toBe(true);
    expect(snap.pi).toBe(0x2468);
    expect(snap.ps).toBe('RADIO 42');
    expect(snap.pty).toBe(1);
  });
});
