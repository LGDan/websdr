import type { DabMotSlide } from '../types';

const CONTENT_TYPE_IMAGE = 0x02;
const CONTENT_TYPE_MOT_TRANSPORT = 0x05;
const CONTENT_SUB_TYPE_JFIF = 0x001;
const CONTENT_SUB_TYPE_PNG = 0x003;
const CONTENT_SUB_TYPE_HEADER_UPDATE = 0x000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeUtf8Loose(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0/g, '').trim();
  } catch {
    return '';
  }
}

class MotEntity {
  private segs = new Map<number, Uint8Array>();
  private lastSegNum = -1;
  private totalSize = 0;

  reset(): void {
    this.segs.clear();
    this.lastSegNum = -1;
    this.totalSize = 0;
  }

  get size(): number {
    return this.totalSize;
  }

  addSegment(segNum: number, lastSeg: boolean, data: Uint8Array): void {
    if (lastSeg) {
      this.lastSegNum = segNum;
    }
    if (this.segs.has(segNum)) return;
    this.segs.set(segNum, data.slice());
    this.totalSize += data.length;
  }

  isFinished(): boolean {
    if (this.lastSegNum < 0) return false;
    for (let i = 0; i <= this.lastSegNum; i++) {
      if (!this.segs.has(i)) return false;
    }
    return true;
  }

  getData(): Uint8Array {
    const out = new Uint8Array(this.totalSize);
    let offset = 0;
    for (let i = 0; i <= this.lastSegNum; i++) {
      const seg = this.segs.get(i);
      if (seg) {
        out.set(seg, offset);
        offset += seg.length;
      }
    }
    return out;
  }
}

interface ParsedMotHeader {
  bodySize: number;
  contentType: number;
  contentSubType: number;
  triggerTimeNow: boolean;
  contentName: string | null;
  categoryTitle: string | null;
  clickThroughUrl: string | null;
}

class MotObject {
  private header = new MotEntity();
  private body = new MotEntity();
  private headerReceived = false;
  private shown = false;
  private meta: ParsedMotHeader = {
    bodySize: 0,
    contentType: -1,
    contentSubType: -1,
    triggerTimeNow: true, // Default "Now" when TriggerTime param omitted (ETSI TS 101 499)
    contentName: null,
    categoryTitle: null,
    clickThroughUrl: null,
  };

  addSegment(isHeader: boolean, segNum: number, lastSeg: boolean, data: Uint8Array): void {
    (isHeader ? this.header : this.body).addSegment(segNum, lastSeg, data);
  }

  private parseCheckHeader(): boolean {
    const data = this.header.getData();
    if (data.length < 7) return false;

    const bodySize =
      ((data[0] << 20) | (data[1] << 12) | (data[2] << 4) | (data[3] >> 4)) >>> 0;
    const headerSize = ((data[3] & 0x0f) << 9) | (data[4] << 1) | (data[5] >> 7);
    const contentType = (data[5] & 0x7f) >> 1;
    const contentSubType = ((data[5] & 0x01) << 8) | data[6];

    if (headerSize !== this.header.size) return false;

    const isHeaderUpdate =
      contentType === CONTENT_TYPE_MOT_TRANSPORT &&
      contentSubType === CONTENT_SUB_TYPE_HEADER_UPDATE;

    if (this.headerReceived !== isHeaderUpdate) return false;

    const nextMeta: ParsedMotHeader = { ...this.meta };
    if (!isHeaderUpdate) {
      nextMeta.bodySize = bodySize;
      nextMeta.contentType = contentType;
      nextMeta.contentSubType = contentSubType;
      nextMeta.triggerTimeNow = true;
    }

    let newContentName: string | null = null;
    let offset = 7;
    while (offset < data.length) {
      const pli = (data[offset] >> 6) & 0x03;
      const paramId = data[offset] & 0x3f;
      offset++;

      let paramLen = 0;
      if (pli === 0) {
        paramLen = 0;
      } else if (pli === 1) {
        paramLen = 1;
      } else if (pli === 2) {
        paramLen = 4;
      } else {
        if (offset >= data.length) return false;
        const ext = (data[offset] & 0x80) !== 0;
        paramLen = data[offset] & 0x7f;
        offset++;
        if (ext) {
          if (offset >= data.length) return false;
          paramLen = (paramLen << 8) | data[offset];
          offset++;
        }
      }

      if (offset + paramLen > data.length) return false;
      const paramBytes = data.subarray(offset, offset + paramLen);

      if (paramId === 0x05 && paramLen >= 4) {
        // TriggerTime: MSB 0 => Now
        nextMeta.triggerTimeNow = (paramBytes[0] & 0x80) === 0;
      } else if (paramId === 0x0c && paramLen >= 1) {
        // ContentName: first byte upper nibble = charset, rest = text
        newContentName = paramLen > 1 ? decodeUtf8Loose(paramBytes.subarray(1)) : '';
        nextMeta.contentName = newContentName || null;
      } else if (paramId === 0x26 && paramLen > 0) {
        // CategoryTitle (UTF-8)
        nextMeta.categoryTitle = decodeUtf8Loose(paramBytes) || null;
      } else if (paramId === 0x27 && paramLen > 0) {
        // ClickThroughURL (UTF-8)
        nextMeta.clickThroughUrl = decodeUtf8Loose(paramBytes) || null;
      }

      offset += paramLen;
    }

    if (!isHeaderUpdate) {
      this.headerReceived = true;
    } else if (newContentName !== this.meta.contentName) {
      return false;
    }

    this.meta = nextMeta;
    return true;
  }

