import type { DabDlPlusItem, DabMotSlide } from '../types';
import { DabMotManager } from './dabMotManager';
import { computeFibCrc16 } from './dabViterbi';

const XPAD_CI_LENS = [4, 6, 8, 12, 16, 24, 32, 48] as const;

interface XpadCi {
  len: number;
  type: number;
}

interface DlSegment {
  toggle: boolean;
  dlPlusLink: boolean;
  first: boolean;
  last: boolean;
  segNum: number;
  charset: number;
  chars: Uint8Array;
}

/**
 * ETSI TS 102 980 DL Plus Content Type Names (0..63), formatted for clean display.
 */
export const DL_PLUS_CONTENT_LABELS: readonly string[] = [
  'Dummy',
  'Title',
  'Album',
  'Track',
  'Artist',
  'Composition',
  'Movement',
  'Conductor',
  'Composer',
  'Band',
  'Comment',
  'Genre',
  'News',
  'Local News',
  'Stocks',
  'Sport',
  'Lottery',
  'Horoscope',
  'Daily',
  'Health',
  'Event',
  'Scene',
  'Cinema',
  'TV',
  'Date/Time',
  'Weather',
  'Traffic',
  'Alarm',
  'Ad',
  'URL',
  'Info',
  'Station',
  'Station',
  'Now',
  'Next',
  'Part',
  'Host',
  'Staff',
  'Freq',
  'Web',
  'SubCh',
  'Hotline',
  'Studio Tel',
  'Phone',
  'Studio SMS',
  'SMS',
  'Email',
  'Studio Email',
  'Email',
  'MMS',
  'Chat',
  'Chat',
  'Vote',
  'Vote',
  'Reserved',
  'Reserved',
  'Private',
  'Private',
  'Private',
  'Place',
  'Appointment',
  'ID',
  'Purchase',
  'Get Data',
];

// Common EBU Latin (ETSI TS 101 756) printable overrides for UK/EU radio DLS labels
const EBU_LATIN_OVERRIDES: Record<number, string> = {
  0x24: '$',
  0x5c: 'Ü',
  0x5e: '―',
  0x60: '‖',
  0x7e: '¯',
  0x80: 'á',
  0x81: 'à',
  0x82: 'é',
  0x83: 'è',
  0x84: 'í',
  0x85: 'ì',
  0x86: 'ó',
  0x87: 'ò',
  0x88: 'ú',
  0x89: 'ù',
  0x8a: 'Ñ',
  0x8b: 'Ç',
  0x8c: 'Ş',
  0x8d: 'ß',
  0x8e: '¡',
  0x8f: 'Ĳ',
  0x90: 'â',
  0x91: 'ä',
  0x92: 'ê',
  0x93: 'ë',
  0x94: 'î',
  0x95: 'ï',
  0x96: 'ô',
  0x97: 'ö',
  0x98: 'û',
  0x99: 'ü',
  0x9a: 'ñ',
  0x9b: 'ç',
  0x9c: 'ş',
  0x9d: 'ğ',
  0x9e: 'ı',
  0x9f: 'ĳ',
  0xa1: '£',
  0xa2: '$',
  0xa3: '€',
  0xab: '«',
  0xbb: '»',
  0xc0: 'Á',
  0xc1: 'À',
  0xc2: 'É',
  0xc3: 'È',
  0xc4: 'Í',
  0xc5: 'Ì',
  0xc6: 'Ó',
  0xc7: 'Ò',
  0xc8: 'Ú',
  0xc9: 'Ù',
  0xd0: 'Â',
  0xd1: 'Ä',
  0xd2: 'Ê',
  0xd3: 'Ë',
  0xd4: 'Î',
  0xd5: 'Ï',
  0xd6: 'Ô',
  0xd7: 'Ö',
  0xd8: 'Û',
  0xd9: 'Ü',
};

