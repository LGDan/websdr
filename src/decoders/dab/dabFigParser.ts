import type {
  DabEnsembleState,
  DabProtectionType,
  DabServiceInfo,
  DabTiiTransmitter,
} from '../types';
import { DAB_PTY_NAMES, UEP_TABLE } from './dabTables';

interface SubchannelMeta {
  subChId: number;
  startCu: number;
  sizeCu: number;
  bitrateKbps: number;
  protectionLabel: string;
  protectionType: DabProtectionType;
  protectionLevel: number;
}

interface InternalService {
  sid: number;
  label: string;
  subChId: number | null;
  isDabPlus: boolean;
  pty: string | null;
  motAppType: number;
}

/**
 * Converts Modified Julian Date (ETSI EN 300 401 FIG 0/10) to Gregorian Y-M-D.
 */
function mjdToYmd(mjd: number): { year: number; month: number; day: number } {
  const J = mjd + 2_400_001;
  const j = J + 32_044;
  const g = Math.floor(j / 146_097);
  const dg = j % 146_097;
  const c = Math.floor((Math.floor(dg / 36_524) + 1) * 3 / 4);
  const dc = dg - c * 36_524;
  const b = Math.floor(dc / 1_461);
  const db = dc % 1_461;
  const a = Math.floor((Math.floor(db / 365) + 1) * 3 / 4);
  const da = db - a * 365;
  const y = g * 400 + c * 100 + b * 4 + a;
  const m = Math.floor((da * 5 + 308) / 153) - 2;
  const d = da - Math.floor(((m + 4) * 153) / 5) + 122;
  const year = y - 4_800 + Math.floor((m + 2) / 12);
  const month = ((m + 2) % 12) + 1;
  const day = d + 1;
  return { year, month, day };
}

/**
 * Decodes EBU Latin 16-byte DAB labels (ASCII-compatible for UK/English stations)
 * and strips trailing padding spaces.
 */
function decodeDabLabel(bytes: Uint8Array, offset: number, length = 16): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const c = bytes[offset + i];
    if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
    } else if (c >= 0x80) {
      // Common EBU Latin accented fallback
      out += ' ';
    }
  }
  return out.trim();
}

/**
 * Stateful ETSI EN 300 401 FIB / FIG (Fast Information Group) Parser.
 * Accumulates Ensemble metadata, Subchannel organization (FIG 0/1), Service-to-Subchannel
 * mapping & DAB vs DAB+ codec flag (FIG 0/2), Programme Type (FIG 0/17), and 16-char
 * Ensemble/Station Labels (FIG 1/0 & FIG 1/1).
 */
export class DabEnsembleParser {
  private ensembleId: number | null = null;
  private ensembleLabel = '';
  private eccHex: string | null = null;
  private ltoMinutes = 0;
  private hasLto = false;
  private dateTimeLabel: string | null = null;
  private tiiTransmitters: DabTiiTransmitter[] = [];
  private tiiCache = new Map<string, { tx: DabTiiTransmitter; lastSeenMs: number }>();
  private subchannels = new Map<number, SubchannelMeta>();
  private services = new Map<number, InternalService>();

  private fibTotal = 0;
  private fibOk = 0;
  private freqHz = 0;
  private synced = false;
  private snrDb = 0;
  private cfoHz = 0;

  reset(freqHz = 0): void {
    this.ensembleId = null;
    this.ensembleLabel = '';
    this.eccHex = null;
    this.ltoMinutes = 0;
    this.hasLto = false;
    this.dateTimeLabel = null;
    this.tiiTransmitters = [];
    this.tiiCache.clear();
    this.subchannels.clear();
    this.services.clear();
    this.fibTotal = 0;
    this.fibOk = 0;
    this.freqHz = freqHz;
    this.synced = false;
    this.snrDb = 0;
    this.cfoHz = 0;
  }

