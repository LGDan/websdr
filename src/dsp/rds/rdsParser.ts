/**
 * IEC 62106 (RDS) / NRSC-4-B (RBDS) Framing, Syndrome Synchronization & Group Parser.
 *
 * Decodes:
 *  - PI (Programme Identification 16-bit hex + North American RBDS K/W callsign)
 *  - PS (Programme Service 8-char station name, Group 0A/0B)
 *  - RT (RadioText 64-char / 32-char with A/B change flag, Group 2A/2B)
 *  - PTY (Programme Type — both global IEC 62106 RDS and North American RBDS tables)
 *  - TP / TA (Traffic Programme / Traffic Announcement) & M/S (Music / Speech)
 *  - AF (Alternative Frequencies 87.6–107.9 MHz, Group 0A)
 *  - CT (Clock Time & local offset, Group 4A)
 */

export interface RdsSnapshot {
  /** True when 26-bit block synchronization is currently locked. */
  synced: boolean;
  /** True when 19 kHz FM stereo pilot tone is detected. */
  stereoPilot: boolean;
  /** Rolling block reception quality (0–100%). */
  qualityPct: number;
  /** Total valid RDS groups decoded since last reset/retune. */
  groupsDecoded: number;
  /** 16-bit Programme Identification code (null until received). */
  pi: number | null;
  /** 8-character Programme Service (station name), trimmed or null. */
  ps: string | null;
  /** Up to 64-character RadioText (song title / show info), trimmed or null. */
  rt: string | null;
  /** 5-bit Programme Type code (0–31), null until received. */
  pty: number | null;
  /** Traffic Programme flag. */
  tp: boolean;
  /** Traffic Announcement active flag. */
  ta: boolean;
  /** True = Music, False = Speech, null = unknown. */
  isMusic: boolean | null;
  /** Sorted unique list of Alternative Frequencies in Hz (87.6–107.9 MHz). */
  afListHz: number[];
  /** Formatted local broadcast clock time (e.g. "16:25 UTC+01:00"), or null. */
  clockTime: string | null;
}

export const RDS_POLY = 0x5b9; // x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1

export const RDS_OFFSET_A = 0x0fc;
export const RDS_OFFSET_B = 0x198;
export const RDS_OFFSET_C = 0x168;
export const RDS_OFFSET_CP = 0x350;
export const RDS_OFFSET_D = 0x1b4;

const BLOCK_OFFSETS = [RDS_OFFSET_A, RDS_OFFSET_B, RDS_OFFSET_C, RDS_OFFSET_D] as const;

/** IEC 62106 (Europe / Global) 5-bit Programme Type (PTY) table. */
export const RDS_PTY_NAMES: readonly string[] = [
  'None',
  'News',
  'Current Affairs',
  'Information',
  'Sport',
  'Education',
  'Drama',
  'Culture',
  'Science',
  'Varied',
  'Pop Music',
  'Rock Music',
  'Easy Listening',
  'Light Classical',
  'Serious Classical',
  'Other Music',
  'Weather',
  'Finance',
  "Children's",
  'Social Affairs',
  'Religion',
  'Phone-In',
  'Travel',
  'Leisure',
  'Jazz Music',
  'Country Music',
  'National Music',
  'Oldies Music',
  'Folk Music',
  'Documentary',
  'Alarm Test',
  'Alarm',
];

/** NRSC-4-B (North America RBDS) 5-bit Programme Type (PTY) table. */
export const RBDS_PTY_NAMES: readonly string[] = [
  'None',
  'News',
  'Information',
  'Sports',
  'Talk',
  'Rock',
  'Classic Rock',
  'Adult Hits',
  'Soft Rock',
  'Top 40',
  'Country',
  'Oldies',
  'Soft',
  'Nostalgia',
  'Jazz',
  'Classical',
  'R&B',
  'Soft R&B',
  'Language',
  'Religious Music',
  'Religious Talk',
  'Personality',
  'Public',
  'College',
  'Spanish Talk',
  'Spanish Music',
  'Hip Hop',
  'Unassigned',
  'Unassigned',
  'Weather',
  'Emergency Test',
  'Emergency',
];

export function getRdsPtyName(pty: number | null, useRbds: boolean): string | null {
  if (pty === null || pty < 0 || pty >= 32) return null;
  const table = useRbds ? RBDS_PTY_NAMES : RDS_PTY_NAMES;
  const label = table[pty];
  return label && label !== 'None' && label !== 'Unassigned' ? label : null;
}

