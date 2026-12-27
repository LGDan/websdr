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
  QA: 'OOOI: Out (Gate Departure)',
  QB: 'OOOI: Off (Takeoff)',
  QC: 'OOOI: On (Touchdown)',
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

const MEDIA_LINK_NAMES: Readonly<Record<string, string>> = {
  V: 'VHF ACARS',
  '2': 'VDL Mode 2',
  S: 'SATCOM (Inmarsat)',
  H: 'HF Data Link (HFDL)',
  I: 'Iridium SATCOM',
  G: 'Globalstar',
  C: 'VDL2 / Cellular',
  X: 'Default SATCOM',
};

const NETWORK_CODES: Readonly<Record<string, string>> = {
  X: 'ARINC',
  S: 'SITA',
  A: 'AVICOM',
  E: 'Aerothai',
  C: 'ADCC',
  G: 'Globalink',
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

function formatUtcHhmm(hhmm: string): string {
  return `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}Z`;
}

function formatUtcHhmmss(hhmmss: string): string {
  return `${hhmmss.slice(0, 2)}:${hhmmss.slice(2, 4)}:${hhmmss.slice(4, 6)}Z`;
}

function extractCoordinates(text: string): string | null {
  // Format 1: N5128.4W00027.3 or N5128W00027
  const m1 = /\b([NS])(\d{2})(\d{2}(?:\.\d+)?)\s*([EW])(\d{3})(\d{2}(?:\.\d+)?)\b/.exec(text);
  if (m1) {
    const lat = (Number(m1[2]) + Number(m1[3]) / 60) * (m1[1] === 'S' ? -1 : 1);
    const lon = (Number(m1[5]) + Number(m1[6]) / 60) * (m1[4] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    }
  }
  // Format 2: 5128N00027W (common in SQ ground squitters & flight plans)
  const m2 = /(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])/.exec(text);
  if (m2) {
    const lat = (Number(m2[1]) + Number(m2[2]) / 60) * (m2[3] === 'S' ? -1 : 1);
    const lon = (Number(m2[4]) + Number(m2[5]) / 60) * (m2[6] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    }
  }
  // Format 3: N51.47/W0.45
  const m3 = /\b([NS])(\d{2}\.\d+)\s*[/,\s]\s*([EW])(\d{1,3}\.\d+)\b/.exec(text);
  if (m3) {
    const lat = Number(m3[2]) * (m3[1] === 'S' ? -1 : 1);
    const lon = Number(m3[4]) * (m3[3] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    }
  }
  return null;
}

interface ParsedPayload {
  humanSummary: string;
  fields: Record<string, string>;
}

/**
 * Parses ARINC 618 Ground Station Squitter (Label `SQ`) payloads such as:
 *   `02XALHREGLL15128N00027WB136975/ARINC`
 *   `02SLHR...`
 */
function parseSquitterPayload(text: string): ParsedPayload | null {
  const clean = text.replace(/\s+/g, '');
  // Standard version 02 squitter: 02 + Net(1) + Site(1) + IATA(3) + ICAO(4) + rest
  const m = /^(\d{2})([A-Z])([A-Z0-9])([A-Z]{3})([A-Z]{4})(.*)$/.exec(clean);
  if (!m) return null;

  const [, version, netCode, siteId, iata, icao, tail] = m;
  const fields: Record<string, string> = {
    'Ground Station': `${iata} / ${icao} (Site ${siteId})`,
    'Squitter Ver': version,
  };

  // Coordinates: DDMM[NS]DDDMM[EW]
  const coordM = /(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])/.exec(tail);
  let coordShort = '';
  if (coordM) {
    const lat = (Number(coordM[1]) + Number(coordM[2]) / 60) * (coordM[3] === 'S' ? -1 : 1);
    const lon = (Number(coordM[4]) + Number(coordM[5]) / 60) * (coordM[6] === 'W' ? -1 : 1);
    fields['Station Pos'] = `${Math.abs(lat).toFixed(3)}°${coordM[3]}, ${Math.abs(lon).toFixed(3)}°${coordM[6]}`;
    coordShort = ` (${Math.abs(lat).toFixed(2)}°${coordM[3]}, ${Math.abs(lon).toFixed(2)}°${coordM[6]})`;
  }

  // Alternate / VDL2 frequency: e.g. B136975 (VDL2 136.975 MHz) or V131525 (VHF 131.525 MHz)
  const freqM = /([BV])(13\d{4})/.exec(tail);
  let freqShort = '';
  if (freqM) {
    const mhz = `${freqM[2].slice(0, 3)}.${freqM[2].slice(3)}`;
    const linkKind = freqM[1] === 'B' ? 'VDL2' : 'VHF';
    fields['Alt Frequency'] = `${linkKind} ${mhz} MHz`;
    freqShort = ` · ${linkKind} ${mhz} MHz`;
  }

  // Network operator after '/' (e.g. /ARINC, /SITA)
  const opM = /\/([A-Z0-9-]+)$/.exec(tail);
  const operator = opM ? opM[1] : NETWORK_CODES[netCode] ?? netCode;
  fields.Operator = operator;

  return {
    humanSummary: `Ground Squitter: ${iata}/${icao}${coordShort}${freqShort} (${operator})`,
    fields,
  };
}

