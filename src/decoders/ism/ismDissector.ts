import type { DecodedPacket, IsmPulseBurst } from '../types';
import { computeFineOffsetCrc8 } from './ismPhy';

let ismSeq = 1;

interface PulseRow {
  pulses: number[];
  gaps: number[];
}

function bitsToBytes(bits: number[]): Uint8Array {
  const byteLen = Math.ceil(bits.length / 8);
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) {
      out[i >> 3] |= 1 << (7 - (i & 7));
    }
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

function readUint(bits: number[], start: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) {
    v = (v << 1) | (bits[start + i] & 1);
  }
  return v >>> 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/**
 * Splits a multi-repeat OOK burst into individual repeated frames whenever a sync gap
 * (`>= syncMinUs`) occurs.
 */
function splitBurstIntoRows(burst: IsmPulseBurst, syncMinUs: number): PulseRow[] {
  const rows: PulseRow[] = [];
  let curP: number[] = [];
  let curG: number[] = [];

  for (let i = 0; i < burst.pulsesUs.length; i++) {
    const p = burst.pulsesUs[i];
    const g = burst.gapsUs[i];
    curP.push(p);
    curG.push(g);
    if (g >= syncMinUs || i === burst.pulsesUs.length - 1) {
      if (curP.length >= 8) {
        rows.push({ pulses: curP, gaps: curG });
      }
      curP = [];
      curG = [];
    }
  }
  return rows;
}

function findConsensusBitstring(bitStrings: string[]): { bits: string; repeats: number } | null {
  if (bitStrings.length === 0) return null;
  const counts = new Map<string, number>();
  for (const s of bitStrings) {
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [k, c] of counts.entries()) {
    if (c > bestCount || (c === bestCount && k.length > best.length)) {
      best = k;
      bestCount = c;
    }
  }
  return best ? { bits: best, repeats: bestCount } : null;
}

function makeIsmPacket(
  burst: IsmPulseBurst,
  opts: {
    phyLabel: string;
    sourceLabel: string;
    summary: string;
    crcValid: boolean | null;
    payload: Uint8Array;
    details: Record<string, string | number | boolean | null>;
  },
): DecodedPacket {
  return {
    id: `ism-${burst.timestampMs}-${ismSeq++}`,
    timestampMs: burst.timestampMs,
    freqHz: burst.freqHz,
    protocol: 'ism',
    phyLabel: opts.phyLabel,
    sf: 7,
    bandwidthHz: 120_000,
    codingRate: opts.crcValid ? 'CRC' : 'OOK',
    syncWord: 0,
    snrDb: burst.snrDb,
    cfoHz: 0,
    crcValid: opts.crcValid,
    payloadHex: bytesToHex(opts.payload),
    payloadBytes: Array.from(opts.payload),
    sourceLabel: opts.sourceLabel,
    summary: opts.summary,
    details: {
      Frequency: `${(burst.freqHz / 1_000_000).toFixed(3)} MHz`,
      Pulses: burst.pulsesUs.length,
      ...opts.details,
    },
  };
}

/**
 * 1. Fine Offset / Ecowitt WH2 / WH5 / WH1080 Weather Sensor (PWM + CRC-8 0x31).
 *    Bit 1: ~500 µs pulse + ~1000 µs gap
 *    Bit 0: ~1500 µs pulse + ~1000 µs gap
 */