  updatePhyStatus(status: {
    freqHz: number;
    synced: boolean;
    snrDb: number;
    cfoHz: number;
    tiiTransmitters?: DabTiiTransmitter[];
  }): void {
    if (status.freqHz !== this.freqHz) {
      this.reset(status.freqHz);
    }
    this.synced = status.synced;
    this.snrDb = status.snrDb;
    this.cfoHz = status.cfoHz;

    // TII is only broadcast on every second DAB Mode I null symbol; persist detected masts
    // with smoothed strength and a 12-second hold TTL so they never flicker between frames.
    const nowMs = Date.now();
    if (status.tiiTransmitters && status.tiiTransmitters.length > 0) {
      for (const tx of status.tiiTransmitters) {
        const key = `${tx.mainId}-${tx.subId}`;
        const prev = this.tiiCache.get(key);
        if (prev) {
          prev.tx = {
            ...tx,
            strengthDb: prev.tx.strengthDb * 0.65 + tx.strengthDb * 0.35,
          };
          prev.lastSeenMs = nowMs;
        } else {
          this.tiiCache.set(key, { tx: { ...tx }, lastSeenMs: nowMs });
        }
      }
    }
    for (const [key, entry] of this.tiiCache.entries()) {
      if (nowMs - entry.lastSeenMs > 12_000) {
        this.tiiCache.delete(key);
      }
    }
    this.tiiTransmitters = Array.from(this.tiiCache.values())
      .map((e) => e.tx)
      .sort((a, b) => b.strengthDb - a.strengthDb)
      .slice(0, 4);
  }

  recordFibStats(crcOkCount: number, totalCount = 3): void {
    // Exponentially decay counters so CRC % reflects recent ~2 seconds
    if (this.fibTotal >= 150) {
      this.fibTotal = Math.round(this.fibTotal * 0.75);
      this.fibOk = Math.round(this.fibOk * 0.75);
    }
    this.fibTotal += totalCount;
    this.fibOk += crcOkCount;
  }

  /**
   * Parses one CRC-verified 32-byte FIB (first 30 bytes contain FIGs terminated by 0xFF).
   */
  processFib(fib: Uint8Array): void {
    let pos = 0;
    while (pos < 30) {
      const header = fib[pos];
      if (header === 0xff) break; // End-of-FIB marker

      const figType = (header >> 5) & 0x07;
      const figLen = header & 0x1f;
      pos++;
      if (figLen === 0 || pos + figLen > 30) break;

      if (figType === 0) {
        this.parseFig0(fib, pos, figLen);
      } else if (figType === 1) {
        this.parseFig1(fib, pos, figLen);
      }

      pos += figLen;
    }
  }

  private getOrCreateService(sid: number): InternalService {
    let svc = this.services.get(sid);
    if (!svc) {
      svc = {
        sid,
        label: '',
        subChId: null,
        isDabPlus: false,
        pty: null,
        motAppType: 12,
      };
      this.services.set(sid, svc);
    }
    return svc;
  }