/**
 * Parses ARINC 620 Media Advisory (Label `SA`) payloads such as:
 *   `0EV142230/V` -> VHF ACARS Established at 14:22:30Z (Available: VHF ACARS)
 *   `0LS120415/V2` -> SATCOM Lost at 12:04:15Z (Available: VHF, VDL2)
 */
function parseMediaAdvisoryPayload(text: string): ParsedPayload | null {
  const clean = text.replace(/\s+/g, '');
  const m = /^(\d)([EL])([A-Z0-9])(\d{6})(?:\/([A-Z0-9]*))?/.exec(clean);
  if (!m) return null;

  const [, , stateChar, linkChar, hhmmss, availRaw] = m;
  const stateLabel = stateChar === 'E' ? 'Established' : 'Lost';
  const linkLabel = MEDIA_LINK_NAMES[linkChar] ?? `Link '${linkChar}'`;
  const timeStr = formatUtcHhmmss(hhmmss);

  const fields: Record<string, string> = {
    'Media Event': `${linkLabel} ${stateLabel}`,
    'Event Time': timeStr,
  };

  let availSuffix = '';
  if (availRaw && availRaw.length > 0) {
    const names = Array.from(availRaw).map((ch) => MEDIA_LINK_NAMES[ch] ?? ch);
    fields['Links Avail'] = names.join(', ');
    availSuffix = ` · Avail: ${names.join(', ')}`;
  }

  return {
    humanSummary: `Media Advisory: ${linkLabel} ${stateLabel} @ ${timeStr}${availSuffix}`,
    fields,
  };
}

/**
 * Parses OOOI (Out / Off / On / In) event messages (Labels QA..QS, Q1, Q2).
 */
function parseOooiPayload(label: string, text: string): ParsedPayload | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  const fields: Record<string, string> = {};

  const eventMap: Record<string, string> = {
    QA: 'OUT (Gate Dep)',
    QB: 'OFF (Takeoff)',
    QC: 'ON (Landing)',
    QD: 'IN (Gate Arr)',
    QE: 'OUT (Gate Dep)',
    QF: 'OFF (Takeoff)',
    QG: 'OUT (Return)',
    QH: 'OUT (Gate Dep)',
    QK: 'ON (Landing)',
    QL: 'IN (Arrival)',
    QP: 'OUT (Gate Dep)',
    QQ: 'OFF (Takeoff)',
    QR: 'ON (Landing)',
    QS: 'IN (Gate Arr)',
  };

  const eventName = eventMap[label];
  if (!eventName) return null;

  // Common OOOI pattern: e.g. "EGLL1422" or "1422 EGLL" or "OUT 1422 ... EGLL"
  const parts: string[] = [eventName];
  const icaoMatches = clean.match(/\b[A-Z]{4}\b/g);
  if (icaoMatches && icaoMatches.length > 0) {
    fields['Airports'] = icaoMatches.slice(0, 2).join(' → ');
    parts.push(fields['Airports']);
  }

  const timeM = /\b([0-2]\d[0-5]\d)\b/.exec(clean);
  if (timeM) {
    const t = formatUtcHhmm(timeM[1]);
    fields['Event Time'] = t;
    parts.push(`@ ${t}`);
  }

  if (parts.length === 1) return null;
  return {
    humanSummary: `OOOI ${parts.join(' ')}`,
    fields,
  };
}

/**
 * Parses common telemetry tokens from free-text/FMS/ATIS ACARS messages
 * (ATIS letter, Flight Level, Wind, QNH, ETA, Coordinates).
 */
