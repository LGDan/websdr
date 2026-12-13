import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SdrAudioEngine } from './audio/audioEngine';
import { defaultDemodulatorRegistry } from './dsp/demodulators/registry';
import type { DspWorkerInbound, DspWorkerOutbound } from './dsp/protocol';
import type { IQSource } from './sdr/iqSource';
import {
  MonitorScannerEngine,
  type MonitorChannelReading,
} from './sdr/monitorScanner';
import { R820T_GAINS_TENTHS_DB } from './sdr/rtl2832u/r820t';
import { WebUsbRtlSdrSource } from './sdr/rtl2832u/rtlSdrSource';
import { SyntheticIqSource } from './sdr/sources/syntheticSource';
import type {
  AudioAgcSpeed,
  DemodulationMode,
  DenoiseEngine,
  DeviceInfo,
  DirectSamplingMode,
  DisplayConfig,
  DspTelemetry,
  MonitorChannel,
  MonitorConfig,
  RadioConfig,
  RnnoiseStatus,
} from './types/sdr';
import { AudioPanel } from './ui/controls/AudioPanel';
import { DeviceBar } from './ui/controls/DeviceBar';
import { DisplayPanel } from './ui/controls/DisplayPanel';
import { FrequencyPanel } from './ui/controls/FrequencyPanel';
import { GainPanel } from './ui/controls/GainPanel';
import { MonitorPanel } from './ui/controls/MonitorPanel';
import { VoiceClarityPanel } from './ui/controls/VoiceClarityPanel';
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
  clarityBypass: false,
  noiseBlankerEnabled: false,
  noiseBlankerThreshold: 10,
  autoNotchEnabled: false,
  voiceEqEnabled: false,
  voiceEqPresenceDb: 4.5,
  denoiseEngine: 'off',
  denoiseStrength: 0.6,
  denoiseMix: 0.85,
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
  voiceActivity: 0,
  demodPlaying: INITIAL_RADIO.demodPlaying,
  droppedBuffers: 0,
  sampleRateHz: INITIAL_RADIO.sampleRateHz,
  audioSampleRateHz: 48_000,
  samplesPerSecond: 0,
  demodMode: INITIAL_RADIO.mode,
  demodImplemented: true,
};

const INITIAL_MONITOR_CONFIG: MonitorConfig = {
  enabled: false,
  thresholdDb: -60,
  hangTimeMs: 1200,
  syncModeAndBandwidth: true,
};

const MONITOR_STORAGE_KEY = 'websdr.monitor.v1';

function loadSavedMonitorState(): { channels: MonitorChannel[]; config: MonitorConfig } {
  try {
    const raw = localStorage.getItem(MONITOR_STORAGE_KEY);
    if (!raw) return { channels: [], config: INITIAL_MONITOR_CONFIG };
    const parsed = JSON.parse(raw) as {
      channels?: MonitorChannel[];
      config?: Partial<MonitorConfig>;
    };
    return {
      channels: Array.isArray(parsed.channels) ? parsed.channels : [],
      config: { ...INITIAL_MONITOR_CONFIG, ...(parsed.config ?? {}), enabled: false },
    };
  } catch {
    return { channels: [], config: INITIAL_MONITOR_CONFIG };
  }
}

