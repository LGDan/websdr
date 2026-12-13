import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SdrAudioEngine } from './audio/audioEngine';
import { defaultDemodulatorRegistry } from './dsp/demodulators/registry';
import type { DspWorkerInbound, DspWorkerOutbound } from './dsp/protocol';
import type { IQSource } from './sdr/iqSource';
import { R820T_GAINS_TENTHS_DB } from './sdr/rtl2832u/r820t';
import { WebUsbRtlSdrSource } from './sdr/rtl2832u/rtlSdrSource';
import { SyntheticIqSource } from './sdr/sources/syntheticSource';
import type {
  AudioAgcSpeed,
  DemodulationMode,
  DeviceInfo,
  DirectSamplingMode,
  DisplayConfig,
  DspTelemetry,
  RadioConfig,
} from './types/sdr';
import { AudioPanel } from './ui/controls/AudioPanel';
import { DeviceBar } from './ui/controls/DeviceBar';
import { DisplayPanel } from './ui/controls/DisplayPanel';
import { FrequencyPanel } from './ui/controls/FrequencyPanel';
import { GainPanel } from './ui/controls/GainPanel';
import { SpectrumWaterfall } from './ui/waterfall/SpectrumWaterfall';

const INITIAL_RADIO: RadioConfig = {
  centerFreqHz: 100_000_000,
  vfoOffsetHz: 100_000,
  sampleRateHz: 2_048_000,
  gainTenthsDb: 280,
  autoGain: false,
  ppmCorrection: 0,
  directSampling: 0,
  biasTee: false,
  dcRemoval: true,
  mode: 'WFM',
  bandwidthHz: 200_000,
  demodPlaying: true,
  squelchEnabled: false,
  squelchDb: -80,
  audioAgc: 'medium',
  denoiseEnabled: false,
  denoiseStrength: 0.55,
  volume: 0.65,
  muted: false,
};

const INITIAL_DISPLAY: DisplayConfig = {
  fftSize: 2048,
  fftSmoothing: 0.55,
  minDb: -95,
  maxDb: -15,
  colormap: 'classic',
  zoom: 1,
  panNormalized: 0,
  waterfallSpeed: 1,
  showPeakHold: false,
};

const INITIAL_TELEMETRY: DspTelemetry = {
  signalPowerDb: -120,
  squelchOpen: false,
  agcGainDb: 0,
  demodPlaying: INITIAL_RADIO.demodPlaying,
  droppedBuffers: 0,
  sampleRateHz: INITIAL_RADIO.sampleRateHz,
  audioSampleRateHz: 48_000,
  samplesPerSecond: 0,
  demodMode: INITIAL_RADIO.mode,
  demodImplemented: true,
};