/**
 * Decodes North American RBDS 4-letter broadcast callsign (Kxxx / Wxxx)
 * from a 16-bit PI code per NRSC-4-B Annex D.
 */
export function decodeRbdsCallsign(pi: number | null): string | null {
  if (pi === null || pi < 0x1000 || pi > 0x994f) return null;
  let prefix: string;
  let val: number;
  if (pi >= 0x54a8) {
    prefix = 'W';
    val = pi - 0x54a8;
  } else {
    prefix = 'K';
    val = pi - 0x1000;
  }
  const c3 = val % 26;
  val = Math.floor(val / 26);
  const c2 = val % 26;
  val = Math.floor(val / 26);
  const c1 = val % 26;
  if (val >= 26) return null;
  return (
    prefix +
    String.fromCharCode(65 + c1) +
    String.fromCharCode(65 + c2) +
    String.fromCharCode(65 + c3)
  );
}

/** Computes the 10-bit RDS CRC remainder of a 16-bit message word: (data16 << 10) mod g(x). */
export function computeRdsCrc10(data16: number): number {
  let reg = (data16 & 0xffff) << 10;
  for (let bit = 25; bit >= 10; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= RDS_POLY << (bit - 10);
    }
  }
  return reg & 0x3ff;
}

/** Encodes a 16-bit data word and 10-bit offset word into a 26-bit RDS block. */
export function encodeRdsBlock(data16: number, offsetWord: number): number {
  const crc = computeRdsCrc10(data16);
  return (((data16 & 0xffff) << 10) | ((crc ^ offsetWord) & 0x3ff)) >>> 0;
}

/** Computes the 10-bit syndrome of a 26-bit received block: block26 mod g(x). */
export function computeRdsSyndrome(block26: number): number {
  let reg = block26 & 0x03ffffff;
  for (let bit = 25; bit >= 10; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= RDS_POLY << (bit - 10);
    }
  }
  return reg & 0x3ff;
}

/** Lookup table mapping 10-bit non-zero syndrome difference -> bit position (0..25) for 1-bit errors. */
const SINGLE_BIT_ERROR_POS = new Int8Array(1024).fill(-1);
for (let bit = 0; bit < 26; bit++) {
  const syn = computeRdsSyndrome(1 << bit);
  SINGLE_BIT_ERROR_POS[syn] = bit;
}

/**
 * Partial IEC 62106 Annex E basic RDS character table for high bytes (0x80..0xFF).
 * Printable ASCII 0x20..0x7E maps directly (with 0x5E='―', 0x60='‖' kept simple as ASCII).
 */