function decodeDlsString(bytes: Uint8Array, charset: number, preserveOffsets = false): string {
  // Charset 15 = UTF-8 (standard on modern UK DAB+ stations)
  if (charset === 15) {
    try {
      const s = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0/g, '');
      return preserveOffsets ? s : s.trim();
    } catch {
      // fall through
    }
  }
  // Charset 0 = EBU Latin (standard on UK BBC/commercial DAB & DAB+)
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x0a || c === 0x0b) {
      out += ' ';
    } else if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
    } else if (c in EBU_LATIN_OVERRIDES) {
      out += EBU_LATIN_OVERRIDES[c];
    } else if (preserveOffsets) {
      out += ' ';
    }
  }
  return preserveOffsets ? out : out.replace(/\s+/g, ' ').trim();
}

/**
 * Segment reassembler shared by Dynamic Label (DLS) and DL Plus command segments (ETSI TS 102 980).
 */
class DlSegmentReassembler {
  private segments = new Map<number, DlSegment>();
  raw = new Uint8Array(0);
  charset = 0;

  reset(): void {
    this.segments.clear();
    this.raw = new Uint8Array(0);
    this.charset = 0;
  }

  getFirstFlag(useDlPlusLink: boolean): boolean | null {
    const first = this.segments.values().next().value;
    if (!first) return null;
    return useDlPlusLink ? first.dlPlusLink : first.toggle;
  }

  addSegment(seg: DlSegment): boolean {
    if (this.segments.has(seg.segNum)) return false;
    this.segments.set(seg.segNum, seg);
    return this.checkComplete();
  }

  checkComplete(): boolean {
    const ordered: Uint8Array[] = [];
    let complete = false;
    for (let i = 0; i < 8; i++) {
      const s = this.segments.get(i);
      if (!s) return false;
      ordered.push(s.chars);
      if (s.last) {
        complete = true;
        break;
      }
    }
    if (!complete) return false;

    let totalLen = 0;
    for (const c of ordered) totalLen += c.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of ordered) {
      out.set(c, pos);
      pos += c.length;
    }
    this.raw = out;
    this.charset = this.segments.get(0)?.charset ?? 0;
    return true;
  }
}

export interface DabPadUpdate {
  labelUpdated: boolean;
  label: string | null;
  dlPlusItems: DabDlPlusItem[];
  dlPlusItemRunning: boolean;
  slide: DabMotSlide | null;
}

/**
 * ETSI EN 300 401 Section 7.4 PAD (Programme Associated Data) Decoder:
 *   - Dynamic Label Segment (DLS) scrolling text
 *   - Dynamic Label Plus (DL Plus, ETSI TS 102 980) structured Artist / Title / Album / Show tags
 *   - DGLI + MOT Data Group + MOT Slideshow (SLS, ETSI TS 101 499) JPEG/PNG album art
 *
 * Ported directly from welle.io / DABlin `pad_decoder.cpp` & `mot_manager.cpp`.
 */
export class DabPadDlsDecoder {
  private readonly xpad = new Uint8Array(196);
  private lastCi: XpadCi = { len: 0, type: -1 };
  private motAppType = 12; // ETSI EN 301 234 default MOT Slideshow X-PAD AppType

  // Dynamic Label DataGroup accumulation buffer (max 2B prefix + 16B payload + 2B CRC = 20B)
  private readonly dlDgBuf = new Uint8Array(20);
  private dlDgSize = 0;
  private dlDgNeeded = 4;
  private dlReassembler = new DlSegmentReassembler();
  private dlPlusReassembler = new DlSegmentReassembler();

  // DGLI (Data Group Length Indicator: 2B len + 2B CRC = 4B)
  private readonly dgliBuf = new Uint8Array(4);
  private dgliSize = 0;
  private nextMotLen = 0;

  // MOT DataGroup accumulation buffer (up to 16,384 bytes per ETSI EN 301 234)
  private readonly motDgBuf = new Uint8Array(16_384);
  private motDgSize = 0;
  private motDgNeeded = 0;
  private motManager = new DabMotManager();

  // Current decoded state
  private currentLabel: string | null = null;
  private currentDlPlusItems: DabDlPlusItem[] = [];
  private currentDlPlusRunning = false;

  setMotAppType(appType: number): void {
    if (appType >= 2 && appType <= 30) {
      this.motAppType = appType;
    }
  }

