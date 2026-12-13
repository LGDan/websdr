export interface MeshtasticDissection {
  sourceLabel: string;
  summary: string;
  details: Record<string, string | number | boolean | null>;
}

/** Well-known Meshtastic default public LongFast PSK ("AQ=="). */
const DEFAULT_LONGFAST_KEY = new Uint8Array([
  0xd4, 0xf1, 0xbb, 0x3a, 0x20, 0x29, 0x07, 0x59,
  0xf0, 0xbc, 0xff, 0xab, 0xcf, 0x4e, 0x69, 0x01,
]);

const PORTNUM_NAMES: Record<number, string> = {
  1: 'TEXT_MESSAGE',
  2: 'REMOTE_HARDWARE',
  3: 'POSITION',
  4: 'NODEINFO',
  5: 'ROUTING',
  6: 'ADMIN',
  67: 'TELEMETRY',
  70: 'TRACEROUTE',
  71: 'NEIGHBORINFO',
  73: 'MAP_REPORT',
};

let cachedCryptoKey: CryptoKey | null = null;

async function getDefaultAesKey(): Promise<CryptoKey | null> {
  if (cachedCryptoKey) return cachedCryptoKey;
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  cachedCryptoKey = await crypto.subtle.importKey(
    'raw',
    DEFAULT_LONGFAST_KEY,
    { name: 'AES-CTR' },
    false,
    ['decrypt', 'encrypt'],
  );
  return cachedCryptoKey;
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

function readI32LE(buf: Uint8Array, offset: number): number {
  return (
    buf[offset] |
    (buf[offset + 1] << 8) |
    (buf[offset + 2] << 16) |
    (buf[offset + 3] << 24)
  );
}

function formatNodeId(id: number): string {
  if (id === 0xffffffff) return 'BROADCAST';
  return `!${id.toString(16).padStart(8, '0')}`;
}

/** Builds Meshtastic's exact 16-byte AES-128-CTR counter/nonce: [packetId LE 4B][0x00 x4][from LE 4B][0x00 x4]. */
export function buildMeshtasticNonce(packetId: number, fromNode: number): Uint8Array {
  const nonce = new Uint8Array(16);
  const dv = new DataView(nonce.buffer);
  dv.setUint32(0, packetId >>> 0, true);
  dv.setUint32(8, fromNode >>> 0, true);
  return nonce;
}

/** Encrypts or decrypts a Meshtastic payload with the public default LongFast key (AES-128-CTR is symmetric). */
export async function cryptMeshtasticDefaultKey(
  data: Uint8Array,
  packetId: number,
  fromNode: number,
): Promise<Uint8Array | null> {
  const key = await getDefaultAesKey();
  if (!key) return null;
  const counter = buildMeshtasticNonce(packetId, fromNode);
  const plainCopy = new Uint8Array(data);
  const res = await crypto.subtle.decrypt(
    { name: 'AES-CTR', counter: new Uint8Array(counter), length: 32 },
    key,
    plainCopy,
  );
  return new Uint8Array(res);
}

interface ProtoField {
  fieldNum: number;
  wireType: number;
  varint?: number;
  fixed32?: number;
  bytes?: Uint8Array;
}

/** Minimal zero-dependency protobuf wire-format scanner for Meshtastic Data/User/Position messages. */
function parseProtoFields(buf: Uint8Array): ProtoField[] | null {
  const fields: ProtoField[] = [];
  let pos = 0;

  const readVarint = (): number | null => {
    let result = 0;
    let shift = 0;
    while (pos < buf.length && shift < 35) {
      const b = buf[pos++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
    return null;
  };

  while (pos < buf.length) {
    const tag = readVarint();
    if (tag === null || tag === 0) return null;
    const fieldNum = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNum === 0 || fieldNum > 1000) return null;

    if (wireType === 0) {
      const v = readVarint();
      if (v === null) return null;
      fields.push({ fieldNum, wireType, varint: v });
    } else if (wireType === 2) {
      const len = readVarint();
      if (len === null || pos + len > buf.length) return null;
      fields.push({ fieldNum, wireType, bytes: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) return null;
      fields.push({ fieldNum, wireType, fixed32: readI32LE(buf, pos) });
      pos += 4;
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) return null;
      pos += 8;
    } else {
      return null;
    }
  }
  return fields;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Dissects a Meshtastic over-the-air LoRa packet (16-byte header + encrypted protobuf Data).
 * Attempts decryption using the public EU868 LongFast default key ("AQ==").
 */
export async function dissectMeshtasticPayload(
  payload: Uint8Array,
): Promise<MeshtasticDissection | null> {
  if (payload.length < 17) return null;

  const toNode = readU32LE(payload, 0);
  const fromNode = readU32LE(payload, 4);
  const packetId = readU32LE(payload, 8);
  const flags = payload[12];
  const channelHash = payload[13];

  const hopLimit = flags & 0x07;
  const wantAck = (flags & 0x08) !== 0;
  const viaMqtt = (flags & 0x10) !== 0;
  const hopStart = (flags >> 5) & 0x07;

  const fromStr = formatNodeId(fromNode);
  const toStr = formatNodeId(toNode);
  const encrypted = payload.subarray(16);

  const details: Record<string, string | number | boolean | null> = {
    from: fromStr,
    to: toStr,
    packetId: `0x${packetId.toString(16).padStart(8, '0')}`,
    channelHash: `0x${channelHash.toString(16).padStart(2, '0')}`,
    hops: `${hopLimit}/${hopStart}`,
    wantAck,
    viaMqtt,
    decrypted: false,
  };

  let summary = `${fromStr} → ${toStr} (ch 0x${channelHash.toString(16)}, ${encrypted.length}B encrypted)`;

  const decrypted = await cryptMeshtasticDefaultKey(encrypted, packetId, fromNode);
  if (decrypted) {
    const dataFields = parseProtoFields(decrypted);
    const portField = dataFields?.find((f) => f.fieldNum === 1 && f.varint !== undefined);
    const bodyField = dataFields?.find((f) => f.fieldNum === 2 && f.bytes !== undefined);

    if (portField?.varint && PORTNUM_NAMES[portField.varint]) {
      const portName = PORTNUM_NAMES[portField.varint];
      details.decrypted = true;
      details.portnum = portName;

      if (portField.varint === 1 && bodyField?.bytes) {
        const text = utf8Decoder.decode(bodyField.bytes).replace(/\0/g, '').trim();
        details.text = text;
        summary = `💬 ${fromStr}: "${text}"`;
      } else if (portField.varint === 4 && bodyField?.bytes) {
        const userFields = parseProtoFields(bodyField.bytes);
        const longName = userFields?.find((f) => f.fieldNum === 2 && f.bytes)?.bytes;
        const shortName = userFields?.find((f) => f.fieldNum === 3 && f.bytes)?.bytes;
        const longStr = longName ? utf8Decoder.decode(longName) : '';
        const shortStr = shortName ? utf8Decoder.decode(shortName) : '';
        details.longName = longStr || null;
        details.shortName = shortStr || null;
        summary = `NodeInfo ${fromStr}${longStr ? ` (${longStr}${shortStr ? ` / ${shortStr}` : ''})` : ''}`;
      } else if (portField.varint === 3 && bodyField?.bytes) {
        const posFields = parseProtoFields(bodyField.bytes);
        const latI = posFields?.find((f) => f.fieldNum === 1 && f.fixed32 !== undefined)?.fixed32;
        const lonI = posFields?.find((f) => f.fieldNum === 2 && f.fixed32 !== undefined)?.fixed32;
        const alt = posFields?.find((f) => f.fieldNum === 3 && f.varint !== undefined)?.varint;
        if (latI !== undefined && lonI !== undefined) {
          const lat = (latI / 1e7).toFixed(5);
          const lon = (lonI / 1e7).toFixed(5);
          details.latitude = lat;
          details.longitude = lon;
          if (alt !== undefined) details.altitudeM = alt;
          summary = `📍 ${fromStr}: ${lat}, ${lon}${alt !== undefined ? ` (${alt}m)` : ''}`;
        } else {
          summary = `Position ${fromStr}`;
        }
      } else {
        summary = `${portName} ${fromStr} → ${toStr} (${bodyField?.bytes?.length ?? 0}B)`;
      }
    }
  }

  return {
    sourceLabel: fromStr,
    summary,
    details,
  };
}