const RDS_EXT_CHARS: Record<number, string> = {
  0x80: 'á', 0x81: 'à', 0x82: 'é', 0x83: 'è', 0x84: 'í', 0x85: 'ì', 0x86: 'ó', 0x87: 'ò',
  0x88: 'ú', 0x89: 'ù', 0x8a: 'Ñ', 0x8b: 'Ç', 0x8c: 'Ş', 0x8d: 'β', 0x8e: '¡', 0x8f: 'Ĳ',
  0x90: 'â', 0x91: 'ä', 0x92: 'ê', 0x93: 'ë', 0x94: 'î', 0x95: 'ï', 0x96: 'ô', 0x97: 'ö',
  0x98: 'û', 0x99: 'ü', 0x9a: 'ñ', 0x9b: 'ç', 0x9c: 'ş', 0x9d: 'ğ', 0x9e: 'ı', 0x9f: 'ĳ',
  0xa0: 'ª', 0xa1: 'α', 0xa2: '©', 0xa3: '‰', 0xa4: 'Ğ', 0xa5: 'ě', 0xa6: 'ň', 0xa7: 'ő',
  0xa8: 'π', 0xa9: '€', 0xaa: '£', 0xab: '$', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓',
  0xb0: 'º', 0xb1: '¹', 0xb2: '²', 0xb3: '³', 0xb4: '±', 0xb5: 'İ', 0xb6: 'ń', 0xb7: 'ű',
  0xb8: 'µ', 0xb9: '¿', 0xba: '÷', 0xbb: '°', 0xbc: '¼', 0xbd: '½', 0xbe: '¾', 0xbf: '§',
  0xc0: 'Á', 0xc1: 'À', 0xc2: 'É', 0xc3: 'È', 0xc4: 'Í', 0xc5: 'Ì', 0xc6: 'Ó', 0xc7: 'Ò',
  0xc8: 'Ú', 0xc9: 'Ù', 0xca: 'Ř', 0xcb: 'Č', 0xcc: 'Š', 0xcd: 'Ž', 0xce: 'Đ', 0xcf: 'Ŀ',
  0xd0: 'Â', 0xd1: 'Ä', 0xd2: 'Ê', 0xd3: 'Ë', 0xd4: 'Î', 0xd5: 'Ï', 0xd6: 'Ô', 0xd7: 'Ö',
  0xd8: 'Û', 0xd9: 'Ü', 0xda: 'ř', 0xdb: 'č', 0xdc: 'š', 0xdd: 'ž', 0xde: 'đ', 0xdf: 'ŀ',
  0xe0: 'Ã', 0xe1: 'Å', 0xe2: 'Æ', 0xe3: 'Œ', 0xe4: 'ŷ', 0xe5: 'Ý', 0xe6: 'Õ', 0xe7: 'Ø',
  0xe8: 'Þ', 0xe9: 'Ŋ', 0xea: 'Ŕ', 0xeb: 'Ć', 0xec: 'Ś', 0xed: 'Ź', 0xee: 'Ŧ', 0xef: 'ð',
  0xf0: 'ã', 0xf1: 'å', 0xf2: 'æ', 0xf3: 'œ', 0xf4: 'ŵ', 0xf5: 'ý', 0xf6: 'õ', 0xf7: 'ø',
  0xf8: 'þ', 0xf9: 'ŋ', 0xfa: 'ŕ', 0xfb: 'ć', 0xfc: 'ś', 0xfd: 'ź', 0xfe: 'ŧ', 0xff: ' ',
};

function decodeRdsChar(byte: number): string {
  if (byte >= 0x20 && byte <= 0x7e) return String.fromCharCode(byte);
  if (byte in RDS_EXT_CHARS) return RDS_EXT_CHARS[byte];
  return ' ';
}

function matchOffsetBlockIndex(syndrome: number): number {
  if (syndrome === RDS_OFFSET_A) return 0;
  if (syndrome === RDS_OFFSET_B) return 1;
  if (syndrome === RDS_OFFSET_C || syndrome === RDS_OFFSET_CP) return 2;
  if (syndrome === RDS_OFFSET_D) return 3;
  return -1;
}

export class RdsParser {
  // Bit-level sync state
  private shiftReg = 0;
  private bitIndex = 0;
  private synced = false;
  private expectedBlockIdx = 0; // 0=A, 1=B, 2=C/C', 3=D
  private bitsSinceBlock = 0;

  // Acquisition candidate tracking (require 2 consecutive valid blocks 26 bits apart)
  private candidateBlockIdx = -1;
  private candidateBitIndex = -1;
  private candidateData = 0;

  // Sliding window of last 48 blocks for quality & sync-loss detection
  private readonly qualityWindow = new Uint8Array(48);
  private qualityPos = 0;
  private qualityCount = 0;
  private qualityGood = 0;
  private consecutiveBadBlocks = 0;

  // Current 4-block group assembly
  private groupBlocks = new Uint16Array(4);
  private groupValid = [false, false, false, false];
  private groupIsVersionB = false;

  // Decoded RDS station metadata
  private groupsDecoded = 0;
  private pi: number | null = null;
  private piCandidate: number | null = null;
  private psChars: (string | null)[] = new Array(8).fill(null);
  private psPending: (string | null)[] = new Array(4).fill(null);
  private rtChars: (string | null)[] = new Array(64).fill(null);
  private rtAbFlag: number | null = null;
  private rtMaxLen = 64;
  private pty: number | null = null;
  private tp = false;
  private ta = false;
  private isMusic: boolean | null = null;
  private afSet = new Set<number>();
  private clockTime: string | null = null;