function parseGeneralAviationPayload(label: string, text: string): ParsedPayload | null {
  const fields: Record<string, string> = {};
  const highlights: string[] = [];

  // ATIS header e.g. "EGLL INFO K 1420Z" or "ATIS EGLL K"
  const atisM = /\b([A-Z]{4})\s+(?:INFO|ATIS)\s+([A-Z])\b/.exec(text);
  if (atisM) {
    fields['ATIS Station'] = `${atisM[1]} Info ${atisM[2]}`;
    highlights.push(`ATIS ${atisM[1]} Info ${atisM[2]}`);
  }

  // Runway info e.g. "RWY 27L/27R" or "RWY 09L"
  const rwyM = /\bRWY\s+([0-3]\d[LRC]?(?:\/[0-3]\d[LRC]?)?)\b/.exec(text);
  if (rwyM) {
    fields.Runway = rwyM[1];
    highlights.push(`RWY ${rwyM[1]}`);
  }

  // Wind e.g. "WIND 260/12KT" or "27014KT"
  const windM = /\b(?:WIND\s+)?(\d{3})\/?(\d{2,3})KT\b/.exec(text);
  if (windM) {
    fields.Wind = `${windM[1]}° @ ${Number(windM[2])} kt`;
    highlights.push(`Wind ${windM[1]}°/${Number(windM[2])}kt`);
  }

  // QNH altimeter e.g. "Q1018" or "QNH 1016"
  const qnhM = /\bQ(?:NH\s*)?(\d{4})\b/.exec(text);
  if (qnhM) {
    fields.QNH = `${qnhM[1]} hPa`;
    highlights.push(`QNH ${qnhM[1]}`);
  }

  // Flight Level e.g. "FL110", "FL350"
  const flM = /\bFL(\d{2,3})\b/.exec(text);
  if (flM) {
    const altFt = Number(flM[1]) * 100;
    fields['Flight Level'] = `FL${flM[1]} (${altFt.toLocaleString()} ft)`;
    highlights.push(`FL${flM[1]}`);
  }

  // ETA e.g. "ETA EGLL 1425Z" or "ETA 1425"
  const etaM = /\bETA\s+(?:([A-Z]{4})\s+)?([0-2]\d[0-5]\d)Z?\b/.exec(text);
  if (etaM) {
    const dest = etaM[1] ? `${etaM[1]} ` : '';
    const t = formatUtcHhmm(etaM[2]);
    fields.ETA = `${dest}${t}`;
    highlights.push(`ETA ${dest}${t}`);
  }

  // Coordinates
  const pos = extractCoordinates(text);
  if (pos) {
    fields['Parsed Pos'] = pos;
    highlights.push(`Pos ${pos}`);
  }

  if (highlights.length === 0) return null;
  const labelPrefix = label === 'A9' ? 'ATIS' : label === 'H1' ? 'FMS/Term' : label;
  return {
    humanSummary: `${labelPrefix}: ${highlights.join(' · ')}`,
    fields,
  };
}

/**
 * Dissects a raw ARINC 618 ACARS frame (Mode through ETX/ETB, 7-bit stripped)
 * into a structured DecodedPacket with human-readable ARINC 620 payload parsing.
 */
export function dissectAcarsFrame(frame: AcarsRawFrame): DecodedPacket {
  const b = frame.bytes;
  const len = b.length;

  const mode = len > 0 ? String.fromCharCode(b[0]) : '?';
  const rawReg = sanitizeAscii(b, 1, Math.min(8, len));
  const registration = rawReg.replace(/^\.+/, '') || 'UNKNOWN';
  const ackByte = len > 8 ? b[8] : 0x15;
  const ack = ackByte === 0x15 ? 'NAK' : String.fromCharCode(ackByte);
  const rawLabel =
    len >= 11 && b[9] === 0x5f && b[10] === 0x7f
      ? '_d'
      : sanitizeAscii(b, 9, Math.min(11, len));
  const label = rawLabel || '??';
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

  // Run structured human-readable payload parsers based on ARINC 620 label
  let parsed: ParsedPayload | null = null;
  if (messageText) {
    if (label === 'SQ') {
      parsed = parseSquitterPayload(messageText);
    } else if (label === 'SA') {
      parsed = parseMediaAdvisoryPayload(messageText);
    } else if (label.startsWith('Q')) {
      parsed = parseOooiPayload(label, messageText) ?? parseGeneralAviationPayload(label, messageText);
    } else {
      parsed = parseGeneralAviationPayload(label, messageText);
    }
  }

  const labelDesc = ACARS_LABELS[label] ?? 'Airline / Custom';
  const compactText = messageText.replace(/\s+/g, ' ').trim();

  const sourceLabel =
    label === 'SQ' && parsed?.fields['Ground Station']
      ? parsed.fields['Ground Station'].split(' ')[0] + ' GND'
      : flight
        ? `${registration} (${flight})`
        : registration;

  const dirTag = isDownlink ? '↓' : '↑';
  const summary = parsed
    ? `${dirTag} [${label}] ${parsed.humanSummary}`
    : compactText
      ? `${dirTag} [${label}] ${compactText.slice(0, 96)}${compactText.length > 96 ? '…' : ''}`
      : `${dirTag} [${label}] ${labelDesc}`;

  const details: Record<string, string | number | boolean | null> = {
    Direction: direction,
    Registration: registration,
    Flight: flight,
    Label: `${label} (${labelDesc})`,
    ...(parsed ? parsed.fields : {}),
    Mode: mode,
    'Block ID': blockId,
    'ACK/NAK': ack,
    'Msg Seq': msgNo,
    'Multi-Block': moreBlocks ? 'ETB (More)' : 'ETX (Final)',
    'FEC Fix': frame.corrected ? '1-bit corrected' : 'Clean',
    Frequency: `${(frame.freqHz / 1_000_000).toFixed(3)} MHz`,
  };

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
    bandwidthHz: 12_500,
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