function tryDecodeFineOffsetWh2(burst: IsmPulseBurst): DecodedPacket | null {
  const rows = splitBurstIntoRows(burst, 3_500);
  for (const row of rows) {
    if (row.pulses.length < 44 || row.pulses.length > 56) continue;

    // Verify gaps are uniform around ~1000 µs (except trailing sync gap)
    const innerGaps = row.gaps.slice(0, -1);
    const medGap = median(innerGaps);
    if (medGap < 700 || medGap > 1400) continue;

    // Decode PWM bits: short (~500 µs) = 1, long (~1500 µs) = 0
    const bits: number[] = [];
    let validPulses = true;
    for (let i = 0; i < row.pulses.length; i++) {
      const p = row.pulses[i];
      if (p >= 300 && p <= 850) {
        bits.push(1);
      } else if (p >= 1100 && p <= 1900) {
        bits.push(0);
      } else {
        validPulses = false;
        break;
      }
    }
    if (!validPulses || bits.length < 44) continue;

    // Search for 0xFE sync byte (`11111110`) followed by 40-bit CRC-8 verified payload
    for (let off = 0; off <= bits.length - 48; off++) {
      if (readUint(bits, off, 8) !== 0xfe) continue;
      const b = new Uint8Array(5);
      for (let k = 0; k < 5; k++) {
        b[k] = readUint(bits, off + 8 + k * 8, 8);
      }
      if (computeFineOffsetCrc8(b, 4) !== b[4]) continue;

      const family = (b[0] >> 4) & 0x0f;
      if (family !== 0x4 && family !== 0x5 && family !== 0x3) continue;

      const sensorId = ((b[0] & 0x0f) << 4) | ((b[1] >> 4) & 0x0f);
      const rawTemp12 = ((b[1] & 0x0f) << 8) | b[2];
      const sign = (rawTemp12 & 0x800) !== 0 ? -1 : 1;
      const tempC = (sign * (rawTemp12 & 0x7ff)) / 10;
      if (tempC < -45 || tempC > 70) continue;

      const humidity = b[3] <= 100 ? b[3] : null;
      const humText = humidity !== null ? ` · ${humidity}% RH` : '';
      const idHex = sensorId.toString(16).padStart(2, '0').toUpperCase();

      return makeIsmPacket(burst, {
        phyLabel: 'OOK-PWM · WH2',
        sourceLabel: `WH2 #${idHex}`,
        summary: `Fine Offset WH2 Weather: ${tempC.toFixed(1)}°C${humText}`,
        crcValid: true,
        payload: b,
        details: {
          Model: 'Fine Offset / Ecowitt WH2',
          'Sensor ID': `0x${idHex}`,
          Temperature: `${tempC.toFixed(1)} °C`,
          Humidity: humidity !== null ? `${humidity}%` : 'N/A',
          'CRC-8': `0x${b[4].toString(16).padStart(2, '0').toUpperCase()} (OK)`,
        },
      });
    }
  }
  return null;
}

/**
 * 2. Nexus / Rubicson / Prologue / Digoo / Auriol 36-bit Temp & Humidity Sensor (OOK-PPM).
 *    Pulse: ~500 µs; Short gap ('0'): ~1000 µs; Long gap ('1'): ~2000 µs; Sync gap: ~4000 µs.
 */