  reset(): void {
    this.shiftReg = 0;
    this.bitIndex = 0;
    this.synced = false;
    this.expectedBlockIdx = 0;
    this.bitsSinceBlock = 0;

    this.candidateBlockIdx = -1;
    this.candidateBitIndex = -1;
    this.candidateData = 0;

    this.qualityWindow.fill(0);
    this.qualityPos = 0;
    this.qualityCount = 0;
    this.qualityGood = 0;
    this.consecutiveBadBlocks = 0;

    this.groupBlocks.fill(0);
    this.groupValid = [false, false, false, false];
    this.groupIsVersionB = false;

    this.groupsDecoded = 0;
    this.pi = null;
    this.piCandidate = null;
    this.psChars.fill(null);
    this.psPending.fill(null);
    this.rtChars.fill(null);
    this.rtAbFlag = null;
    this.rtMaxLen = 64;
    this.pty = null;
    this.tp = false;
    this.ta = false;
    this.isMusic = null;
    this.afSet.clear();
    this.clockTime = null;
  }

  /** Feeds a single differentially decoded RDS bit (0 or 1). */
  pushBit(bit: number): void {
    this.shiftReg = ((this.shiftReg << 1) | (bit & 1)) & 0x03ffffff;
    this.bitIndex++;

    if (!this.synced) {
      if (this.bitIndex < 26) return;
      const syn = computeRdsSyndrome(this.shiftReg);
      const matchedIdx = matchOffsetBlockIndex(syn);
      if (matchedIdx < 0) return;

      const expectedNext = (this.candidateBlockIdx + 1) & 3;
      if (
        this.candidateBlockIdx >= 0 &&
        matchedIdx === expectedNext &&
        this.bitIndex - this.candidateBitIndex === 26
      ) {
        // Two consecutive zero-error blocks separated by exactly 26 bits => LOCKED!
        this.synced = true;
        this.bitsSinceBlock = 0;
        this.consecutiveBadBlocks = 0;
        this.qualityWindow.fill(0);
        this.qualityPos = 0;
        this.qualityCount = 0;
        this.qualityGood = 0;
        this.recordBlockQuality(true);
        this.recordBlockQuality(true);

        // Process the two blocks we just confirmed
        this.groupValid = [false, false, false, false];
        this.groupIsVersionB = false;
        this.acceptBlock(this.candidateBlockIdx, this.candidateData, false);
        this.acceptBlock(matchedIdx, (this.shiftReg >>> 10) & 0xffff, syn === RDS_OFFSET_CP);
        this.expectedBlockIdx = (matchedIdx + 1) & 3;
        this.candidateBlockIdx = -1;
      } else {
        this.candidateBlockIdx = matchedIdx;
        this.candidateBitIndex = this.bitIndex;
        this.candidateData = (this.shiftReg >>> 10) & 0xffff;
      }
      return;
    }

    // Synced mode: evaluate once every 26 bits
    this.bitsSinceBlock++;
    if (this.bitsSinceBlock < 26) return;
    this.bitsSinceBlock = 0;

    const syn = computeRdsSyndrome(this.shiftReg);
    const blockIdx = this.expectedBlockIdx;
    const allowCorrection = this.qualityCount >= 8 && this.qualityGood / this.qualityCount >= 0.5;

    let exactMatch = false;
    let correctedMatch = false;
    let isCp = false;
    let correctedBlock = this.shiftReg;

    const checkOffset = (offsetWord: number): 'exact' | 'corrected' | 'fail' => {
      const diff = syn ^ offsetWord;
      if (diff === 0) return 'exact';
      if (allowCorrection) {
        const errBit = SINGLE_BIT_ERROR_POS[diff];
        if (errBit >= 0) {
          correctedBlock = this.shiftReg ^ (1 << errBit);
          return 'corrected';
        }
      }
      return 'fail';
    };

    if (blockIdx === 2) {
      const resC = checkOffset(RDS_OFFSET_C);
      if (resC === 'exact') {
        exactMatch = true;
      } else {
        const resCp = checkOffset(RDS_OFFSET_CP);
        if (resCp === 'exact') {
          exactMatch = true;
          isCp = true;
        } else if (resC === 'corrected') {
          correctedMatch = true;
        } else if (resCp === 'corrected') {
          correctedMatch = true;
          isCp = true;
        }
      }
    } else {
      const res = checkOffset(BLOCK_OFFSETS[blockIdx]);
      if (res === 'exact') exactMatch = true;
      else if (res === 'corrected') correctedMatch = true;
    }

    if (exactMatch || correctedMatch) {
      this.consecutiveBadBlocks = 0;
      this.recordBlockQuality(exactMatch);
      const data16 = (correctedBlock >>> 10) & 0xffff;
      this.acceptBlock(blockIdx, data16, isCp);
    } else {
      this.consecutiveBadBlocks++;
      this.recordBlockQuality(false);
      if (blockIdx === 0) {
        this.groupValid = [false, false, false, false];
        this.groupIsVersionB = false;
      } else {
        this.groupValid[blockIdx] = false;
      }
    }

    if (blockIdx === 3) {
      this.decodeGroup();
      this.groupValid = [false, false, false, false];
      this.groupIsVersionB = false;
    }

    this.expectedBlockIdx = (blockIdx + 1) & 3;

    // Drop sync if sustained errors occur
    if (
      this.consecutiveBadBlocks >= 14 ||
      (this.qualityCount >= 32 && this.qualityGood / this.qualityCount < 0.2)
    ) {
      this.synced = false;
      this.candidateBlockIdx = -1;
      this.consecutiveBadBlocks = 0;
    }
  }

