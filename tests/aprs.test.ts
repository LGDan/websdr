import { describe, expect, it } from 'vitest';
import {
  AprsSessionTracker,
  buildSyntheticAx25AprsFrame,
} from '../src/decoders/aprs/aprsDissector';
import {
  AprsPhyScanner,
  computeAx25Crc16,
  modulateAprsPacketIq,
} from '../src/decoders/aprs/aprsPhy';

describe('APRS / AX.25 Bell 202 1200 bps AFSK Decoder', () => {
  it('demodulates CFO-shifted pre-emphasized AFSK position, weather, and message packets', () => {
    const posFrame = buildSyntheticAx25AprsFrame({
      src: 'M0SDR-9',
      dst: 'APRS',
      digis: ['WIDE1-1*', 'WIDE2-1'],
      info: '!5128.42N/00018.65W>085/032/A=000120 Mobile in London',
    });
    const wxFrame = buildSyntheticAx25AprsFrame({
      src: 'MB7UWX',
      dst: 'APRS',
      digis: ['WIDE2-1*'],
      info: '!5130.10N/00007.60W_240/008g014t059r000h68b10152',
    });
    const msgFrame = buildSyntheticAx25AprsFrame({
      src: 'G4ABC-7',
      dst: 'APRS',
      digis: ['WIDE1-1*'],
      info: ':M0SDR-9  :Hello via 144.800!{42',
    });

    expect(computeAx25Crc16(posFrame)).toBeGreaterThanOrEqual(0);

    const mod = modulateAprsPacketIq({
      ax25Frames: [posFrame, wxFrame, msgFrame],
      sampleRateHz: 32_000,
      freqOffsetHz: -650,
      snrDb: 18,
      preEmphasisTilt: 1.35, // +2.6 dB 2200 Hz twist
    });

    const scanner = new AprsPhyScanner(mod.sampleRateHz);
    const rawFrames = scanner.processBasebandIq(mod.iq, mod.iq.length >>> 1, 144_800_000, 1000);
    expect(rawFrames.length).toBe(3);

    const tracker = new AprsSessionTracker();
    const pkts = rawFrames
      .map((f) => tracker.processFrame(f))
      .filter((p): p is NonNullable<typeof p> => p !== null);

    expect(pkts.length).toBe(3);
    expect(pkts[0].sourceLabel).toBe('M0SDR-9');
    expect(pkts[0].summary).toContain('Car');
    expect(pkts[0].summary).toContain('51.4737');
    expect(pkts[0].summary).toContain('120 ft');

    expect(pkts[1].sourceLabel).toBe('MB7UWX');
    expect(pkts[1].summary).toContain('WX');
    expect(pkts[1].summary).toContain('15.0°C');
    expect(pkts[1].summary).toContain('1015.2 hPa');

    expect(pkts[2].sourceLabel).toBe('G4ABC-7');
    expect(pkts[2].summary).toContain('MSG → M0SDR-9');
    expect(pkts[2].summary).toContain('Hello via 144.800!');

    const st = tracker.getLiveState();
    expect(st.packetsDecoded).toBe(3);
    expect(st.positionCount).toBe(1);
    expect(st.weatherCount).toBe(1);
    expect(st.messageCount).toBe(1);
    expect(st.recentMessages.length).toBe(1);
    expect(st.stations.length).toBe(3);
  });

  it('decodes heavily de-emphasized (attenuated 2200 Hz) AFSK via triple-twist slicers', () => {
    const frame = buildSyntheticAx25AprsFrame({
      src: 'RS0ISS',
      dst: 'CQ',
      digis: ['ARISS*'],
      info: '>ARISS Digipeater Active',
    });

    const mod = modulateAprsPacketIq({
      ax25Frames: [frame],
      sampleRateHz: 32_000,
      freqOffsetHz: 900,
      snrDb: 18,
      preEmphasisTilt: 0.65, // -3.7 dB 2200 Hz roll-off
    });

    const scanner = new AprsPhyScanner(mod.sampleRateHz);
    const rawFrames = scanner.processBasebandIq(mod.iq, mod.iq.length >>> 1, 145_825_000, 2000);
    expect(rawFrames.length).toBe(1);

    const tracker = new AprsSessionTracker();
    const pkt = tracker.processFrame(rawFrames[0]);
    expect(pkt).not.toBeNull();
    expect(pkt!.sourceLabel).toBe('RS0ISS');
    expect(pkt!.summary).toContain('ARISS Digipeater Active');
  });

  it('dissects Mic-E compressed position packets accurately', () => {
    // Standard APRS 1.01 Mic-E example:
    //   dst = "S32U6T" -> lat 33 deg 25.64 N (33.4273°), N=1, lonOffset=0, W=1, msgBits=100 (Committed)
    //   Wait: build exact Mic-E: 51 deg 28.50 N, 000 deg 18.25 W:
    //     dst chars: 'U'(5,b=1) 'Q'(1,b=1) 'R'(2,b=1) 'X'(8,b=1->N) '5'(5,b=0->off0) 'P'(0,b=1->W)
    //     lonDeg=0 -> 0+28=28 (wait: 0..9 deg uses +190? 0+190=190? No, for lonDeg=0: d+28 with d=190 -> char 218 > 127,
    //     so Mic-E uses lonOffset100=1 -> lonDeg=0 -> byte = 0+100+28 = 128? Let's use 10 deg W -> byte 10+28 = 38 '&'!)
    //   Lon 10 deg 18.25 W: lonDeg=10 -> char(38)='&', lonMin=18 -> char(46)='.', lonHun=25 -> char(53)='5'
    //   Speed 20 kt, Course 180 deg: sp=2 -> char(30)? (char>=28: sp=2 -> 30, wait valid ASCII starts at 28 -> use sp=20 -> 200kt? No, sp=4 -> 40 kt -> char(32)=' ', dc=1 -> char(29) -> use speed 50kt, course 150deg: sp=5 -> char(33)='!', dc=1 -> char(29) — wait in Mic-E speed 0..199 adds 0, course 1..360 adds 0 -> sp=0 is char(28) non-printable so build bytes directly!)
    const dst = 'UQRX5P'; // 51°28.50'N, West, msg=111 (Emergency? Let's use '51R85P' -> 51°28.50'N, msg=001 En Route!)
    const infoBytes = new Uint8Array([
      0x60, // '`' Mic-E current GPS
      10 + 28, // lonDeg = 10°
      18 + 28, // lonMin = 18'
      25 + 28, // lonHun = .25'
      5 + 28, // sp = 5 (50 kt)
      1 + 28, // dc = 1 (course 100s = 1)
      50 + 28, // se = 50 (course = 150°)
      0x3e, // '>' Car symbol
      0x2f, // '/' Primary table
    ]);
    // Build AX.25 frame with raw Mic-E bytes
    const base = buildSyntheticAx25AprsFrame({ src: 'G7MICE-9', dst, digis: [], info: '' });
    const ax25 = new Uint8Array(base.length + infoBytes.length);
    ax25.set(base, 0);
    ax25.set(infoBytes, base.length);

    const tracker = new AprsSessionTracker();
    const pkt = tracker.processFrame({
      timestampMs: 3000,
      freqHz: 144_800_000,
      snrDb: 20,
      cfoHz: 0,
      ax25Bytes: ax25,
    });
    expect(pkt).not.toBeNull();
    expect(pkt!.phyLabel).toContain('Mic-E');
    const st = tracker.getLiveState().stations[0];
    expect(st.lat).toBeCloseTo(51 + 28.5 / 60, 3);
    expect(st.lon).toBeCloseTo(-(10 + 18.25 / 60), 3);
    expect(st.speedKt).toBe(50);
    expect(st.courseDeg).toBe(150);
  });
});
