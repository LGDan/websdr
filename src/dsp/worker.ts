import { TempestRasterEngine } from '../decoders/tempest/tempestEngine';
import { DspPipeline } from './pipeline';
import type { DspWorkerInbound, DspWorkerOutbound } from './protocol';

let pipeline: DspPipeline | null = null;
const tempestEngine = new TempestRasterEngine();
let lastTempestPostMs = 0;
let rnnoiseLoading = false;
let rnnoiseLoaded = false;

let lastSpectrumPostMs = 0;
let lastTelemetryPostMs = 0;
let lastMonitorPostMs = 0;
let lastParallelIdsKey = '';
let lastRecStatusPostMs = 0;
let currentRecPurpose: 'download' | 'analyze' = 'download';
let lastDabStatusPostMs = 0;
let lastRadiometerPostMs = 0;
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

async function ensureRnnoiseLoaded(): Promise<void> {
  if (rnnoiseLoaded || rnnoiseLoading) return;
  rnnoiseLoading = true;
  postOutbound({ type: 'rnnoiseStatus', status: 'loading' });

  try {
    const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
    const instance = await Rnnoise.load();
    const state = instance.createDenoiseState();
    const frameSize = instance.frameSize;

    pipeline?.attachRnnoiseState({
      frameSize,
      processFrame: (frame) => state.processFrame(frame),
      destroy: () => state.destroy(),
    });

    rnnoiseLoaded = true;
    postOutbound({ type: 'rnnoiseStatus', status: 'ready' });
  } catch (err) {
    postOutbound({
      type: 'rnnoiseStatus',
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    rnnoiseLoading = false;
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
      if (msg.config.denoiseEngine === 'rnnoise') {
        void ensureRnnoiseLoaded();
      }
      break;
    }

    case 'config': {
      pipeline?.updateConfig(msg.partial);
      if (msg.partial.denoiseEngine === 'rnnoise') {
        void ensureRnnoiseLoaded();
      }
      break;
    }

    case 'resetNoiseProfile': {
      pipeline?.resetNoiseProfile();
      break;
    }

    case 'resetRds': {
      pipeline?.resetRds();
      break;
    }

    case 'setMonitor': {
      pipeline?.setMonitorState(msg.channels, msg.config, msg.viewStartNorm, msg.viewEndNorm);
      break;
    }

    case 'resetMonitor': {
      pipeline?.resetMonitor();
      break;
    }

    case 'startIqRecord': {
      if (!pipeline) return;
      currentRecPurpose = msg.purpose ?? 'download';
      pipeline.startIqRecording(msg.maxDurationSec ?? 5);
      const st = pipeline.iqRecordingStatus;
      lastRecStatusPostMs = performance.now();
      postOutbound({ type: 'iqRecordingStatus', ...st });
      break;
    }

    case 'stopIqRecord': {
      if (!pipeline) return;
      const rec = pipeline.stopIqRecording();
      const st = pipeline.iqRecordingStatus;
      postOutbound({ type: 'iqRecordingStatus', ...st });
      if (rec) {
        postOutbound(
          { type: 'iqRecordingReady', recording: rec, purpose: currentRecPurpose },
          [rec.samplesI16.buffer],
        );
      }
      currentRecPurpose = 'download';
      break;
    }

    case 'setRadiometer': {
      pipeline?.configureRadiometer(msg.partial);
      break;
    }

    case 'captureRadiometerRef': {
      if (!pipeline) return;
      pipeline.captureRadiometerReference();
      const snap = pipeline.getRadiometerSnapshot(performance.now());
      if (snap) {
        const transfers: Transferable[] = [
          snap.calibratedDb.buffer,
          snap.rawIntegratedDb.buffer,
          snap.instantDb.buffer,
        ];
        if (snap.referenceDb) transfers.push(snap.referenceDb.buffer);
        postOutbound({ type: 'radiometer', snapshot: snap }, transfers);
      }
      break;
    }

    case 'clearRadiometerRef': {
      if (!pipeline) return;
      pipeline.clearRadiometerReference();
      const snap = pipeline.getRadiometerSnapshot(performance.now());
      if (snap) {
        const transfers: Transferable[] = [
          snap.calibratedDb.buffer,
          snap.rawIntegratedDb.buffer,
          snap.instantDb.buffer,
        ];
        postOutbound({ type: 'radiometer', snapshot: snap }, transfers);
      }
      break;
    }

    case 'resetRadiometer': {
      pipeline?.resetRadiometer(performance.now());
      break;
    }

    case 'setTempest': {
      tempestEngine.configure(msg.partial);
      break;
    }

    case 'resetTempest': {
      tempestEngine.reset();
      break;
    }

    case 'reset': {
      pipeline?.reset();
      tempestEngine.reset();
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

      const result = pipeline.processU8Chunk(u8, measuredSps, now);

      if (tempestEngine.isEnabled) {
        tempestEngine.processU8Chunk(u8, result.telemetry.sampleRateHz);
        if (now - lastTempestPostMs >= 66) {
          const tFrame = tempestEngine.exportFrame();
          if (tFrame) {
            lastTempestPostMs = now;
            postOutbound({ type: 'tempestFrame', frame: tFrame }, [tFrame.pixels.buffer]);
          }
        }
      }

      if (result.monitorUpdate) {
        const { evaluation, jumped, parallelActiveChannelIds } = result.monitorUpdate;
        const parallelKey = parallelActiveChannelIds.join(',');
        if (jumped || parallelKey !== lastParallelIdsKey || now - lastMonitorPostMs >= 100) {
          lastMonitorPostMs = now;
          lastParallelIdsKey = parallelKey;
          postOutbound({
            type: 'monitorUpdate',
            evaluation,
            jumped,
            parallelActiveChannelIds,
          });
        }
      }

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

      if (result.burstCapture) {
        postOutbound(
          {
            type: 'burst',
            burst: result.burstCapture,
          },
          [result.burstCapture.iq.buffer],
        );
      }

      if (result.adsbFrames.length > 0) {
        postOutbound({
          type: 'adsbFrames',
          frames: result.adsbFrames,
        });
      }

      if (result.acarsFrames.length > 0) {
        postOutbound({
          type: 'acarsFrames',
          frames: result.acarsFrames,
        });
      }

      if (result.vdl2Frames.length > 0) {
        postOutbound(
          {
            type: 'vdl2Frames',
            frames: result.vdl2Frames,
            activeChannelsHz: result.vdl2ActiveChannelsHz,
          },
          result.vdl2Frames.map((f) => f.avlcBytes.buffer),
        );
      }

      if (result.aprsFrames.length > 0) {
        postOutbound(
          {
            type: 'aprsFrames',
            frames: result.aprsFrames,
          },
          result.aprsFrames.map((f) => f.ax25Bytes.buffer),
        );
      }

      if (result.tpmsBursts.length > 0) {
        postOutbound({
          type: 'tpmsBursts',
          bursts: result.tpmsBursts,
        });
      }

      if (result.geoFrames.length > 0) {
        postOutbound(
          {
            type: 'geoFrames',
            frames: result.geoFrames,
          },
          result.geoFrames.map((f) => f.payloadBytes.buffer),
        );
      }

      if (result.gsmBursts.length > 0) {
        const gsmTransfers: Transferable[] = [];
        for (const b of result.gsmBursts) {
          if (b.softBits) gsmTransfers.push(b.softBits.buffer);
        }
        postOutbound(
          {
            type: 'gsmBursts',
            bursts: result.gsmBursts,
          },
          gsmTransfers,
        );
      }

      if (result.lteDetections.length > 0) {
        const lteTransfers: Transferable[] = [];
        for (const d of result.lteDetections) {
          if (d.pbchSoftBits) lteTransfers.push(d.pbchSoftBits.buffer);
          if (d.npbchSubblocks) {
            for (const sb of d.npbchSubblocks) lteTransfers.push(sb.buffer);
          }
          if (d.nbSf4Frames) {
            for (const sf of d.nbSf4Frames) lteTransfers.push(sf.buffer);
          }
          if (d.nbSf4FrameOffsets) lteTransfers.push(d.nbSf4FrameOffsets.buffer);
        }
        postOutbound(
          {
            type: 'lteDetections',
            detections: result.lteDetections,
          },
          lteTransfers,
        );
      }

      if (result.ismBursts.length > 0) {
        postOutbound({
          type: 'ismBursts',
          bursts: result.ismBursts,
        });
      }

      if (result.dmrBursts.length > 0) {
        postOutbound({
          type: 'dmrBursts',
          bursts: result.dmrBursts,
        });
      }

      if (result.dmrTrafficBursts.length > 0) {
        postOutbound({
          type: 'dmrTrafficBursts',
          bursts: result.dmrTrafficBursts,
        });
      }

      if (result.tetraBursts.length > 0) {
        postOutbound(
          {
            type: 'tetraBursts',
            bursts: result.tetraBursts,
          },
          result.tetraBursts.map((b) => b.softBits.buffer),
        );
      }

      if (result.mpt1327Frames.length > 0) {
        postOutbound({
          type: 'mpt1327Frames',
          frames: result.mpt1327Frames,
        });
      }

      if (result.pagerEvents.length > 0) {
        postOutbound({
          type: 'pagerEvents',
          events: result.pagerEvents,
        });
      }

      if (result.sstvAudio && result.sstvAudio.samples.length > 0) {
        postOutbound(
          {
            type: 'sstvAudio',
            samples: result.sstvAudio.samples,
            sampleRateHz: result.sstvAudio.sampleRateHz,
            freqHz: result.sstvAudio.freqHz,
          },
          [result.sstvAudio.samples.buffer],
        );
      }

      if (result.lrptPhy && result.lrptPhy.softBits.length > 0) {
        const lp = result.lrptPhy;
        const softCopy = new Int8Array(lp.softBits);
        const constCopy = new Float32Array(lp.constellation);
        postOutbound(
          {
            type: 'lrptSoftBits',
            softBits: softCopy,
            snrDb: lp.snrDb,
            cfoHz: lp.cfoHz,
            locked: lp.locked,
            constellation: constCopy,
            freqHz: lp.freqHz,
          },
          [softCopy.buffer, constCopy.buffer],
        );
      }

      if (
        result.dabResult &&
        (result.dabResult.ficBlocks.length > 0 ||
          result.dabResult.mscCifs.length > 0 ||
          now - lastDabStatusPostMs >= 300)
      ) {
        lastDabStatusPostMs = now;
        const dab = result.dabResult;
        const transfers: Transferable[] = [
          ...dab.ficBlocks.map((b) => b.softBits.buffer),
          ...dab.mscCifs.map((c) => c.softBits.buffer),
        ];
        postOutbound(
          {
            type: 'dabFic',
            blocks: dab.ficBlocks,
            mscCifs: dab.mscCifs,
            tiiTransmitters: dab.tiiTransmitters,
            freqHz: dab.freqHz,
            synced: dab.synced,
            snrDb: dab.snrDb,
            cfoHz: dab.cfoHz,
          },
          transfers,
        );
      }

      if (result.completedRecording) {
        const rec = result.completedRecording;
        const st = pipeline.iqRecordingStatus;
        postOutbound({ type: 'iqRecordingStatus', ...st });
        postOutbound(
          { type: 'iqRecordingReady', recording: rec, purpose: currentRecPurpose },
          [rec.samplesI16.buffer],
        );
        currentRecPurpose = 'download';
      } else if (pipeline.iqRecordingStatus.recording && now - lastRecStatusPostMs >= 100) {
        lastRecStatusPostMs = now;
        postOutbound({ type: 'iqRecordingStatus', ...pipeline.iqRecordingStatus });
      }

      if (result.radiometerSlice) {
        lastRadiometerPostMs = now;
        const snap = result.radiometerSlice;
        const transfers: Transferable[] = [
          snap.calibratedDb.buffer,
          snap.rawIntegratedDb.buffer,
          snap.instantDb.buffer,
        ];
        if (snap.referenceDb) transfers.push(snap.referenceDb.buffer);
        postOutbound({ type: 'radiometer', snapshot: snap }, transfers);
      } else if (pipeline.isRadiometerEnabled && now - lastRadiometerPostMs >= 220) {
        const snap = pipeline.getRadiometerSnapshot(now);
        if (snap) {
          lastRadiometerPostMs = now;
          const transfers: Transferable[] = [
            snap.calibratedDb.buffer,
            snap.rawIntegratedDb.buffer,
            snap.instantDb.buffer,
          ];
          if (snap.referenceDb) transfers.push(snap.referenceDb.buffer);
          postOutbound({ type: 'radiometer', snapshot: snap }, transfers);
        }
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
