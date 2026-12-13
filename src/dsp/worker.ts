import { DspPipeline } from './pipeline';
import type { DspWorkerInbound, DspWorkerOutbound } from './protocol';

let pipeline: DspPipeline | null = null;
let lastSpectrumPostMs = 0;
let lastTelemetryPostMs = 0;
let sampleCounter = 0;
let rateWindowStartMs = performance.now();
let measuredSps = 0;

const SPECTRUM_MIN_INTERVAL_MS = 22; // ~45 FPS max waterfall/spectrum emission
const TELEMETRY_MIN_INTERVAL_MS = 80; // ~12.5 Hz S-meter & stats updates

const workerSelf = self as unknown as DedicatedWorkerGlobalScope;

function postOutbound(msg: DspWorkerOutbound, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerSelf.postMessage(msg, transfer);
  } else {
    workerSelf.postMessage(msg);
  }
}

workerSelf.onmessage = (event: MessageEvent<DspWorkerInbound>) => {
  const msg = event.data;

  switch (msg.type) {
    case 'init': {
      pipeline = new DspPipeline(msg.config);
      sampleCounter = 0;
      measuredSps = 0;
      rateWindowStartMs = performance.now();
      break;
    }

    case 'config': {
      pipeline?.updateConfig(msg.partial);
      break;
    }

    case 'resetNoiseProfile': {
      pipeline?.resetNoiseProfile();
      break;
    }

    case 'reset': {
      pipeline?.reset();
      sampleCounter = 0;
      measuredSps = 0;
      rateWindowStartMs = performance.now();
      break;
    }

    case 'iq': {
      if (!pipeline) return;
      const u8 = new Uint8Array(msg.buffer);
      const now = performance.now();

      sampleCounter += u8.byteLength >> 1;
      const elapsedMs = now - rateWindowStartMs;
      if (elapsedMs >= 500) {
        measuredSps = Math.round((sampleCounter * 1000) / elapsedMs);
        sampleCounter = 0;
        rateWindowStartMs = now;
      }

      const result = pipeline.processU8Chunk(u8, measuredSps);

      if (result.spectrumDb && now - lastSpectrumPostMs >= SPECTRUM_MIN_INTERVAL_MS) {
        lastSpectrumPostMs = now;
        postOutbound(
          {
            type: 'spectrum',
            bins: result.spectrumDb,
            sampleRateHz: result.telemetry.sampleRateHz,
          },
          [result.spectrumDb.buffer],
        );
      }

      if (result.audioSamples && result.audioSamples.length > 0) {
        postOutbound(
          {
            type: 'audio',
            samples: result.audioSamples,
            sampleRateHz: result.telemetry.audioSampleRateHz,
          },
          [result.audioSamples.buffer],
        );
      }

      if (now - lastTelemetryPostMs >= TELEMETRY_MIN_INTERVAL_MS) {
        lastTelemetryPostMs = now;
        postOutbound({
          type: 'telemetry',
          telemetry: result.telemetry,
        });
      }
      break;
    }
  }
};