  private parseFig0(fib: Uint8Array, start: number, len: number): void {
    if (len < 1) return;
    const flagByte = fib[start];
    const pd = (flagByte >> 5) & 1; // 0 = 16-bit Programme SId, 1 = 32-bit Data SId
    const ext = flagByte & 0x1f;
    let p = start + 1;
    const end = start + len;

    if (ext === 0 && end - p >= 4) {
      // FIG 0/0: Ensemble Information (EId)
      this.ensembleId = (fib[p] << 8) | fib[p + 1];
      return;
    }

    if (ext === 1) {
      // FIG 0/1: Basic sub-channel organization
      while (p + 3 <= end) {
        const subChId = (fib[p] >> 2) & 0x3f;
        const startCu = ((fib[p] & 0x03) << 8) | fib[p + 1];
        const isLong = (fib[p + 2] & 0x80) !== 0;

        if (!isLong) {
          // Short form: UEP table index (classic DAB MP2)
          const tableIdx = fib[p + 2] & 0x3f;
          const entry = UEP_TABLE[tableIdx];
          if (entry) {
            this.subchannels.set(subChId, {
              subChId,
              startCu,
              sizeCu: entry[0],
              protectionLabel: `UEP-${entry[1]}`,
              protectionType: 'UEP',
              protectionLevel: entry[1],
              bitrateKbps: entry[2],
            });
          }
          p += 3;
        } else {
          if (p + 4 > end) break;
          // Long form: EEP-A or EEP-B (DAB+ & modern DAB)
          const option = (fib[p + 2] >> 4) & 0x07; // 0 = EEP-A, 1 = EEP-B
          const protLevel = ((fib[p + 2] >> 2) & 0x03) + 1; // 1..4
          const sizeCu = ((fib[p + 2] & 0x03) << 8) | fib[p + 3];

          let bitrateKbps = 0;
          if (option === 0) {
            // EEP-A: CU per 8 kbps unit = [12, 8, 6, 4] for levels 1A..4A
            const cuPer8k = [12, 8, 6, 4][protLevel - 1] ?? 6;
            bitrateKbps = Math.round((sizeCu / cuPer8k) * 8);
          } else if (option === 1) {
            // EEP-B: CU per 32 kbps unit = [27, 21, 18, 15] for levels 1B..4B
            const cuPer32k = [27, 21, 18, 15][protLevel - 1] ?? 18;
            bitrateKbps = Math.round((sizeCu / cuPer32k) * 32);
          }

          this.subchannels.set(subChId, {
            subChId,
            startCu,
            sizeCu,
            bitrateKbps,
            protectionLabel: `EEP-${protLevel}${option === 0 ? 'A' : 'B'}`,
            protectionType: option === 0 ? 'EEP-A' : 'EEP-B',
            protectionLevel: protLevel,
          });
          p += 4;
        }
      }
      return;
    }

    if (ext === 2 && pd === 0) {
      // FIG 0/2: Basic service and service component definition (Programme services)
      while (p + 3 <= end) {
        const sid = (fib[p] << 8) | fib[p + 1];
        const numComp = fib[p + 2] & 0x0f;
        p += 3;
        if (p + numComp * 2 > end) break;

        for (let c = 0; c < numComp; c++) {
          const b0 = fib[p];
          const b1 = fib[p + 1];
          p += 2;
          const tmid = (b0 >> 6) & 0x03; // 0 = MSC stream audio
          if (tmid === 0) {
            const ascty = b0 & 0x3f; // 0 = DAB MP2, 63 = DAB+ HE-AACv2
            const subChId = (b1 >> 2) & 0x3f;
            const isPrimary = (b1 & 0x02) !== 0;
            const svc = this.getOrCreateService(sid);
            if (isPrimary || svc.subChId === null) {
              svc.subChId = subChId;
              svc.isDabPlus = ascty === 63;
            }
          }
        }
      }
      return;
    }

    if (ext === 9 && end - p >= 2) {
      // FIG 0/9: Country, Local Time Offset (LTO), and Extended Country Code (ECC)
      const b0 = fib[p];
      const sign = (b0 & 0x20) !== 0 ? -1 : 1;
      const halfHours = b0 & 0x1f;
      this.ltoMinutes = sign * halfHours * 30;
      this.hasLto = true;
      const ecc = fib[p + 1];
      if (ecc !== 0) {
        this.eccHex = ecc.toString(16).padStart(2, '0').toUpperCase();
      }
      return;
    }

    if (ext === 10 && end - p >= 4) {
      // FIG 0/10: Date and Time (1b rfu, 17b MJD, 1b LSI, 1b conf, 1b UTC flag, 5b hr, 6b min, [6b sec])
      const mjd =
        ((fib[p] & 0x7f) << 10) | (fib[p + 1] << 2) | ((fib[p + 2] >> 6) & 0x03);
      const utcLong = (fib[p + 2] & 0x08) !== 0;
      const utcHour = ((fib[p + 2] & 0x07) << 2) | ((fib[p + 3] >> 6) & 0x03);
      const utcMin = fib[p + 3] & 0x3f;
      const utcSec = utcLong && end - p >= 5 ? (fib[p + 4] >> 2) & 0x3f : null;

      if (mjd >= 40_000 && utcHour < 24 && utcMin < 60) {
        const { year, month, day } = mjdToYmd(mjd);
        const dt = new Date(Date.UTC(year, month - 1, day, utcHour, utcMin, utcSec ?? 0));
        if (this.hasLto) {
          dt.setUTCMinutes(dt.getUTCMinutes() + this.ltoMinutes);
        }
        const pad2 = (n: number) => String(n).padStart(2, '0');
        const dateStr = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
        const timeStr =
          utcSec !== null
            ? `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`
            : `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}`;
        const tzTag = !this.hasLto
          ? 'UTC'
          : this.ltoMinutes === 0
            ? 'GMT'
            : this.ltoMinutes === 60
              ? 'BST'
              : `UTC${this.ltoMinutes > 0 ? '+' : ''}${this.ltoMinutes / 60}`;
        this.dateTimeLabel = `${dateStr} ${timeStr} ${tzTag}`;
      }
      return;
    }

    if (ext === 13 && pd === 0) {
      // FIG 0/13: User Application Information (identifies X-PAD MOT Slideshow AppType)
      while (p + 3 <= end) {
        const sid = (fib[p] << 8) | fib[p + 1];
        const numApps = fib[p + 2] & 0x0f;
        p += 3;
        for (let a = 0; a < numApps; a++) {
          if (p + 2 > end) break;
          const uaType = (fib[p] << 3) | ((fib[p + 1] >> 5) & 0x07);
          const uaLen = fib[p + 1] & 0x1f;
          p += 2;
          if (p + uaLen > end) {
            p = end;
            break;
          }
          if (uaType === 0x002 && uaLen >= 2) {
            // MOT Slideshow: Byte 0 lower 5 bits = X-PAD AppType (default 12)
            const xpadAppType = fib[p] & 0x1f;
            if (xpadAppType >= 2 && xpadAppType <= 30) {
              const svc = this.getOrCreateService(sid);
              svc.motAppType = xpadAppType;
            }
          }
          p += uaLen;
        }
      }
      return;
    }

    if (ext === 17) {
      // FIG 0/17: Programme Type (PTy) — ETSI EN 300 401 Section 8.1.5
      // Byte 2: bit7=S/D, bit6=P/S, bit5=L(language), bit4=CC(complement), bits3..0=rfu
      while (p + 4 <= end) {
        const sid = (fib[p] << 8) | fib[p + 1];
        const lFlag = (fib[p + 2] & 0x20) !== 0;
        const ccFlag = (fib[p + 2] & 0x10) !== 0;
        p += 3;
        if (lFlag) p += 1;
        if (p >= end) break;
        const intCode = fib[p] & 0x1f;
        p += 1;
        if (ccFlag) p += 1;
        const svc = this.getOrCreateService(sid);
        if (intCode > 0 && intCode < DAB_PTY_NAMES.length) {
          svc.pty = DAB_PTY_NAMES[intCode];
        }
      }
    }
  }

