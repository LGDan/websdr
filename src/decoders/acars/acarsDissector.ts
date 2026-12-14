import type { AcarsRawFrame, DecodedPacket } from '../types';

/** Common ARINC 620 / ACARS 2-character message labels. */
const ACARS_LABELS: Readonly<Record<string, string>> = {
  _d: 'General ACK / No Info',
  Q0: 'ACARS Link Test',
  Q1: 'Departure / Arrival Report',
  Q2: 'ETA Report',
  Q3: 'Clock Update',
  Q5: 'Unable to Process',
  Q6: 'Voice-to-ACARS Changeover',
  Q7: 'Delay Message',
  QA: 'OOOI: Out / Airborne',
  QB: 'OOOI: Off (Takeoff)',
  QC: 'OOOI: On (Landing)',
  QD: 'OOOI: In (Gate Arrival)',
  QE: 'OOOI: Out / Fuel',
  QF: 'OOOI: Off / Fuel',
  QG: 'OOOI: Out / Return',
  QH: 'OOOI: Out Report',
  QK: 'Landing Report',
  QL: 'Arrival Report',
  QM: 'Arrival Info',
  QN: 'Diversion Report',
  QP: 'Out Report',
  QQ: 'Off Report',
  QR: 'On Report',
  QS: 'In Report',
  SA: 'Media Advisory (VHF/SAT/HFDL)',
  SQ: 'Ground Station Squitter',
  H1: 'Message to/from Terminal',
  H2: 'Meteorological Report',
  '10': 'Flight Ops / Position',
  '12': 'Position Report',
  '15': 'General Aviation Position',
  '16': 'Weather / Position',
  '20': 'Crew / Position Report',
  '21': 'Position Report',
  '22': 'Position Report',
  '25': 'Weather / METAR',
  '26': 'ETA / Flight Status',
  '30': 'Weather / Wind Report',
  '44': 'Position / Progress',
  '51': 'Ground GMT Request',
  '52': 'Ground UTC / Position',
  '54': 'Aircrew Voice Contact Request',
  '57': 'Alternate Weather Request',
  '5D': 'ATIS Request',
  '5U': 'Weather Request',
  '5Z': 'Airline Designated',
  '80': 'Airline Addressed Downlink',
  '81': 'Airline Addressed Downlink',
  '83': 'Position / Weather Report',
  A1: 'Deliver Oceanic Clearance',
  A2: 'Deliver Departure Clearance',
  A4: 'Acknowledge Clearance',
  A6: 'Request ADS / Clearance',
  A8: 'Deliver Slot',
  A9: 'Deliver ATIS',
  AA: 'ATC Oceanic / Pre-Departure Clearance',
  B1: 'Request Oceanic Clearance',
  B2: 'Request Oceanic Readback',
  B3: 'Request Departure Clearance',
  B4: 'Departure Clearance Readback',
  B5: 'Provide Position Report',
  B6: 'Provide ADS / CPDLC Report',
  B9: 'Request ATIS Information',
  BA: 'ATC Comms',
  C1: 'Uplink to Cockpit Printer',
  CA: 'Printer Error',
  F3: 'Dedicated Transceiver Advisory',
  HX: 'Undelivered Uplink',
  RA: 'Command / Response',
  RB: 'Response to Ground',
};

let acarsSeq = 1;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

function sanitizeAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    const c = bytes[i] & 0x7f;
    if (c === 0x0d || c === 0x0a) {
      out += '\n';
    } else if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
    } else if (c === 0x15) {
      out += 'NAK';
    }
  }
  return out.replace(/\n{2,}/g, '\n').trim();
}

function extractCoordinates(text: string): string | null {
  // Common ACARS lat/lon patterns: N5128.4W00027.3, N51284W000273, 5128N00027W
  const m1 = /\b([NS])(\d{2})(\d{2}(?:\.\d+)?)\s*([EW])(\d{3})(\d{2}(?:\.\d+)?)\b/.exec(text);
  if (m1) {
    const lat = (Number(m1[2]) + Number(m1[3]) / 60) * (m1[1] === 'S' ? -1 : 1);
    const lon = (Number(m1[5]) + Number(m1[6]) / 60) * (m1[4] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    }
  }
  const m2 = /\b([NS])(\d{2}\.\d+)\s*[/,\s]\s*([EW])(\d{1,3}\.\d+)\b/.exec(text);
  if (m2) {
    const lat = Number(m2[2]) * (m2[1] === 'S' ? -1 : 1);
    const lon = Number(m2[4]) * (m2[3] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    }
  }
  return null;
}