  reset(): void {
    this.lastCi = { len: 0, type: -1 };
    this.resetDlDg();
    this.dlReassembler.reset();
    this.dlPlusReassembler.reset();
    this.dgliSize = 0;
    this.nextMotLen = 0;
    this.motDgSize = 0;
    this.motDgNeeded = 0;
    this.motManager.reset();
    this.currentLabel = null;
    this.currentDlPlusItems = [];
    this.currentDlPlusRunning = false;
  }

  get label(): string | null {
    return this.currentLabel;
  }

  get dlPlusItems(): DabDlPlusItem[] {
    return this.currentDlPlusItems;
  }

  get dlPlusItemRunning(): boolean {
    return this.currentDlPlusRunning;
  }

  private resetDlDg(): void {
    this.dlDgSize = 0;
    this.dlDgNeeded = 4;
  }

  /**
   * Processes one PAD block (`xpadData` in broadcast reverse byte order + 2-byte `fpadData`).
   * Returns any newly assembled DLS label / DL Plus tags / MOT Slideshow JPEG/PNG image.
   */
  process(
    xpadData: Uint8Array,
    fpadData: Uint8Array,
    exactXpadLen = true,
  ): DabPadUpdate {
    const result: DabPadUpdate = {
      labelUpdated: false,
      label: this.currentLabel,
      dlPlusItems: this.currentDlPlusItems,
      dlPlusItemRunning: this.currentDlPlusRunning,
      slide: null,
    };

    if (fpadData.length < 2) return result;

    const xpadLen = xpadData.length;
    const usedLen = Math.min(xpadLen, this.xpad.length);
    for (let i = 0; i < usedLen; i++) {
      this.xpad[i] = xpadData[xpadLen - 1 - i];
    }

    const fpadType = fpadData[0] >> 6;
    const xpadInd = (fpadData[0] & 0x30) >> 4;
    const ciFlag = (fpadData[1] & 0x02) !== 0;

    const prevCi = { ...this.lastCi };
    this.lastCi = { len: 0, type: -1 };

    const cis: XpadCi[] = [];
    let cisHeaderLen = -1;

    if (fpadType === 0) {
      if (ciFlag) {
        if (xpadInd === 1) {
          if (usedLen < 1) return result;
          const type = this.xpad[0] & 0x1f;
          if (type !== 0) {
            cisHeaderLen = 1;
            cis.push({ len: 3, type });
          }
        } else if (xpadInd === 2) {
          cisHeaderLen = 0;
          for (let i = 0; i < 4; i++) {
            if (usedLen < i + 1) return result;
            const ciRaw = this.xpad[i];
            cisHeaderLen++;
            if ((ciRaw & 0x1f) === 0) break;
            cis.push({
              len: XPAD_CI_LENS[(ciRaw >> 5) & 7],
              type: ciRaw & 0x1f,
            });
          }
        }
      } else if (xpadInd === 1 || xpadInd === 2) {
        if (prevCi.type !== -1) {
          cisHeaderLen = 0;
          cis.push(prevCi);
        }
      }
    }

    if (cis.length === 0 || cisHeaderLen < 0) {
      this.lastCi = prevCi;
      return result;
    }

    let announcedLen = cisHeaderLen;
    for (const ci of cis) announcedLen += ci.len;
    if (announcedLen > usedLen) return result;
    if (exactXpadLen && announcedLen > xpadLen) return result;

    let offset = cisHeaderLen;
    let continuedType = -1;

    for (const ci of cis) {
      const sub = this.xpad.subarray(offset, offset + ci.len);
      // Consume any DGLI length announced right before the next MOT data group
      const dgliLen = this.consumeDgliLen();

      if (ci.type === 1) {
        // Data Group Length Indicator (DGLI)
        this.feedDgliSubfield(ciFlag, sub);
        continuedType = 1;
      } else if (ci.type === 2 || ci.type === 3) {
        // Dynamic Label / DL Plus segment (2 = start, 3 = continuation)
        if (this.feedDlSubfield(ci.type === 2, sub)) {
          result.labelUpdated = true;
          result.label = this.currentLabel;
          result.dlPlusItems = this.currentDlPlusItems;
          result.dlPlusItemRunning = this.currentDlPlusRunning;
        }
        continuedType = 3;
      } else if (ci.type === this.motAppType || ci.type === this.motAppType + 1) {
        // MOT Slideshow X-PAD Data Group (start / continuation)
        const isStart = ci.type === this.motAppType;
        if (isStart) {
          this.motDgNeeded = dgliLen;
        }
        const slide = this.feedMotSubfield(isStart, sub);
        if (slide) {
          result.slide = slide;
        }
        continuedType = this.motAppType + 1;
      }

      offset += ci.len;
    }

    this.lastCi = { len: offset, type: continuedType };
    return result;
  }