  private recordBlockQuality(good: boolean): void {
    const val = good ? 1 : 0;
    if (this.qualityCount === this.qualityWindow.length) {
      this.qualityGood -= this.qualityWindow[this.qualityPos];
    } else {
      this.qualityCount++;
    }
    this.qualityWindow[this.qualityPos] = val;
    this.qualityGood += val;
    this.qualityPos = (this.qualityPos + 1) % this.qualityWindow.length;
  }

  private acceptBlock(blockIdx: number, data16: number, isCp: boolean): void {
    if (blockIdx === 0) {
      this.groupValid = [false, false, false, false];
      this.groupIsVersionB = false;
    }
    this.groupBlocks[blockIdx] = data16;
    this.groupValid[blockIdx] = true;
    if (blockIdx === 2 && isCp) {
      this.groupIsVersionB = true;
    }

    // PI arrives in Block A (and repeated in Block C' of Version B groups)
    if (blockIdx === 0 || (blockIdx === 2 && isCp)) {
      if (this.pi === null) {
        this.pi = data16;
        this.piCandidate = data16;
      } else if (data16 === this.piCandidate) {
        this.pi = data16;
      } else {
        this.piCandidate = data16;
      }
    }
  }

  private decodeGroup(): void {
    // Block B carries Group Type, Version, TP, PTY, and payload control bits
    if (!this.groupValid[1]) return;

    const b = this.groupBlocks[1];
    const groupType = (b >>> 12) & 0x0f;
    const versionB = ((b >>> 11) & 0x01) === 1;
    this.tp = ((b >>> 10) & 0x01) === 1;
    this.pty = (b >>> 5) & 0x1f;
    this.groupsDecoded++;

    // Group 0A / 0B: Basic tuning, Programme Service (PS) name, Traffic & AF
    if (groupType === 0) {
      this.ta = ((b >>> 4) & 0x01) === 1;
      this.isMusic = ((b >>> 3) & 0x01) === 1;
      const segAddr = b & 0x03;

      // Group 0A Block C carries Alternative Frequencies (AF)
      if (!versionB && !this.groupIsVersionB && this.groupValid[2]) {
        const c = this.groupBlocks[2];
        this.addAfCode((c >>> 8) & 0xff);
        this.addAfCode(c & 0xff);
      }

      // Block D carries 2 PS characters for segment segAddr (0..3)
      if (this.groupValid[3]) {
        const d = this.groupBlocks[3];
        const c0 = decodeRdsChar((d >>> 8) & 0xff);
        const c1 = decodeRdsChar(d & 0xff);
        const pair = c0 + c1;
        const pos = segAddr * 2;
        if (this.psChars[pos] === null && this.psChars[pos + 1] === null) {
          // Fast initial fill
          this.psChars[pos] = c0;
          this.psChars[pos + 1] = c1;
          this.psPending[segAddr] = pair;
        } else if (this.psPending[segAddr] === pair) {
          // Confirmed across 2 consecutive observations
          this.psChars[pos] = c0;
          this.psChars[pos + 1] = c1;
        } else {
          this.psPending[segAddr] = pair;
        }
      }
      return;
    }

    // Group 2A / 2B: RadioText (RT)
    if (groupType === 2) {
      const abFlag = (b >>> 4) & 0x01;
      const segAddr = b & 0x0f;

      if (this.rtAbFlag !== null && this.rtAbFlag !== abFlag) {
        this.rtChars.fill(null);
      }
      this.rtAbFlag = abFlag;

      if (!versionB) {
        this.rtMaxLen = 64;
        const base = segAddr * 4;
        if (this.groupValid[2]) {
          const c = this.groupBlocks[2];
          this.writeRtByte(base, (c >>> 8) & 0xff);
          this.writeRtByte(base + 1, c & 0xff);
        }
        if (this.groupValid[3]) {
          const d = this.groupBlocks[3];
          this.writeRtByte(base + 2, (d >>> 8) & 0xff);
          this.writeRtByte(base + 3, d & 0xff);
        }
      } else {
        this.rtMaxLen = 32;
        const base = segAddr * 2;
        if (this.groupValid[3]) {
          const d = this.groupBlocks[3];
          this.writeRtByte(base, (d >>> 8) & 0xff);
          this.writeRtByte(base + 1, d & 0xff);
        }
      }
      return;
    }

    // Group 4A: Clock Time & Date (CT)
    if (groupType === 4 && !versionB && this.groupValid[2] && this.groupValid[3]) {
      const c = this.groupBlocks[2];
      const d = this.groupBlocks[3];
      const utcHour = ((c & 0x01) << 4) | ((d >>> 12) & 0x0f);
      const utcMin = (d >>> 6) & 0x3f;
      const offsetNeg = ((d >>> 5) & 0x01) === 1;
      const offsetHalfHours = d & 0x1f;

      if (utcHour < 24 && utcMin < 60 && offsetHalfHours <= 28) {
        const offsetMins = (offsetNeg ? -1 : 1) * offsetHalfHours * 30;
        let localTotalMins = utcHour * 60 + utcMin + offsetMins;
        localTotalMins = ((localTotalMins % 1440) + 1440) % 1440;
        const lh = Math.floor(localTotalMins / 60);
        const lm = localTotalMins % 60;
        const hh = String(lh).padStart(2, '0');
        const mm = String(lm).padStart(2, '0');
        const oh = String(Math.floor(offsetHalfHours / 2)).padStart(2, '0');
        const om = offsetHalfHours % 2 === 1 ? '30' : '00';
        const sign = offsetNeg ? '-' : '+';
        this.clockTime =
          offsetHalfHours === 0 ? `${hh}:${mm} UTC` : `${hh}:${mm} UTC${sign}${oh}:${om}`;
      }
    }
  }