/**
 * Dissects a raw ARINC 618 ACARS frame (Mode through ETX/ETB, 7-bit stripped)
 * into a structured DecodedPacket for the Packet Console.
 */
export function dissectAcarsFrame(frame: AcarsRawFrame): DecodedPacket {
  const b = frame.bytes;
  const len = b.length;

  const mode = len > 0 ? String.fromCharCode(b[0]) : '?';
  const rawReg = sanitizeAscii(b, 1, Math.min(8, len));
  const registration = rawReg.replace(/^\.+/, '') || 'UNKNOWN';
  const ackByte = len > 8 ? b[8] : 0x15;
  const ack = ackByte === 0x15 ? 'NAK' : String.fromCharCode(ackByte);
  const label = sanitizeAscii(b, 9, Math.min(11, len)) || '??';
  const blockIdByte = len > 11 ? b[11] : 0x15;
  const blockId = blockIdByte === 0x15 ? 'NAK' : String.fromCharCode(blockIdByte);

  const isDownlink = blockIdByte >= 0x30 && blockIdByte <= 0x39; // '0'..'9'
  const direction = isDownlink ? 'Downlink (Air→Gnd)' : 'Uplink (Gnd→Air)';
  const moreBlocks = len > 0 && b[len - 1] === 0x17; // ETB vs ETX

  let msgNo: string | null = null;
  let flight: string | null = null;
  let messageText = '';

  const hasStx = len > 12 && b[12] === 0x02;
  if (hasStx) {
    const bodyEnd = len - 1; // exclude trailing ETX/ETB
    if (isDownlink && bodyEnd >= 23) {
      msgNo = sanitizeAscii(b, 13, 17) || null;
      flight = sanitizeAscii(b, 17, 23).replace(/\s+/g, '') || null;
      messageText = sanitizeAscii(b, 23, bodyEnd);
    } else if (isDownlink && bodyEnd >= 17) {
      msgNo = sanitizeAscii(b, 13, 17) || null;
      messageText = sanitizeAscii(b, 17, bodyEnd);
    } else {
      messageText = sanitizeAscii(b, 13, bodyEnd);
    }
  }

  const labelDesc = ACARS_LABELS[label] ?? 'Airline / Custom';
  const compactText = messageText.replace(/\s+/g, ' ').trim();
  const extractedPos = messageText ? extractCoordinates(messageText) : null;

  const sourceLabel = flight ? `${registration} (${flight})` : registration;
  const dirTag = isDownlink ? '↓' : '↑';
  const summary = compactText
    ? `${dirTag} [${label}] ${compactText.slice(0, 96)}${compactText.length > 96 ? '…' : ''}`
    : `${dirTag} [${label}] ${labelDesc}`;

  const details: Record<string, string | number | boolean | null> = {
    Direction: direction,
    Registration: registration,
    Flight: flight,
    Label: `${label} (${labelDesc})`,
    Mode: mode,
    'Block ID': blockId,
    'ACK/NAK': ack,
    'Msg Seq': msgNo,
    'Multi-Block': moreBlocks ? 'ETB (More)' : 'ETX (Final)',
    'FEC Fix': frame.corrected ? '1-bit corrected' : 'Clean',
    Frequency: `${(frame.freqHz / 1_000_000).toFixed(3)} MHz`,
  };

  if (extractedPos) {
    details['Parsed Pos'] = extractedPos;
  }
  if (messageText) {
    details['Message Text'] = messageText;
  }

  return {
    id: `acars-${frame.timestampMs}-${acarsSeq++}`,
    timestampMs: frame.timestampMs,
    freqHz: frame.freqHz,
    protocol: 'acars',
    phyLabel: `MSK 2400 · ${label}`,
    sf: 7,
    bandwidthHz: 10_000,
    codingRate: 'CRC16',
    syncWord: blockIdByte,
    snrDb: frame.snrDb,
    cfoHz: 0,
    crcValid: frame.crcValid,
    payloadHex: bytesToHex(b),
    payloadBytes: Array.from(b),
    sourceLabel,
    summary,
    details,
  };
}