  private consumeDgliLen(): number {
    const len = this.nextMotLen;
    this.nextMotLen = 0;
    return len;
  }

  private feedDgliSubfield(start: boolean, data: Uint8Array): void {
    if (start) {
      this.dgliSize = 0;
    } else if (this.dgliSize === 0) {
      return;
    }
    if (this.dgliSize >= 4) return;
    const copyLen = Math.min(data.length, 4 - this.dgliSize);
    this.dgliBuf.set(data.subarray(0, copyLen), this.dgliSize);
    this.dgliSize += copyLen;
    if (this.dgliSize < 4) return;

    const stored = (this.dgliBuf[2] << 8) | this.dgliBuf[3];
    const calc = computeFibCrc16(this.dgliBuf, 2);
    if (stored === calc) {
      this.nextMotLen = ((this.dgliBuf[0] & 0x3f) << 8) | this.dgliBuf[1];
    }
    this.dgliSize = 0;
  }

  private feedMotSubfield(start: boolean, data: Uint8Array): DabMotSlide | null {
    if (start) {
      this.motDgSize = 0;
    } else if (this.motDgSize === 0) {
      return null;
    }

    if (this.motDgNeeded < 2 || this.motDgSize >= this.motDgNeeded || this.motDgSize >= this.motDgBuf.length) {
      return null;
    }

    const copyLen = Math.min(data.length, this.motDgBuf.length - this.motDgSize);
    this.motDgBuf.set(data.subarray(0, copyLen), this.motDgSize);
    this.motDgSize += copyLen;

    if (this.motDgSize < this.motDgNeeded) return null;

    const dgLen = this.motDgNeeded;
    const storedCrc = (this.motDgBuf[dgLen - 2] << 8) | this.motDgBuf[dgLen - 1];
    const calcCrc = computeFibCrc16(this.motDgBuf, dgLen - 2);
    this.motDgSize = 0;

    if (storedCrc !== calcCrc) {
      return null;
    }

    return this.motManager.handleMotDataGroup(this.motDgBuf.subarray(0, dgLen));
  }