export const App: React.FC = () => {
  const webUsbSupported = useMemo(() => WebUsbRtlSdrSource.isWebUsbSupported(), []);
  const allModes = useMemo(() => defaultDemodulatorRegistry.listModes(), []);
  const initialMonitor = useMemo(() => loadSavedMonitorState(), []);

  const [radio, setRadio] = useState<RadioConfig>(INITIAL_RADIO);
  const [display, setDisplay] = useState<DisplayConfig>(INITIAL_DISPLAY);
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DspTelemetry>(INITIAL_TELEMETRY);
  const [clearSignal, setClearSignal] = useState(0);
  const [rnnoiseStatus, setRnnoiseStatus] = useState<RnnoiseStatus>('idle');
  const [rnnoiseError, setRnnoiseError] = useState<string | null>(null);

  // Auto-Monitor / multi-channel scanner state
  const [monitorChannels, setMonitorChannels] = useState<MonitorChannel[]>(initialMonitor.channels);
  const [monitorConfig, setMonitorConfig] = useState<MonitorConfig>(initialMonitor.config);
  const [monitorReadings, setMonitorReadings] = useState<Record<string, MonitorChannelReading>>({});
  const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState(false);

  const sourceRef = useRef<IQSource | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const audioRef = useRef<SdrAudioEngine | null>(null);
  const scannerRef = useRef(new MonitorScannerEngine());
  const lastMonitorUiMsRef = useRef(0);
  const latestSpectrumRef = useRef<Float32Array | null>(null);
  const spectrumVersionRef = useRef<number>(0);

  const radioRef = useRef(radio);
  radioRef.current = radio;
  const displayRef = useRef(display);
  displayRef.current = display;
  const monitorChannelsRef = useRef(monitorChannels);
  monitorChannelsRef.current = monitorChannels;
  const monitorConfigRef = useRef(monitorConfig);
  monitorConfigRef.current = monitorConfig;

  // Persist monitor channels & threshold settings
  useEffect(() => {
    try {
      localStorage.setItem(
        MONITOR_STORAGE_KEY,
        JSON.stringify({ channels: monitorChannels, config: monitorConfig }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [monitorChannels, monitorConfig]);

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

        // Evaluate all pinned monitor points directly against the live FFT frame
        const channels = monitorChannelsRef.current;
        if (channels.length > 0) {
          const r = radioRef.current;
          const mCfg = monitorConfigRef.current;
          const now = performance.now();
          const evalRes = scannerRef.current.evaluate(
            msg.bins,
            r.centerFreqHz,
            msg.sampleRateHz,
            now,
            channels,
            mCfg,
          );

          if (evalRes.jumpToChannel) {
            const target = evalRes.jumpToChannel;
            const nextOffset = Math.round(target.freqHz - r.centerFreqHz);
            const nextMode = mCfg.syncModeAndBandwidth ? target.mode : r.mode;
            const nextBw = mCfg.syncModeAndBandwidth ? target.bandwidthHz : r.bandwidthHz;

            setRadio((prev) => ({
              ...prev,
              vfoOffsetHz: nextOffset,
              mode: nextMode,
              bandwidthHz: nextBw,
            }));
            worker.postMessage({
              type: 'config',
              partial: {
                vfoOffsetHz: nextOffset,
                mode: nextMode,
                bandwidthHz: nextBw,
              },
            } satisfies DspWorkerInbound);
            setActiveMonitorId(evalRes.activeChannelId);
            setMonitorReadings(evalRes.readings);
            lastMonitorUiMsRef.current = now;
          } else if (now - lastMonitorUiMsRef.current >= 100) {
            lastMonitorUiMsRef.current = now;
            setActiveMonitorId(evalRes.activeChannelId);
            setMonitorReadings(evalRes.readings);
          }
        }
      } else if (msg.type === 'audio') {
        if (radioRef.current.demodPlaying) {
          audio.pushSamples(msg.samples);
        }
      } else if (msg.type === 'telemetry') {
        setTelemetry(msg.telemetry);
      } else if (msg.type === 'rnnoiseStatus') {
        setRnnoiseStatus(msg.status);
        setRnnoiseError(msg.error ?? null);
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
        clarityBypass: r.clarityBypass,
        noiseBlankerEnabled: r.noiseBlankerEnabled,
        noiseBlankerThreshold: r.noiseBlankerThreshold,
        autoNotchEnabled: r.autoNotchEnabled,
        voiceEqEnabled: r.voiceEqEnabled,
        voiceEqPresenceDb: r.voiceEqPresenceDb,
        denoiseEngine: r.denoiseEngine,
        denoiseStrength: r.denoiseStrength,
        denoiseMix: r.denoiseMix,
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

  const handleChangeDenoiseEngine = useCallback(
    (denoiseEngine: DenoiseEngine) => {
      setRadio((prev) => ({ ...prev, denoiseEngine }));
      postToWorker({ type: 'config', partial: { denoiseEngine } });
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

  const handleChangeDenoiseMix = useCallback(
    (denoiseMix: number) => {
      setRadio((prev) => ({ ...prev, denoiseMix }));
      postToWorker({ type: 'config', partial: { denoiseMix } });
    },
    [postToWorker],
  );

  const handleToggleClarityBypass = useCallback(() => {
    setRadio((prev) => {
      const clarityBypass = !prev.clarityBypass;
      postToWorker({ type: 'config', partial: { clarityBypass } });
      return { ...prev, clarityBypass };
    });
  }, [postToWorker]);

  const handleToggleVoiceEq = useCallback(
    (voiceEqEnabled: boolean) => {
      setRadio((prev) => ({ ...prev, voiceEqEnabled }));
      postToWorker({ type: 'config', partial: { voiceEqEnabled } });
    },
    [postToWorker],
  );

  const handleChangeVoicePresence = useCallback(
    (voiceEqPresenceDb: number) => {
      setRadio((prev) => ({ ...prev, voiceEqPresenceDb }));
      postToWorker({ type: 'config', partial: { voiceEqPresenceDb } });
    },
    [postToWorker],
  );

  const handleToggleAutoNotch = useCallback(
    (autoNotchEnabled: boolean) => {
      setRadio((prev) => ({ ...prev, autoNotchEnabled }));
      postToWorker({ type: 'config', partial: { autoNotchEnabled } });
    },
    [postToWorker],
  );

  const handleToggleNoiseBlanker = useCallback(
    (noiseBlankerEnabled: boolean) => {
      setRadio((prev) => ({ ...prev, noiseBlankerEnabled }));
      postToWorker({ type: 'config', partial: { noiseBlankerEnabled } });
    },
    [postToWorker],
  );

  const handleChangeNoiseBlankerThreshold = useCallback(
    (noiseBlankerThreshold: number) => {
      setRadio((prev) => ({ ...prev, noiseBlankerThreshold }));
      postToWorker({ type: 'config', partial: { noiseBlankerThreshold } });
    },
    [postToWorker],
  );

  const handleApplyVoicePreset = useCallback(() => {
    const preset = {
      clarityBypass: false,
      voiceEqEnabled: true,
      voiceEqPresenceDb: 4.5,
      autoNotchEnabled: true,
      noiseBlankerEnabled: true,
      noiseBlankerThreshold: 10,
      denoiseEngine: (radioRef.current.denoiseEngine === 'off'
        ? 'mmse'
        : radioRef.current.denoiseEngine) as DenoiseEngine,
      denoiseStrength: 0.65,
      denoiseMix: 0.85,
    };
    setRadio((prev) => ({ ...prev, ...preset }));
    postToWorker({ type: 'config', partial: preset });
  }, [postToWorker]);

  const handleResetNoiseProfile = useCallback(() => {
    postToWorker({ type: 'resetNoiseProfile' });
  }, [postToWorker]);

  // ---------------------------------------------------------------------------
  // Auto-Monitor / Multi-Channel Scanner Handlers
  // ---------------------------------------------------------------------------

  const handleAddMonitorAtFreq = useCallback((freqHz: number) => {
    const r = radioRef.current;
    setMonitorChannels((prev) => {
      const nextNum = prev.length + 1;
      const newCh: MonitorChannel = {
        id: `mon-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: `M${nextNum}`,
        freqHz: Math.round(freqHz),
        mode: r.mode,
        bandwidthHz: r.bandwidthHz,
        enabled: true,
      };
      return [...prev, newCh];
    });
  }, []);

  const handlePinCurrentVfo = useCallback(() => {
    const r = radioRef.current;
    handleAddMonitorAtFreq(r.centerFreqHz + r.vfoOffsetHz);
  }, [handleAddMonitorAtFreq]);

  const handleUpdateMonitorConfig = useCallback((partial: Partial<MonitorConfig>) => {
    setMonitorConfig((prev) => {
      const next = { ...prev, ...partial };
      if (!next.enabled) {
        scannerRef.current.reset();
        setActiveMonitorId(null);
      }
      return next;
    });
  }, []);

  const handleJumpToMonitorChannel = useCallback(
    async (ch: MonitorChannel) => {
      if (monitorConfigRef.current.syncModeAndBandwidth) {
        setRadio((prev) => ({ ...prev, mode: ch.mode, bandwidthHz: ch.bandwidthHz }));
        postToWorker({
          type: 'config',
          partial: { mode: ch.mode, bandwidthHz: ch.bandwidthHz },
        });
      }
      await handleSetTunedFrequency(ch.freqHz);
    },
    [handleSetTunedFrequency, postToWorker],
  );

  const handleCenterOnMonitorChannels = useCallback(async () => {
    const enabled = monitorChannelsRef.current.filter((c) => c.enabled);
    if (enabled.length === 0) return;
    let minF = Infinity;
    let maxF = -Infinity;
    for (const c of enabled) {
      if (c.freqHz < minF) minF = c.freqHz;
      if (c.freqHz > maxF) maxF = c.freqHz;
    }
    const midFreq = Math.round((minF + maxF) / 2);
    const spanNeeded = maxF - minF;
    const currentFs = radioRef.current.sampleRateHz;
    if (spanNeeded > currentFs * 0.92) {
      setErrorMessage(
        `Monitored channels span ${(spanNeeded / 1_000_000).toFixed(2)} MHz, wider than current ${(currentFs / 1_000_000).toFixed(2)} MSPS bandwidth. Increase Sample Rate to monitor all simultaneously.`,
      );
    } else {
      setErrorMessage(null);
    }

    try {
      if (sourceRef.current) {
        await sourceRef.current.setCenterFrequency(midFreq);
      }
      const firstOffset = Math.round(enabled[0].freqHz - midFreq);
      const clampedOffset = Math.max(
        -currentFs * 0.48,
        Math.min(currentFs * 0.48, firstOffset),
      );
      audioRef.current?.clearBuffer();
      setRadio((prev) => ({
        ...prev,
        centerFreqHz: midFreq,
        vfoOffsetHz: clampedOffset,
      }));
      postToWorker({ type: 'config', partial: { vfoOffsetHz: clampedOffset } });
      setClearSignal((n) => n + 1);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, [postToWorker]);

  const handleToggleMonitorChannelEnabled = useCallback((id: string, enabled: boolean) => {
    setMonitorChannels((prev) => prev.map((c) => (c.id === id ? { ...c, enabled } : c)));
  }, []);

  const handleRenameMonitorChannel = useCallback((id: string, label: string) => {
    setMonitorChannels((prev) => prev.map((c) => (c.id === id ? { ...c, label } : c)));
  }, []);

  const handleRemoveMonitorChannel = useCallback((id: string) => {
    setMonitorChannels((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const handleClearAllMonitorChannels = useCallback(() => {
    setMonitorChannels([]);
    setMonitorReadings({});
    setActiveMonitorId(null);
    scannerRef.current.reset();
    setMonitorConfig((prev) => ({ ...prev, enabled: false }));
  }, []);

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
            monitorChannels={monitorChannels}
            monitorConfig={monitorConfig}
            activeMonitorId={activeMonitorId}
            pinMode={pinMode}
            latestSpectrumRef={latestSpectrumRef}
            spectrumVersionRef={spectrumVersionRef}
            clearSignal={clearSignal}
            onTuneVfoOffset={handleTuneVfoOffset}
            onChangeBandwidth={handleChangeBandwidth}
            onChangeZoomPan={handleChangeZoomPan}
            onAddMonitorAtFreq={handleAddMonitorAtFreq}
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
            telemetry={telemetry}
            onToggleDemodPlay={() => void handleToggleDemodPlay()}
            onChangeVolume={handleChangeVolume}
            onToggleMute={handleToggleMute}
            onToggleSquelch={handleToggleSquelch}
            onChangeSquelch={handleChangeSquelch}
            onChangeAudioAgc={handleChangeAudioAgc}
          />

          <VoiceClarityPanel
            bypass={radio.clarityBypass}
            voiceEqEnabled={radio.voiceEqEnabled}
            voiceEqPresenceDb={radio.voiceEqPresenceDb}
            autoNotchEnabled={radio.autoNotchEnabled}
            noiseBlankerEnabled={radio.noiseBlankerEnabled}
            noiseBlankerThreshold={radio.noiseBlankerThreshold}
            denoiseEngine={radio.denoiseEngine}
            denoiseStrength={radio.denoiseStrength}
            denoiseMix={radio.denoiseMix}
            rnnoiseStatus={rnnoiseStatus}
            rnnoiseError={rnnoiseError}
            voiceActivity={telemetry.voiceActivity}
            onToggleBypass={handleToggleClarityBypass}
            onApplyVoicePreset={handleApplyVoicePreset}
            onToggleVoiceEq={handleToggleVoiceEq}
            onChangeVoicePresence={handleChangeVoicePresence}
            onToggleAutoNotch={handleToggleAutoNotch}
            onToggleNoiseBlanker={handleToggleNoiseBlanker}
            onChangeNoiseBlankerThreshold={handleChangeNoiseBlankerThreshold}
            onChangeDenoiseEngine={handleChangeDenoiseEngine}
            onChangeDenoiseStrength={handleChangeDenoiseStrength}
            onChangeDenoiseMix={handleChangeDenoiseMix}
            onResetNoiseProfile={handleResetNoiseProfile}
          />

          <MonitorPanel
            channels={monitorChannels}
            config={monitorConfig}
            readings={monitorReadings}
            activeChannelId={activeMonitorId}
            pinMode={pinMode}
            onUpdateConfig={handleUpdateMonitorConfig}
            onTogglePinMode={() => setPinMode((p) => !p)}
            onPinCurrentVfo={handlePinCurrentVfo}
            onCenterOnChannels={() => void handleCenterOnMonitorChannels()}
            onClearAll={handleClearAllMonitorChannels}
            onJumpToChannel={(ch) => void handleJumpToMonitorChannel(ch)}
            onToggleChannelEnabled={handleToggleMonitorChannelEnabled}
            onRenameChannel={handleRenameMonitorChannel}
            onRemoveChannel={handleRemoveMonitorChannel}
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
