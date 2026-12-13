export interface LorawanDissection {
  mtypeName: string;
  sourceLabel: string;
  summary: string;
  details: Record<string, string | number | boolean | null>;
}

const MTYPE_NAMES: Record<number, string> = {
  0: 'Join Request',
  1: 'Join Accept',
  2: 'Unconfirmed Data Up',
  3: 'Unconfirmed Data Down',
  4: 'Confirmed Data Up',
  5: 'Confirmed Data Down',
  6: 'Rejoin Request',
  7: 'Proprietary',
};

function toHex(bytes: Uint8Array, reverse = false): string {
  const parts: string[] = [];
  if (reverse) {
    for (let i = bytes.length - 1; i >= 0; i--) {
      parts.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
    }
  } else {
    for (let i = 0; i < bytes.length; i++) {
      parts.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
    }
  }
  return parts.join('');
}

/**
 * Dissects cleartext LoRaWAN 1.0/1.1 PHYPayload MAC headers (MHDR, DevAddr, FCtrl, FCnt, FPort, JoinRequest).
 */
export function dissectLorawanPayload(payload: Uint8Array): LorawanDissection | null {
  if (payload.length < 12) return null;

  const mhdr = payload[0];
  const mtype = (mhdr >> 5) & 0x07;
  const major = mhdr & 0x03;
  if (major !== 0) return null; // LoRaWAN R1 always has Major = 0

  const mtypeName = MTYPE_NAMES[mtype] ?? `Unknown (${mtype})`;

  // Join Request: MHDR(1) + JoinEUI(8 LE) + DevEUI(8 LE) + DevNonce(2 LE) + MIC(4) = 23 bytes
  if (mtype === 0 && payload.length === 23) {
    const joinEui = toHex(payload.subarray(1, 9), true);
    const devEui = toHex(payload.subarray(9, 17), true);
    const devNonce = payload[17] | (payload[18] << 8);
    const mic = toHex(payload.subarray(19, 23));
    return {
      mtypeName,
      sourceLabel: `DevEUI ${devEui.slice(-8)}`,
      summary: `JoinRequest DevEUI=${devEui} JoinEUI=${joinEui}`,
      details: {
        mtype: mtypeName,
        joinEui,
        devEui,
        devNonce,
        mic,
      },
    };
  }

  // Data Up / Data Down: MHDR(1) + DevAddr(4 LE) + FCtrl(1) + FCnt(2 LE) + FOpts(0..15) + [FPort(1) + FRMPayload] + MIC(4)
  if (mtype >= 2 && mtype <= 5) {
    const devAddr = toHex(payload.subarray(1, 5), true);
    const fctrl = payload[5];
    const adr = (fctrl & 0x80) !== 0;
    const ack = (fctrl & 0x20) !== 0;
    const fOptsLen = fctrl & 0x0f;
    const fcnt = payload[6] | (payload[7] << 8);

    const fportIdx = 8 + fOptsLen;
    if (fportIdx + 4 > payload.length) return null;

    const hasFPort = fportIdx + 4 < payload.length;
    const fport = hasFPort ? payload[fportIdx] : null;
    const appPayloadLen = hasFPort ? payload.length - (fportIdx + 1) - 4 : 0;
    const mic = toHex(payload.subarray(payload.length - 4));

    return {
      mtypeName,
      sourceLabel: `DevAddr ${devAddr}`,
      summary: `${mtypeName} · FCnt=${fcnt}${fport !== null ? ` · FPort=${fport}` : ''} · ${appPayloadLen}B enc`,
      details: {
        mtype: mtypeName,
        devAddr,
        fcnt,
        fport,
        adr,
        ack,
        fOptsLen,
        encryptedPayloadBytes: appPayloadLen,
        mic,
      },
    };
  }

  // Join Accept or Proprietary
  return {
    mtypeName,
    sourceLabel: mtypeName,
    summary: `${mtypeName} (${payload.length} bytes)`,
    details: {
      mtype: mtypeName,
      length: payload.length,
    },
  };
}