export const App: React.FC = () => {
  const webUsbSupported = useMemo(() => WebUsbRtlSdrSource.isWebUsbSupported(), []);
  const allModes = useMemo(() => defaultDemodulatorRegistry.listModes(), []);

  const [radio, setRadio] = useState<RadioConfig>(INITIAL_RADIO);
  const [display, setDisplay] = useState<DisplayConfig>(INITIAL_DISPLAY);
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DspTelemetry>(INITIAL_TELEMETRY);
  const [clearSignal, setClearSignal] = useState(0);

  const sourceRef = useRef<IQSource | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const audioRef = useRef<SdrAudioEngine | null>(null);
  const latestSpectrumRef = useRef<Float32Array | null>(null);
  const spectrumVersionRef = useRef<number>(0);

  const radioRef = useRef(radio);
  radioRef.current = radio;
  const displayRef = useRef(display);
  displayRef.current = display;

  const activeModeMeta = useMemo(
    () => defaultDemodulatorRegistry.getMetadata(radio.mode),
    [radio.mode],
  );

  const postToWorker = useCallback((msg: DspWorkerInbound, transfer?: Transferable[]) => {
    const w = workerRef.current;
    if (!w) return;
    if (transfer && transfer.length > 0) {
      w.postMessage(msg, transfer);
    } else {
      w.postMessage(msg);
    }
  }, []);

  // Initialize DSP Web Worker & Audio Engine once
  useEffect(() => {
    const audio = new SdrAudioEngine();
    audioRef.current = audio;

    const worker = new Worker(new URL('./dsp/worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<DspWorkerOutbound>) => {
      const msg = event.data;
      if (msg.type === 'spectrum') {
        latestSpectrumRef.current = msg.bins;
        spectrumVersionRef.current++;
      } else if (msg.type === 'audio') {
        if (radioRef.current.demodPlaying) {
          audio.pushSamples(msg.samples);
        }
      } else if (msg.type === 'telemetry') {
        setTelemetry(msg.telemetry);
      }
    };

    const r = radioRef.current;
    const d = displayRef.current;
    worker.postMessage({
      type: 'init',
      config: {
        sampleRateHz: r.sampleRateHz,
        audioSampleRateHz: audio.sampleRate,
        fftSize: d.fftSize,
        fftSmoothing: d.fftSmoothing,
        dcRemoval: r.dcRemoval,
        vfoOffsetHz: r.vfoOffsetHz,
        mode: r.mode,
        bandwidthHz: r.bandwidthHz,
        demodPlaying: r.demodPlaying,
        squelchEnabled: r.squelchEnabled,
        squelchDb: r.squelchDb,
        audioAgc: r.audioAgc,
        denoiseEnabled: r.denoiseEnabled,
        denoiseStrength: r.denoiseStrength,
      },
    } satisfies DspWorkerInbound);

    return () => {
      void sourceRef.current?.close();
      sourceRef.current = null;
      worker.terminate();
      workerRef.current = null;
      void audio.dispose();
      audioRef.current = null;
    };
  }, []);

  const disconnectCurrent = useCallback(async () => {
    const src = sourceRef.current;
    sourceRef.current = null;
    if (src) {
      await src.close();
    }
    audioRef.current?.clearBuffer();
    setDeviceInfo(null);
    setTelemetry((prev) => ({ ...prev, samplesPerSecond: 0 }));
    postToWorker({ type: 'reset' });
  }, [postToWorker]);

  // Auto-handle physical USB unplug events
  useEffect(() => {
    if (!webUsbSupported) return;
    const handleUsbDisconnect = () => {
      if (sourceRef.current?.info.source === 'webusb') {
        void disconnectCurrent();
        setErrorMessage('RTL-SDR USB device disconnected.');
      }
    };
    navigator.usb.addEventListener('disconnect', handleUsbDisconnect);
    return () => navigator.usb.removeEventListener('disconnect', handleUsbDisconnect);
  }, [webUsbSupported, disconnectCurrent]);

  const attachAndStartSource = useCallback(
    async (source: IQSource) => {
      await disconnectCurrent();
      sourceRef.current = source;

      // Start Web Audio inside the user gesture that clicked Connect
      let audioSampleRateHz = 48_000;
      try {
        if (audioRef.current && radioRef.current.demodPlaying) {
          audioSampleRateHz = await audioRef.current.ensureStarted();
          audioRef.current.setVolume(radioRef.current.volume);
          audioRef.current.setMuted(radioRef.current.muted);
        }
      } catch {
        // AudioContext might still be suspended until next interaction; non-fatal
      }

      const r = radioRef.current;
      const actualRate = await source.setSampleRate(r.sampleRateHz);
      await source.setPpmCorrection(r.ppmCorrection);
      await source.setDirectSampling(r.directSampling);
      await source.setCenterFrequency(r.centerFreqHz);
      await source.setAutoGain(r.autoGain);
      if (!r.autoGain) {
        await source.setGain(r.gainTenthsDb);
      }
      await source.setBiasTee(r.biasTee);

      setRadio((prev) => ({ ...prev, sampleRateHz: actualRate }));
      setDeviceInfo(source.info);
      setClearSignal((n) => n + 1);

      postToWorker({
        type: 'config',
        partial: {
          sampleRateHz: actualRate,
          audioSampleRateHz,
        },
      });

      await source.startStreaming(
        (chunk) => {
          const transferable: ArrayBuffer =
            chunk.buffer instanceof ArrayBuffer &&
            chunk.byteOffset === 0 &&
            chunk.byteLength === chunk.buffer.byteLength
              ? chunk.buffer
              : new Uint8Array(chunk).buffer;
          postToWorker({ type: 'iq', buffer: transferable }, [transferable]);
        },
        (err) => {
          setErrorMessage(`Stream error: ${err.message}`);
          void disconnectCurrent();
        },
      );
    },
    [disconnectCurrent, postToWorker],
  );

  const handleConnectWebUsb = useCallback(async () => {
    setErrorMessage(null);
    setIsConnecting(true);
    try {
      // Pre-warm AudioContext synchronously inside the user click gesture before WebUSB picker opens
      if (audioRef.current && radioRef.current.demodPlaying) {
        void audioRef.current.ensureStarted();
      }
      const source = await WebUsbRtlSdrSource.requestAndConnect();
      await attachAndStartSource(source);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('no device selected')) {
        setErrorMessage(msg);
      }
    } finally {
      setIsConnecting(false);
    }
  }, [attachAndStartSource]);

  const handleConnectSynthetic = useCallback(async () => {
    setErrorMessage(null);
    setIsConnecting(true);
    try {
      const source = new SyntheticIqSource();
      await attachAndStartSource(source);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsConnecting(false);
    }
  }, [attachAndStartSource]);

  // ---------------------------------------------------------------------------
  // Radio Control Handlers
  // ---------------------------------------------------------------------------

  const handleChangeSampleRate = useCallback(
    async (rateHz: number) => {
      setErrorMessage(null);
      try {
        let applied = rateHz;
        if (sourceRef.current) {
          applied = await sourceRef.current.setSampleRate(rateHz);
        }
        audioRef.current?.clearBuffer();
        setRadio((prev) => {
          const half = applied * 0.48;
          const clampedOffset = Math.max(-half, Math.min(half, prev.vfoOffsetHz));
          postToWorker({
            type: 'config',
            partial: { sampleRateHz: applied, vfoOffsetHz: clampedOffset },
          });
          return { ...prev, sampleRateHz: applied, vfoOffsetHz: clampedOffset };
        });
        setClearSignal((n) => n + 1);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToWorker],
  );

  const handleSetTunedFrequency = useCallback(
    async (targetFreqHz: number) => {
      const current = radioRef.current;
      const offsetFromCenter = targetFreqHz - current.centerFreqHz;
      const comfortLimit = current.sampleRateHz * 0.42;

      if (Math.abs(offsetFromCenter) <= comfortLimit) {
        setRadio((prev) => ({ ...prev, vfoOffsetHz: offsetFromCenter }));
        postToWorker({ type: 'config', partial: { vfoOffsetHz: offsetFromCenter } });
      } else {
        try {
          if (sourceRef.current) {
            await sourceRef.current.setCenterFrequency(targetFreqHz);
          }
          audioRef.current?.clearBuffer();
          setRadio((prev) => ({
            ...prev,
            centerFreqHz: targetFreqHz,
            vfoOffsetHz: 0,
          }));
          postToWorker({ type: 'config', partial: { vfoOffsetHz: 0 } });
          postToWorker({ type: 'resetNoiseProfile' });
          setClearSignal((n) => n + 1);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [postToWorker],
  );

  const handleTuneVfoOffset = useCallback(
    (offsetHz: number) => {
      setRadio((prev) => ({ ...prev, vfoOffsetHz: offsetHz }));
      postToWorker({ type: 'config', partial: { vfoOffsetHz: offsetHz } });
    },
    [postToWorker],
  );

  const handleRecenter = useCallback(async () => {
    const r = radioRef.current;
    const newCenter = r.centerFreqHz + r.vfoOffsetHz;
    try {
      if (sourceRef.current) {
        await sourceRef.current.setCenterFrequency(newCenter);
      }
      audioRef.current?.clearBuffer();
      setRadio((prev) => ({ ...prev, centerFreqHz: newCenter, vfoOffsetHz: 0 }));
      postToWorker({ type: 'config', partial: { vfoOffsetHz: 0 } });
      setClearSignal((n) => n + 1);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, [postToWorker]);

  const handleSelectMode = useCallback(
    (mode: DemodulationMode) => {
      const meta = defaultDemodulatorRegistry.getMetadata(mode);
      audioRef.current?.clearBuffer();
      setRadio((prev) => ({ ...prev, mode, bandwidthHz: meta.defaultBandwidthHz }));
      postToWorker({
        type: 'config',
        partial: { mode, bandwidthHz: meta.defaultBandwidthHz },
      });
    },
    [postToWorker],
  );

  const handleChangeBandwidth = useCallback(
    (bandwidthHz: number) => {
      setRadio((prev) => ({ ...prev, bandwidthHz }));
      postToWorker({ type: 'config', partial: { bandwidthHz } });
    },
    [postToWorker],
  );

  const handleChangeGain = useCallback(async (gainTenthsDb: number) => {
    setRadio((prev) => ({ ...prev, gainTenthsDb }));
    try {
      await sourceRef.current?.setGain(gainTenthsDb);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleToggleAutoGain = useCallback(async (enabled: boolean) => {
    setRadio((prev) => ({ ...prev, autoGain: enabled }));
    try {
      await sourceRef.current?.setAutoGain(enabled);
      if (!enabled) {
        await sourceRef.current?.setGain(radioRef.current.gainTenthsDb);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleChangePpm = useCallback(async (ppmCorrection: number) => {
    setRadio((prev) => ({ ...prev, ppmCorrection }));
    try {
      await sourceRef.current?.setPpmCorrection(ppmCorrection);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleToggleDcRemoval = useCallback(
    (dcRemoval: boolean) => {
      setRadio((prev) => ({ ...prev, dcRemoval }));
      postToWorker({ type: 'config', partial: { dcRemoval } });
    },
    [postToWorker],
  );

  const handleChangeDirectSampling = useCallback(async (mode: DirectSamplingMode) => {
    setRadio((prev) => ({ ...prev, directSampling: mode }));
    try {
      await sourceRef.current?.setDirectSampling(mode);
      setClearSignal((n) => n + 1);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleToggleBiasTee = useCallback(async (enabled: boolean) => {
    setRadio((prev) => ({ ...prev, biasTee: enabled }));
    try {
      await sourceRef.current?.setBiasTee(enabled);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  // ---------------------------------------------------------------------------
  // Display & Audio Demodulation Handlers
  // ---------------------------------------------------------------------------

  const handleUpdateDisplay = useCallback(
    (partial: Partial<DisplayConfig>) => {
      setDisplay((prev) => ({ ...prev, ...partial }));
      if (partial.fftSize !== undefined || partial.fftSmoothing !== undefined) {
        postToWorker({
          type: 'config',
          partial: {
            ...(partial.fftSize !== undefined ? { fftSize: partial.fftSize } : {}),
            ...(partial.fftSmoothing !== undefined ? { fftSmoothing: partial.fftSmoothing } : {}),
          },
        });
      }
    },
    [postToWorker],
  );

  const handleAutoRangeContrast = useCallback(() => {
    const bins = latestSpectrumRef.current;
    if (!bins || bins.length === 0) return;
    const sorted = Float32Array.from(bins).sort();
    const p15 = sorted[Math.floor(sorted.length * 0.15)];
    const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.995))];
    const minDb = Math.max(-130, Math.min(-20, Math.floor(p15 - 6)));
    const maxDb = Math.max(minDb + 20, Math.min(5, Math.ceil(p99 + 10)));
    setDisplay((prev) => ({ ...prev, minDb, maxDb }));
  }, []);

  const handleChangeZoomPan = useCallback((zoom: number, panNormalized: number) => {
    setDisplay((prev) => ({ ...prev, zoom, panNormalized }));
  }, []);

  const handleToggleDemodPlay = useCallback(async () => {
    const nextPlaying = !radioRef.current.demodPlaying;
    setRadio((prev) => ({ ...prev, demodPlaying: nextPlaying }));

    if (nextPlaying) {
      let audioRate = 48_000;
      if (audioRef.current) {
        audioRate = await audioRef.current.ensureStarted();
        audioRef.current.setVolume(radioRef.current.volume);
        audioRef.current.setMuted(radioRef.current.muted);
      }
      postToWorker({
        type: 'config',
        partial: { demodPlaying: true, audioSampleRateHz: audioRate },
      });
    } else {
      postToWorker({ type: 'config', partial: { demodPlaying: false } });
      await audioRef.current?.suspend();
    }
  }, [postToWorker]);

  const handleChangeVolume = useCallback((volume: number) => {
    setRadio((prev) => ({ ...prev, volume, muted: false }));
    audioRef.current?.setMuted(false);
    audioRef.current?.setVolume(volume);
  }, []);

  const handleToggleMute = useCallback(() => {
    setRadio((prev) => {
      const nextMuted = !prev.muted;
      audioRef.current?.setMuted(nextMuted);
      return { ...prev, muted: nextMuted };
    });
  }, []);

  const handleToggleSquelch = useCallback(
    (squelchEnabled: boolean) => {
      setRadio((prev) => ({ ...prev, squelchEnabled }));
      postToWorker({ type: 'config', partial: { squelchEnabled } });
    },
    [postToWorker],
  );

  const handleChangeSquelch = useCallback(
    (squelchDb: number) => {
      setRadio((prev) => ({ ...prev, squelchDb }));
      postToWorker({ type: 'config', partial: { squelchDb } });
    },
    [postToWorker],
  );

  const handleChangeAudioAgc = useCallback(
    (audioAgc: AudioAgcSpeed) => {
      setRadio((prev) => ({ ...prev, audioAgc }));
      postToWorker({ type: 'config', partial: { audioAgc } });
    },
    [postToWorker],
  );

  const handleToggleDenoise = useCallback(
    (denoiseEnabled: boolean) => {
      setRadio((prev) => ({ ...prev, denoiseEnabled }));
      postToWorker({ type: 'config', partial: { denoiseEnabled } });
    },
    [postToWorker],
  );

  const handleChangeDenoiseStrength = useCallback(
    (denoiseStrength: number) => {
      setRadio((prev) => ({ ...prev, denoiseStrength }));
      postToWorker({ type: 'config', partial: { denoiseStrength } });
    },
    [postToWorker],
  );

  const handleResetNoiseProfile = useCallback(() => {
    postToWorker({ type: 'resetNoiseProfile' });
  }, [postToWorker]);

  return (
    <div className="app-shell">
      <DeviceBar
        webUsbSupported={webUsbSupported}
        deviceInfo={deviceInfo}
        isConnecting={isConnecting}
        demodPlaying={radio.demodPlaying}
        sampleRateHz={radio.sampleRateHz}
        telemetry={telemetry}
        errorMessage={errorMessage}
        onConnectWebUsb={() => void handleConnectWebUsb()}
        onConnectSynthetic={() => void handleConnectSynthetic()}
        onDisconnect={() => void disconnectCurrent()}
        onToggleDemodPlay={() => void handleToggleDemodPlay()}
        onChangeSampleRate={(rate) => void handleChangeSampleRate(rate)}
      />

      <main className="workspace-grid">
        <section className="visual-column">
          <SpectrumWaterfall
            centerFreqHz={radio.centerFreqHz}
            vfoOffsetHz={radio.vfoOffsetHz}
            sampleRateHz={radio.sampleRateHz}
            bandwidthHz={radio.bandwidthHz}
            modeMeta={activeModeMeta}
            display={display}
            latestSpectrumRef={latestSpectrumRef}
            spectrumVersionRef={spectrumVersionRef}
            clearSignal={clearSignal}
            onTuneVfoOffset={handleTuneVfoOffset}
            onChangeBandwidth={handleChangeBandwidth}
            onChangeZoomPan={handleChangeZoomPan}
          />
        </section>

        <aside className="controls-sidebar">
          <FrequencyPanel
            centerFreqHz={radio.centerFreqHz}
            vfoOffsetHz={radio.vfoOffsetHz}
            mode={radio.mode}
            modes={allModes}
            activeModeMeta={activeModeMeta}
            bandwidthHz={radio.bandwidthHz}
            onSetTunedFrequency={(f) => void handleSetTunedFrequency(f)}
            onRecenter={() => void handleRecenter()}
            onSelectMode={handleSelectMode}
            onChangeBandwidth={handleChangeBandwidth}
          />

          <AudioPanel
            isConnected={deviceInfo !== null}
            demodPlaying={radio.demodPlaying}
            volume={radio.volume}
            muted={radio.muted}
            squelchEnabled={radio.squelchEnabled}
            squelchDb={radio.squelchDb}
            audioAgc={radio.audioAgc}
            denoiseEnabled={radio.denoiseEnabled}
            denoiseStrength={radio.denoiseStrength}
            telemetry={telemetry}
            onToggleDemodPlay={() => void handleToggleDemodPlay()}
            onChangeVolume={handleChangeVolume}
            onToggleMute={handleToggleMute}
            onToggleSquelch={handleToggleSquelch}
            onChangeSquelch={handleChangeSquelch}
            onChangeAudioAgc={handleChangeAudioAgc}
            onToggleDenoise={handleToggleDenoise}
            onChangeDenoiseStrength={handleChangeDenoiseStrength}
            onResetNoiseProfile={handleResetNoiseProfile}
          />

          <GainPanel
            gainsTenthsDb={deviceInfo?.gainsTenthsDb ?? R820T_GAINS_TENTHS_DB}
            gainTenthsDb={radio.gainTenthsDb}
            autoGain={radio.autoGain}
            ppmCorrection={radio.ppmCorrection}
            dcRemoval={radio.dcRemoval}
            directSampling={radio.directSampling}
            biasTee={radio.biasTee}
            onChangeGain={(g) => void handleChangeGain(g)}
            onToggleAutoGain={(en) => void handleToggleAutoGain(en)}
            onChangePpm={(ppm) => void handleChangePpm(ppm)}
            onToggleDcRemoval={handleToggleDcRemoval}
            onChangeDirectSampling={(m) => void handleChangeDirectSampling(m)}
            onToggleBiasTee={(en) => void handleToggleBiasTee(en)}
          />

          <DisplayPanel
            display={display}
            onUpdateDisplay={handleUpdateDisplay}
            onAutoRangeContrast={handleAutoRangeContrast}
            onClearWaterfall={() => setClearSignal((n) => n + 1)}
          />
        </aside>
      </main>
    </div>
  );
};