  private writeRtByte(index: number, byte: number): void {
    if (index < 0 || index >= 64) return;
    if (byte === 0x0d) {
      this.rtChars[index] = '\r';
    } else if (byte === 0x0a) {
      this.rtChars[index] = ' ';
    } else {
      this.rtChars[index] = decodeRdsChar(byte);
    }
  }

  private addAfCode(code: number): void {
    if (code >= 1 && code <= 204 && this.afSet.size < 25) {
      const freqHz = 87_500_000 + code * 100_000;
      this.afSet.add(freqHz);
    }
  }

  private formatPs(): string | null {
    if (!this.psChars.some((c) => c !== null)) return null;
    const raw = this.psChars.map((c) => c ?? ' ').join('');
    const trimmed = raw.trim();
    return trimmed.length > 0 ? raw.replace(/\s+$/, '') : null;
  }

  private formatRt(): string | null {
    let any = false;
    let out = '';
    for (let i = 0; i < this.rtMaxLen; i++) {
      const ch = this.rtChars[i];
      if (ch === '\r') break;
      if (ch !== null) {
        any = true;
        out += ch;
      } else {
        out += ' ';
      }
    }
    if (!any) return null;
    const cleaned = out.replace(/\s+/g, ' ').trim();
    return cleaned.length > 0 ? cleaned : null;
  }

  getSnapshot(stereoPilot: boolean): RdsSnapshot {
    const qualityPct =
      this.qualityCount > 0 ? Math.round((this.qualityGood / this.qualityCount) * 100) : 0;
    return {
      synced: this.synced,
      stereoPilot,
      qualityPct,
      groupsDecoded: this.groupsDecoded,
      pi: this.pi,
      ps: this.formatPs(),
      rt: this.formatRt(),
      pty: this.pty,
      tp: this.tp,
      ta: this.ta,
      isMusic: this.isMusic,
      afListHz: Array.from(this.afSet).sort((a, b) => a - b),
      clockTime: this.clockTime,
    };
  }
}
