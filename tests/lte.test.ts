import { describe, expect, it } from 'vitest';
import {
  buildLteMib24Bits,
  decodeLtePbchFrame,
  encodeLtePbch,
  freqHzToLteEarfcn,
  LteSessionTracker,
} from '../src/decoders/lte/lteDissector';
import { LtePhyScanner } from '../src/decoders/lte/ltePhy';
import {
  modulateSyntheticLteFrameIq,
  modulateSyntheticNbIotIq,
} from '../src/decoders/lte/lteSynth';

describe('4G LTE & NB-IoT Cell Tower Decoder', () => {
  it('resolves UK/EU LTE bands and EARFCNs accurately', () => {
    const b20 = freqHzToLteEarfcn(806_000_000);
    expect(b20).not.toBeNull();
    expect(b20!.band).toBe(20);
    expect(b20!.earfcn).toBe(6300);

    const b8 = freqHzToLteEarfcn(930_100_000);
    expect(b8).not.toBeNull();
    expect(b8!.band).toBe(8);
    expect(b8!.earfcn).toBe(3501);
  });

  it('round-trips PBCH MIB across 1T, 2T, and 4T antenna port CRC masks', () => {
    const cases: Array<{
      pci: number;
      bw: 1.4 | 3 | 5 | 10 | 15 | 20;
      ports: 1 | 2 | 4;
      sfn: number;
    }> = [
      { pci: 17, bw: 5, ports: 1, sfn: 100 },
      { pci: 347, bw: 10, ports: 2, sfn: 517 },
      { pci: 503, bw: 20, ports: 4, sfn: 1023 },
    ];

    for (const tc of cases) {
      const mib24 = buildLteMib24Bits({
        dlBandwidthMhz: tc.bw,
        phichDuration: 'Normal',
        phichNg: '1',
        sfn: tc.sfn,
      });
      const pbch1920 = encodeLtePbch(mib24, tc.pci, tc.ports);
      const phase = tc.sfn & 3;
      const frame480 = pbch1920.subarray(phase * 480, (phase + 1) * 480);
      const soft480 = new Int8Array(480);
      for (let i = 0; i < 480; i++) soft480[i] = frame480[i] ? 80 : -80;

      const decoded = decodeLtePbchFrame(soft480, tc.pci);
      expect(decoded).not.toBeNull();
      expect(decoded!.dlBandwidthMhz).toBe(tc.bw);
      expect(decoded!.txPorts).toBe(tc.ports);
      expect(decoded!.sfn).toBe(tc.sfn);
    }
  });

  it('decodes end-to-end 4G LTE OFDM RF IQ (PSS + SSS + PBCH MIB at 2.048 MSPS)', () => {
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
    const tracker = new LteSessionTracker();

    const dets = phy.processIq(iq, iq.length >>> 1, 806_000_000, 1_700_000_000_000);
    expect(dets.length).toBe(1);
    expect(dets[0].pci).toBe(347);
    expect(Math.abs(dets[0].cfoHz - -1_850)).toBeLessThan(60);

    const packets = tracker.ingestDetection(dets[0]);
    const st = tracker.getState();
    expect(st.locked).toBe(true);
    expect(st.band).toBe(20);
    expect(st.earfcn).toBe(6300);
    expect(st.pci).toBe(347);
    expect(st.dlBandwidthMhz).toBe(10);
    expect(st.dlPrbs).toBe(50);
    expect(st.txPorts).toBe(2);
    expect(st.sfn).toBe(516);
    expect(st.mibCount).toBe(1);
    expect(packets.length).toBe(1);
    expect(packets[0].protocol).toBe('lte');
    expect(packets[0].summary).toContain('PCI 347');
    expect(packets[0].summary).toContain('10 MHz');
  });

  it('decodes end-to-end 4G NB-IoT OFDM RF IQ (NPSS + NSSS at 256 kHz)', () => {
    const iq = modulateSyntheticNbIotIq({
      sampleRateHz: 256_000,
      ncellId: 284,
      cfoHz: 1_420,
      snrDb: 16,
    });

    const phy = new LtePhyScanner();
    phy.configure(256_000, 'nbiot');
    const tracker = new LteSessionTracker();

    const dets = phy.processIq(iq, iq.length >>> 1, 925_682_500, 1_700_000_000_000);
    expect(dets.length).toBe(1);
    expect(dets[0].mode).toBe('nbiot');
    expect(dets[0].pci).toBe(284);

    const packets = tracker.ingestDetection(dets[0]);
    const st = tracker.getState();
    expect(st.locked).toBe(true);
    expect(st.mode).toBe('nbiot');
    expect(st.pci).toBe(284);
    expect(packets.length).toBe(1);
    expect(packets[0].summary).toContain('NB-IoT');
    expect(packets[0].summary).toContain('PCI 284');
  });
});