  tryBuildSlide(transportId: number): DabMotSlide | null {
    if (this.shown) return null;

    if (this.header.isFinished()) {
      const ok = this.parseCheckHeader();
      this.header.reset(); // allow subsequent Header Updates
      if (!ok) return null;
    }

    if (!this.headerReceived) return null;
    if (!this.body.isFinished() || this.body.size !== this.meta.bodySize) return null;
    if (!this.meta.triggerTimeNow) return null;

    // Validate image content type (JPEG or PNG) and image magic header
    if (this.meta.contentType !== CONTENT_TYPE_IMAGE) {
      this.shown = true;
      return null;
    }

    let mimeType: 'image/jpeg' | 'image/png' | null = null;
    if (this.meta.contentSubType === CONTENT_SUB_TYPE_JFIF) {
      mimeType = 'image/jpeg';
    } else if (this.meta.contentSubType === CONTENT_SUB_TYPE_PNG) {
      mimeType = 'image/png';
    }
    if (!mimeType) {
      this.shown = true;
      return null;
    }

    const bodyBytes = this.body.getData();
    if (bodyBytes.length < 8) {
      this.shown = true;
      return null;
    }

    // Verify JPEG (FF D8) or PNG (89 50 4E 47) magic signature so corrupt payloads never break <img>
    const isJpeg = bodyBytes[0] === 0xff && bodyBytes[1] === 0xd8;
    const isPng =
      bodyBytes[0] === 0x89 &&
      bodyBytes[1] === 0x50 &&
      bodyBytes[2] === 0x4e &&
      bodyBytes[3] === 0x47;
    if ((mimeType === 'image/jpeg' && !isJpeg) || (mimeType === 'image/png' && !isPng)) {
      this.shown = true;
      return null;
    }

    this.shown = true;
    return {
      transportId,
      mimeType,
      dataUrl: `data:${mimeType};base64,${bytesToBase64(bodyBytes)}`,
      contentName: this.meta.contentName,
      categoryTitle: this.meta.categoryTitle,
      clickThroughUrl: this.meta.clickThroughUrl,
      timestampMs: Date.now(),
    };
  }
}

/**
 * ETSI EN 301 234 + ETSI TS 101 499 MOT Slideshow (SLS) Object Reassembler.
 * Accepts CRC-verified MOT MSC Data Groups (including the trailing 2-byte CRC)
 * from X-PAD and emits completed JPEG/PNG slideshow images.
 * Ported directly from welle.io / DABlin `mot_manager.cpp`.
 */
export class DabMotManager {
  private currentTransportId = -1;
  private object = new MotObject();

  reset(): void {
    this.currentTransportId = -1;
    this.object = new MotObject();
  }

  handleMotDataGroup(dg: Uint8Array): DabMotSlide | null {
    // 1. Data Group Header (ETSI EN 300 401 Section 5.3.3.1)
    if (dg.length < 2) return null;
    const extensionFlag = (dg[0] & 0x80) !== 0;
    const crcFlag = (dg[0] & 0x40) !== 0;
    const segmentFlag = (dg[0] & 0x20) !== 0;
    const userAccessFlag = (dg[0] & 0x10) !== 0;
    const dgType = dg[0] & 0x0f;

    let offset = 2 + (extensionFlag ? 2 : 0);
    if (!crcFlag || !segmentFlag || !userAccessFlag) return null;
    if (dgType !== 3 && dgType !== 4) return null; // 3 = MOT Header, 4 = MOT Body

    // 2. Session Header
    if (dg.length < offset + 3) return null;
    const lastSeg = (dg[offset] & 0x80) !== 0;
    const segNum = ((dg[offset] & 0x7f) << 8) | dg[offset + 1];
    const transportIdFlag = (dg[offset + 2] & 0x10) !== 0;
    const lenIndicator = dg[offset + 2] & 0x0f;
    offset += 3;

    if (!transportIdFlag || lenIndicator < 2) return null;
    if (dg.length < offset + lenIndicator) return null;
    const transportId = (dg[offset] << 8) | dg[offset + 1];
    offset += lenIndicator;

    // 3. MOT Segmentation Header
    if (dg.length < offset + 2) return null;
    const segSize = ((dg[offset] & 0x1f) << 8) | dg[offset + 1];
    offset += 2;

    // Announced segment size must match remaining bytes excluding trailing 2-byte CRC
    if (segSize !== dg.length - offset - 2) return null;

    if (this.currentTransportId !== transportId) {
      this.currentTransportId = transportId;
      this.object = new MotObject();
    }

    this.object.addSegment(dgType === 3, segNum, lastSeg, dg.subarray(offset, offset + segSize));
    return this.object.tryBuildSlide(transportId);
  }
}
