import { computeFibCrc16 } from './dabViterbi';

const XPAD_CI_LENS = [4, 6, 8, 12, 16, 24, 32, 48] as const;

interface XpadCi {
  len: number;
  type: number;
}

interface DlSegment {
  toggle: boolean;
  first: boolean;
  last: boolean;
  segNum: number;
  charset: number;
  chars: Uint8Array;
}

// Common EBU Latin (ETSI TS 101 756) printable overrides for UK/EU radio DLS labels
const EBU_LATIN_OVERRIDES: Record<number, string> = {
  0x24: '¤',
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

function decodeDlsString(bytes: Uint8Array, charset: number): string {
  // Charset 15 = UTF-8 (standard on modern UK DAB+ stations)
  if (charset === 15) {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0/g, '').trim();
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
      out += c === 0x24 ? '$' : String.fromCharCode(c);
    } else if (c in EBU_LATIN_OVERRIDES) {
      out += EBU_LATIN_OVERRIDES[c];
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * ETSI EN 300 401 Section 7.4 PAD (Programme Associated Data) + Dynamic Label Segment (DLS)
 * reassembler for both DAB+ (exact X-PAD from AAC DSE) and classic DAB MP2 frames.
 * Ported directly from welle.io / DABlin `pad_decoder.cpp`.
 */
export class DabPadDlsDecoder {
  private readonly xpad = new Uint8Array(196);
  private lastCi: XpadCi = { len: 0, type: -1 };

  // Dynamic Label DataGroup accumulation buffer (max 2B prefix + 16B chars + 2B CRC = 20B)
  private readonly dgBuf = new Uint8Array(20);
  private dgSize = 0;
  private dgNeeded = 4;

  // Multi-segment DLS cache (up to 8 segments, indexed 0..7)
  private segments = new Map<number, DlSegment>();
  private currentToggle: boolean | null = null;
  private currentLabel: string | null = null;

  reset(): void {
    this.lastCi = { len: 0, type: -1 };
    this.resetDg();
    this.segments.clear();
    this.currentToggle = null;
    this.currentLabel = null;
  }

  get label(): string | null {
    return this.currentLabel;
  }

  private resetDg(): void {
    this.dgSize = 0;
    this.dgNeeded = 4; // 2-byte prefix + 2-byte CRC minimum
  }

  /**
   * Processes one PAD block (`xpadData` in broadcast reverse byte order + 2-byte `fpadData`).
   * Returns the updated DLS text string if a complete new label was assembled, else `null`.
   */
  process(
    xpadData: Uint8Array,
    fpadData: Uint8Array,
    exactXpadLen = true,
  ): string | null {
    if (fpadData.length < 2) return null;

    const xpadLen = xpadData.length;
    const usedLen = Math.min(xpadLen, this.xpad.length);
    // Undo reversed byte order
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
          // Short X-PAD (4 bytes total = 1B CI + 3B data)
          if (usedLen < 1) return null;
          const type = this.xpad[0] & 0x1f;
          if (type !== 0) {
            cisHeaderLen = 1;
            cis.push({ len: 3, type });
          }
        } else if (xpadInd === 2) {
          // Variable size X-PAD (up to 4 CI bytes, terminated by type == 0)
          cisHeaderLen = 0;
          for (let i = 0; i < 4; i++) {
            if (usedLen < i + 1) return null;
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
      // Loose mode: keep previous CI across empty X-PAD frames (some broadcasters omit it)
      this.lastCi = prevCi;
      return null;
    }

    let announcedLen = cisHeaderLen;
    for (const ci of cis) announcedLen += ci.len;
    if (announcedLen > usedLen) return null;
    if (exactXpadLen && announcedLen > xpadLen) return null;

    let offset = cisHeaderLen;
    let continuedType = -1;
    let updatedLabel: string | null = null;

    for (const ci of cis) {
      if (ci.type === 2 || ci.type === 3) {
        // Dynamic Label Segment: 2 = start, 3 = continuation
        const res = this.feedDlSubfield(ci.type === 2, this.xpad.subarray(offset, offset + ci.len));
        if (res !== null) {
          updatedLabel = res;
        }
        continuedType = 3;
      } else if (ci.type === 1) {
        continuedType = 1;
      }
      offset += ci.len;
    }

    this.lastCi = { len: offset, type: continuedType };
    return updatedLabel;
  }

  private feedDlSubfield(start: boolean, data: Uint8Array): string | null {
    if (start) {
      this.resetDg();
    } else if (this.dgSize === 0) {
      return null;
    }

    if (this.dgSize >= this.dgNeeded || this.dgSize >= this.dgBuf.length) {
      return null;
    }

    const copyLen = Math.min(data.length, this.dgBuf.length - this.dgSize);
    this.dgBuf.set(data.subarray(0, copyLen), this.dgSize);
    this.dgSize += copyLen;

    if (this.dgSize < this.dgNeeded) return null;

    const p0 = this.dgBuf[0];
    const isCommand = (p0 & 0x10) !== 0;

    let fieldLen = 0;
    let removeLabel = false;
    if (isCommand) {
      const cmd = p0 & 0x0f;
      if (cmd === 0x01) {
        removeLabel = true;
      } else {
        this.resetDg();
        return null;
      }
    } else {
      fieldLen = (p0 & 0x0f) + 1;
    }

    const realLen = 2 + fieldLen;
    this.dgNeeded = realLen + 2;
    if (this.dgSize < this.dgNeeded) {
      return null;
    }

    // Validate CRC-16-CCITT over [0..realLen)
    const storedCrc = (this.dgBuf[realLen] << 8) | this.dgBuf[realLen + 1];
    const calcCrc = computeFibCrc16(this.dgBuf, realLen);
    if (storedCrc !== calcCrc) {
      this.resetDg();
      return null;
    }

    if (removeLabel) {
      this.resetDg();
      this.segments.clear();
      this.currentLabel = '';
      return '';
    }

    const first = (p0 & 0x40) !== 0;
    const seg: DlSegment = {
      toggle: (p0 & 0x80) !== 0,
      first,
      last: (p0 & 0x20) !== 0,
      segNum: first ? 0 : (this.dgBuf[1] & 0x70) >> 4,
      charset: first ? (this.dgBuf[1] >> 4) & 0x0f : 0,
      chars: this.dgBuf.slice(2, 2 + fieldLen),
    };
    this.resetDg();

    if (this.currentToggle !== null && this.currentToggle !== seg.toggle) {
      this.segments.clear();
    }
    this.currentToggle = seg.toggle;

    if (this.segments.has(seg.segNum)) {
      return null;
    }
    this.segments.set(seg.segNum, seg);

    // Check whether segments 0..last are all present
    const ordered: Uint8Array[] = [];
    let complete = false;
    for (let i = 0; i < 8; i++) {
      const s = this.segments.get(i);
      if (!s) return null;
      ordered.push(s.chars);
      if (s.last) {
        complete = true;
        break;
      }
    }
    if (!complete) return null;

    let totalBytes = 0;
    for (const c of ordered) totalBytes += c.length;
    const full = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of ordered) {
      full.set(c, pos);
      pos += c.length;
    }

    const charset = this.segments.get(0)?.charset ?? 0;
    const text = decodeDlsString(full, charset);
    this.currentLabel = text;
    return text;
  }
}