  private parseFig1(fib: Uint8Array, start: number, len: number): void {
    if (len < 1) return;
    const ext = fib[start] & 0x07;
    const p = start + 1;

    if (ext === 0 && len >= 21) {
      // FIG 1/0: Ensemble Label (2B EId + 16B label + 2B char flag)
      this.ensembleId = (fib[p] << 8) | fib[p + 1];
      const lbl = decodeDabLabel(fib, p + 2, 16);
      if (lbl) this.ensembleLabel = lbl;
    } else if (ext === 1 && len >= 21) {
      // FIG 1/1: Programme Service Label (2B SId + 16B label + 2B char flag)
      const sid = (fib[p] << 8) | fib[p + 1];
      const lbl = decodeDabLabel(fib, p + 2, 16);
      if (lbl) {
        const svc = this.getOrCreateService(sid);
        svc.label = lbl;
      }
    }
  }

  getState(): DabEnsembleState {
    const services: DabServiceInfo[] = [];
    for (const svc of this.services.values()) {
      // Only include services that have a label or known audio subchannel
      if (!svc.label && svc.subChId === null) continue;
      const sub = svc.subChId !== null ? this.subchannels.get(svc.subChId) : undefined;
      services.push({
        sid: svc.sid.toString(16).padStart(4, '0').toUpperCase(),
        label: svc.label || `Service ${svc.sid.toString(16).toUpperCase()}`,
        subChId: svc.subChId,
        codec: svc.isDabPlus ? 'DAB+' : 'DAB',
        bitrateKbps: sub?.bitrateKbps ?? null,
        protection: sub?.protectionLabel ?? null,
        protectionType: sub?.protectionType ?? null,
        protectionLevel: sub?.protectionLevel ?? null,
        startCu: sub?.startCu ?? null,
        sizeCu: sub?.sizeCu ?? null,
        pty: svc.pty,
        motAppType: svc.motAppType,
      });
    }

    services.sort((a, b) => a.label.localeCompare(b.label));

    return {
      freqHz: this.freqHz,
      synced: this.synced,
      ensembleId:
        this.ensembleId !== null
          ? this.ensembleId.toString(16).padStart(4, '0').toUpperCase()
          : null,
      ensembleLabel: this.ensembleLabel || null,
      eccHex: this.eccHex,
      dateTimeLabel: this.dateTimeLabel,
      snrDb: Math.round(this.snrDb * 10) / 10,
      cfoHz: Math.round(this.cfoHz),
      fibCrcRatePct: this.fibTotal > 0 ? Math.round((this.fibOk / this.fibTotal) * 100) : 0,
      // Only attach UK transmitter site names when ensemble ECC is E1 (United Kingdom)
      tiiTransmitters: this.tiiTransmitters.map((tx) => ({
        ...tx,
        siteHint: this.eccHex === 'E1' ? tx.siteHint : null,
      })),
      services,
    };
  }
}
