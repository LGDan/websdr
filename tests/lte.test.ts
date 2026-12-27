import { describe, expect, it } from 'vitest';
import { REGION_PROFILES, getRegionProfile } from '../src/data/regionProfiles';
import {
  buildLteMib24Bits,
  buildNbIotMib34Bits,
  buildNbIotSib1Bits,
  decodeLtePbchFrame,
  decodeNbIotNpbch,
  decodeNbIotSib1,
  encodeLtePbch,
  encodeNbIotNpbch,
  encodeNbIotSib1,
  freqHzToLteEarfcn,
  LteSessionTracker,
} from '../src/decoders/lte/lteDissector';
import { LtePhyScanner } from '../src/decoders/lte/ltePhy';
import {
  modulateSyntheticLteFrameIq,
  modulateSyntheticNbIotIq,
} from '../src/decoders/lte/lteSynth';

describe('4G LTE & NB-IoT Cell Tower Decoder', () => {
  it('resolves global LTE bands and EARFCNs accurately', () => {
    const b20 = freqHzToLteEarfcn(806_000_000);
    expect(b20).not.toBeNull();
    expect(b20!.band).toBe(20);
    expect(b20!.earfcn).toBe(6300);

    const b20Nb = freqHzToLteEarfcn(801_402_500);
    expect(b20Nb).not.toBeNull();
    expect(b20Nb!.band).toBe(20);

    const b8 = freqHzToLteEarfcn(930_100_000);
    expect(b8).not.toBeNull();
    expect(b8!.band).toBe(8);
    expect(b8!.earfcn).toBe(3501);

    const b13 = freqHzToLteEarfcn(751_000_000);
    expect(b13).not.toBeNull();
    expect(b13!.band).toBe(13);
    expect(b13!.earfcn).toBe(5230);

    const b28 = freqHzToLteEarfcn(768_000_000);
    expect(b28).not.toBeNull();
    expect(b28!.band).toBe(28);
    expect(b28!.earfcn).toBe(9310);

    const b71 = freqHzToLteEarfcn(622_000_000);
    expect(b71).not.toBeNull();
    expect(b71!.band).toBe(71);
    expect(b71!.earfcn).toBe(68636);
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

  it('round-trips NB-IoT NPBCH MIB-NB across 1T/2T and Guard-band/Standalone/In-band modes', () => {
    const cases: Array<{
      ncellId: number;
      ports: 1 | 2;
      sfnMsb4: number;
      hyperSfnLsb2: number;
      sib1: number;
      siTag: number;
      ab: boolean;
      opMode: 'guardband' | 'standalone' | 'inband_same_pci';
      rasterOffsetKhz: -7.5 | -2.5 | 2.5 | 7.5;
      expectedLabel: string;
    }> = [
      {
        ncellId: 284,
        ports: 2,
        sfnMsb4: 6,
        hyperSfnLsb2: 2,
        sib1: 5,
        siTag: 17,
        ab: false,
        opMode: 'guardband',
        rasterOffsetKhz: 2.5,
        expectedLabel: 'Guard-band (+2.5 kHz)',
      },
      {
        ncellId: 155,
        ports: 1,
        sfnMsb4: 11,
        hyperSfnLsb2: 3,
        sib1: 9,
        siTag: 4,
        ab: true,
        opMode: 'standalone',
        rasterOffsetKhz: 2.5,
        expectedLabel: 'Standalone',
      },
      {
        ncellId: 419,
        ports: 2,
        sfnMsb4: 3,
        hyperSfnLsb2: 1,
        sib1: 7,
        siTag: 22,
        ab: false,
        opMode: 'inband_same_pci',
        rasterOffsetKhz: -7.5,
        expectedLabel: 'In-band (Same PCI)',
      },
    ];

    for (const tc of cases) {
      const mib34 = buildNbIotMib34Bits({
        sfnMsb4: tc.sfnMsb4,
        hyperSfnLsb2: tc.hyperSfnLsb2,
        schedulingInfoSIB1: tc.sib1,
        systemInfoValueTag: tc.siTag,
        abEnabled: tc.ab,
        operationMode: tc.opMode,
        rasterOffsetKhz: tc.rasterOffsetKhz,
      });
      const encoded1600 = encodeNbIotNpbch(mib34, tc.ncellId, tc.ports);
      const subblocks: Int8Array[] = [];
      for (let sb = 0; sb < 8; sb++) {
        const arr = new Int8Array(200);
        for (let i = 0; i < 200; i++) arr[i] = encoded1600[sb * 200 + i] ? 80 : -80;
        subblocks.push(arr);
      }

      const decoded = decodeNbIotNpbch(subblocks, tc.ncellId);
      expect(decoded).not.toBeNull();
      expect(decoded!.txPorts).toBe(tc.ports);
      expect(decoded!.sfnMsb4).toBe(tc.sfnMsb4);
      expect(decoded!.sfnBase).toBe(tc.sfnMsb4 << 6);
      expect(decoded!.hyperSfnLsb2).toBe(tc.hyperSfnLsb2);
      expect(decoded!.schedulingInfoSIB1).toBe(tc.sib1);
      expect(decoded!.systemInfoValueTag).toBe(tc.siTag);
      expect(decoded!.abEnabled).toBe(tc.ab);
      expect(decoded!.operationMode).toBe(tc.opMode);
      expect(decoded!.operationModeLabel).toBe(tc.expectedLabel);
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

  it('round-trips NB-IoT SIB1-NB ASN.1 uPER + TBCC Viterbi + CRC24A', () => {
    const mib34 = buildNbIotMib34Bits({
      sfnMsb4: 6,
      hyperSfnLsb2: 2,
      schedulingInfoSIB1: 5,
      systemInfoValueTag: 17,
      operationMode: 'guardband',
      rasterOffsetKhz: 2.5,
    });
    const npbch1600 = encodeNbIotNpbch(mib34, 284, 2);
    const subblocks = Array.from({ length: 8 }, (_, sb) => {
      const a = new Int8Array(200);
      for (let i = 0; i < 200; i++) a[i] = npbch1600[sb * 200 + i] ? 80 : -80;
      return a;
    });
    const mib = decodeNbIotNpbch(subblocks, 284)!;
    expect(mib).not.toBeNull();

    const payload = buildNbIotSib1Bits({
      tbsBits: 328,
      mcc: 262,
      mnc: 1,
      tac: 12345,
      cellIdentity: 31_604_737, // eNB 123456, Sector 1
      qRxLevMinDbm: -138,
      qQualMinDb: -26,
      freqBandIndicator: 20,
    });
    const repBits = encodeNbIotSib1(payload, 284, 384, 8 * 304);
    const sf4Frames = Array.from({ length: 8 }, (_, k) => {
      const a = new Int8Array(304);
      for (let i = 0; i < 304; i++) a[i] = repBits[k * 304 + i] ? 70 : -70;
      return a;
    });
    const sf4Offsets = new Int16Array([0, 2, 4, 6, 8, 10, 12, 14]);

    const sib1 = decodeNbIotSib1(sf4Frames, sf4Offsets, 284, mib);
    expect(sib1).not.toBeNull();
    expect(sib1!.mcc).toBe(262);
    expect(sib1!.mnc).toBe(1);
    expect(sib1!.operator).toBe('Telekom DE');
    expect(sib1!.tac).toBe(12345);
    expect(sib1!.cellIdentity).toBe(31_604_737);
    expect(sib1!.enbId).toBe(123456);
    expect(sib1!.sectorId).toBe(1);
    expect(sib1!.freqBandIndicator).toBe(20);
    expect(sib1!.qRxLevMinDbm).toBe(-138);
  });

  it('decodes end-to-end 4G NB-IoT Guard-Band OFDM RF IQ (NPSS + NSSS + NRS + MIB-NB + SIB1-NB at 256 kHz)', () => {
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
    const tracker = new LteSessionTracker();

    const dets = phy.processIq(iq, iq.length >>> 1, 800_000_000, 1_700_000_000_000);
    expect(dets.length).toBe(1);
    expect(dets[0].mode).toBe('nbiot');
    expect(dets[0].pci).toBe(284);
    expect(dets[0].npbchSubblocks).toBeTruthy();
    expect(dets[0].nbSf4Frames).toBeTruthy();

    const packets = tracker.ingestDetection(dets[0]);
    const st = tracker.getState();
    expect(st.locked).toBe(true);
    expect(st.mode).toBe('nbiot');
    expect(st.band).toBe(20);
    expect(st.pci).toBe(284);
    expect(st.txPorts).toBe(2);
    expect(st.sfn).toBe(384);
    expect(st.nbHyperSfnLsb).toBe(2);
    expect(st.nbSib1Sched).toBe(5);
    expect(st.nbSiValueTag).toBe(17);
    expect(st.nbAccessBarring).toBe(false);
    expect(st.nbOperationMode).toBe('Guard-band (+2.5 kHz)');
    expect(st.mibCount).toBe(1);
    expect(st.sib1Count).toBe(1);
    expect(st.mcc).toBe(262);
    expect(st.mnc).toBe(1);
    expect(st.operator).toBe('Telekom DE');
    expect(st.tac).toBe(12345);
    expect(st.enbId).toBe(123456);
    expect(st.sectorId).toBe(1);
    expect(packets.length).toBe(1);
    expect(packets[0].summary).toContain('Telekom DE');
    expect(packets[0].summary).toContain('eNB 123456');
    expect(packets[0].summary).toContain('TAC 12345');
  });

  it('scopes UK cellular presets strictly to the UK region profile', () => {
    const global = getRegionProfile('global');
    const uk = getRegionProfile('uk');
    const us = getRegionProfile('us');
    const jp = getRegionProfile('jp');

    expect(global.lte.presets.some((p) => /O2|Voda|EE|UK/i.test(p.label))).toBe(false);
    expect(global.gsm.presets.some((p) => /O2|Voda|Network Rail|UK/i.test(p.label))).toBe(false);

    expect(uk.lte.presets.some((p) => p.mode === 'nbiot')).toBe(true);
    expect(uk.lte.presets.some((p) => /O2/.test(p.label))).toBe(true);

    expect(us.lte.presets.some((p) => /B13|B12|B71/.test(p.label))).toBe(true);
    expect(jp.gsm.available).toBe(false);
    expect(jp.lte.presets.some((p) => /Docomo|KDDI|SoftBank/.test(p.label))).toBe(true);

    for (const region of REGION_PROFILES) {
      expect(region.gsm.presets.length).toBeGreaterThan(0);
      expect(region.lte.presets.length).toBeGreaterThan(0);
    }
  });
});