  private feedDlSubfield(start: boolean, data: Uint8Array): boolean {
    if (start) {
      this.resetDlDg();
    } else if (this.dlDgSize === 0) {
      return false;
    }

    if (this.dlDgSize >= this.dlDgNeeded || this.dlDgSize >= this.dlDgBuf.length) {
      return false;
    }

    const copyLen = Math.min(data.length, this.dlDgBuf.length - this.dlDgSize);
    this.dlDgBuf.set(data.subarray(0, copyLen), this.dlDgSize);
    this.dlDgSize += copyLen;

    if (this.dlDgSize < this.dlDgNeeded) return false;

    const p0 = this.dlDgBuf[0];
    const p1 = this.dlDgBuf[1];
    const isCommand = (p0 & 0x10) !== 0;

    let fieldLen = 0;
    let cmdRemoveLabel = false;
    let cmdDlPlus = false;

    if (isCommand) {
      const cmd = p0 & 0x0f;
      if (cmd === 0x01) {
        cmdRemoveLabel = true;
      } else if (cmd === 0x02) {
        // ETSI TS 102 980 DL Plus command segment
        cmdDlPlus = true;
        fieldLen = (p1 & 0x0f) + 1;
      } else {
        this.resetDlDg();
        return false;
      }
    } else {
      fieldLen = (p0 & 0x0f) + 1;
    }

    const realLen = 2 + fieldLen;
    this.dlDgNeeded = realLen + 2;
    if (this.dlDgSize < this.dlDgNeeded) return false;

    // Validate CRC-16-CCITT over [0..realLen)
    const storedCrc = (this.dlDgBuf[realLen] << 8) | this.dlDgBuf[realLen + 1];
    const calcCrc = computeFibCrc16(this.dlDgBuf, realLen);
    if (storedCrc !== calcCrc) {
      this.resetDlDg();
      return false;
    }

    if (cmdRemoveLabel) {
      this.resetDlDg();
      this.dlReassembler.reset();
      this.dlPlusReassembler.reset();
      this.currentLabel = '';
      this.currentDlPlusItems = [];
      this.currentDlPlusRunning = false;
      return true;
    }

    const first = (p0 & 0x40) !== 0;
    const seg: DlSegment = {
      toggle: (p0 & 0x80) !== 0,
      dlPlusLink: (p1 & 0x80) !== 0,
      first,
      last: (p0 & 0x20) !== 0,
      segNum: first ? 0 : (p1 & 0x70) >> 4,
      charset: first ? (p1 >> 4) & 0x0f : 0,
      chars: this.dlDgBuf.slice(2, 2 + fieldLen),
    };
    this.resetDlDg();

    // Synchronize DLS toggle bit and DL Plus link bit (ETSI TS 102 980 Section 7.4.1)
    const currentFlag = cmdDlPlus ? seg.dlPlusLink : seg.toggle;
    const dlToggle = this.dlReassembler.getFirstFlag(false);
    if (dlToggle !== null && dlToggle !== currentFlag) {
      this.dlReassembler.reset();
    }
    const dlPlusLink = this.dlPlusReassembler.getFirstFlag(true);
    if (dlPlusLink !== null && dlPlusLink !== currentFlag) {
      this.dlPlusReassembler.reset();
    }

    if (cmdDlPlus) {
      if (!this.dlPlusReassembler.addSegment(seg)) return false;
      if (!this.dlReassembler.checkComplete()) return false;
    } else {
      if (!this.dlReassembler.addSegment(seg)) return false;
    }

    const rawTextForOffsets = decodeDlsString(
      this.dlReassembler.raw,
      this.dlReassembler.charset,
      true,
    );
    this.currentLabel = decodeDlsString(
      this.dlReassembler.raw,
      this.dlReassembler.charset,
      false,
    );

    if (this.dlPlusReassembler.checkComplete()) {
      this.applyDlPlusTags(this.dlPlusReassembler.raw, rawTextForOffsets);
    } else if (!cmdDlPlus) {
      // Plain new DLS text arrived before its matching DL Plus tags
      this.currentDlPlusItems = [];
      this.currentDlPlusRunning = false;
    }

    return true;
  }

  private applyDlPlusTags(cmdBytes: Uint8Array, rawLabelText: string): void {
    if (cmdBytes.length < 1) return;
    // Command ID CId (upper 4 bits) must be 0b0000 for DL Plus tags
    if ((cmdBytes[0] >> 4) !== 0) return;

    const itemRunning = (cmdBytes[0] & 0x04) !== 0;
    const numTags = (cmdBytes[0] & 0x03) + 1;
    const codePoints = Array.from(rawLabelText);

    const items: DabDlPlusItem[] = [];
    for (let i = 0; i < numTags; i++) {
      const off = 1 + i * 3;
      if (off + 3 > cmdBytes.length) break;

      const contentType = cmdBytes[off] & 0x7f;
      const startMarker = cmdBytes[off + 1] & 0x7f;
      const lengthMarker = cmdBytes[off + 2] & 0x7f;

      if (contentType === 0) continue; // DUMMY tag
      const slice = codePoints.slice(startMarker, startMarker + lengthMarker + 1).join('').trim();
      if (!slice) continue;

      const label =
        contentType < DL_PLUS_CONTENT_LABELS.length
          ? DL_PLUS_CONTENT_LABELS[contentType]
          : `Tag ${contentType}`;
      items.push({ contentType, label, text: slice });
    }

    this.currentDlPlusItems = items;
    this.currentDlPlusRunning = itemRunning;
  }
}
