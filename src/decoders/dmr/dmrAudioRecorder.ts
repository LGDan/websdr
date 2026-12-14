/**
 * DMR Voice Clip WAV Encoder & Call-Segment Clip Builder.
 *
 * Encodes Float32 mono PCM chunks (at 48 kHz or any browser audio sample rate)
 * into standard 16-bit PCM WAV buffers ready for in-browser `<audio>` playback
 * and one-click `.wav` download.
 */

export interface DmrVoiceClip {
  id: string;
  timestampMs: number;
  durationSec: number;
  sampleRateHz: number;
  timeslot: 1 | 2;
  colorCode: number;
  freqHz: number;
  srcId: number | null;
  dstId: number | null;
  dstIsGroup: boolean;
  talkerAlias: string | null;
  /** Object URL pointing to the generated WAV Blob for instant `<audio>` playback & download. */
  blobUrl: string;
  /** Size of the WAV file in bytes. */
  sizeBytes: number;
}

/** Encodes concatenated mono Float32 PCM chunks into a standard 16-bit PCM RIFF/WAVE ArrayBuffer. */
export function encodeMonoPcmWav(chunks: readonly Float32Array[], sampleRateHz: number): ArrayBuffer {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;

  const dataByteLen = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLen);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, 1, true); // 1 channel (mono)
  view.setUint32(24, Math.round(sampleRateHz), true);
  view.setUint32(28, Math.round(sampleRateHz) * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLen, true);

  let writePos = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const s = chunk[i];
      const clamped = !Number.isFinite(s) ? 0 : Math.max(-1, Math.min(1, s));
      view.setInt16(writePos, Math.round(clamped * 32767), true);
      writePos += 2;
    }
  }

  return buffer;
}

/** Formats a clean, filesystem-safe `.wav` filename for a recorded DMR voice clip. */
export function formatDmrClipFilename(clip: DmrVoiceClip, customSrcLabel?: string | null): string {
  const d = new Date(clip.timestampMs);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const timeTag = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const srcPart = customSrcLabel
    ? customSrcLabel.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 24)
    : clip.srcId !== null
      ? String(clip.srcId)
      : 'unknown';
  const dstPart =
    clip.dstId !== null ? `${clip.dstIsGroup ? 'TG' : 'ID'}${clip.dstId}` : 'call';
  return `dmr-TS${clip.timeslot}-CC${clip.colorCode}-${srcPart}-to-${dstPart}-${timeTag}.wav`;
}