function tryDecodeNexusWeather(burst: IsmPulseBurst): DecodedPacket | null {
  const rows = splitBurstIntoRows(burst, 3_000);
  const validFrames: string[] = [];

  for (const row of rows) {
    // 36 data bits + 1 trailing stop pulse (37 pulses total, or 36 if stop pulse clipped)
    if (row.pulses.length < 36 || row.pulses.length > 38) continue;

    const medP = median(row.pulses);
    if (medP < 320 || medP > 720) continue;

    const bits: number[] = [];
    let ok = true;
    for (let i = 0; i < 36; i++) {
      const g = row.gaps[i];
      if (g >= 720 && g <= 1380) {
        bits.push(0);
      } else if (g >= 1580 && g <= 2550) {
        bits.push(1);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    // Fixed 0xF check nibble at bits 24..27
    if (readUint(bits, 24, 4) !== 0x0f) continue;

    const rawTemp = readUint(bits, 12, 12);
    const signedTemp = (rawTemp & 0x800) !== 0 ? rawTemp - 4096 : rawTemp;
    const tempC = signedTemp / 10;
    if (tempC < -40 || tempC > 65) continue;

    const hum = readUint(bits, 28, 8);
    if (hum > 100 && hum !== 0xff) continue;

    validFrames.push(bits.join(''));
  }

  const consensus = findConsensusBitstring(validFrames);
  if (!consensus) return null;
  // Require at least 2 matching repeats if the burst had multiple rows, or 1 crisp 36-bit row
  if (rows.length >= 2 && consensus.repeats < 2) return null;

  const bits = Array.from(consensus.bits, (c) => (c === '1' ? 1 : 0));
  const sensorId = readUint(bits, 0, 8);
  const batteryOk = bits[8] === 1;
  const channel = readUint(bits, 10, 2) + 1;
  const rawTemp = readUint(bits, 12, 12);
  const signedTemp = (rawTemp & 0x800) !== 0 ? rawTemp - 4096 : rawTemp;
  const tempC = signedTemp / 10;
  const humRaw = readUint(bits, 28, 8);
  const humidity = humRaw <= 100 && humRaw > 0 ? humRaw : null;

  const idHex = sensorId.toString(16).padStart(2, '0').toUpperCase();
  const humText = humidity !== null ? ` · ${humidity}% RH` : '';
  const batText = batteryOk ? 'Bat OK' : 'LOW BAT';

  return makeIsmPacket(burst, {
    phyLabel: 'OOK-PPM · Nexus',
    sourceLabel: `Nexus #${idHex} Ch${channel}`,
    summary: `Nexus Temp/Hum: ${tempC.toFixed(1)}°C${humText} · Ch ${channel} · ${batText}`,
    crcValid: null,
    payload: bitsToBytes(bits),
    details: {
      Model: 'Nexus / Rubicson / Auriol (36-bit)',
      'Sensor ID': `0x${idHex}`,
      Channel: channel,
      Temperature: `${tempC.toFixed(1)} °C`,
      Humidity: humidity !== null ? `${humidity}%` : 'Temp-only',
      Battery: batteryOk ? 'OK' : 'LOW',
      Repeats: consensus.repeats,
    },
  });
}

/**
 * 3. EV1527 / PT2262 / SC2262 24-bit Wireless Keyfob, Doorbell, PIR, or RF Socket (1:3 PWM).
 */
function tryDecodeEv1527Fob(burst: IsmPulseBurst): DecodedPacket | null {
  // Find sync gaps (>= 4000 µs or >= 4x typical pulse)
  const rows = splitBurstIntoRows(burst, 4_000);
  const validFrames: string[] = [];
  let avgBitPeriodUs = 0;

  for (const row of rows) {
    // 24 data bits + 1 sync pulse = 25 pulses (or 24 if trailing sync omitted)
    if (row.pulses.length < 24 || row.pulses.length > 26) continue;

    const bits: number[] = [];
    let periodSum = 0;
    let ok = true;

    for (let i = 0; i < 24; i++) {
      const p = row.pulses[i];
      const g = row.gaps[i];
      const short = Math.min(p, g);
      const long = Math.max(p, g);
      if (short < 150 || short > 750) {
        ok = false;
        break;
      }
      const ratio = long / short;
      if (ratio < 1.9 || ratio > 4.6) {
        ok = false;
        break;
      }
      bits.push(p > g ? 1 : 0);
      periodSum += p + g;
    }
    if (!ok) continue;

    // Check consistent bit period across all 24 bits
    const meanPeriod = periodSum / 24;
    let consistent = true;
    for (let i = 0; i < 24; i++) {
      const per = row.pulses[i] + row.gaps[i];
      if (Math.abs(per - meanPeriod) > meanPeriod * 0.32) {
        consistent = false;
        break;
      }
    }
    if (!consistent) continue;

    validFrames.push(bits.join(''));
    avgBitPeriodUs = Math.round(meanPeriod);
  }

  const consensus = findConsensusBitstring(validFrames);
  // Require at least 2 identical 24-bit repeats to avoid random noise false positives
  if (!consensus || consensus.repeats < 2) return null;

  const bits = Array.from(consensus.bits, (c) => (c === '1' ? 1 : 0));
  const address20 = readUint(bits, 0, 20);
  const button4 = readUint(bits, 20, 4);
  const addrHex = address20.toString(16).padStart(5, '0').toUpperCase();
  const btnBin = button4.toString(2).padStart(4, '0');

  return makeIsmPacket(burst, {
    phyLabel: 'OOK-PWM · EV1527',
    sourceLabel: `EV1527 #${addrHex}`,
    summary: `EV1527/PT2262 Remote: Addr 0x${addrHex} · Code 0x${button4.toString(16).toUpperCase()} (${btnBin}) ×${consensus.repeats}`,
    crcValid: null,
    payload: bitsToBytes(bits),
    details: {
      Model: 'EV1527 / PT2262 / SC2262 (24-bit)',
      Address: `0x${addrHex}`,
      'Data / Button': `0x${button4.toString(16).toUpperCase()} (bin ${btnBin})`,
      'Bit Period': `${avgBitPeriodUs} µs`,
      Repeats: consensus.repeats,
    },
  });
}

/**
 * 4. Generic OOK Pulse/Bit Analyzer fallback:
 *    Auto-classifies unknown 433/868 MHz sensors & fobs into PWM vs PPM, requiring clean
 *    repeated frames (>= 2 identical rows of 12..128 bits) and crisp bimodal timings so
 *    continuous RF noise / FSK interference is never misreported as OOK.
 */
function tryDecodeGenericOok(burst: IsmPulseBurst): DecodedPacket | null {
  const medGapAll = median(Array.from(burst.gapsUs));
  const syncGapThresh = Math.max(2_800, medGapAll * 2.4);
  const rows = splitBurstIntoRows(burst, syncGapThresh);
  // Real OOK sensors/fobs repeat frames (2..12 times) separated by sync gaps
  if (rows.length < 2) return null;

  const usableRows = rows.filter((r) => r.pulses.length >= 12 && r.pulses.length <= 128);
  if (usableRows.length < 2) return null;

  // Measure pulse & inner-gap spread to classify PWM vs PPM
  const allPulses: number[] = [];
  const allInnerGaps: number[] = [];
  for (const r of usableRows) {
    for (let i = 0; i < r.pulses.length; i++) allPulses.push(r.pulses[i]);
    for (let i = 0; i < r.gaps.length - 1; i++) allInnerGaps.push(r.gaps[i]);
  }
  if (allPulses.length < 24 || allInnerGaps.length < 22) return null;

  const pSorted = [...allPulses].sort((a, b) => a - b);
  const gSorted = [...allInnerGaps].sort((a, b) => a - b);
  const pLow = pSorted[Math.floor(pSorted.length * 0.15)];
  const pHigh = pSorted[Math.floor(pSorted.length * 0.85)];
  const gLow = gSorted[Math.floor(gSorted.length * 0.15)];
  const gHigh = gSorted[Math.floor(gSorted.length * 0.85)];

  const pRatio = pHigh / Math.max(1, pLow);
  const gRatio = gHigh / Math.max(1, gLow);

  const isPwm = pRatio >= 1.75 && pRatio >= gRatio;
  const isPpm = gRatio >= 1.65 && gRatio > pRatio;
  if (!isPwm && !isPpm) return null;

  const lowRef = isPwm ? pLow : gLow;
  const highRef = isPwm ? pHigh : gHigh;
  const threshold = (lowRef + highRef) * 0.5;
  const deadLow = lowRef + (highRef - lowRef) * 0.35;
  const deadHigh = lowRef + (highRef - lowRef) * 0.65;

  // Reject random-timing noise: real OOK has two crisp clusters with few samples in the middle
  const samples = isPwm ? allPulses : allInnerGaps;
  let fuzzyCount = 0;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i] > deadLow && samples[i] < deadHigh) fuzzyCount++;
  }
  if (fuzzyCount / samples.length > 0.18) return null;

  const decodedRows: string[] = [];
  for (const r of usableRows) {
    const count = isPwm ? r.pulses.length : Math.max(0, r.gaps.length - 1);
    if (count < 12 || count > 128) continue;
    let s = '';
    for (let i = 0; i < count; i++) {
      const val = isPwm ? r.pulses[i] : r.gaps[i];
      s += val > threshold ? '1' : '0';
    }
    decodedRows.push(s);
  }

  const consensus = findConsensusBitstring(decodedRows);
  if (!consensus || consensus.repeats < 2) return null;

  // Reject degenerate all-0 or all-1 bursts
  let ones = 0;
  for (let i = 0; i < consensus.bits.length; i++) {
    if (consensus.bits[i] === '1') ones++;
  }
  const oneFrac = ones / consensus.bits.length;
  if (oneFrac < 0.08 || oneFrac > 0.92) return null;

  const bits = Array.from(consensus.bits, (c) => (c === '1' ? 1 : 0));
  const payload = bitsToBytes(bits);
  const hexCompact = bytesToHex(payload);
  const modName = isPwm ? 'OOK-PWM' : 'OOK-PPM';

  return makeIsmPacket(burst, {
    phyLabel: `${modName} · ${bits.length}b`,
    sourceLabel: `OOK ${bits.length}b`,
    summary: `Generic ${modName} (${bits.length} bits ×${consensus.repeats}): ${hexCompact.slice(0, 40)}${hexCompact.length > 40 ? '…' : ''}`,
    crcValid: null,
    payload,
    details: {
      Modulation: modName,
      'Bit Length': `${bits.length} bits`,
      Repeats: consensus.repeats,
      'Pulse (µs)': `${Math.round(pLow)}–${Math.round(pHigh)} µs`,
      'Gap (µs)': `${Math.round(gLow)}–${Math.round(gHigh)} µs`,
    },
  });
}

/**
 * Runs all registered 433/868 MHz ISM sensor & OOK device dissectors on a captured pulse burst.
 */
export function dissectIsmBurst(
  burst: IsmPulseBurst,
  includeUnknown = true,
): DecodedPacket | null {
  return (
    tryDecodeFineOffsetWh2(burst) ??
    tryDecodeNexusWeather(burst) ??
    tryDecodeEv1527Fob(burst) ??
    (includeUnknown ? tryDecodeGenericOok(burst) : null)
  );
}
