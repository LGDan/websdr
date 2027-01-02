import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlignmentToneEngine } from './audio/alignmentTone';
import { SdrAudioEngine } from './audio/audioEngine';
import type {
  DecoderWorkerInbound,
  DecoderWorkerOutbound,
} from './decoders/protocol';
import type {
  AcarsDecoderConfig,
  AcarsRegionPresetId,
  ActiveDecoderId,
  AdsbAircraftState,
  AdsbDecoderConfig,
  AprsDecoderConfig,
  AprsLiveState,
  BurstDiagnostic,
  DabAudioStatus,
  DabDecoderConfig,
  DabEnsembleState,
  DabSelectedSubchannel,
  DabServiceInfo,
  DecodedPacket,
  DmrAudioFocus,
  DmrDecoderConfig,
  DmrLiveState,
  DmrTier3ActiveTraffic,
  DmrTier3Grant,
  DmrTier3LcnPlan,
  DmrTransmissionRecord,
  DmrVoiceSlotFilter,
  GeoDecoderConfig,
  GeoLiveState,
  GeoPoint,
  GsmDecoderConfig,
  GsmLiveState,
  IqBurstCapture,
  IsmDecoderConfig,
  LoraDecoderConfig,
  LoraProfileId,
  LoraSpreadFactor,
  LrptDecoderConfig,
  LrptLiveState,
  LteDecoderConfig,
  LteDecoderMode,
  LteLiveState,
  Mpt1327DecoderConfig,
  Mpt1327LiveState,
  PagerDecoderConfig,
  PagerLiveState,
  SstvDecoderConfig,
  TetraDecoderConfig,
  TetraLiveState,
  TpmsDecoderConfig,
  TpmsLiveState,
  Vdl2DecoderConfig,
  Vdl2LiveState,
  Vdl2RegionPresetId,
} from './decoders/types';
import { VDL2_REGION_PRESETS } from './decoders/vdl2/vdl2Dissector';
import {
  compositeLrptStrip,
  LRPT_SWATH_WIDTH,
  type LrptStripEvent,
} from './decoders/lrpt/lrptMsuMr';
import type { SstvRowEvent, SstvStatusSnapshot } from './decoders/sstv/sstvDecoder';
import type { SstvModeId } from './decoders/sstv/sstvModes';
import {
  encodeMonoPcmWav,
  type DmrVoiceClip,
} from './decoders/dmr/dmrAudioRecorder';
import {
  contactsToBookLabels,
  deleteDmrContact,
  loadDmrContactsFromStorage,
  makeDmrBookKey,
  saveDmrContactsToStorage,
  upsertDmrContact,
  type DmrContact,
  type DmrEntityKind,
} from './decoders/dmr/dmrBook';
import {
  AntennaPeakingTracker,
  measureSpectrumVfo,
  type AntennaMeasurement,
} from './dsp/antennaTuner';
import { defaultDemodulatorRegistry } from './dsp/demodulators/registry';
import { encodeIqWav } from './dsp/iqRecorder';
import {
  INITIAL_TEMPEST_CONFIG,
  type TempestConfig,
  type TempestRasterFrame,
} from './decoders/tempest/tempestEngine';
import type { DspWorkerInbound, DspWorkerOutbound } from './dsp/protocol';
import {
  DEFAULT_PEERJS_SERVER,
  type IqWireEncoding,
  type PeerJsServerConfig,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RemoteRole,
} from './remote/remoteProtocol';
import { LanWsIqSource } from './remote/lanWsClientSource';
import {
  WebRtcIqSource,
  type ManualClientOfferHandle,
  type RemoteLinkStats,
} from './remote/webrtcClientSource';
import { WebRtcSdrHost, type WebRtcHostStatus } from './remote/webrtcHost';
import { ClientConnectModal } from './ui/remote/ClientConnectModal';
import { ModeSplashScreen, type AppOperatingMode } from './ui/remote/ModeSplashScreen';
import { QrShareModal } from './ui/remote/QrShareModal';
import { ServerModeView } from './ui/remote/ServerModeView';
import { RadioDjEngine } from './dj/djMixerEngine';
import { RadioDjView } from './ui/dj/RadioDjView';
import {
  parseIqWavBuffer,
  type SignalDetectiveReport,
} from './dsp/signalDetective';
import {
  buildFavouriteFromState,
  loadFavouritesFromStorage,
  mergeImportedFavourites,
  saveFavouritesToStorage,
  type FavouritePreset,
} from './sdr/favouritesStore';
import {
  createFrequencyLabel,
  loadLabelsFromStorage,
  mergeImportedLabels,
  saveLabelsToStorage,
  type FrequencyLabel,
  type LabelCategory,
  type LabelColor,
} from './sdr/labelsStore';
import {
  appendPacketsToDb,
  clearPacketLogDb,
  countStoredPacketsInDb,
  exportAllStoredPacketsFromDb,
  filterPacketsForPersistence,
  isIndexedDbAvailable,
  loadPacketLogPrefs,
  loadRecentPacketsFromDb,
  mergeRestoredPackets,
  prunePacketLogDb,
  savePacketLogPrefs,
  serializePacketsJsonl,
  type PacketLogPrefs,
} from './sdr/packetLogStore';
import type { IQSource } from './sdr/iqSource';
import {
  computeVisibleSpanNorm,
  type MonitorChannelReading,
  type MonitorPeakReading,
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
import {
  AntennaTunerPanel,
  type AntennaTunerState,
} from './ui/controls/AntennaTunerPanel';
import { AudioPanel } from './ui/controls/AudioPanel';
import {
  ACARS_REGION_PRESETS,
  getRegionProfile,
  isValidRegionId,
  type RegionId,
} from './data/regionProfiles';
import { DecoderPanel } from './ui/controls/DecoderPanel';
import { DeviceBar, type MainViewMode } from './ui/controls/DeviceBar';
import { DisplayPanel } from './ui/controls/DisplayPanel';
import { FavouritesPanel } from './ui/controls/FavouritesPanel';
import { FrequencyPanel } from './ui/controls/FrequencyPanel';
import { GainPanel } from './ui/controls/GainPanel';
import { LabelsPanel } from './ui/controls/LabelsPanel';
import { MonitorPanel } from './ui/controls/MonitorPanel';
import { PacketConsole, type PacketConsoleSubView } from './ui/controls/PacketConsole';
import { RdsPanel } from './ui/controls/RdsPanel';
import { ShortcutsModal } from './ui/controls/ShortcutsModal';
import { SignalDetectivePanel } from './ui/controls/SignalDetectivePanel';
import type { SstvGalleryItem } from './ui/controls/SstvPanel';
import { VoiceClarityPanel } from './ui/controls/VoiceClarityPanel';
import { AdsbRadarView, type RadarPacketPing } from './ui/radar/AdsbRadarView';
import {
  AstronomyView,
  resampleSpectrumToVelocityProfile,
  type AstroScanSlice,
} from './ui/astro/AstronomyView';
import {
  ASTRO_PRESETS,
  HI_REST_FREQ_HZ,
  computeSkyPointing,
  type AstroPresetId,
} from './astro/astroMath';
import type { RadiometerConfig, RadiometerSnapshot } from './dsp/radiometer';
import type { AstroSimConfig } from './sdr/sources/syntheticSource';
import { SpectrumWaterfall } from './ui/waterfall/SpectrumWaterfall';
import { SweepView, type SweepRunStatus } from './ui/sweep/SweepView';
import {
  DEFAULT_HOP_OVERHEAD_MS,
  RTL_MAX_FREQ_HZ,
  RTL_MIN_FREQ_HZ,
  createSweepSnapshot,
  deserializeSweepSnapshotJson,
  extractSweepPeaks,
  planSweepHops,
  serializeSweepSnapshotJson,
  stitchHopIntoSnapshot,
  type SweepPeak,
  type SweepSnapshot,
  type SweepSummaryMeta,
} from './sdr/sweepEngine';
import {
  deleteSavedSweep,
  listSavedSweeps,
  loadSavedSweep,
  renameSavedSweep,
  saveSweepToDb,
} from './sdr/sweepStore';
import { DmrStudioView } from './ui/dmr/DmrStudioView';
import {
  createDmrLiveWaveBuffer,
  pushDmrWaveChunk,
} from './ui/dmr/DmrVisualizerCanvas';
import { MobileBottomDock } from './ui/mobile/MobileBottomDock';
import { MobileControlSheet, type MobileSheetDetent } from './ui/mobile/MobileControlSheet';
import { MobileDeviceSheet } from './ui/mobile/MobileDeviceSheet';
import { MobileFrequencyModal } from './ui/mobile/MobileFrequencyModal';
import { MobileMiniTuner } from './ui/mobile/MobileMiniTuner';
import { MobileTopBar } from './ui/mobile/MobileTopBar';
import { useIsMobileLayout } from './ui/mobile/useIsMobileLayout';
import {
  extractPacketCoordinate,
  extractPacketPostalCode,
} from './decoders/packetExtractors';
import {
  loadPostalCoords,
  lookupPostalCoord,
  type PostalCoordsDb,
} from './data/postalCoords';
import {
  buildSourceAliasLookup,
  deleteSourceAlias,
  loadSourceAliases,
  mergeSourceAliases,
  saveSourceAliases,
  upsertSourceAlias,
  type SourceAlias,
  type SourceAliasColor,
  type SourceAliasDraft,
} from './sdr/sourceAliasesStore';

type SidebarTab = 'audio' | 'favourites' | 'labels' | 'monitor' | 'rf' | 'decoders' | 'tune';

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
  showRfiMarkers: true,
  showBandPlan: true,
  showLabels: true,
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
  mode: 'channels',
  thresholdDb: -60,
  hangTimeMs: 1200,
  syncModeAndBandwidth: true,
  parallelDecode: false,
  peakExcludeDc: true,
  peakIgnoredFreqsHz: [],
};

const INITIAL_LORA_CONFIG: LoraDecoderConfig = {
  enabled: false,
  profile: 'meshtastic_eu868',
  bandwidthHz: 250_000,
  spreadingFactors: [11],
  burstThresholdDb: 7,
  syncWordFilter: null,
};

const INITIAL_ADSB_CONFIG: AdsbDecoderConfig = {
  enabled: false,
  includeDf11: false,
  minSnrDb: 3.5,
};

const INITIAL_ACARS_CONFIG: AcarsDecoderConfig = {
  enabled: false,
  region: 'global',
  channelsHz: ACARS_REGION_PRESETS.global.channelsHz,
};

const INITIAL_VDL2_CONFIG: Vdl2DecoderConfig = {
  enabled: false,
  region: 'europe',
  channelsHz: VDL2_REGION_PRESETS.europe.channelsHz,
};

const INITIAL_ISM_CONFIG: IsmDecoderConfig = {
  enabled: false,
  bandwidthHz: 120_000,
  thresholdDb: 11,
  includeUnknown: true,
};

const INITIAL_DAB_CONFIG: DabDecoderConfig = {
  enabled: false,
  channelBlock: '5A',
};

const INITIAL_PAGER_CONFIG: PagerDecoderConfig = {
  enabled: false,
  pocsagEnabled: true,
  flexEnabled: true,
};

const INITIAL_SSTV_CONFIG: SstvDecoderConfig = {
  enabled: false,
  autoSync: true,
  slantMsPerLine: 0,
};

const INITIAL_LRPT_CONFIG: LrptDecoderConfig = {
  enabled: false,
  modMode: 'oqpsk',
  compositeMode: 'rgb122',
};

const INITIAL_ANTENNA_TUNER: AntennaTunerState = {
  toneEnabled: false,
  metric: 'snr',
  response: 'fast',
  halfSpanDb: 15,
  toneVolume: 0.3,
  peakChime: true,
};

const MONITOR_STORAGE_KEY = 'websdr.monitor.v1';
const RX_LOCATION_STORAGE_KEY = 'websdr.rxLocation.v1';
const REGION_STORAGE_KEY = 'websdr.region.v1';
const AUDIO_STORAGE_KEY = 'websdr.audio.v1';
const VFO_STORAGE_KEY = 'websdr.vfo.v1';
const DMR_T3_PLANS_STORAGE_KEY = 'websdr.dmrTier3Plans.v1';
const DMR_EXTRA_TSCCS_STORAGE_KEY = 'websdr.dmrExtraTsccs.v1';
const RADAR_HEIGHT_STORAGE_KEY = 'websdr.radarHeightPx.v1';

function loadSavedExtraTsccs(): number[] {
  try {
    const raw = localStorage.getItem(DMR_EXTRA_TSCCS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((n) => Number(n))
      .filter((n) => Number.isFinite(n) && n >= 24_000_000 && n <= 1_766_000_000)
      .slice(0, 4);
  } catch {
    return [];
  }
}

const DEFAULT_T3_LCN_PLAN: DmrTier3LcnPlan = { baseMhz: '', refLcn: '0', stepKhz: '12.5' };
const TIER3_VOICE_GRANT_OPCODES = new Set([0x30, 0x31, 0x32, 0x35]);

function loadSavedTier3Plans(): Record<string, DmrTier3LcnPlan> {
  try {
    const raw = localStorage.getItem(DMR_T3_PLANS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<DmrTier3LcnPlan>>;
    const out: Record<string, DmrTier3LcnPlan> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object') {
        out[k] = {
          baseMhz: typeof v.baseMhz === 'string' ? v.baseMhz : '',
          refLcn: typeof v.refLcn === 'string' ? v.refLcn : '0',
          stepKhz: typeof v.stepKhz === 'string' ? v.stepKhz : '12.5',
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function resolveTier3GrantFreqHz(
  lpcn: number,
  absTxFreqHz: number | null,
  plan: DmrTier3LcnPlan,
): number | null {
  if (absTxFreqHz !== null) return absTxFreqHz;
  if (lpcn >= 4095) return null;
  const baseMhz = Number.parseFloat(plan.baseMhz);
  const refLcn = Number.parseInt(plan.refLcn, 10);
  const stepKhz = Number.parseFloat(plan.stepKhz);
  if (!Number.isFinite(baseMhz) || baseMhz < 30 || baseMhz > 1700) return null;
  if (!Number.isFinite(stepKhz) || stepKhz <= 0 || stepKhz > 100) return null;
  const r = Number.isFinite(refLcn) ? refLcn : 0;
  const hz = Math.round(baseMhz * 1_000_000 + (lpcn - r) * stepKhz * 1000);
  return hz >= 24_000_000 && hz <= 1_766_000_000 ? hz : null;
}
const MAX_SAVED_BURSTS = 12;

function loadSavedRadarHeight(): number | null {
  try {
    const raw = localStorage.getItem(RADAR_HEIGHT_STORAGE_KEY);
    if (!raw) return null;
    const val = Number(raw);
    if (Number.isFinite(val) && val >= 240 && val <= 1200) return Math.round(val);
    return null;
  } catch {
    return null;
  }
}

function loadSavedRegion(): RegionId {
  try {
    const raw = localStorage.getItem(REGION_STORAGE_KEY);
    if (isValidRegionId(raw)) return raw;
    return 'global';
  } catch {
    return 'global';
  }
}

function loadSavedAudioPrefs(): { volume: number; muted: boolean } {
  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return { volume: INITIAL_RADIO.volume, muted: INITIAL_RADIO.muted };
    const parsed = JSON.parse(raw) as { volume?: unknown; muted?: unknown };
    const volume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(1, parsed.volume))
        : INITIAL_RADIO.volume;
    const muted = typeof parsed.muted === 'boolean' ? parsed.muted : INITIAL_RADIO.muted;
    return { volume, muted };
  } catch {
    return { volume: INITIAL_RADIO.volume, muted: INITIAL_RADIO.muted };
  }
}

function loadSavedVfoPrefs(): Partial<
  Pick<RadioConfig, 'centerFreqHz' | 'vfoOffsetHz' | 'mode' | 'bandwidthHz'>
> {
  try {
    const raw = localStorage.getItem(VFO_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as {
      centerFreqHz?: unknown;
      vfoOffsetHz?: unknown;
      mode?: unknown;
      bandwidthHz?: unknown;
    };
    const out: Partial<
      Pick<RadioConfig, 'centerFreqHz' | 'vfoOffsetHz' | 'mode' | 'bandwidthHz'>
    > = {};
    if (
      typeof parsed.centerFreqHz === 'number' &&
      Number.isFinite(parsed.centerFreqHz) &&
      parsed.centerFreqHz >= 500_000 &&
      parsed.centerFreqHz <= 1_766_000_000
    ) {
      out.centerFreqHz = Math.round(parsed.centerFreqHz);
    }
    if (
      typeof parsed.vfoOffsetHz === 'number' &&
      Number.isFinite(parsed.vfoOffsetHz) &&
      Math.abs(parsed.vfoOffsetHz) <= 1_600_000
    ) {
      out.vfoOffsetHz = Math.round(parsed.vfoOffsetHz);
    }
    if (
      typeof parsed.mode === 'string' &&
      defaultDemodulatorRegistry.listModes().some((m) => m.id === parsed.mode)
    ) {
      out.mode = parsed.mode as RadioConfig['mode'];
    }
    if (
      typeof parsed.bandwidthHz === 'number' &&
      Number.isFinite(parsed.bandwidthHz) &&
      parsed.bandwidthHz >= 500 &&
      parsed.bandwidthHz <= 250_000
    ) {
      out.bandwidthHz = Math.round(parsed.bandwidthHz);
    }
    return out;
  } catch {
    return {};
  }
}

function loadSavedRxLocation(): GeoPoint | null {
  try {
    const raw = localStorage.getItem(RX_LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GeoPoint>;
    if (
      typeof parsed.lat === 'number' &&
      typeof parsed.lon === 'number' &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lon)
    ) {
      return { lat: parsed.lat, lon: parsed.lon };
    }
    return null;
  } catch {
    return null;
  }
}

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

function float32ToBase64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer);
}

export const App: React.FC = () => {
  const webUsbSupported = useMemo(() => WebUsbRtlSdrSource.isWebUsbSupported(), []);
  const allModes = useMemo(() => defaultDemodulatorRegistry.listModes(), []);
  const initialMonitor = useMemo(() => loadSavedMonitorState(), []);

  const [viewMode, setViewMode] = useState<MainViewMode>('spectrum');
  const isDjModeRef = useRef(false);
  isDjModeRef.current = viewMode === 'dj';
  const djEngineRef = useRef<RadioDjEngine | null>(null);
  const getDjEngine = useCallback((): RadioDjEngine => {
    if (!djEngineRef.current) {
      djEngineRef.current = new RadioDjEngine(audioRef.current?.sampleRate ?? 48_000);
    }
    return djEngineRef.current;
  }, []);
  const [activeTab, setActiveTab] = useState<SidebarTab>('audio');
  const [regionId, setRegionId] = useState<RegionId>(() => loadSavedRegion());
  const regionProfile = useMemo(() => getRegionProfile(regionId), [regionId]);
  const [rxPos, setRxPos] = useState<GeoPoint | null>(() => loadSavedRxLocation());
  const [geoStatus, setGeoStatus] = useState<'idle' | 'locating' | 'ready' | 'error'>(() =>
    loadSavedRxLocation() ? 'ready' : 'idle',
  );
  const [geoError, setGeoError] = useState<string | null>(null);
  const [radio, setRadio] = useState<RadioConfig>(() => ({
    ...INITIAL_RADIO,
    ...loadSavedVfoPrefs(),
    ...loadSavedAudioPrefs(),
  }));
  const [display, setDisplay] = useState<DisplayConfig>(INITIAL_DISPLAY);
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  // Local / WebRTC Server / WebRTC Client operating mode & startup splash
  const REMOTE_LAST_KEY_STORAGE = 'websdr.remote.lastJoinKey.v1';
  const [savedClientJoinKey, setSavedClientJoinKey] = useState<string>(() => {
    try {
      return localStorage.getItem(REMOTE_LAST_KEY_STORAGE)?.trim() ?? '';
    } catch {
      return '';
    }
  });
  const persistClientJoinKey = useCallback((key: string) => {
    const clean = key.trim();
    if (!clean) return;
    setSavedClientJoinKey(clean);
    try {
      localStorage.setItem(REMOTE_LAST_KEY_STORAGE, clean);
    } catch {
      // ignore storage quota
    }
  }, []);
  const handleForgetSavedJoinKey = useCallback(() => {
    setSavedClientJoinKey('');
    try {
      localStorage.removeItem(REMOTE_LAST_KEY_STORAGE);
    } catch {
      // ignore
    }
  }, []);
  const [pendingUrlJoinKey, setPendingUrlJoinKey] = useState<string>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('join');
      return q ? q.trim() : '';
    } catch {
      return '';
    }
  });
  // Immediately scrub ?join=... from the browser URL bar so screenshots / screen-shares never leak the key
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('join')) {
        url.searchParams.delete('join');
        const clean = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(window.history.state, '', clean || '/');
      }
    } catch {
      // ignore restricted history environments
    }
  }, []);
  const [appMode, setAppMode] = useState<AppOperatingMode>(() =>
    pendingUrlJoinKey ? 'client' : 'local',
  );
  const [showModeSplash, setShowModeSplash] = useState<boolean>(() => !pendingUrlJoinKey);
  const [serverDashboardOpen, setServerDashboardOpen] = useState(false);
  const [clientConnectOpen, setClientConnectOpen] = useState<boolean>(() =>
    Boolean(pendingUrlJoinKey),
  );
  const [peerServerConfig, setPeerServerConfig] = useState<PeerJsServerConfig>(
    DEFAULT_PEERJS_SERVER,
  );
  const [hostStatus, setHostStatus] = useState<WebRtcHostStatus | null>(null);
  const [serverLogs, setServerLogs] = useState<string[]>([]);
  const [remoteRole, setRemoteRole] = useState<RemoteRole | null>(null);
  const [remoteRoomId, setRemoteRoomId] = useState<string | null>(null);
  const [remoteListenKey, setRemoteListenKey] = useState<string | null>(null);
  const [remoteReaderCount, setRemoteReaderCount] = useState<number>(0);
  const [remoteShareModalOpen, setRemoteShareModalOpen] = useState(false);
  const [remoteLinkStats, setRemoteLinkStats] = useState<RemoteLinkStats | null>(null);
  const [remoteConnectProgress, setRemoteConnectProgress] = useState<string | null>(null);
  const [remoteConnectError, setRemoteConnectError] = useState<string | null>(null);
  const webrtcHostRef = useRef<WebRtcSdrHost | null>(null);
  const remoteRoleRef = useRef<RemoteRole | null>(null);
  remoteRoleRef.current = remoteRole;
  const deviceInfoRef = useRef<DeviceInfo | null>(null);
  deviceInfoRef.current = deviceInfo;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DspTelemetry>(INITIAL_TELEMETRY);
  const [clearSignal, setClearSignal] = useState(0);
  const [rnnoiseStatus, setRnnoiseStatus] = useState<RnnoiseStatus>('idle');
  const [rnnoiseError, setRnnoiseError] = useState<string | null>(null);
  const [iqRecording, setIqRecording] = useState(false);
  const [iqRecordElapsedSec, setIqRecordElapsedSec] = useState(0);
  const [sweepIqRecPeakId, setSweepIqRecPeakId] = useState<string | null>(null);
  const [sweepIqRecTuning, setSweepIqRecTuning] = useState(false);
  const sweepIqRecTokenRef = useRef(0);
  const [sweepIdPeakId, setSweepIdPeakId] = useState<string | null>(null);
  const [sweepIdTuning, setSweepIdTuning] = useState(false);
  const [sweepIdentifiedReports, setSweepIdentifiedReports] = useState<
    Record<string, SignalDetectiveReport>
  >({});
  const [sweepIdModalPeakId, setSweepIdModalPeakId] = useState<string | null>(null);
  const [sweepBulkIdStatus, setSweepBulkIdStatus] = useState<{
    running: boolean;
    completed: number;
    total: number;
    currentFreqHz: number | null;
    etaMs: number;
  }>({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
  const sweepIdPeakIdRef = useRef<string | null>(null);
  sweepIdPeakIdRef.current = sweepIdPeakId;
  const sweepIdOpenModalRef = useRef<boolean>(true);
  const sweepIdReportResolverRef = useRef<((report: SignalDetectiveReport | null) => void) | null>(
    null,
  );
  const sweepBulkIdRunningRef = useRef(false);
  const sweepIdTokenRef = useRef(0);

  // Auto-Monitor / multi-channel scanner state
  const [monitorChannels, setMonitorChannels] = useState<MonitorChannel[]>(initialMonitor.channels);
  const [monitorConfig, setMonitorConfig] = useState<MonitorConfig>(initialMonitor.config);
  const [monitorReadings, setMonitorReadings] = useState<Record<string, MonitorChannelReading>>({});
  const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
  const [activeMonitorPeak, setActiveMonitorPeak] = useState<MonitorPeakReading | null>(null);
  const [strongestVisiblePeak, setStrongestVisiblePeak] = useState<MonitorPeakReading | null>(null);
  const [lastMonitorReplayedMs, setLastMonitorReplayedMs] = useState<number>(0);
  const [parallelMonitorIds, setParallelMonitorIds] = useState<string[]>([]);
  const [pinMode, setPinMode] = useState(false);

  // Saved Favourites state
  const [favourites, setFavourites] = useState<FavouritePreset[]>(() =>
    loadFavouritesFromStorage(),
  );
  const [activeFavouriteId, setActiveFavouriteId] = useState<string | null>(null);

  // Saved Frequency Labels (FFT annotations) state
  const [frequencyLabels, setFrequencyLabels] = useState<FrequencyLabel[]>(() =>
    loadLabelsFromStorage(),
  );
  const [labelMode, setLabelMode] = useState(false);
  const [highlightedLabelId, setHighlightedLabelId] = useState<string | null>(null);
  const [autoEditLabelId, setAutoEditLabelId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const isMobile = useIsMobileLayout(820);
  const [mobileSheetDetent, setMobileSheetDetent] = useState<MobileSheetDetent>('closed');
  const [mobileFreqModalOpen, setMobileFreqModalOpen] = useState(false);
  const [mobileDeviceSheetOpen, setMobileDeviceSheetOpen] = useState(false);
  const [mobileRadarListOpen, setMobileRadarListOpen] = useState(false);
  const [radarRangeNm, setRadarRangeNm] = useState(50);
  const [radarFocusTarget, setRadarFocusTarget] = useState<{
    lat: number;
    lon: number;
    pingId?: string;
    nonce: number;
  } | null>(null);
  const [packetSubView, setPacketSubView] = useState<PacketConsoleSubView>('packets');
  const [packetExtractedCount, setPacketExtractedCount] = useState(0);
  const [packetLogPrefs, setPacketLogPrefs] = useState<PacketLogPrefs>(() => loadPacketLogPrefs());
  const packetLogPrefsRef = useRef<PacketLogPrefs>(packetLogPrefs);
  packetLogPrefsRef.current = packetLogPrefs;
  const [storedPacketCount, setStoredPacketCount] = useState<number>(0);
  const pendingPersistQueueRef = useRef<DecodedPacket[]>([]);
  const persistFlushTimerRef = useRef<number | null>(null);
  const indexedDbSupported = useMemo(() => isIndexedDbAvailable(), []);

  const flushPendingPacketLog = useCallback(() => {
    if (persistFlushTimerRef.current !== null) {
      window.clearTimeout(persistFlushTimerRef.current);
      persistFlushTimerRef.current = null;
    }
    const queue = pendingPersistQueueRef.current;
    if (queue.length === 0) return;
    pendingPersistQueueRef.current = [];
    const prefs = packetLogPrefsRef.current;
    if (!prefs.enabled) return;
    void appendPacketsToDb(queue, prefs.maxPackets).then((count) => {
      if (count > 0) setStoredPacketCount(count);
    });
  }, []);

  const enqueuePacketsForDb = useCallback(
    (incoming: readonly DecodedPacket[]) => {
      const toSave = filterPacketsForPersistence(incoming, packetLogPrefsRef.current);
      if (toSave.length === 0) return;
      pendingPersistQueueRef.current.push(...toSave);
      if (pendingPersistQueueRef.current.length >= 64) {
        flushPendingPacketLog();
        return;
      }
      if (persistFlushTimerRef.current === null) {
        persistFlushTimerRef.current = window.setTimeout(flushPendingPacketLog, 550);
      }
    },
    [flushPendingPacketLog],
  );

  // Hydrate recent persisted packets from IndexedDB on startup & flush on tab hide/close
  useEffect(() => {
    if (!indexedDbSupported) return;
    let alive = true;
    const initLimit = Math.min(1000, packetLogPrefsRef.current.maxPackets);
    void Promise.all([loadRecentPacketsFromDb(initLimit), countStoredPacketsInDb()]).then(
      ([restored, totalCount]) => {
        if (!alive) return;
        setStoredPacketCount(totalCount);
        if (restored.length > 0) {
          setDecodedPackets((prev) => mergeRestoredPackets(prev, restored, 1000));
        }
      },
    );

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPendingPacketLog();
    };
    const onPageHide = () => flushPendingPacketLog();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      flushPendingPacketLog();
    };
  }, [indexedDbSupported, flushPendingPacketLog]);

  const handleUpdatePacketLogPrefs = useCallback((partial: Partial<PacketLogPrefs>) => {
    setPacketLogPrefs((prev) => {
      const next: PacketLogPrefs = { ...prev, ...partial };
      savePacketLogPrefs(next);
      if (!next.enabled) {
        pendingPersistQueueRef.current = [];
        if (persistFlushTimerRef.current !== null) {
          window.clearTimeout(persistFlushTimerRef.current);
          persistFlushTimerRef.current = null;
        }
      }
      if (next.maxPackets < prev.maxPackets) {
        void prunePacketLogDb(next.maxPackets).then((count) => setStoredPacketCount(count));
      }
      return next;
    });
  }, []);

  const handleImportPacketLog = useCallback(
    async (incoming: readonly DecodedPacket[]): Promise<number> => {
      if (incoming.length === 0) return 0;
      setDecodedPackets((prev) => mergeRestoredPackets(prev, incoming, 1000));
      if (packetLogPrefsRef.current.enabled && indexedDbSupported) {
        const count = await appendPacketsToDb(incoming, packetLogPrefsRef.current.maxPackets);
        setStoredPacketCount(count);
      }
      return incoming.length;
    },
    [indexedDbSupported],
  );

  const handleClearPacketLogDb = useCallback(async () => {
    pendingPersistQueueRef.current = [];
    if (persistFlushTimerRef.current !== null) {
      window.clearTimeout(persistFlushTimerRef.current);
      persistFlushTimerRef.current = null;
    }
    await clearPacketLogDb();
    setStoredPacketCount(0);
  }, []);
  const [showAstroOnMobile, setShowAstroOnMobile] = useState<boolean>(() => {
    try {
      return localStorage.getItem('websdr.showAstroOnMobile.v1') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleShowAstroOnMobile = useCallback((enabled: boolean) => {
    setShowAstroOnMobile(enabled);
    try {
      localStorage.setItem('websdr.showAstroOnMobile.v1', String(enabled));
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (isMobile && !showAstroOnMobile && viewMode === 'astronomy') {
      setViewMode('spectrum');
    }
  }, [isMobile, showAstroOnMobile, viewMode]);
  const [sourceAliases, setSourceAliases] = useState<SourceAlias[]>(() => loadSourceAliases());
  const [postalCoordsDb, setPostalCoordsDb] = useState<PostalCoordsDb | null>(null);
  const [radarHeightPx, setRadarHeightPx] = useState<number | null>(() => loadSavedRadarHeight());
  const [radarResizing, setRadarResizing] = useState(false);

  // Radio Astronomy Integrator & Drift-Scan Imager state
  const [astroPresetId, setAstroPresetId] = useState<AstroPresetId>('hi21');
  const [astroCustomRestMHz, setAstroCustomRestMHz] = useState<string>('1420.4058');
  const [astroDishAzDeg, setAstroDishAzDeg] = useState<number>(180);
  const [astroDishElDeg, setAstroDishElDeg] = useState<number>(55);
  const [radiometerConfig, setRadiometerConfig] = useState<RadiometerConfig>({
    enabled: false,
    integrationSec: 1,
    polyFlatten: true,
    tSysKelvin: 80,
  });
  const [radiometerSnapshot, setRadiometerSnapshot] = useState<RadiometerSnapshot | null>(null);
  const [astroScanRecording, setAstroScanRecording] = useState<boolean>(false);
  const [astroScanSlices, setAstroScanSlices] = useState<AstroScanSlice[]>([]);
  const [astroSimConfig, setAstroSimConfig] = useState<AstroSimConfig>({
    enabled: false,
    mode: 'hi21',
    latDeg: 51.5,
    lonDeg: -0.1,
    azDeg: 180,
    elDeg: 55,
    speedMultiplier: 900,
    injectRfi: false,
    coldLoad: false,
  });
  const astroSliceIdRef = useRef<number>(1);
  const astroStateRef = useRef({
    presetId: astroPresetId,
    customRestMHz: astroCustomRestMHz,
    dishAzDeg: astroDishAzDeg,
    dishElDeg: astroDishElDeg,
    rxPos,
    scanRecording: astroScanRecording,
    simEnabled: astroSimConfig.enabled,
  });
  astroStateRef.current = {
    presetId: astroPresetId,
    customRestMHz: astroCustomRestMHz,
    dishAzDeg: astroDishAzDeg,
    dishElDeg: astroDishElDeg,
    rxPos,
    scanRecording: astroScanRecording,
    simEnabled: astroSimConfig.enabled,
  };

  // Lazily load offline UK postcode sector/district & US ZIP coordinates when Radar view opens
  useEffect(() => {
    if (viewMode !== 'radar' || postalCoordsDb) return;
    let alive = true;
    void loadPostalCoords().then((db) => {
      if (alive) setPostalCoordsDb(db);
    });
    return () => {
      alive = false;
    };
  }, [viewMode, postalCoordsDb]);

  useEffect(() => {
    saveSourceAliases(sourceAliases);
  }, [sourceAliases]);

  const handleUpsertSourceAlias = useCallback((draft: SourceAliasDraft) => {
    setSourceAliases((prev) => upsertSourceAlias(prev, draft));
  }, []);

  const handleDeleteSourceAlias = useCallback((id: string) => {
    setSourceAliases((prev) => deleteSourceAlias(prev, id));
  }, []);

  const handleImportSourceAliases = useCallback(
    (incoming: readonly SourceAlias[], mode: 'merge' | 'replace') => {
      let stats = { added: 0, updated: 0 };
      setSourceAliases((prev) => {
        const res = mergeSourceAliases(prev, incoming, mode);
        stats = { added: res.added, updated: res.updated };
        return res.aliases;
      });
      return stats;
    },
    [],
  );

  const handleClearSourceAliases = useCallback(() => {
    setSourceAliases([]);
  }, []);
  const freqInputRef = useRef<HTMLInputElement | null>(null);
  const radarWrapRef = useRef<HTMLDivElement | null>(null);
  const radarResizeRef = useRef<{ startY: number; startHeight: number } | null>(null);

  useEffect(() => {
    try {
      if (radarHeightPx === null) {
        localStorage.removeItem(RADAR_HEIGHT_STORAGE_KEY);
      } else {
        localStorage.setItem(RADAR_HEIGHT_STORAGE_KEY, String(radarHeightPx));
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [radarHeightPx]);

  const clampRadarHeight = (rawPx: number): number => {
    const maxHeight = Math.min(
      1200,
      Math.max(760, Math.round(window.innerHeight * 0.92), Math.round(window.innerWidth * 1.05)),
    );
    return Math.round(Math.max(240, Math.min(maxHeight, rawPx)));
  };

  const handleRadarResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    e.preventDefault();
    const currentH =
      radarWrapRef.current?.getBoundingClientRect().height ?? radarHeightPx ?? 420;
    radarResizeRef.current = { startY: e.clientY, startHeight: currentH };
    setRadarResizing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
  };

  const handleRadarResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = radarResizeRef.current;
    if (!drag) return;
    setRadarHeightPx(clampRadarHeight(drag.startHeight + (e.clientY - drag.startY)));
  };

  const handleRadarResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!radarResizeRef.current) return;
    radarResizeRef.current = null;
    setRadarResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleRadarResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const base = radarWrapRef.current?.getBoundingClientRect().height ?? radarHeightPx ?? 420;
      const step = e.shiftKey ? 64 : 24;
      setRadarHeightPx(clampRadarHeight(base + (e.key === 'ArrowDown' ? step : -step)));
    } else if (e.key === '0' || e.key === 'Enter') {
      e.preventDefault();
      setRadarHeightPx(null);
    }
  };

  // Protocol Decoder state (DAB + ADS-B 1090 + ACARS 131 + ISM 433 + LoRa 868)
  const [activeDecoder, setActiveDecoder] = useState<ActiveDecoderId>('dab');
  const [loraConfig, setLoraConfig] = useState<LoraDecoderConfig>(INITIAL_LORA_CONFIG);
  const [adsbConfig, setAdsbConfig] = useState<AdsbDecoderConfig>(INITIAL_ADSB_CONFIG);
  const [acarsConfig, setAcarsConfig] = useState<AcarsDecoderConfig>(INITIAL_ACARS_CONFIG);
  const [vdl2Config, setVdl2Config] = useState<Vdl2DecoderConfig>(INITIAL_VDL2_CONFIG);
  const [vdl2State, setVdl2State] = useState<Vdl2LiveState | null>(null);
  const [aprsConfig, setAprsConfig] = useState<AprsDecoderConfig>({ enabled: false });
  const [aprsState, setAprsState] = useState<AprsLiveState | null>(null);
  const [tpmsConfig, setTpmsConfig] = useState<TpmsDecoderConfig>({
    enabled: false,
    unit: 'psi',
    includeUnknown: false,
  });
  const [tpmsState, setTpmsState] = useState<TpmsLiveState | null>(null);
  const [geoConfig, setGeoConfig] = useState<GeoDecoderConfig>({
    enabled: false,
    wattsPerUnit: 10,
    whPerUnit: 1,
  });
  const [geoState, setGeoState] = useState<GeoLiveState | null>(null);
  const [gsmConfig, setGsmConfig] = useState<GsmDecoderConfig>({ enabled: false });
  const [gsmState, setGsmState] = useState<GsmLiveState | null>(null);
  const [lteConfig, setLteConfig] = useState<LteDecoderConfig>({ enabled: false, mode: 'lte' });
  const [lteState, setLteState] = useState<LteLiveState | null>(null);
  const [tempestConfig, setTempestConfig] = useState<TempestConfig>(INITIAL_TEMPEST_CONFIG);
  const [tempestFrame, setTempestFrame] = useState<TempestRasterFrame | null>(null);
  const [ismConfig, setIsmConfig] = useState<IsmDecoderConfig>(INITIAL_ISM_CONFIG);
  const [dabConfig, setDabConfig] = useState<DabDecoderConfig>(INITIAL_DAB_CONFIG);
  const [dmrConfig, setDmrConfig] = useState<DmrDecoderConfig>(() => {
    let logControlPackets = true;
    try {
      const saved = localStorage.getItem('websdr.dmr.logControlPackets.v1');
      if (saved === 'false') logControlPackets = false;
    } catch {
      // ignore storage errors
    }
    return {
      enabled: false,
      voiceSlot: 'off',
      logControlPackets,
    };
  });
  const lastDmrVoiceSlotRef = useRef<Exclude<DmrVoiceSlotFilter, 'off'>>('any');
  const [dmrState, setDmrState] = useState<DmrLiveState | null>(null);
  const [dmrContacts, setDmrContacts] = useState<DmrContact[]>(() => loadDmrContactsFromStorage());
  const dmrBook = useMemo(() => contactsToBookLabels(dmrContacts), [dmrContacts]);
  const [dmrTransmissions, setDmrTransmissions] = useState<DmrTransmissionRecord[]>([]);
  const dmrLiveWaveRef = useRef(createDmrLiveWaveBuffer());
  const lastLiveDmrSpeakerKeyRef = useRef<string | null>(null);
  const dmrActiveTxRef = useRef<
    Map<string, { record: DmrTransmissionRecord; lastPushMs: number }>
  >(new Map());
  const [dmrAudioFocus, setDmrAudioFocus] = useState<DmrAudioFocus>({ mode: 'auto' });
  const [dmrRecording, setDmrRecording] = useState(false);
  const [dmrTier3TrunkTrack, setDmrTier3TrunkTrack] = useState(false);
  const dmrTier3TrunkTrackRef = useRef(dmrTier3TrunkTrack);
  dmrTier3TrunkTrackRef.current = dmrTier3TrunkTrack;
  const [dmrTier3Plans, setDmrTier3Plans] = useState<Record<string, DmrTier3LcnPlan>>(() =>
    loadSavedTier3Plans(),
  );
  const [dmrExtraTsccFreqsHz, setDmrExtraTsccFreqsHz] = useState<number[]>(() =>
    loadSavedExtraTsccs(),
  );
  const dmrExtraTsccFreqsRef = useRef<number[]>(dmrExtraTsccFreqsHz);
  dmrExtraTsccFreqsRef.current = dmrExtraTsccFreqsHz;
  const [dmrTier3Traffics, setDmrTier3Traffics] = useState<DmrTier3ActiveTraffic[]>([]);
  const dmrTier3TrafficsRef = useRef<DmrTier3ActiveTraffic[]>(dmrTier3Traffics);
  dmrTier3TrafficsRef.current = dmrTier3Traffics;
  const freedDmrGrantIdsRef = useRef<Set<string>>(new Set());
  const [dmrGrantMarkerTick, setDmrGrantMarkerTick] = useState(0);
  const [dmrClips, setDmrClips] = useState<DmrVoiceClip[]>([]);
  const [tetraConfig, setTetraConfig] = useState<TetraDecoderConfig>({ enabled: false });
  const [tetraState, setTetraState] = useState<TetraLiveState | null>(null);
  const [mpt1327Config, setMpt1327Config] = useState<Mpt1327DecoderConfig>({ enabled: false });
  const [mpt1327State, setMpt1327State] = useState<Mpt1327LiveState | null>(null);
  const [pagerConfig, setPagerConfig] = useState<PagerDecoderConfig>(INITIAL_PAGER_CONFIG);
  const [pagerState, setPagerState] = useState<PagerLiveState | null>(null);
  const [sstvConfig, setSstvConfig] = useState<SstvDecoderConfig>(INITIAL_SSTV_CONFIG);
  const [sstvStatus, setSstvStatus] = useState<SstvStatusSnapshot | null>(null);
  const [sstvLiveRevision, setSstvLiveRevision] = useState(0);
  const [sstvGallery, setSstvGallery] = useState<SstvGalleryItem[]>([]);
  const [lrptConfig, setLrptConfig] = useState<LrptDecoderConfig>(INITIAL_LRPT_CONFIG);
  const [lrptState, setLrptState] = useState<LrptLiveState | null>(null);
  const [lrptLiveRevision, setLrptLiveRevision] = useState(0);
  const [dabEnsemble, setDabEnsemble] = useState<DabEnsembleState | null>(null);
  const [dabAudioStatus, setDabAudioStatus] = useState<DabAudioStatus | null>(null);
  const [decodedPackets, setDecodedPackets] = useState<DecodedPacket[]>([]);
  const decodedPacketsRef = useRef<DecodedPacket[]>(decodedPackets);
  decodedPacketsRef.current = decodedPackets;
  const pendingUiPacketsRef = useRef<DecodedPacket[]>([]);
  const pendingUiPacketsTimerRef = useRef<number | null>(null);
  const [adsbAircraft, setAdsbAircraft] = useState<AdsbAircraftState[]>([]);
  const [burstLogs, setBurstLogs] = useState<BurstDiagnostic[]>([]);
  const [lastBurstId, setLastBurstId] = useState<string | null>(null);
  const [burstsDetected, setBurstsDetected] = useState(0);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const consoleDismissedRef = useRef(false);

  // Sonic Antenna Tuner + Signal Detective state (Tune tab)
  const [tuneSubTab, setTuneSubTab] = useState<'detective' | 'antenna'>('detective');
  const [detectiveCapturing, setDetectiveCapturing] = useState(false);
  const [detectiveElapsedSec, setDetectiveElapsedSec] = useState(0);
  const [detectiveAnalyzing, setDetectiveAnalyzing] = useState(false);
  const [detectiveReport, setDetectiveReport] = useState<SignalDetectiveReport | null>(null);
  const [detectiveError, setDetectiveError] = useState<string | null>(null);
  const [tunerState, setTunerState] = useState<AntennaTunerState>(INITIAL_ANTENNA_TUNER);
  const [tunerMeasurement, setTunerMeasurement] = useState<AntennaMeasurement | null>(null);
  const [tunerHistoryDb, setTunerHistoryDb] = useState<number[]>([]);

  const sourceRef = useRef<IQSource | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const decoderWorkerRef = useRef<Worker | null>(null);
  const audioRef = useRef<SdrAudioEngine | null>(null);
  const toneEngineRef = useRef<AlignmentToneEngine | null>(null);
  const tunerTrackerRef = useRef(new AntennaPeakingTracker());
  const lastHistoryPushMsRef = useRef(0);
  const savedBurstsRef = useRef<Map<string, IqBurstCapture>>(new Map());
  const latestSpectrumRef = useRef<Float32Array | null>(null);
  const spectrumVersionRef = useRef<number>(0);

  // Full-Spectrum Sweep & RF Atlas state
  const [sweepStartHz, setSweepStartHz] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('websdr.sweep.startHz.v1'));
      if (Number.isFinite(v) && v >= 500_000 && v < RTL_MAX_FREQ_HZ) return v;
    } catch {
      // ignore
    }
    return RTL_MIN_FREQ_HZ;
  });
  const [sweepEndHz, setSweepEndHz] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('websdr.sweep.endHz.v1'));
      if (Number.isFinite(v) && v > RTL_MIN_FREQ_HZ && v <= RTL_MAX_FREQ_HZ) return v;
    } catch {
      // ignore
    }
    return RTL_MAX_FREQ_HZ;
  });
  const [sweepDwellMs, setSweepDwellMs] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('websdr.sweep.dwellMs.v1'));
      if (Number.isFinite(v) && v >= 20 && v <= 30_000) return v;
    } catch {
      // ignore
    }
    return 150;
  });
  const sweepDwellMsRef = useRef(sweepDwellMs);
  sweepDwellMsRef.current = sweepDwellMs;
  const [sweepContinuous, setSweepContinuous] = useState<boolean>(false);
  const sweepContinuousRef = useRef(sweepContinuous);
  sweepContinuousRef.current = sweepContinuous;
  const [sweepSnapshot, setSweepSnapshot] = useState<SweepSnapshot | null>(null);
  const sweepSnapshotRef = useRef<SweepSnapshot | null>(null);
  sweepSnapshotRef.current = sweepSnapshot;
  const [sweepSnapshotRev, setSweepSnapshotRev] = useState(0);
  const [sweepBaseline, setSweepBaseline] = useState<SweepSnapshot | null>(null);
  const [savedSweeps, setSavedSweeps] = useState<SweepSummaryMeta[]>([]);
  const [sweepStatus, setSweepStatus] = useState<SweepRunStatus>({
    running: false,
    currentFreqHz: null,
    hopIndex: 0,
    totalHops: 0,
    passNumber: 1,
    measuredMsPerHop: 150 + DEFAULT_HOP_OVERHEAD_MS,
    etaMs: 0,
  });
  const sweepAbortRef = useRef(false);
  const sweepRunningRef = useRef(false);
  const sweepFftListenerRef = useRef<((bins: Float32Array) => void) | null>(null);
  const panTuneBusyRef = useRef(false);
  const pendingPanCenterRef = useRef<number | null>(null);

  const radioRef = useRef(radio);
  radioRef.current = radio;
  const displayRef = useRef(display);
  displayRef.current = display;
  const monitorChannelsRef = useRef(monitorChannels);
  monitorChannelsRef.current = monitorChannels;
  const monitorConfigRef = useRef(monitorConfig);
  monitorConfigRef.current = monitorConfig;
  const favouritesRef = useRef(favourites);
  favouritesRef.current = favourites;
  const loraConfigRef = useRef(loraConfig);
  loraConfigRef.current = loraConfig;
  const adsbConfigRef = useRef(adsbConfig);
  adsbConfigRef.current = adsbConfig;
  const acarsConfigRef = useRef(acarsConfig);
  acarsConfigRef.current = acarsConfig;
  const vdl2ConfigRef = useRef(vdl2Config);
  vdl2ConfigRef.current = vdl2Config;
  const ismConfigRef = useRef(ismConfig);
  ismConfigRef.current = ismConfig;
  const aprsConfigRef = useRef(aprsConfig);
  aprsConfigRef.current = aprsConfig;
  const tpmsConfigRef = useRef(tpmsConfig);
  tpmsConfigRef.current = tpmsConfig;
  const geoConfigRef = useRef(geoConfig);
  geoConfigRef.current = geoConfig;
  const gsmConfigRef = useRef(gsmConfig);
  gsmConfigRef.current = gsmConfig;
  const lteConfigRef = useRef(lteConfig);
  lteConfigRef.current = lteConfig;
  const dabConfigRef = useRef(dabConfig);
  dabConfigRef.current = dabConfig;
  const dmrConfigRef = useRef(dmrConfig);
  dmrConfigRef.current = dmrConfig;
  const tetraConfigRef = useRef(tetraConfig);
  tetraConfigRef.current = tetraConfig;
  const mpt1327ConfigRef = useRef(mpt1327Config);
  mpt1327ConfigRef.current = mpt1327Config;
  const pagerConfigRef = useRef(pagerConfig);
  pagerConfigRef.current = pagerConfig;
  const sstvConfigRef = useRef(sstvConfig);
  sstvConfigRef.current = sstvConfig;
  const sstvCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sstvActiveImageIdRef = useRef<string | null>(null);
  const lrptConfigRef = useRef(lrptConfig);
  lrptConfigRef.current = lrptConfig;
  const lrptCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lrptStripsRef = useRef<LrptStripEvent[]>([]);
  const dmrRecordingRef = useRef(dmrRecording);
  dmrRecordingRef.current = dmrRecording;
  const dmrRecBuffersRef = useRef<
    Map<
      string,
      {
        chunks: Float32Array[];
        totalSamples: number;
        sampleRateHz: number;
        startedAtMs: number;
        lastChunkMs: number;
        timeslot: 1 | 2;
        colorCode: number;
        freqHz: number;
        srcId: number | null;
        dstId: number | null;
        dstIsGroup: boolean;
        talkerAlias: string | null;
        txId: string | null;
      }
    >
  >(new Map());
  const dmrClipsRef = useRef(dmrClips);
  dmrClipsRef.current = dmrClips;

  const finalizeDmrRecSlot = useCallback((bufKey: string) => {
    const active = dmrRecBuffersRef.current.get(bufKey);
    if (!active) return;
    dmrRecBuffersRef.current.delete(bufKey);

    const durationSec = active.totalSamples / Math.max(1, active.sampleRateHz);
    if (durationSec < 0.25) return; // Skip tiny <250 ms glitches

    const wavBuf = encodeMonoPcmWav(active.chunks, active.sampleRateHz);
    const blob = new Blob([wavBuf], { type: 'audio/wav' });
    const blobUrl = URL.createObjectURL(blob);
    const safeKey = bufKey.replace(/[^a-z0-9]/gi, '');
    const clip: DmrVoiceClip = {
      id: `dmr-clip-${active.startedAtMs}-${safeKey}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: active.startedAtMs,
      durationSec: Number(durationSec.toFixed(1)),
      sampleRateHz: active.sampleRateHz,
      timeslot: active.timeslot,
      colorCode: active.colorCode,
      freqHz: active.freqHz,
      srcId: active.srcId,
      dstId: active.dstId,
      dstIsGroup: active.dstIsGroup,
      talkerAlias: active.talkerAlias,
      blobUrl,
      sizeBytes: wavBuf.byteLength,
    };

    if (active.txId) {
      const targetTxId = active.txId;
      setDmrTransmissions((prev) =>
        prev.map((tx) => (tx.id === targetTxId ? { ...tx, clipId: clip.id } : tx)),
      );
    }

    setDmrClips((prev) => {
      const next = [clip, ...prev];
      if (next.length > 40) {
        for (const evicted of next.slice(40)) {
          URL.revokeObjectURL(evicted.blobUrl);
        }
        return next.slice(0, 40);
      }
      return next;
    });
  }, []);

  const finalizeAllDmrRecSlots = useCallback(() => {
    for (const key of Array.from(dmrRecBuffersRef.current.keys())) {
      finalizeDmrRecSlot(key);
    }
  }, [finalizeDmrRecSlot]);

  // Auto-segment recorded DMR voice clips & expire active DMR transmissions after silence
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const [bufKey, buf] of Array.from(dmrRecBuffersRef.current.entries())) {
        if (now - buf.lastChunkMs >= 1_500) {
          finalizeDmrRecSlot(bufKey);
        }
      }
      for (const [bufKey, activeTx] of Array.from(dmrActiveTxRef.current.entries())) {
        if (now - activeTx.record.endedAtMs >= 1_600) {
          dmrActiveTxRef.current.delete(bufKey);
        }
      }
      setDmrTransmissions((prev) => {
        let changed = false;
        for (const tx of prev) {
          if (tx.active && now - tx.endedAtMs >= 1_600) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        return prev.map((tx) =>
          tx.active && now - tx.endedAtMs >= 1_600
            ? { ...tx, active: false, isSpeakingLive: false }
            : tx,
        );
      });
    }, 450);
    return () => window.clearInterval(timer);
  }, [finalizeDmrRecSlot]);

  // Revoke any remaining DMR clip object URLs on unmount
  useEffect(() => {
    return () => {
      for (const c of dmrClipsRef.current) {
        URL.revokeObjectURL(c.blobUrl);
      }
    };
  }, []);
  const tunerStateRef = useRef(tunerState);
  tunerStateRef.current = tunerState;
  const rxPosRef = useRef(rxPos);
  rxPosRef.current = rxPos;
  const regionIdRef = useRef(regionId);
  regionIdRef.current = regionId;
  const detectiveCapturingRef = useRef(detectiveCapturing);
  detectiveCapturingRef.current = detectiveCapturing;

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

  // Persist selected Region UI preference
  useEffect(() => {
    try {
      localStorage.setItem(REGION_STORAGE_KEY, regionId);
    } catch {
      // Ignore storage quota errors
    }
  }, [regionId]);

  // Persist speaker volume & mute state
  useEffect(() => {
    try {
      localStorage.setItem(
        AUDIO_STORAGE_KEY,
        JSON.stringify({ volume: radio.volume, muted: radio.muted }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [radio.volume, radio.muted]);

  // Persist VFO position (center frequency, VFO offset, mode, bandwidth) with light debounce
  useEffect(() => {
    const saveVfo = () => {
      try {
        localStorage.setItem(
          VFO_STORAGE_KEY,
          JSON.stringify({
            centerFreqHz: radioRef.current.centerFreqHz,
            vfoOffsetHz: radioRef.current.vfoOffsetHz,
            mode: radioRef.current.mode,
            bandwidthHz: radioRef.current.bandwidthHz,
          }),
        );
      } catch {
        // Ignore storage quota errors
      }
    };
    const timer = window.setTimeout(saveVfo, 200);
    window.addEventListener('pagehide', saveVfo);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', saveVfo);
    };
  }, [radio.centerFreqHz, radio.vfoOffsetHz, radio.mode, radio.bandwidthHz]);

  // Persist favourites presets
  useEffect(() => {
    saveFavouritesToStorage(favourites);
  }, [favourites]);

  // Persist DMR contacts (v2 + v1 legacy sync)
  useEffect(() => {
    saveDmrContactsToStorage(dmrContacts);
  }, [dmrContacts]);

  const activeModeMeta = useMemo(
    () => defaultDemodulatorRegistry.getMetadata(radio.mode),
    [radio.mode],
  );

  // Unified bandwidth control shared by SpectrumWaterfall AND FrequencyPanel so dragging
  // either the waterfall edges or the BW slider always moves both & updates the active DSP tap.
  const activeBandwidthKind: 'lora' | 'ism' | 'vfo' =
    activeTab === 'decoders' && loraConfig.enabled
      ? 'lora'
      : activeTab === 'decoders' && ismConfig.enabled
        ? 'ism'
        : 'vfo';

  const effectiveBandwidthHz =
    activeBandwidthKind === 'lora'
      ? loraConfig.bandwidthHz
      : activeBandwidthKind === 'ism'
        ? ismConfig.bandwidthHz
        : radio.bandwidthHz;

  const effectiveModeMeta = useMemo(() => {
    if (activeBandwidthKind === 'ism') {
      return {
        ...activeModeMeta,
        sideband: 'symmetric' as const,
        minBandwidthHz: 10_000,
        maxBandwidthHz: 200_000,
      };
    }
    if (activeBandwidthKind === 'lora') {
      return {
        ...activeModeMeta,
        sideband: 'symmetric' as const,
        minBandwidthHz: 125_000,
        maxBandwidthHz: 250_000,
      };
    }
    return activeModeMeta;
  }, [activeBandwidthKind, activeModeMeta]);

  const bandwidthLabel =
    activeBandwidthKind === 'ism'
      ? 'ISM BW'
      : activeBandwidthKind === 'lora'
        ? 'LoRa BW'
        : 'BW';

  const postToWorker = useCallback((msg: DspWorkerInbound, transfer?: Transferable[]) => {
    const w = workerRef.current;
    if (!w) return;
    if (transfer && transfer.length > 0) {
      w.postMessage(msg, transfer);
    } else {
      w.postMessage(msg);
    }
  }, []);

  const postToDecoder = useCallback((msg: DecoderWorkerInbound, transfer?: Transferable[]) => {
    const w = decoderWorkerRef.current;
    if (!w) return;
    if (transfer && transfer.length > 0) {
      w.postMessage(msg, transfer);
    } else {
      w.postMessage(msg);
    }
  }, []);

  // Initialize DSP Worker, Decoder Worker, and Audio Engine once
  useEffect(() => {
    const audio = new SdrAudioEngine();
    audio.setVolume(radioRef.current.volume);
    audio.setMuted(radioRef.current.muted);
    audioRef.current = audio;

    const decoderWorker = new Worker(new URL('./decoders/worker.ts', import.meta.url), {
      type: 'module',
    });
    decoderWorkerRef.current = decoderWorker;
    decoderWorker.postMessage({
      type: 'setDmrLogControl',
      enabled: dmrConfigRef.current.logControlPackets,
    });

    const flushPendingUiPackets = () => {
      if (pendingUiPacketsTimerRef.current !== null) {
        window.clearTimeout(pendingUiPacketsTimerRef.current);
        pendingUiPacketsTimerRef.current = null;
      }
      const batch = pendingUiPacketsRef.current;
      if (batch.length === 0) return;
      pendingUiPacketsRef.current = [];
      setDecodedPackets((prev) => [...batch, ...prev].slice(0, 1000));
      if (!consoleDismissedRef.current) {
        setConsoleOpen(true);
      }
    };

    decoderWorker.onmessage = (event: MessageEvent<DecoderWorkerOutbound>) => {
      const msg = event.data;
      if (msg.type === 'packets' && msg.packets.length > 0) {
        // Prepend newest batch ahead of any already-queued packets (matches newest-first order)
        if (pendingUiPacketsRef.current.length === 0) {
          pendingUiPacketsRef.current = [...msg.packets];
        } else {
          pendingUiPacketsRef.current = [...msg.packets, ...pendingUiPacketsRef.current];
        }
        enqueuePacketsForDb(msg.packets);
        if (pendingUiPacketsRef.current.length >= 32) {
          flushPendingUiPackets();
        } else if (pendingUiPacketsTimerRef.current === null) {
          pendingUiPacketsTimerRef.current = window.setTimeout(flushPendingUiPackets, 120);
        }
      } else if (msg.type === 'adsbAircraft') {
        setAdsbAircraft(msg.aircraft);
      } else if (msg.type === 'dmrState') {
        setDmrState(msg.state);
        // Also log encrypted or header-only active calls into transmission history
        const nowStateMs = Date.now();
        for (const slotNum of [1, 2] as const) {
          const info = slotNum === 1 ? msg.state.slot1 : msg.state.slot2;
          const k = `cc:${slotNum}`;
          const cur = dmrActiveTxRef.current.get(k);
          const isSlotLive =
            Boolean(info) &&
            info!.active &&
            info!.lastSeenMs > 0 &&
            nowStateMs - info!.lastSeenMs < 1_800 &&
            (info!.srcId !== null || info!.dstId !== null);
          if (!isSlotLive) {
            if (cur && nowStateMs - cur.record.endedAtMs >= 1_600) {
              const closedId = cur.record.id;
              dmrActiveTxRef.current.delete(k);
              setDmrTransmissions((prev) =>
                prev.map((tx) =>
                  tx.id === closedId ? { ...tx, active: false, isSpeakingLive: false } : tx,
                ),
              );
            }
            continue;
          }
          const slotSeenMs = Math.min(nowStateMs, info!.lastSeenMs);
          const sameCaller =
            cur &&
            (cur.record.srcId === info!.srcId || cur.record.srcId === null || info!.srcId === null) &&
            (cur.record.dstId === info!.dstId || cur.record.dstId === null || info!.dstId === null) &&
            slotSeenMs - cur.record.endedAtMs < 2_000;
          if (!cur || !sameCaller) {
            const supersededId = cur?.record.id ?? null;
            const newRec: DmrTransmissionRecord = {
              id: `dmr-tx-${slotSeenMs}-cc${slotNum}-${Math.random().toString(36).slice(2, 6)}`,
              startedAtMs: slotSeenMs,
              endedAtMs: slotSeenMs,
              source: 'cc',
              channelKey: 'cc',
              freqHz: msg.state.freqHz,
              lpcn: null,
              timeslot: slotNum,
              colorCode: info!.colorCode,
              srcId: info!.srcId,
              dstId: info!.dstId,
              dstIsGroup: info!.dstIsGroup,
              talkerAlias: info!.talkerAlias,
              encrypted: info!.encrypted,
              active: true,
              isSpeakingLive: false,
              clipId: null,
              snrDb: msg.state.snrDb,
            };
            dmrActiveTxRef.current.set(k, { record: newRec, lastPushMs: nowStateMs });
            setDmrTransmissions((prev) => {
              const closedPrev = prev.map((tx) =>
                tx.active &&
                (tx.id === supersededId || (tx.channelKey === 'cc' && tx.timeslot === slotNum))
                  ? { ...tx, active: false, isSpeakingLive: false }
                  : tx,
              );
              return [newRec, ...closedPrev].slice(0, 160);
            });
          } else {
            const updated: DmrTransmissionRecord = {
              ...cur.record,
              endedAtMs: Math.max(cur.record.endedAtMs, slotSeenMs),
              srcId: info!.srcId ?? cur.record.srcId,
              dstId: info!.dstId ?? cur.record.dstId,
              dstIsGroup: info!.dstId !== null ? info!.dstIsGroup : cur.record.dstIsGroup,
              talkerAlias: info!.talkerAlias ?? cur.record.talkerAlias,
              encrypted: info!.encrypted,
              active: true,
            };
            const metaChanged =
              updated.srcId !== cur.record.srcId ||
              updated.dstId !== cur.record.dstId ||
              updated.talkerAlias !== cur.record.talkerAlias ||
              updated.encrypted !== cur.record.encrypted ||
              updated.endedAtMs > cur.record.endedAtMs;
            cur.record = updated;
            if (metaChanged && nowStateMs - cur.lastPushMs >= 450) {
              cur.lastPushMs = nowStateMs;
              setDmrTransmissions((prev) =>
                prev.map((tx) => (tx.id === updated.id ? updated : tx)),
              );
            }
          }
        }
      } else if (msg.type === 'pagerState') {
        setPagerState(msg.state);
      } else if (msg.type === 'sstvStatus') {
        setSstvStatus(msg.status);
      } else if (msg.type === 'sstvRows') {
        setSstvStatus(msg.status);
        if (msg.rows.length > 0 && typeof document !== 'undefined') {
          if (!sstvCanvasRef.current) {
            sstvCanvasRef.current = document.createElement('canvas');
          }
          const canvas = sstvCanvasRef.current;
          let completedRow: SstvRowEvent | null = null;
          for (const row of msg.rows) {
            if (
              sstvActiveImageIdRef.current !== row.imageId ||
              canvas.width !== row.width ||
              canvas.height !== row.height
            ) {
              sstvActiveImageIdRef.current = row.imageId;
              canvas.width = row.width;
              canvas.height = row.height;
              const initCtx = canvas.getContext('2d');
              if (initCtx) {
                initCtx.fillStyle = '#020617';
                initCtx.fillRect(0, 0, row.width, row.height);
              }
            }
            const ctx = canvas.getContext('2d');
            if (ctx) {
              const imgData = ctx.createImageData(row.width, row.rowCount);
              imgData.data.set(row.rgba);
              ctx.putImageData(imgData, 0, row.rowIndex);
            }
            if (row.complete) completedRow = row;
          }
          setSstvLiveRevision((r) => r + 1);
          if (completedRow) {
            const dataUrl = canvas.toDataURL('image/png');
            const item: SstvGalleryItem = {
              id: completedRow.imageId,
              timestampMs: completedRow.timestampMs,
              freqHz: completedRow.freqHz,
              modeId: completedRow.modeId,
              modeName: completedRow.modeName,
              width: completedRow.width,
              height: completedRow.height,
              dataUrl,
            };
            setSstvGallery((prev) => [item, ...prev].slice(0, 12));
          }
        }
      } else if (msg.type === 'lrptUpdate') {
        setLrptState(msg.state);
        if (msg.strips.length > 0 && typeof document !== 'undefined') {
          if (!lrptCanvasRef.current) {
            lrptCanvasRef.current = document.createElement('canvas');
            lrptCanvasRef.current.width = LRPT_SWATH_WIDTH;
            lrptCanvasRef.current.height = 0;
          }
          const canvas = lrptCanvasRef.current;
          const stored = lrptStripsRef.current;
          for (const strip of msg.strips) {
            // Reset canvas cleanly if a new pass started at stripIndex 0
            if (strip.stripIndex === 0 && stored.length > 0) {
              stored.length = 0;
              canvas.height = 0;
            }
            stored.push(strip);
            if (stored.length > 512) stored.shift();
          }
          const targetH = stored.length * 8;
          canvas.width = LRPT_SWATH_WIDTH;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            const compMode = lrptConfigRef.current.compositeMode;
            for (let i = 0; i < stored.length; i++) {
              const s = stored[i];
              const rgba = compositeLrptStrip(s.ch64, s.ch65, s.ch66, s.ch68, compMode);
              const imgData = ctx.createImageData(LRPT_SWATH_WIDTH, 8);
              imgData.data.set(rgba);
              ctx.putImageData(imgData, 0, i * 8);
            }
          }
          setLrptLiveRevision((r) => r + 1);
        }
      } else if (msg.type === 'dmrAudio') {
        const slot = msg.timeslot;
        const channelKey = msg.channelKey || (msg.fromTrafficTap ? `f:${Math.round(msg.freqHz / 500) * 500}` : 'cc');
        const bufKey = `${channelKey}:${slot}`;
        const now = Date.now();

        // Track live transmission history per independent (channelKey, timeslot)
        const trafficMeta =
          dmrTier3TrafficsRef.current.find((t) => t.channelKey === channelKey) ?? null;
        let activeTxEntry = dmrActiveTxRef.current.get(bufKey);
        const sameTx =
          activeTxEntry &&
          now - activeTxEntry.record.endedAtMs < 1_800 &&
          (activeTxEntry.record.srcId === null ||
            msg.srcId === null ||
            activeTxEntry.record.srcId === msg.srcId) &&
          (activeTxEntry.record.dstId === null ||
            msg.dstId === null ||
            activeTxEntry.record.dstId === msg.dstId);

        if (!activeTxEntry || !sameTx) {
          const supersededId = activeTxEntry?.record.id ?? null;
          const newRec: DmrTransmissionRecord = {
            id: `dmr-tx-${now}-${bufKey.replace(/[^a-z0-9]/gi, '')}-${Math.random().toString(36).slice(2, 6)}`,
            startedAtMs: now,
            endedAtMs: now + 60,
            source: msg.fromTrafficTap || channelKey !== 'cc' ? 'traffic' : 'cc',
            channelKey,
            siteLabel: msg.siteLabel ?? trafficMeta?.siteLabel ?? null,
            freqHz: msg.freqHz,
            lpcn: msg.lpcn ?? trafficMeta?.lpcn ?? null,
            timeslot: slot,
            colorCode: msg.colorCode,
            srcId: msg.srcId ?? trafficMeta?.srcId ?? null,
            dstId: msg.dstId ?? trafficMeta?.dstId ?? null,
            dstIsGroup: msg.dstId !== null ? msg.dstIsGroup : trafficMeta?.dstIsGroup ?? true,
            talkerAlias: msg.talkerAlias,
            encrypted: false,
            active: true,
            isSpeakingLive: msg.playLive,
            clipId: null,
            snrDb: 0,
          };
          activeTxEntry = { record: newRec, lastPushMs: now };
          dmrActiveTxRef.current.set(bufKey, activeTxEntry);
          setDmrTransmissions((prev) => {
            const closedPrev = prev.map((tx) =>
              tx.active &&
              (tx.id === supersededId || (tx.channelKey === channelKey && tx.timeslot === slot))
                ? { ...tx, active: false, isSpeakingLive: false }
                : tx,
            );
            return [newRec, ...closedPrev].slice(0, 160);
          });
        } else {
          const prevRec = activeTxEntry.record;
          const nextRec: DmrTransmissionRecord = {
            ...prevRec,
            endedAtMs: now + 60,
            colorCode: msg.colorCode,
            freqHz: msg.freqHz,
            siteLabel: msg.siteLabel ?? prevRec.siteLabel ?? trafficMeta?.siteLabel ?? null,
            lpcn: msg.lpcn ?? prevRec.lpcn ?? trafficMeta?.lpcn ?? null,
            srcId: msg.srcId ?? prevRec.srcId,
            dstId: msg.dstId ?? prevRec.dstId,
            dstIsGroup: msg.dstId !== null ? msg.dstIsGroup : prevRec.dstIsGroup,
            talkerAlias: msg.talkerAlias ?? prevRec.talkerAlias,
            active: true,
            isSpeakingLive: msg.playLive,
          };
          const metaChanged =
            nextRec.srcId !== prevRec.srcId ||
            nextRec.dstId !== prevRec.dstId ||
            nextRec.talkerAlias !== prevRec.talkerAlias ||
            nextRec.isSpeakingLive !== prevRec.isSpeakingLive;
          activeTxEntry.record = nextRec;
          if (metaChanged || now - activeTxEntry.lastPushMs >= 450) {
            activeTxEntry.lastPushMs = now;
            setDmrTransmissions((prev) =>
              prev.map((tx) => (tx.id === nextRec.id ? nextRec : tx)),
            );
          }
        }

        // Record BEFORE transferring msg.samples.buffer to the AudioWorklet (transfer detaches the buffer!)
        if (dmrRecordingRef.current) {
          let active = dmrRecBuffersRef.current.get(bufKey);
          if (!active) {
            active = {
              chunks: [],
              totalSamples: 0,
              sampleRateHz: msg.sampleRateHz,
              startedAtMs: now,
              lastChunkMs: now,
              timeslot: slot,
              colorCode: msg.colorCode,
              freqHz: msg.freqHz,
              srcId: msg.srcId ?? activeTxEntry.record.srcId,
              dstId: msg.dstId ?? activeTxEntry.record.dstId,
              dstIsGroup: msg.dstId !== null ? msg.dstIsGroup : activeTxEntry.record.dstIsGroup,
              talkerAlias: msg.talkerAlias ?? activeTxEntry.record.talkerAlias,
              txId: activeTxEntry.record.id,
            };
            dmrRecBuffersRef.current.set(bufKey, active);
          }
          // Copy samples so recording buffer stays independent of live audio consumption
          active.chunks.push(new Float32Array(msg.samples));
          active.totalSamples += msg.samples.length;
          active.lastChunkMs = now;
          active.colorCode = msg.colorCode;
          active.freqHz = msg.freqHz;
          if (msg.srcId !== null) active.srcId = msg.srcId;
          if (msg.dstId !== null) {
            active.dstId = msg.dstId;
            active.dstIsGroup = msg.dstIsGroup;
          }
          if (msg.talkerAlias) active.talkerAlias = msg.talkerAlias;

          // Cap individual clip length at 60 seconds
          if (active.totalSamples >= active.sampleRateHz * 60) {
            finalizeDmrRecSlot(bufKey);
          }
        }
        if (trafficMeta) {
          trafficMeta.lastActivityMs = now;
        }
        if (msg.playLive) {
          if (
            lastLiveDmrSpeakerKeyRef.current !== null &&
            lastLiveDmrSpeakerKeyRef.current !== bufKey
          ) {
            audio.clearBuffer();
          }
          lastLiveDmrSpeakerKeyRef.current = bufKey;
          pushDmrWaveChunk(dmrLiveWaveRef.current, msg.samples);
          if (isDjModeRef.current && djEngineRef.current) {
            const curR = radioRef.current;
            djEngineRef.current.pushLiveRadioSamples(
              msg.samples,
              curR.centerFreqHz + curR.vfoOffsetHz,
              'DMR',
            );
          } else {
            audio.pushStereoSamples(msg.samples, msg.samples);
          }
        }
      } else if (msg.type === 'dmrCallEnded') {
        const channelKey = msg.channelKey || (msg.fromTrafficTap ? 'f:0' : 'cc');
        const bufKey = `${channelKey}:${msg.timeslot}`;
        if (dmrRecordingRef.current) {
          finalizeDmrRecSlot(bufKey);
        }
        const endedTx = dmrActiveTxRef.current.get(bufKey);
        if (endedTx) {
          const closedId = endedTx.record.id;
          dmrActiveTxRef.current.delete(bufKey);
          setDmrTransmissions((prev) =>
            prev.map((tx) =>
              tx.id === closedId
                ? { ...tx, active: false, isSpeakingLive: false, endedAtMs: Date.now() }
                : tx,
            ),
          );
        }
        if (lastLiveDmrSpeakerKeyRef.current === bufKey) {
          audio.clearBuffer();
          lastLiveDmrSpeakerKeyRef.current = null;
        }
        // Keep auto-followed traffic taps alive across brief PTT pauses between replies;
        // they release cleanly via P_CLEAR or the 3.5 s per-channel hang timer.
      } else if (msg.type === 'dabEnsemble') {
        setDabEnsemble(msg.ensemble);
      } else if (msg.type === 'dabAudioStatus') {
        setDabAudioStatus(msg.status.playingSid ? msg.status : null);
      } else if (msg.type === 'dabAudio') {
        if (isDjModeRef.current && djEngineRef.current) {
          const mono = new Float32Array(msg.left.length);
          for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (msg.left[i] + msg.right[i]);
          const curR = radioRef.current;
          djEngineRef.current.pushLiveRadioSamples(
            mono,
            curR.centerFreqHz + curR.vfoOffsetHz,
            'DAB',
          );
        } else {
          audio.pushStereoSamples(msg.left, msg.right);
        }
      } else if (msg.type === 'burstEvaluated') {
        setBurstLogs((prev) => [msg.diagnostic, ...prev].slice(0, 50));
      } else if (msg.type === 'signalReport') {
        setDetectiveReport(msg.report);
        setDetectiveAnalyzing(false);
        setDetectiveError(null);
        const pendingSweepPeakId = sweepIdPeakIdRef.current;
        if (pendingSweepPeakId) {
          setSweepIdentifiedReports((prev) => ({ ...prev, [pendingSweepPeakId]: msg.report }));
          if (sweepIdOpenModalRef.current) {
            setSweepIdModalPeakId(pendingSweepPeakId);
          }
          setSweepIdPeakId(null);
          setSweepIdTuning(false);
          const resolver = sweepIdReportResolverRef.current;
          sweepIdReportResolverRef.current = null;
          resolver?.(msg.report);
        }
      } else if (msg.type === 'tetraState') {
        setTetraState(msg.state);
      } else if (msg.type === 'mpt1327State') {
        setMpt1327State(msg.state);
      } else if (msg.type === 'vdl2State') {
        setVdl2State(msg.state);
      } else if (msg.type === 'aprsState') {
        setAprsState(msg.state);
      } else if (msg.type === 'tpmsState') {
        setTpmsState(msg.state);
      } else if (msg.type === 'geoState') {
        setGeoState(msg.state);
      } else if (msg.type === 'gsmState') {
        setGsmState(msg.state);
      } else if (msg.type === 'lteState') {
        setLteState(msg.state);
      }
    };

    decoderWorker.postMessage({
      type: 'config',
      lora: loraConfigRef.current,
      ism: ismConfigRef.current,
      tpms: tpmsConfigRef.current,
      geo: geoConfigRef.current,
    } satisfies DecoderWorkerInbound);
    if (rxPosRef.current) {
      decoderWorker.postMessage({
        type: 'setRefPos',
        pos: rxPosRef.current,
      } satisfies DecoderWorkerInbound);
    }

    const worker = new Worker(new URL('./dsp/worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<DspWorkerOutbound>) => {
      const msg = event.data;
      if (msg.type === 'spectrum') {
        latestSpectrumRef.current = msg.bins;
        spectrumVersionRef.current++;
        if (sweepFftListenerRef.current) {
          sweepFftListenerRef.current(msg.bins);
        }
      } else if (msg.type === 'monitorUpdate') {
        const { evaluation, jumped, parallelActiveChannelIds } = msg;
        if (jumped) {
          setRadio((prev) => ({
            ...prev,
            vfoOffsetHz: jumped.vfoOffsetHz,
            mode: jumped.mode,
            bandwidthHz: jumped.bandwidthHz,
          }));
          if (jumped.replayedMs > 0) {
            setLastMonitorReplayedMs(jumped.replayedMs);
          }
        }
        setActiveMonitorId(evaluation.activeChannelId);
        setActiveMonitorPeak(evaluation.activePeak);
        setStrongestVisiblePeak(evaluation.strongestVisiblePeak);
        setMonitorReadings(evaluation.readings);
        setParallelMonitorIds(parallelActiveChannelIds ?? []);
      } else if (msg.type === 'audio') {
        if (radioRef.current.demodPlaying) {
          if (isDjModeRef.current && djEngineRef.current) {
            const curR = radioRef.current;
            djEngineRef.current.pushLiveRadioSamples(
              msg.samples,
              curR.centerFreqHz + curR.vfoOffsetHz,
              curR.mode,
            );
          } else {
            audio.pushSamples(msg.samples);
          }
        }
      } else if (msg.type === 'burst') {
        setBurstsDetected((n) => n + 1);
        // Retain copy for optional JSON export while forwarding zero-copy buffer to Decoder Worker
        const burst = msg.burst;
        const retainedCopy: IqBurstCapture = {
          ...burst,
          iq: new Float32Array(burst.iq),
        };
        const map = savedBurstsRef.current;
        map.set(burst.id, retainedCopy);
        setLastBurstId(burst.id);
        if (map.size > MAX_SAVED_BURSTS) {
          const oldestKey = map.keys().next().value;
          if (oldestKey) map.delete(oldestKey);
        }
        decoderWorker.postMessage({ type: 'burst', burst } satisfies DecoderWorkerInbound, [
          burst.iq.buffer,
        ]);
      } else if (msg.type === 'adsbFrames' && msg.frames.length > 0) {
        decoderWorker.postMessage({
          type: 'adsbFrames',
          frames: msg.frames,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'acarsFrames' && msg.frames.length > 0) {
        decoderWorker.postMessage({
          type: 'acarsFrames',
          frames: msg.frames,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'vdl2Frames' && msg.frames.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'vdl2Frames',
            frames: msg.frames,
            activeChannelsHz: msg.activeChannelsHz,
          } satisfies DecoderWorkerInbound,
          msg.frames.map((f) => f.avlcBytes.buffer),
        );
      } else if (msg.type === 'aprsFrames' && msg.frames.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'aprsFrames',
            frames: msg.frames,
          } satisfies DecoderWorkerInbound,
          msg.frames.map((f) => f.ax25Bytes.buffer),
        );
      } else if (msg.type === 'tpmsBursts' && msg.bursts.length > 0) {
        decoderWorker.postMessage({
          type: 'tpmsBursts',
          bursts: msg.bursts,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'geoFrames' && msg.frames.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'geoFrames',
            frames: msg.frames,
          } satisfies DecoderWorkerInbound,
          msg.frames.map((f) => f.payloadBytes.buffer),
        );
      } else if (msg.type === 'gsmBursts' && msg.bursts.length > 0) {
        const gsmTransfers: Transferable[] = [];
        for (const b of msg.bursts) {
          if (b.softBits) gsmTransfers.push(b.softBits.buffer);
        }
        decoderWorker.postMessage(
          {
            type: 'gsmBursts',
            bursts: msg.bursts,
          } satisfies DecoderWorkerInbound,
          gsmTransfers,
        );
      } else if (msg.type === 'lteDetections' && msg.detections.length > 0) {
        const lteTransfers: Transferable[] = [];
        for (const d of msg.detections) {
          if (d.pbchSoftBits) lteTransfers.push(d.pbchSoftBits.buffer);
          if (d.npbchSubblocks) {
            for (const sb of d.npbchSubblocks) lteTransfers.push(sb.buffer);
          }
          if (d.nbSf4Frames) {
            for (const sf of d.nbSf4Frames) lteTransfers.push(sf.buffer);
          }
          if (d.nbSf4FrameOffsets) lteTransfers.push(d.nbSf4FrameOffsets.buffer);
        }
        decoderWorker.postMessage(
          {
            type: 'lteDetections',
            detections: msg.detections,
          } satisfies DecoderWorkerInbound,
          lteTransfers,
        );
      } else if (msg.type === 'ismBursts' && msg.bursts.length > 0) {
        decoderWorker.postMessage({
          type: 'ismBursts',
          bursts: msg.bursts,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'dmrBursts' && msg.bursts.length > 0) {
        decoderWorker.postMessage({
          type: 'dmrBursts',
          bursts: msg.bursts,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'dmrTrafficBursts' && msg.bursts.length > 0) {
        if (dmrTier3TrafficsRef.current.length > 0) {
          const nowAct = Date.now();
          for (const b of msg.bursts) {
            const key = b.channelKey ?? `f:${Math.round(b.freqHz / 500) * 500}`;
            const hit = dmrTier3TrafficsRef.current.find((t) => t.channelKey === key);
            if (hit) hit.lastActivityMs = nowAct;
          }
        }
        decoderWorker.postMessage({
          type: 'dmrTrafficBursts',
          bursts: msg.bursts,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'tetraBursts' && msg.bursts.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'tetraBursts',
            bursts: msg.bursts,
          } satisfies DecoderWorkerInbound,
          msg.bursts.map((b) => b.softBits.buffer),
        );
      } else if (msg.type === 'mpt1327Frames' && msg.frames.length > 0) {
        decoderWorker.postMessage({
          type: 'mpt1327Frames',
          frames: msg.frames,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'pagerEvents' && msg.events.length > 0) {
        decoderWorker.postMessage({
          type: 'pagerEvents',
          events: msg.events,
        } satisfies DecoderWorkerInbound);
      } else if (msg.type === 'sstvAudio' && msg.samples.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'sstvAudio',
            samples: msg.samples,
            sampleRateHz: msg.sampleRateHz,
            freqHz: msg.freqHz,
          } satisfies DecoderWorkerInbound,
          [msg.samples.buffer],
        );
      } else if (msg.type === 'lrptSoftBits' && msg.softBits.length > 0) {
        decoderWorker.postMessage(
          {
            type: 'lrptSoftBits',
            softBits: msg.softBits,
            snrDb: msg.snrDb,
            cfoHz: msg.cfoHz,
            locked: msg.locked,
            constellation: msg.constellation,
            freqHz: msg.freqHz,
          } satisfies DecoderWorkerInbound,
          [msg.softBits.buffer, msg.constellation.buffer],
        );
      } else if (msg.type === 'dabFic') {
        const transfers: Transferable[] = [
          ...msg.blocks.map((b) => b.softBits.buffer),
          ...msg.mscCifs.map((c) => c.softBits.buffer),
        ];
        decoderWorker.postMessage(
          {
            type: 'dabFic',
            blocks: msg.blocks,
            mscCifs: msg.mscCifs,
            tiiTransmitters: msg.tiiTransmitters,
            freqHz: msg.freqHz,
            synced: msg.synced,
            snrDb: msg.snrDb,
            cfoHz: msg.cfoHz,
          } satisfies DecoderWorkerInbound,
          transfers,
        );
      } else if (msg.type === 'tempestFrame') {
        setTempestFrame(msg.frame);
      } else if (msg.type === 'radiometer') {
        const snap = msg.snapshot;
        setRadiometerSnapshot(snap);
        const as = astroStateRef.current;
        if (snap.sliceComplete && as.scanRecording) {
          const presetObj =
            ASTRO_PRESETS.find((p) => p.id === as.presetId) ?? ASTRO_PRESETS[0];
          const restHz =
            as.presetId === 'custom'
              ? (() => {
                  const v = Number.parseFloat(as.customRestMHz);
                  return Number.isFinite(v) && v > 1 ? v * 1_000_000 : HI_REST_FREQ_HZ;
                })()
              : presetObj.restFreqHz;
          const src = sourceRef.current;
          const utcMs =
            src instanceof SyntheticIqSource && as.simEnabled
              ? src.getAstroSimUtcMs()
              : Date.now();
          const lat = as.rxPos?.lat ?? 51.5;
          const lon = as.rxPos?.lon ?? -0.1;
          const pointing = computeSkyPointing(as.dishElDeg, as.dishAzDeg, lat, lon, utcMs);
          const velSpan = presetObj.velocitySpanKmS || 180;
          const { profile, peakDb, peakVelKmS } = resampleSpectrumToVelocityProfile(
            snap.calibratedDb,
            snap.centerFreqHz,
            snap.sampleRateHz,
            restHz,
            pointing.vLsrCorrKmS,
            velSpan,
          );
          const slice: AstroScanSlice = {
            id: astroSliceIdRef.current++,
            utcMs,
            pointing,
            velProfileDb: profile,
            velSpanKmS: velSpan,
            continuumDb: snap.continuumDb,
            continuumKelvin: snap.continuumKelvin,
            peakDb,
            peakVelKmS,
            frames: snap.framesIntegrated,
          };
          setAstroScanSlices((prev) =>
            prev.length >= 720 ? [...prev.slice(prev.length - 719), slice] : [...prev, slice],
          );
        }
      } else if (msg.type === 'iqRecordingStatus') {
        if (detectiveCapturingRef.current) {
          setDetectiveElapsedSec(msg.elapsedSec);
          if (!msg.recording) setDetectiveCapturing(false);
        } else {
          setIqRecording(msg.recording);
          setIqRecordElapsedSec(msg.elapsedSec);
          if (!msg.recording) {
            setSweepIqRecPeakId(null);
            setSweepIqRecTuning(false);
          }
        }
      } else if (msg.type === 'iqRecordingReady') {
        const rec = msg.recording;
        if (msg.purpose === 'analyze') {
          setDetectiveCapturing(false);
          setDetectiveAnalyzing(true);
          decoderWorker.postMessage(
            {
              type: 'analyzeSignal',
              samplesI16: rec.samplesI16,
              sampleRateHz: rec.sampleRateHz,
              tunedFreqHz: rec.tunedFreqHz,
              regionId: regionIdRef.current,
            } satisfies DecoderWorkerInbound,
            [rec.samplesI16.buffer],
          );
        } else {
          const wavBuf = encodeIqWav(rec);
          const blob = new Blob([wavBuf], { type: 'audio/wav' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          const freqMhz = (rec.tunedFreqHz / 1_000_000).toFixed(3);
          a.href = url;
          a.download = `websdr-iq-${freqMhz}MHz-${rec.sampleRateHz}Hz.wav`;
          a.click();
          URL.revokeObjectURL(url);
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
    const l = loraConfigRef.current;
    const a = adsbConfigRef.current;
    const ac = acarsConfigRef.current;
    const ism = ismConfigRef.current;
    const dab = dabConfigRef.current;
    worker.postMessage({
      type: 'init',
      config: {
        centerFreqHz: r.centerFreqHz,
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
        loraDecoderEnabled: l.enabled,
        loraBandwidthHz: l.bandwidthHz,
        loraBurstThresholdDb: l.burstThresholdDb,
        adsbDecoderEnabled: a.enabled,
        adsbIncludeDf11: a.includeDf11,
        adsbMinSnrDb: a.minSnrDb,
        acarsDecoderEnabled: ac.enabled,
        acarsChannelsHz: ac.channelsHz,
        vdl2DecoderEnabled: vdl2ConfigRef.current.enabled,
        vdl2ChannelsHz: vdl2ConfigRef.current.channelsHz,
        aprsDecoderEnabled: aprsConfigRef.current.enabled,
        tpmsDecoderEnabled: tpmsConfigRef.current.enabled,
        geoDecoderEnabled: geoConfigRef.current.enabled,
        ismDecoderEnabled: ism.enabled,
        ismBandwidthHz: ism.bandwidthHz,
        ismThresholdDb: ism.thresholdDb,
        dabDecoderEnabled: dab.enabled,
        dmrDecoderEnabled: dmrConfigRef.current.enabled,
        tetraDecoderEnabled: tetraConfigRef.current.enabled,
        mpt1327DecoderEnabled: mpt1327ConfigRef.current.enabled,
        pagerDecoderEnabled: pagerConfigRef.current.enabled,
        pagerPocsagEnabled: pagerConfigRef.current.pocsagEnabled,
        pagerFlexEnabled: pagerConfigRef.current.flexEnabled,
        sstvDecoderEnabled: sstvConfigRef.current.enabled,
        lrptDecoderEnabled: lrptConfigRef.current.enabled,
        lrptModMode: lrptConfigRef.current.modMode,
        gsmDecoderEnabled: gsmConfigRef.current.enabled,
        lteDecoderEnabled: lteConfigRef.current.enabled,
        lteDecoderMode: lteConfigRef.current.mode,
      },
    } satisfies DspWorkerInbound);

    // Seed in-worker Auto-Monitor state right after worker init
    const initVis = computeVisibleSpanNorm(
      displayRef.current.zoom,
      displayRef.current.panNormalized,
    );
    worker.postMessage({
      type: 'setMonitor',
      channels: monitorChannelsRef.current,
      config: monitorConfigRef.current,
      viewStartNorm: initVis.viewStartNorm,
      viewEndNorm: initVis.viewEndNorm,
    } satisfies DspWorkerInbound);

    return () => {
      if (pendingUiPacketsTimerRef.current !== null) {
        window.clearTimeout(pendingUiPacketsTimerRef.current);
        pendingUiPacketsTimerRef.current = null;
      }
      pendingUiPacketsRef.current = [];
      void sourceRef.current?.close();
      sourceRef.current = null;
      worker.terminate();
      workerRef.current = null;
      decoderWorker.terminate();
      decoderWorkerRef.current = null;
      void audio.dispose();
      audioRef.current = null;
      void toneEngineRef.current?.dispose();
      toneEngineRef.current = null;
    };
  }, []);

  // Keep in-worker Auto-Monitor synced with channels, settings, and zoomed visible span
  useEffect(() => {
    const { viewStartNorm, viewEndNorm } = computeVisibleSpanNorm(
      display.zoom,
      display.panNormalized,
    );
    postToWorker({
      type: 'setMonitor',
      channels: monitorChannels,
      config: monitorConfig,
      viewStartNorm,
      viewEndNorm,
    });
    if (
      !monitorConfig.parallelDecode ||
      (monitorConfig.mode ?? 'channels') !== 'channels' ||
      monitorChannels.length === 0
    ) {
      setParallelMonitorIds([]);
    }
  }, [monitorChannels, monitorConfig, display.zoom, display.panNormalized, postToWorker]);

  const disconnectCurrent = useCallback(async () => {
    sweepAbortRef.current = true;
    sweepFftListenerRef.current = null;
    sweepIqRecTokenRef.current += 1;
    setSweepIqRecPeakId(null);
    setSweepIqRecTuning(false);
    sweepBulkIdRunningRef.current = false;
    sweepIdTokenRef.current += 1;
    if (sweepIdReportResolverRef.current) {
      const r = sweepIdReportResolverRef.current;
      sweepIdReportResolverRef.current = null;
      r(null);
    }
    setSweepBulkIdStatus({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
    setSweepIdPeakId(null);
    setSweepIdTuning(false);
    const src = sourceRef.current;
    sourceRef.current = null;
    if (src) {
      await src.close();
    }
    audioRef.current?.clearBuffer();
    setDeviceInfo(null);
    setRemoteRole(null);
    setRemoteRoomId(null);
    setRemoteListenKey(null);
    setRemoteReaderCount(0);
    setRemoteShareModalOpen(false);
    setRemoteLinkStats(null);
    setIqRecording(false);
    setIqRecordElapsedSec(0);
    setDetectiveCapturing(false);
    setDetectiveElapsedSec(0);
    toneEngineRef.current?.stop();
    setTunerState((prev) => (prev.toneEnabled ? { ...prev, toneEnabled: false } : prev));
    setTunerMeasurement(null);
    setTunerHistoryDb([]);
    tunerTrackerRef.current.reset();
    setTelemetry((prev) => ({ ...prev, samplesPerSecond: 0 }));
    setParallelMonitorIds([]);
    postToWorker({ type: 'reset' });
  }, [postToWorker]);

  // Sonic Antenna Tuner measurement & pitch-tracking loop (runs only while Tune tab or Tone is active)
  const tunerActive = deviceInfo !== null && (activeTab === 'tune' || tunerState.toneEnabled);
  const tunedFreqHz = radio.centerFreqHz + radio.vfoOffsetHz;
  const lastTunedFreqForTunerRef = useRef(tunedFreqHz);

  useEffect(() => {
    if (Math.abs(tunedFreqHz - lastTunedFreqForTunerRef.current) > 10_000) {
      lastTunedFreqForTunerRef.current = tunedFreqHz;
      tunerTrackerRef.current.reset();
      setTunerHistoryDb([]);
    }
  }, [tunedFreqHz]);

  useEffect(() => {
    if (!tunerActive) return;

    const timer = window.setInterval(() => {
      const bins = latestSpectrumRef.current;
      if (!bins || bins.length === 0) return;

      const r = radioRef.current;
      const t = tunerStateRef.current;
      const meta = defaultDemodulatorRegistry.getMetadata(r.mode);
      const { signalPowerDb, noiseFloorDb, snrDb } = measureSpectrumVfo(
        bins,
        r.sampleRateHz,
        r.vfoOffsetHz,
        effectiveBandwidthHz,
        effectiveModeMeta.sideband ?? meta.sideband,
      );

      const now = performance.now();
      const m = tunerTrackerRef.current.update({
        signalPowerDb,
        noiseFloorDb,
        snrDb,
        metric: t.metric,
        response: t.response,
        halfSpanDb: t.halfSpanDb,
        nowMs: now,
      });

      setTunerMeasurement(m);

      if (t.toneEnabled && toneEngineRef.current?.isRunning) {
        toneEngineRef.current.setFrequency(m.toneFreqHz);
        if (m.isNewPeak && t.peakChime) {
          toneEngineRef.current.playPeakChime();
        }
      }

      if (now - lastHistoryPushMsRef.current >= 150) {
        lastHistoryPushMsRef.current = now;
        setTunerHistoryDb((prev) => {
          const next = prev.length >= 100 ? prev.slice(prev.length - 99) : prev.slice();
          next.push(m.smoothedDb);
          return next;
        });
      }
    }, 50);

    return () => window.clearInterval(timer);
  }, [tunerActive, effectiveBandwidthHz, effectiveModeMeta.sideband]);

  const handleUpdateTunerState = useCallback((partial: Partial<AntennaTunerState>) => {
    setTunerState((prev) => {
      const next = { ...prev, ...partial };
      if (partial.toneVolume !== undefined) {
        toneEngineRef.current?.setVolume(partial.toneVolume);
      }
      if (partial.metric !== undefined && partial.metric !== prev.metric) {
        tunerTrackerRef.current.reset();
        setTunerHistoryDb([]);
      }
      return next;
    });
  }, []);

  const handleToggleTunerTone = useCallback(async () => {
    const currentlyOn = tunerStateRef.current.toneEnabled;
    if (currentlyOn) {
      toneEngineRef.current?.stop();
      setTunerState((prev) => ({ ...prev, toneEnabled: false }));
      // Restore radio audio mute state cleanly
      audioRef.current?.setMuted(radioRef.current.muted);
    } else {
      if (!toneEngineRef.current) {
        toneEngineRef.current = new AlignmentToneEngine();
      }
      // Lock current signal as 0 dB baseline & reset peak for a clean hands-free alignment pass
      tunerTrackerRef.current.setBaselineToCurrent();
      tunerTrackerRef.current.resetPeak();
      toneEngineRef.current.setVolume(tunerStateRef.current.toneVolume);
      // Auto-mute radio demod static while alignment tone is active
      audioRef.current?.setMuted(true);
      await toneEngineRef.current.start(520);
      setTunerState((prev) => ({ ...prev, toneEnabled: true }));
    }
  }, []);

  const handleSetTunerBaseline = useCallback(() => {
    tunerTrackerRef.current.setBaselineToCurrent();
  }, []);

  const handleResetTunerPeak = useCallback(() => {
    tunerTrackerRef.current.resetPeak();
  }, []);

  const handleToggleIqRecord = useCallback(() => {
    if (iqRecording) {
      postToWorker({ type: 'stopIqRecord' });
    } else {
      setDetectiveCapturing(false);
      setIqRecording(true);
      setIqRecordElapsedSec(0);
      postToWorker({ type: 'startIqRecord', maxDurationSec: 5, purpose: 'download' });
    }
  }, [iqRecording, postToWorker]);

  const handleStartSignalAnalyze = useCallback(() => {
    setDetectiveError(null);
    setDetectiveAnalyzing(false);
    setDetectiveCapturing(true);
    setDetectiveElapsedSec(0);
    setIqRecording(false);
    postToWorker({ type: 'startIqRecord', maxDurationSec: 2.5, purpose: 'analyze' });
  }, [postToWorker]);

  const handleAnalyzeWavFile = useCallback(
    async (file: File) => {
      setDetectiveError(null);
      setDetectiveAnalyzing(true);
      try {
        const buf = await file.arrayBuffer();
        const parsed = parseIqWavBuffer(buf, file.name);
        const fallbackFreq = radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
        postToDecoder(
          {
            type: 'analyzeSignal',
            samplesI16: parsed.samplesI16,
            sampleRateHz: parsed.sampleRateHz,
            tunedFreqHz: parsed.tunedFreqHz ?? fallbackFreq,
            regionId: regionIdRef.current,
          },
          [parsed.samplesI16.buffer],
        );
      } catch (err) {
        setDetectiveAnalyzing(false);
        setDetectiveError(
          err instanceof Error ? err.message : `Failed to parse WAV: ${String(err)}`,
        );
      }
    },
    [postToDecoder],
  );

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
    async (source: IQSource, remoteInitialHw?: RemoteHardwareState) => {
      await disconnectCurrent();
      sourceRef.current = source;

      let audioSampleRateHz = 48_000;
      try {
        if (audioRef.current && radioRef.current.demodPlaying) {
          audioSampleRateHz = await audioRef.current.ensureStarted();
          audioRef.current.setVolume(radioRef.current.volume);
          audioRef.current.setMuted(radioRef.current.muted);
        }
      } catch {
        // Non-fatal
      }

      if (source.info.source === 'webrtc' && remoteInitialHw) {
        if (source instanceof WebRtcIqSource || source instanceof LanWsIqSource) {
          setRemoteRole(source.role);
          setRemoteRoomId(source.roomId);
          setRemoteListenKey(source.listenKey);
          setRemoteReaderCount(source.readerCount);
        }
        setRadio((prev) => ({
          ...prev,
          centerFreqHz: remoteInitialHw.centerFreqHz,
          vfoOffsetHz: 0,
          sampleRateHz: remoteInitialHw.sampleRateHz,
          gainTenthsDb: remoteInitialHw.gainTenthsDb,
          autoGain: remoteInitialHw.autoGain,
          ppmCorrection: remoteInitialHw.ppmCorrection,
          directSampling: remoteInitialHw.directSampling,
          biasTee: remoteInitialHw.biasTee,
        }));
        setDeviceInfo(source.info);
        setClearSignal((n) => n + 1);
        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: remoteInitialHw.centerFreqHz,
            vfoOffsetHz: 0,
            sampleRateHz: remoteInitialHw.sampleRateHz,
            audioSampleRateHz,
          },
        });
      } else {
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
            centerFreqHz: r.centerFreqHz,
            sampleRateHz: actualRate,
            audioSampleRateHz,
          },
        });
      }

      await source.startStreaming(
        (chunk) => {
          if (source.info.source !== 'webrtc') {
            webrtcHostRef.current?.broadcastIq(chunk);
          }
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

  // Keep DSP worker radiometer enabled whenever Astronomy view is open or a drift-scan is recording
  const radiometerShouldRun = viewMode === 'astronomy' || astroScanRecording;
  useEffect(() => {
    setRadiometerConfig((prev) =>
      prev.enabled === radiometerShouldRun ? prev : { ...prev, enabled: radiometerShouldRun },
    );
    postToWorker({
      type: 'setRadiometer',
      partial: {
        enabled: radiometerShouldRun,
        integrationSec: radiometerConfig.integrationSec,
        polyFlatten: radiometerConfig.polyFlatten,
        tSysKelvin: radiometerConfig.tSysKelvin,
      },
    });
  }, [
    radiometerShouldRun,
    radiometerConfig.integrationSec,
    radiometerConfig.polyFlatten,
    radiometerConfig.tSysKelvin,
    postToWorker,
  ]);

  const handleUpdateRadiometer = useCallback(
    (partial: Partial<RadiometerConfig>) => {
      setRadiometerConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({ type: 'setRadiometer', partial: next });
        return next;
      });
    },
    [postToWorker],
  );

  const handleUpdateAstroSim = useCallback(
    (partial: Partial<AstroSimConfig>) => {
      setAstroSimConfig((prev) => {
        const next: AstroSimConfig = {
          ...prev,
          ...partial,
          latDeg: rxPos?.lat ?? prev.latDeg,
          lonDeg: rxPos?.lon ?? prev.lonDeg,
        };
        if (sourceRef.current instanceof SyntheticIqSource) {
          sourceRef.current.setAstroSimConfig(next);
        }
        return next;
      });
    },
    [rxPos],
  );

  const handleChangeAstroDishPointing = useCallback((azDeg: number, elDeg: number) => {
    const clampedAz = ((azDeg % 360) + 360) % 360;
    const clampedEl = Math.max(0, Math.min(90, elDeg));
    setAstroDishAzDeg(clampedAz);
    setAstroDishElDeg(clampedEl);
    setAstroSimConfig((prev) => {
      const next = { ...prev, azDeg: clampedAz, elDeg: clampedEl };
      if (sourceRef.current instanceof SyntheticIqSource) {
        sourceRef.current.setAstroSimConfig(next);
      }
      return next;
    });
  }, []);

  const handleTuneAstroPreset = useCallback(
    async (presetId: AstroPresetId, targetCenterHz: number) => {
      setAstroPresetId(presetId);
      const simMode: 'hi21' | 'continuum' = presetId === 'continuum' ? 'continuum' : 'hi21';
      handleUpdateAstroSim({ mode: simMode });
      try {
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(targetCenterHz);
        }
        setRadio((prev) => ({ ...prev, centerFreqHz: targetCenterHz, vfoOffsetHz: 0 }));
        postToWorker({
          type: 'config',
          partial: { centerFreqHz: targetCenterHz, vfoOffsetHz: 0 },
        });
        postToWorker({ type: 'resetRadiometer' });
        setClearSignal((n) => n + 1);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [handleUpdateAstroSim, postToWorker],
  );

  const handleLaunchMilkyWaySim = useCallback(async () => {
    setErrorMessage(null);
    setIsConnecting(true);
    try {
      const targetFreqHz = 1_420_406_000;
      const simCfg: AstroSimConfig = {
        enabled: true,
        mode: astroPresetId === 'continuum' ? 'continuum' : 'hi21',
        latDeg: rxPos?.lat ?? 51.5,
        lonDeg: rxPos?.lon ?? -0.1,
        azDeg: astroDishAzDeg,
        elDeg: astroDishElDeg,
        speedMultiplier: astroSimConfig.speedMultiplier || 900,
        injectRfi: astroSimConfig.injectRfi,
        coldLoad: false,
      };
      setAstroSimConfig(simCfg);
      setRadio((prev) => ({
        ...prev,
        centerFreqHz: targetFreqHz,
        vfoOffsetHz: 0,
        demodPlaying: false,
      }));
      const source = new SyntheticIqSource();
      source.setAstroSimConfig(simCfg);
      await attachAndStartSource(source);
      await source.setCenterFrequency(targetFreqHz);
      postToWorker({
        type: 'config',
        partial: { centerFreqHz: targetFreqHz, vfoOffsetHz: 0, demodPlaying: false },
      });
      postToWorker({
        type: 'setRadiometer',
        partial: {
          enabled: true,
          integrationSec: radiometerConfig.integrationSec > 0 ? radiometerConfig.integrationSec : 2,
          polyFlatten: true,
          tSysKelvin: 80,
        },
      });
      setAstroScanSlices([]);
      setAstroScanRecording(true);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsConnecting(false);
    }
  }, [
    astroPresetId,
    rxPos,
    astroDishAzDeg,
    astroDishElDeg,
    astroSimConfig.speedMultiplier,
    astroSimConfig.injectRfi,
    radiometerConfig.integrationSec,
    attachAndStartSource,
    postToWorker,
  ]);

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
      } else if (sourceRef.current?.info.source === 'webrtc' && remoteRoleRef.current === 'readonly') {
        const clamped = Math.max(-comfortLimit, Math.min(comfortLimit, offsetFromCenter));
        setRadio((prev) => ({ ...prev, vfoOffsetHz: clamped }));
        postToWorker({ type: 'config', partial: { vfoOffsetHz: clamped } });
        setErrorMessage('Read-only remote session: VFO clamped inside current host span.');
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
          postToWorker({
            type: 'config',
            partial: { centerFreqHz: targetFreqHz, vfoOffsetHz: 0 },
          });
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

  const handlePanCenterFrequency = useCallback(
    (targetCenterHz: number) => {
      if (sourceRef.current?.info.source === 'webrtc' && remoteRoleRef.current === 'readonly') {
        return;
      }
      const clampedCenter = Math.max(500_000, Math.min(1_750_000_000, Math.round(targetCenterHz)));

      // Immediately update UI & DSP center frequency, preserving tuned VFO station inside span
      setRadio((prev) => {
        const tunedHz = prev.centerFreqHz + prev.vfoOffsetHz;
        const halfLimit = prev.sampleRateHz * 0.48;
        const nextOffset = Math.round(
          Math.max(-halfLimit, Math.min(halfLimit, tunedHz - clampedCenter)),
        );
        postToWorker({
          type: 'config',
          partial: { centerFreqHz: clampedCenter, vfoOffsetHz: nextOffset },
        });
        return { ...prev, centerFreqHz: clampedCenter, vfoOffsetHz: nextOffset };
      });

      // Coalesce hardware PLL retune calls so rapid middle-drags never queue up WebUSB transfers
      pendingPanCenterRef.current = clampedCenter;
      if (panTuneBusyRef.current) return;

      const drainHardwarePan = async () => {
        panTuneBusyRef.current = true;
        try {
          while (pendingPanCenterRef.current !== null) {
            const nextFreq = pendingPanCenterRef.current;
            pendingPanCenterRef.current = null;
            if (sourceRef.current) {
              await sourceRef.current.setCenterFrequency(nextFreq);
            }
          }
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        } finally {
          panTuneBusyRef.current = false;
        }
      };
      void drainHardwarePan();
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
      postToWorker({
        type: 'config',
        partial: { centerFreqHz: newCenter, vfoOffsetHz: 0 },
      });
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
  // Display, Audio & Voice Clarity Handlers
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
    const dmrEnabled = dmrConfigRef.current.enabled;
    const dmrVoiceActive = dmrEnabled && dmrConfigRef.current.voiceSlot !== 'off';
    const analogPlaying = radioRef.current.demodPlaying;

    // 1. If DMR live voice is active, Stop Audio mutes/pauses DMR voice (preserving DMR decoding & clip recording)
    if (dmrVoiceActive) {
      setDmrConfig((prev) => ({ ...prev, voiceSlot: 'off' }));
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot: 'off',
        recordEnabled: dmrRecordingRef.current,
      });
      if (analogPlaying) {
        setRadio((prev) => ({ ...prev, demodPlaying: false }));
        postToWorker({ type: 'config', partial: { demodPlaying: false } });
      }
      await audioRef.current?.suspend();
      return;
    }

    // 2. If analog demod is active, Stop Audio pauses analog demod
    if (analogPlaying) {
      setRadio((prev) => ({ ...prev, demodPlaying: false }));
      postToWorker({ type: 'config', partial: { demodPlaying: false } });
      await audioRef.current?.suspend();
      return;
    }

    // 3. Currently stopped -> if DMR decoder is enabled, Play Audio resumes DMR live voice instead of raw NFM buzz
    if (dmrEnabled) {
      const resumeSlot = lastDmrVoiceSlotRef.current;
      setDabAudioStatus(null);
      postToDecoder({ type: 'selectDabService', service: null });
      setDmrConfig((prev) => ({ ...prev, enabled: true, voiceSlot: resumeSlot }));

      let audioRate = 48_000;
      if (audioRef.current) {
        audioRef.current.clearBuffer();
        audioRate = await audioRef.current.ensureStarted();
        audioRef.current.setVolume(radioRef.current.volume);
        audioRef.current.setMuted(radioRef.current.muted);
      }

      postToWorker({
        type: 'config',
        partial: {
          demodPlaying: false,
          dmrDecoderEnabled: true,
          dmrTsccFreqsHz: dmrExtraTsccFreqsRef.current,
          dabSelectedSubchannel: null,
        },
      });
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot: resumeSlot,
        recordEnabled: dmrRecordingRef.current,
        audioSampleRateHz: audioRate,
      });
      return;
    }

    // 4. Otherwise start analog VFO demodulation
    setRadio((prev) => ({ ...prev, demodPlaying: true }));
    setDabAudioStatus(null);
    postToDecoder({ type: 'selectDabService', service: null });
    audioRef.current?.clearBuffer();

    let audioRate = 48_000;
    if (audioRef.current) {
      audioRate = await audioRef.current.ensureStarted();
      audioRef.current.setVolume(radioRef.current.volume);
      audioRef.current.setMuted(radioRef.current.muted);
    }
    postToWorker({
      type: 'config',
      partial: {
        demodPlaying: true,
        audioSampleRateHz: audioRate,
        dabSelectedSubchannel: null,
      },
    });
  }, [postToDecoder, postToWorker]);

  // Start / suspend Radio DJ 60s tape buffer strictly when entering/leaving Radio DJ view
  useEffect(() => {
    if (viewMode === 'dj') {
      const dj = getDjEngine();
      audioRef.current?.clearBuffer();
      dj.setMasterVolume(radioRef.current.volume, radioRef.current.muted);
      void dj.ensureStarted();
    } else if (djEngineRef.current) {
      void djEngineRef.current.suspend();
    }
  }, [viewMode, getDjEngine]);

  useEffect(() => {
    return () => {
      void djEngineRef.current?.dispose();
      djEngineRef.current = null;
    };
  }, []);

  const handleChangeVolume = useCallback((volume: number) => {
    setRadio((prev) => ({ ...prev, volume, muted: false }));
    audioRef.current?.setMuted(false);
    audioRef.current?.setVolume(volume);
    djEngineRef.current?.setMasterVolume(volume, false);
  }, []);

  const handleToggleMute = useCallback(() => {
    setRadio((prev) => {
      const nextMuted = !prev.muted;
      audioRef.current?.setMuted(nextMuted);
      djEngineRef.current?.setMasterVolume(prev.volume, nextMuted);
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

  const handleResetRds = useCallback(() => {
    postToWorker({ type: 'resetRds' });
  }, [postToWorker]);

  // Persist frequency labels to localStorage whenever they change
  useEffect(() => {
    saveLabelsToStorage(frequencyLabels);
  }, [frequencyLabels]);

  // ---------------------------------------------------------------------------
  // Favourites Manager Handlers
  // ---------------------------------------------------------------------------

  const handleSaveFavourite = useCallback((name: string, includeMonitor: boolean) => {
    const preset = buildFavouriteFromState({
      name,
      radio: radioRef.current,
      monitorChannels: monitorChannelsRef.current,
      monitorConfig: monitorConfigRef.current,
      includeMonitor,
    });
    setFavourites((prev) => [preset, ...prev]);
    setActiveFavouriteId(preset.id);
  }, []);

  // ---------------------------------------------------------------------------
  // Frequency Labels Manager Handlers
  // ---------------------------------------------------------------------------

  const handleAddLabel = useCallback(
    (input: {
      name: string;
      freqHz: number;
      bandwidthHz?: number;
      notes: string;
      category: LabelCategory;
      color: LabelColor;
    }) => {
      const created = createFrequencyLabel(input);
      setFrequencyLabels((prev) => [...prev, created].sort((a, b) => a.freqHz - b.freqHz));
      setDisplay((prev) => (prev.showLabels ? prev : { ...prev, showLabels: true }));
    },
    [],
  );

  const handleAddLabelAtFreq = useCallback((freqHz: number) => {
    const created = createFrequencyLabel({
      freqHz,
      category: 'other',
      color: 'cyan',
    });
    setFrequencyLabels((prev) => [...prev, created].sort((a, b) => a.freqHz - b.freqHz));
    setDisplay((prev) => (prev.showLabels ? prev : { ...prev, showLabels: true }));
    setAutoEditLabelId(created.id);
    setActiveTab('labels');
    setLabelMode(false);
  }, []);

  const handleUpdateLabel = useCallback(
    (id: string, partial: Partial<Omit<FrequencyLabel, 'id' | 'createdAtMs'>>) => {
      setFrequencyLabels((prev) =>
        prev
          .map((lbl) =>
            lbl.id === id
              ? {
                  ...lbl,
                  ...partial,
                  updatedAtMs: Date.now(),
                }
              : lbl,
          )
          .sort((a, b) => a.freqHz - b.freqHz),
      );
    },
    [],
  );

  const handleDeleteLabel = useCallback((id: string) => {
    setFrequencyLabels((prev) => prev.filter((l) => l.id !== id));
    setHighlightedLabelId((curr) => (curr === id ? null : curr));
  }, []);

  const handleBulkSetLabelsVisible = useCallback((ids: readonly string[], visible: boolean) => {
    const idSet = new Set(ids);
    const now = Date.now();
    setFrequencyLabels((prev) =>
      prev.map((l) => (idSet.has(l.id) ? { ...l, visible, updatedAtMs: now } : l)),
    );
  }, []);

  const handleImportLabels = useCallback((incoming: FrequencyLabel[]) => {
    let counts = { addedCount: 0, updatedCount: 0 };
    setFrequencyLabels((prev) => {
      const { merged, addedCount, updatedCount } = mergeImportedLabels(prev, incoming);
      counts = { addedCount, updatedCount };
      return merged;
    });
    setDisplay((prev) => (prev.showLabels ? prev : { ...prev, showLabels: true }));
    return counts;
  }, []);

  const handleQuickBookmarkCurrent = useCallback(() => {
    const r = radioRef.current;
    const currentTuned = r.centerFreqHz + r.vfoOffsetHz;
    const existing = favouritesRef.current.find(
      (f) => f.mode === r.mode && Math.abs(f.tunedFreqHz - currentTuned) <= 500,
    );
    if (existing) {
      setActiveFavouriteId(existing.id);
      setActiveTab('favourites');
      return;
    }
    const preset = buildFavouriteFromState({
      radio: r,
      monitorChannels: monitorChannelsRef.current,
      monitorConfig: monitorConfigRef.current,
      includeMonitor: true,
    });
    setFavourites((prev) => [preset, ...prev]);
    setActiveFavouriteId(preset.id);
    setActiveTab('favourites');
  }, []);

  const handleRenameFavourite = useCallback((id: string, newName: string) => {
    const trimmed = newName.trim().slice(0, 80);
    if (!trimmed) return;
    setFavourites((prev) =>
      prev.map((f) => (f.id === id ? { ...f, name: trimmed, updatedAtMs: Date.now() } : f)),
    );
  }, []);

  const handleOverwriteFavourite = useCallback((id: string, includeMonitor: boolean) => {
    setFavourites((prev) =>
      prev.map((f) => {
        if (f.id !== id) return f;
        return buildFavouriteFromState({
          id: f.id,
          name: f.name,
          createdAtMs: f.createdAtMs,
          radio: radioRef.current,
          monitorChannels: monitorChannelsRef.current,
          monitorConfig: monitorConfigRef.current,
          includeMonitor,
        });
      }),
    );
    setActiveFavouriteId(id);
  }, []);

  const handleDeleteFavourite = useCallback((id: string) => {
    setFavourites((prev) => prev.filter((f) => f.id !== id));
    setActiveFavouriteId((curr) => (curr === id ? null : curr));
  }, []);

  const handleImportFavourites = useCallback((incoming: FavouritePreset[]) => {
    const { merged, addedCount, updatedCount } = mergeImportedFavourites(
      favouritesRef.current,
      incoming,
    );
    setFavourites(merged);
    return { addedCount, updatedCount };
  }, []);

  const handleRecallFavourite = useCallback(
    async (fav: FavouritePreset) => {
      const prevRadio = radioRef.current;
      let appliedRate = fav.sampleRateHz;
      let rfChanged = false;

      // Stop any active DAB audio session so analog demod does not collide
      setDabAudioStatus(null);
      postToDecoder({ type: 'selectDabService', service: null });

      try {
        if (sourceRef.current) {
          if (Math.abs(prevRadio.sampleRateHz - fav.sampleRateHz) > 100) {
            appliedRate = await sourceRef.current.setSampleRate(fav.sampleRateHz);
            rfChanged = true;
          }
          if (Math.abs(prevRadio.centerFreqHz - fav.centerFreqHz) > 1) {
            await sourceRef.current.setCenterFrequency(fav.centerFreqHz);
            rfChanged = true;
          }
        } else {
          rfChanged =
            Math.abs(prevRadio.sampleRateHz - fav.sampleRateHz) > 100 ||
            Math.abs(prevRadio.centerFreqHz - fav.centerFreqHz) > 1;
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }

      const maxOffset = Math.round(appliedRate * 0.48);
      const vfoOffsetHz = Math.round(
        Math.max(-maxOffset, Math.min(maxOffset, fav.tunedFreqHz - fav.centerFreqHz)),
      );

      const radioPatch = {
        centerFreqHz: fav.centerFreqHz,
        vfoOffsetHz,
        sampleRateHz: appliedRate,
        mode: fav.mode,
        bandwidthHz: fav.bandwidthHz,
        squelchEnabled: fav.squelch.enabled,
        squelchDb: fav.squelch.thresholdDb,
        audioAgc: fav.squelch.audioAgc,
        clarityBypass: fav.noise.clarityBypass,
        noiseBlankerEnabled: fav.noise.noiseBlankerEnabled,
        noiseBlankerThreshold: fav.noise.noiseBlankerThreshold,
        autoNotchEnabled: fav.noise.autoNotchEnabled,
        voiceEqEnabled: fav.noise.voiceEqEnabled,
        voiceEqPresenceDb: fav.noise.voiceEqPresenceDb,
        denoiseEngine: fav.noise.denoiseEngine,
        denoiseStrength: fav.noise.denoiseStrength,
        denoiseMix: fav.noise.denoiseMix,
      };

      audioRef.current?.clearBuffer();
      setRadio((prev) => ({ ...prev, ...radioPatch }));
      postToWorker({
        type: 'config',
        partial: {
          ...radioPatch,
          dabSelectedSubchannel: null,
        },
      });

      if (fav.monitor) {
        postToWorker({ type: 'resetMonitor' });
        setActiveMonitorId(null);
        setMonitorReadings({});
        setMonitorChannels(fav.monitor.channels.map((c) => ({ ...c })));
        setMonitorConfig({ ...fav.monitor.config });
      }

      if (rfChanged) {
        setClearSignal((n) => n + 1);
      }

      setActiveFavouriteId(fav.id);
    },
    [postToDecoder, postToWorker],
  );

  // ---------------------------------------------------------------------------
  // Auto-Monitor Handlers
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

  const handleUpdateMonitorConfig = useCallback(
    (partial: Partial<MonitorConfig>) => {
      setMonitorConfig((prev) => {
        const next = { ...prev, ...partial };
        if (!next.enabled || (partial.mode && partial.mode !== prev.mode)) {
          postToWorker({ type: 'resetMonitor' });
          setActiveMonitorId(null);
          setActiveMonitorPeak(null);
        }
        return next;
      });
    },
    [postToWorker],
  );

  const handleSkipMonitorPeak = useCallback((freqHz: number) => {
    const rounded = Math.round(freqHz / 100) * 100;
    setMonitorConfig((prev) => {
      const existing = prev.peakIgnoredFreqsHz ?? [];
      if (existing.some((f) => Math.abs(f - rounded) <= 5_000)) return prev;
      return {
        ...prev,
        peakIgnoredFreqsHz: [...existing, rounded].slice(-16),
      };
    });
  }, []);

  const handleRemoveSkippedPeak = useCallback((freqHz: number) => {
    setMonitorConfig((prev) => ({
      ...prev,
      peakIgnoredFreqsHz: (prev.peakIgnoredFreqsHz ?? []).filter((f) => f !== freqHz),
    }));
  }, []);

  const handleClearSkippedPeaks = useCallback(() => {
    setMonitorConfig((prev) => ({
      ...prev,
      peakIgnoredFreqsHz: [],
    }));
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
        `Monitored channels span ${(spanNeeded / 1_000_000).toFixed(2)} MHz, wider than current ${(currentFs / 1_000_000).toFixed(2)} MSPS bandwidth.`,
      );
    } else {
      setErrorMessage(null);
    }

    try {
      if (sourceRef.current) {
        await sourceRef.current.setCenterFrequency(midFreq);
      }
      const firstOffset = Math.round(enabled[0].freqHz - midFreq);
      const clampedOffset = Math.max(-currentFs * 0.48, Math.min(currentFs * 0.48, firstOffset));
      audioRef.current?.clearBuffer();
      setRadio((prev) => ({
        ...prev,
        centerFreqHz: midFreq,
        vfoOffsetHz: clampedOffset,
      }));
      postToWorker({
        type: 'config',
        partial: { centerFreqHz: midFreq, vfoOffsetHz: clampedOffset },
      });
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
    postToWorker({ type: 'resetMonitor' });
    setMonitorConfig((prev) => ({ ...prev, enabled: false }));
  }, [postToWorker]);

  // ---------------------------------------------------------------------------
  // LoRa Protocol Decoder Handlers
  // ---------------------------------------------------------------------------

  const handleUpdateLoraConfig = useCallback(
    (partial: Partial<LoraDecoderConfig>) => {
      setLoraConfig((prev) => {
        const next = { ...prev, ...partial };
        postToDecoder({ type: 'config', lora: next });
        postToWorker({
          type: 'config',
          partial: {
            loraDecoderEnabled: next.enabled,
            loraBandwidthHz: next.bandwidthHz,
            loraBurstThresholdDb: next.burstThresholdDb,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleApplyLoraPreset = useCallback(
    async (preset: {
      label: string;
      freqHz: number;
      centerFreqHz: number;
      profile: LoraProfileId;
      bandwidthHz: 125_000 | 250_000;
      spreadingFactors: LoraSpreadFactor[];
    }) => {
      const nextLora: LoraDecoderConfig = {
        ...loraConfigRef.current,
        enabled: true,
        profile: preset.profile,
        bandwidthHz: preset.bandwidthHz,
        spreadingFactors: preset.spreadingFactors,
      };
      setLoraConfig(nextLora);
      setConsoleOpen(true);
      postToDecoder({ type: 'config', lora: nextLora });

      // Ensure sample rate is >= 2.048 MSPS so 868.1..869.525 fits comfortably
      let fs = radioRef.current.sampleRateHz;
      if (fs < 2_048_000) {
        fs = 2_400_000;
        if (sourceRef.current) {
          fs = await sourceRef.current.setSampleRate(fs);
        }
      }

      const vfoOffsetHz = Math.round(preset.freqHz - preset.centerFreqHz);
      if (sourceRef.current) {
        await sourceRef.current.setCenterFrequency(preset.centerFreqHz);
      }
      setRadio((prev) => ({
        ...prev,
        centerFreqHz: preset.centerFreqHz,
        vfoOffsetHz,
        sampleRateHz: fs,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: preset.centerFreqHz,
          vfoOffsetHz,
          sampleRateHz: fs,
          loraDecoderEnabled: true,
          loraBandwidthHz: preset.bandwidthHz,
          loraBurstThresholdDb: nextLora.burstThresholdDb,
        },
      });
      setClearSignal((n) => n + 1);
    },
    [postToDecoder, postToWorker],
  );

  const handleSetManualLocation = useCallback(
    (pos: GeoPoint) => {
      setRxPos(pos);
      setGeoStatus('ready');
      setGeoError(null);
      try {
        localStorage.setItem(RX_LOCATION_STORAGE_KEY, JSON.stringify(pos));
      } catch {
        // Ignore storage errors
      }
      postToDecoder({ type: 'setRefPos', pos });
    },
    [postToDecoder],
  );

  const handleRequestGeolocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('error');
      setGeoError('Browser Geolocation API unavailable — use Set to enter coordinates.');
      return;
    }
    setGeoStatus('locating');
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        handleSetManualLocation({
          lat: Number(position.coords.latitude.toFixed(5)),
          lon: Number(position.coords.longitude.toFixed(5)),
        });
      },
      (err) => {
        setGeoStatus('error');
        setGeoError(err.message || 'Location permission denied — click Set to enter manually.');
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 },
    );
  }, [handleSetManualLocation]);

  const handleRunLoopback = useCallback(
    (
      kind:
        | 'meshtastic'
        | 'lorawan'
        | 'adsb'
        | 'acars'
        | 'vdl2'
        | 'aprs'
        | 'tpms'
        | 'geo'
        | 'ism'
        | 'dab'
        | 'dmr'
        | 'tetra'
        | 'mpt1327'
        | 'pocsag'
        | 'flex'
        | 'sstv_pd120'
        | 'sstv_martin1'
        | 'lrpt'
        | 'gsm'
        | 'lte'
        | 'nbiot',
    ) => {
      if (kind !== 'dab' && kind !== 'sstv_pd120' && kind !== 'sstv_martin1' && kind !== 'lrpt') {
        setConsoleOpen(true);
      }
      postToDecoder({ type: 'runLoopback', kind });
    },
    [postToDecoder],
  );

  const handleUpdateLrptConfig = useCallback(
    (partial: Partial<LrptDecoderConfig>) => {
      setLrptConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            lrptDecoderEnabled: next.enabled,
            lrptModMode: next.modMode,
          },
        });
        if (partial.compositeMode && partial.compositeMode !== prev.compositeMode) {
          postToDecoder({ type: 'lrptSetComposite', compositeMode: next.compositeMode });
          // Immediately re-composite existing strips on canvas!
          const canvas = lrptCanvasRef.current;
          const stored = lrptStripsRef.current;
          if (canvas && stored.length > 0) {
            const ctx = canvas.getContext('2d');
            if (ctx) {
              for (let i = 0; i < stored.length; i++) {
                const s = stored[i];
                const rgba = compositeLrptStrip(
                  s.ch64,
                  s.ch65,
                  s.ch66,
                  s.ch68,
                  next.compositeMode,
                );
                const imgData = ctx.createImageData(LRPT_SWATH_WIDTH, 8);
                imgData.data.set(rgba);
                ctx.putImageData(imgData, 0, i * 8);
              }
              setLrptLiveRevision((r) => r + 1);
            }
          }
        }
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleClearLrpt = useCallback(() => {
    lrptStripsRef.current = [];
    if (lrptCanvasRef.current) {
      lrptCanvasRef.current.height = 0;
    }
    setLrptLiveRevision(0);
    setLrptState(null);
    postToDecoder({ type: 'clearLrpt' });
  }, [postToDecoder]);

  const handleTuneLrptPreset = useCallback(
    async (freqHz: number) => {
      setErrorMessage(null);
      const targetRate = 1_024_000;
      const targetCenter = freqHz - 150_000;
      const vfoOffsetHz = 150_000;

      try {
        let actualRate = targetRate;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
          await sourceRef.current.setCenterFrequency(targetCenter);
        }
        if (radioRef.current.demodPlaying) {
          await audioRef.current?.suspend();
        }
        setRadio((prev) => ({
          ...prev,
          centerFreqHz: targetCenter,
          vfoOffsetHz,
          sampleRateHz: actualRate,
          mode: 'WFM',
          bandwidthHz: 145_000,
          demodPlaying: false,
        }));
        setLrptConfig((prev) => ({ ...prev, enabled: true }));
        lrptStripsRef.current = [];
        if (lrptCanvasRef.current) lrptCanvasRef.current.height = 0;
        setLrptLiveRevision(0);
        setLrptState(null);
        setClearSignal((n) => n + 1);

        postToDecoder({ type: 'clearLrpt' });
        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: targetCenter,
            vfoOffsetHz,
            sampleRateHz: actualRate,
            mode: 'WFM',
            bandwidthHz: 145_000,
            demodPlaying: false,
            lrptDecoderEnabled: true,
            lrptModMode: lrptConfigRef.current.modMode,
          },
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToDecoder, postToWorker],
  );

  const handleUpdateSstvConfig = useCallback(
    (partial: Partial<SstvDecoderConfig>) => {
      setSstvConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { sstvDecoderEnabled: next.enabled },
        });
        postToDecoder({
          type: 'sstvConfig',
          slantMsPerLine: next.slantMsPerLine,
          autoSync: next.autoSync,
        });
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneSstvPreset = useCallback(
    async (freqHz?: number, mode: DemodulationMode = 'NFM', bandwidthHz = 12_500) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      setSstvConfig((prev) => ({ ...prev, enabled: true }));

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode,
        bandwidthHz,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode,
          bandwidthHz,
          sstvDecoderEnabled: true,
        },
      });
    },
    [postToWorker],
  );

  const handleSstvForceStart = useCallback(
    (modeId: SstvModeId) => {
      const freqHz = radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      if (!sstvConfigRef.current.enabled) {
        setSstvConfig((prev) => ({ ...prev, enabled: true }));
        postToWorker({ type: 'config', partial: { sstvDecoderEnabled: true } });
      }
      postToDecoder({ type: 'sstvForceStart', modeId, freqHz });
    },
    [postToDecoder, postToWorker],
  );

  const handleSstvStop = useCallback(() => {
    postToDecoder({ type: 'sstvStop' });
  }, [postToDecoder]);

  const handleClearSstv = useCallback(() => {
    sstvActiveImageIdRef.current = null;
    if (sstvCanvasRef.current) {
      sstvCanvasRef.current.width = 0;
      sstvCanvasRef.current.height = 0;
    }
    setSstvLiveRevision(0);
    setSstvStatus(null);
    postToDecoder({ type: 'clearSstv' });
  }, [postToDecoder]);

  const handleDeleteSstvGalleryItem = useCallback((id: string) => {
    setSstvGallery((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleUpdatePagerConfig = useCallback(
    (partial: Partial<PagerDecoderConfig>) => {
      setPagerConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            pagerDecoderEnabled: next.enabled,
            pagerPocsagEnabled: next.pocsagEnabled,
            pagerFlexEnabled: next.flexEnabled,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearPager = useCallback(() => {
    setPagerState(null);
    postToDecoder({ type: 'clearPager' });
  }, [postToDecoder]);

  const handleTunePagerFreq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      const pCfg = pagerConfigRef.current;
      const nextPager: PagerDecoderConfig = { ...pCfg, enabled: true };
      setPagerConfig(nextPager);
      setPagerState(null);
      setConsoleOpen(true);

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      // Offset slightly from DC spike if target is outside safe span or near DC
      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 16_000,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 16_000,
          pagerDecoderEnabled: true,
          pagerPocsagEnabled: nextPager.pocsagEnabled,
          pagerFlexEnabled: nextPager.flexEnabled,
        },
      });
      postToDecoder({ type: 'clearPager' });
    },
    [postToDecoder, postToWorker],
  );

  const handleUpdateDmrConfig = useCallback(
    (partial: Partial<DmrDecoderConfig>) => {
      setDmrConfig((prev) => {
        const next = { ...prev, ...partial };
        if (partial.logControlPackets !== undefined) {
          try {
            localStorage.setItem(
              'websdr.dmr.logControlPackets.v1',
              next.logControlPackets ? 'true' : 'false',
            );
          } catch {
            // ignore storage errors
          }
          postToDecoder({ type: 'setDmrLogControl', enabled: next.logControlPackets });
        }
        if (!next.enabled) {
          if (next.voiceSlot !== 'off') next.voiceSlot = 'off';
          if (dmrRecordingRef.current) {
            setDmrRecording(false);
            finalizeAllDmrRecSlots();
          }
          audioRef.current?.clearBuffer();
          lastLiveDmrSpeakerKeyRef.current = null;
          setDmrTier3Traffics([]);
          dmrTier3TrafficsRef.current = [];
          postToDecoder({ type: 'setDmrTrafficTaps', taps: [] });
          postToDecoder({ type: 'setDmrVoice', voiceSlot: 'off', recordEnabled: false });
        }
        postToWorker({
          type: 'config',
          partial: {
            dmrDecoderEnabled: next.enabled,
            dmrTsccFreqsHz: next.enabled ? dmrExtraTsccFreqsRef.current : [],
            ...(!next.enabled ? { dmrTrafficFreqHz: null, dmrTrafficFreqsHz: [] } : {}),
          },
        });
        if (!prev.enabled && next.enabled && !consoleDismissedRef.current) {
          setConsoleOpen(true);
        }
        return next;
      });
    },
    [finalizeAllDmrRecSlots, postToDecoder, postToWorker],
  );

  const handleChangeDmrVoiceSlot = useCallback(
    async (voiceSlot: DmrVoiceSlotFilter) => {
      if (voiceSlot === 'off') {
        setDmrConfig((prev) => ({ ...prev, voiceSlot: 'off' }));
        postToDecoder({
          type: 'setDmrVoice',
          voiceSlot: 'off',
          recordEnabled: dmrRecordingRef.current,
        });
        audioRef.current?.clearBuffer();
        return;
      }

      lastDmrVoiceSlotRef.current = voiceSlot;

      // Stop DAB audio and pause analog NFM audio so raw 4-FSK buzz doesn't mix with AMBE+2 speech
      setDabAudioStatus(null);
      postToDecoder({ type: 'selectDabService', service: null });
      setRadio((prev) => (prev.demodPlaying ? { ...prev, demodPlaying: false } : prev));
      setDmrConfig((prev) => ({ ...prev, enabled: true, voiceSlot }));
      if (!consoleDismissedRef.current) setConsoleOpen(true);

      let audioRate = 48_000;
      if (audioRef.current) {
        audioRef.current.clearBuffer();
        audioRate = await audioRef.current.ensureStarted();
        audioRef.current.setVolume(radioRef.current.volume);
        audioRef.current.setMuted(radioRef.current.muted);
      }

      postToWorker({
        type: 'config',
        partial: {
          demodPlaying: false,
          dmrDecoderEnabled: true,
          dmrTsccFreqsHz: dmrExtraTsccFreqsRef.current,
          dabSelectedSubchannel: null,
        },
      });
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot,
        recordEnabled: dmrRecordingRef.current,
        audioSampleRateHz: audioRate,
      });
    },
    [postToDecoder, postToWorker],
  );

  const activeTier3SiteKey = dmrState?.tier3?.siteLabel ?? 'default';
  const activeTier3Plan: DmrTier3LcnPlan =
    dmrTier3Plans[activeTier3SiteKey] ?? dmrTier3Plans.default ?? DEFAULT_T3_LCN_PLAN;

  const handleUpdateDmrTier3Plan = useCallback(
    (partial: Partial<DmrTier3LcnPlan>, siteKeyOverride?: string) => {
      const targetKey = siteKeyOverride && siteKeyOverride.trim().length > 0
        ? siteKeyOverride.trim()
        : activeTier3SiteKey;
      setDmrTier3Plans((prev) => {
        const cur = prev[targetKey] ?? prev.default ?? DEFAULT_T3_LCN_PLAN;
        const nextPlan: DmrTier3LcnPlan = { ...cur, ...partial };
        const nextMap = {
          ...prev,
          [targetKey]: nextPlan,
          ...(targetKey === activeTier3SiteKey ? { default: nextPlan } : {}),
        };
        try {
          localStorage.setItem(DMR_T3_PLANS_STORAGE_KEY, JSON.stringify(nextMap));
        } catch {
          // Ignore storage quota errors
        }
        return nextMap;
      });
    },
    [activeTier3SiteKey],
  );

  const handleAddDmrTscc = useCallback(
    (freqHz: number) => {
      const rounded = Math.round(freqHz);
      if (!Number.isFinite(rounded) || rounded < 24_000_000 || rounded > 1_766_000_000) return;
      const cur = dmrExtraTsccFreqsRef.current;
      if (cur.some((f) => Math.abs(f - rounded) <= 3_500)) return;
      const next = [...cur, rounded].slice(-4);
      dmrExtraTsccFreqsRef.current = next;
      setDmrExtraTsccFreqsHz(next);
      try {
        localStorage.setItem(DMR_EXTRA_TSCCS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      if (!dmrConfigRef.current.enabled) {
        setDmrConfig((prev) => ({ ...prev, enabled: true }));
      }
      postToWorker({
        type: 'config',
        partial: { dmrDecoderEnabled: true, dmrTsccFreqsHz: next },
      });
    },
    [postToWorker],
  );

  const handleRemoveDmrTscc = useCallback(
    (freqHz: number) => {
      const next = dmrExtraTsccFreqsRef.current.filter((f) => Math.abs(f - freqHz) > 3_500);
      dmrExtraTsccFreqsRef.current = next;
      setDmrExtraTsccFreqsHz(next);
      try {
        localStorage.setItem(DMR_EXTRA_TSCCS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      postToWorker({
        type: 'config',
        partial: { dmrTsccFreqsHz: dmrConfigRef.current.enabled ? next : [] },
      });
    },
    [postToWorker],
  );

  const syncDmrTrafficTaps = useCallback(
    (nextList: DmrTier3ActiveTraffic[]) => {
      dmrTier3TrafficsRef.current = nextList;
      setDmrTier3Traffics(nextList);
      postToWorker({
        type: 'config',
        partial: {
          dmrTrafficFreqsHz: nextList.map((t) => t.freqHz),
          dmrTrafficFreqHz: nextList[0]?.freqHz ?? null,
        },
      });
      postToDecoder({
        type: 'setDmrTrafficTaps',
        taps: nextList.map((t) => ({
          channelKey: t.channelKey,
          siteLabel: t.siteLabel ?? null,
          freqHz: t.freqHz,
          lpcn: t.lpcn,
          slot: t.timeslot,
          srcId: t.srcId,
          dstId: t.dstId,
          dstIsGroup: t.dstIsGroup,
        })),
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleChangeDmrAudioFocus = useCallback(
    (focus: DmrAudioFocus) => {
      setDmrAudioFocus(focus);
      audioRef.current?.clearBuffer();
      lastLiveDmrSpeakerKeyRef.current = null;
      postToDecoder({ type: 'setDmrAudioFocus', focus });
    },
    [postToDecoder],
  );

  const releaseDmrTrafficTap = useCallback(
    (channelKey?: string) => {
      const cur = dmrTier3TrafficsRef.current;
      if (cur.length === 0) return;

      if (!channelKey) {
        for (const t of cur) {
          finalizeDmrRecSlot(`${t.channelKey}:1`);
          finalizeDmrRecSlot(`${t.channelKey}:2`);
          freedDmrGrantIdsRef.current.add(t.grantId);
        }
        audioRef.current?.clearBuffer();
        lastLiveDmrSpeakerKeyRef.current = null;
        if (dmrAudioFocus.mode === 'channel') {
          handleChangeDmrAudioFocus({ mode: 'auto' });
        }
        syncDmrTrafficTaps([]);
        return;
      }

      const target = cur.find((t) => t.channelKey === channelKey);
      if (!target) return;
      finalizeDmrRecSlot(`${channelKey}:1`);
      finalizeDmrRecSlot(`${channelKey}:2`);
      freedDmrGrantIdsRef.current.add(target.grantId);
      if (lastLiveDmrSpeakerKeyRef.current?.startsWith(`${channelKey}:`)) {
        audioRef.current?.clearBuffer();
        lastLiveDmrSpeakerKeyRef.current = null;
      }
      if (dmrAudioFocus.mode === 'channel' && dmrAudioFocus.channelKey === channelKey) {
        handleChangeDmrAudioFocus({ mode: 'auto' });
      }
      syncDmrTrafficTaps(cur.filter((t) => t.channelKey !== channelKey));
    },
    [dmrAudioFocus, finalizeDmrRecSlot, handleChangeDmrAudioFocus, syncDmrTrafficTaps],
  );

  const engageDmrTrafficTap = useCallback(
    (
      grant: DmrTier3Grant,
      freqHz: number,
      pinAudio = false,
      siteLabel?: string | null,
      manual = false,
    ) => {
      const now = Date.now();
      const channelKey = `f:${Math.round(freqHz / 500) * 500}`;
      if (manual) {
        freedDmrGrantIdsRef.current.delete(grant.id);
      }
      const nextItem: DmrTier3ActiveTraffic = {
        grantId: grant.id,
        channelKey,
        siteLabel: siteLabel ?? dmrState?.tier3?.siteLabel ?? null,
        freqHz,
        lpcn: grant.lpcn,
        timeslot: grant.timeslot,
        srcId: grant.srcId,
        dstId: grant.dstId,
        dstIsGroup: grant.dstIsGroup,
        callType: grant.callType,
        startedAtMs: now,
        lastActivityMs: now,
        manual,
      };
      const cur = dmrTier3TrafficsRef.current;
      const existingIdx = cur.findIndex((t) => t.channelKey === channelKey);
      let nextList: DmrTier3ActiveTraffic[];
      if (existingIdx >= 0) {
        nextList = cur.map((t, i) =>
          i === existingIdx ? { ...nextItem, manual: Boolean(manual || t.manual) } : t,
        );
      } else {
        // Keep up to 6 simultaneous in-span traffic channels, prioritizing manually followed grants
        const combined = [...cur, nextItem];
        if (combined.length > 6) {
          const dropIdx = combined.findIndex((t) => !t.manual);
          combined.splice(dropIdx >= 0 ? dropIdx : 0, 1);
        }
        nextList = combined;
      }
      syncDmrTrafficTaps(nextList);
      if (pinAudio) {
        const prefix = nextItem.siteLabel ? `${nextItem.siteLabel} · ` : '';
        const label =
          grant.lpcn < 4095
            ? `${prefix}LCN ${grant.lpcn} · TS${grant.timeslot}`
            : `${prefix}${(freqHz / 1e6).toFixed(4)} MHz · TS${grant.timeslot}`;
        handleChangeDmrAudioFocus({
          mode: 'channel',
          channelKey,
          slot: grant.timeslot,
          label,
        });
      }
    },
    [dmrState?.tier3?.siteLabel, handleChangeDmrAudioFocus, syncDmrTrafficTaps],
  );

  const handleToggleDmrTier3TrunkTrack = useCallback(
    async (enabled: boolean) => {
      setDmrTier3TrunkTrack(enabled);
      if (enabled) {
        if (dmrConfigRef.current.voiceSlot === 'off') {
          await handleChangeDmrVoiceSlot('any');
        }
      } else {
        // Release auto-followed taps but preserve any manually followed channels
        const cur = dmrTier3TrafficsRef.current;
        const manualKept = cur.filter((t) => t.manual);
        if (manualKept.length === 0) {
          releaseDmrTrafficTap();
        } else if (manualKept.length !== cur.length) {
          for (const t of cur) {
            if (!t.manual) {
              finalizeDmrRecSlot(`${t.channelKey}:1`);
              finalizeDmrRecSlot(`${t.channelKey}:2`);
              freedDmrGrantIdsRef.current.add(t.grantId);
            }
          }
          syncDmrTrafficTaps(manualKept);
        }
      }
    },
    [finalizeDmrRecSlot, handleChangeDmrVoiceSlot, releaseDmrTrafficTap, syncDmrTrafficTaps],
  );

  const handleFollowDmrTier3Grant = useCallback(
    async (grant: DmrTier3Grant, freqHz: number, siteLabel?: string | null) => {
      const inSpan =
        Math.abs(freqHz - radioRef.current.centerFreqHz) <= radioRef.current.sampleRateHz * 0.46;
      if (inSpan) {
        const channelKey = `f:${Math.round(freqHz / 500) * 500}`;
        const existing = dmrTier3TrafficsRef.current.find(
          (t) => t.grantId === grant.id || t.channelKey === channelKey,
        );
        if (existing?.manual) {
          releaseDmrTrafficTap(existing.channelKey);
          return;
        }
        if (dmrConfigRef.current.voiceSlot === 'off') {
          await handleChangeDmrVoiceSlot('any');
        }
        engageDmrTrafficTap(grant, freqHz, true, siteLabel, true);
      } else {
        // Out of current SDR span -> retune Main VFO directly to the traffic channel
        await handleChangeDmrVoiceSlot(grant.timeslot === 1 ? 'ts1' : 'ts2');
        void handleSetTunedFrequency(freqHz);
      }
    },
    [engageDmrTrafficTap, handleChangeDmrVoiceSlot, releaseDmrTrafficTap],
  );

  // Automatic Simultaneous Multi-Site, Multi-Channel DMR Tier III Trunk-Tracker
  // Monitors ALL detected TSCCs (Main VFO + extra TSCC taps + Parallel Monitor) and follows
  // up to 6 concurrent in-span voice grants using each site's own saved LCN Map!
  useEffect(() => {
    const sites =
      dmrState?.tier3Sites && dmrState.tier3Sites.length > 0
        ? dmrState.tier3Sites.filter((s) => s.detected)
        : dmrState?.tier3?.detected
          ? [dmrState.tier3]
          : [];
    if (!dmrTier3TrunkTrack || !dmrConfig.enabled || sites.length === 0) {
      return;
    }

    const halfSpan = radio.sampleRateHz * 0.46;
    const allCcFreqs = [
      ...sites.map((s) => s.ccFreqHz).filter((f) => f > 0),
      ...dmrExtraTsccFreqsHz,
    ];
    const now = Date.now();
    const curList = dmrTier3TrafficsRef.current;

    // 1. Keep currently followed channels that are still in-span and not cleared on any site
    const kept: DmrTier3ActiveTraffic[] = [];
    let changed = false;
    for (const item of curList) {
      const outOfSpan = Math.abs(item.freqHz - radio.centerFreqHz) > halfSpan;
      let cleared = false;
      for (const s of sites) {
        const g = s.activeGrants.find((gr) => gr.id === item.grantId);
        if (g?.cleared) {
          cleared = true;
          break;
        }
      }
      if (outOfSpan || (cleared && !item.manual)) {
        finalizeDmrRecSlot(`${item.channelKey}:1`);
        finalizeDmrRecSlot(`${item.channelKey}:2`);
        freedDmrGrantIdsRef.current.add(item.grantId);
        changed = true;
      } else {
        kept.push(item);
      }
    }

    // 2. Add any new active in-span voice grants across ALL monitored Tier III sites (up to 6 total!)
    const byKey = new Map(kept.map((t) => [t.channelKey, t]));
    for (const site of sites) {
      const sitePlan =
        (site.siteLabel ? dmrTier3Plans[site.siteLabel] : undefined) ??
        dmrTier3Plans.default ??
        DEFAULT_T3_LCN_PLAN;
      for (const g of site.activeGrants) {
        if (byKey.size >= 6) break;
        if (g.cleared || freedDmrGrantIdsRef.current.has(g.id)) continue;
        if (!TIER3_VOICE_GRANT_OPCODES.has(g.opcode)) continue;
        if (now - g.timestampMs > 10_000) continue;
        const freqHz = resolveTier3GrantFreqHz(g.lpcn, g.txFreqHz, sitePlan);
        if (freqHz === null) continue;
        if (allCcFreqs.some((ccF) => Math.abs(freqHz - ccF) <= 5_000)) continue;
        if (Math.abs(freqHz - radio.centerFreqHz) > halfSpan) continue;
        const channelKey = `f:${Math.round(freqHz / 500) * 500}`;
        const existing = byKey.get(channelKey);
        if (!existing) {
          byKey.set(channelKey, {
            grantId: g.id,
            channelKey,
            siteLabel: site.siteLabel ?? null,
            freqHz,
            lpcn: g.lpcn,
            timeslot: g.timeslot,
            srcId: g.srcId,
            dstId: g.dstId,
            dstIsGroup: g.dstIsGroup,
            callType: g.callType,
            startedAtMs: now,
            lastActivityMs: now,
          });
          changed = true;
        } else if (existing.grantId !== g.id && g.timestampMs > existing.startedAtMs) {
          byKey.set(channelKey, {
            ...existing,
            grantId: g.id,
            siteLabel: site.siteLabel ?? existing.siteLabel ?? null,
            timeslot: g.timeslot,
            srcId: g.srcId,
            dstId: g.dstId,
            dstIsGroup: g.dstIsGroup,
            callType: g.callType,
            lastActivityMs: now,
          });
          changed = true;
        }
      }
    }

    if (changed) {
      syncDmrTrafficTaps(Array.from(byKey.values()));
    }
  }, [
    dmrState,
    dmrTier3TrunkTrack,
    dmrConfig.enabled,
    dmrTier3Plans,
    dmrExtraTsccFreqsHz,
    radio.centerFreqHz,
    radio.vfoOffsetHz,
    radio.sampleRateHz,
    finalizeDmrRecSlot,
    syncDmrTrafficTaps,
  ]);

  // Independent per-channel hang-timeout release (3.0s silence frees ONLY that idle LCN)
  useEffect(() => {
    if (dmrTier3Traffics.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      const cur = dmrTier3TrafficsRef.current;
      // Only auto-expire automatic trunk-followed channels on silence (3.5 s hang time); manual follows stay locked until unfollowed
      const expired = cur.filter((t) => !t.manual && now - t.lastActivityMs >= 3_500);
      if (expired.length === 0) return;
      for (const t of expired) {
        finalizeDmrRecSlot(`${t.channelKey}:1`);
        finalizeDmrRecSlot(`${t.channelKey}:2`);
        freedDmrGrantIdsRef.current.add(t.grantId);
        if (lastLiveDmrSpeakerKeyRef.current?.startsWith(`${t.channelKey}:`)) {
          audioRef.current?.clearBuffer();
          lastLiveDmrSpeakerKeyRef.current = null;
        }
      }
      const expiredKeys = new Set(expired.map((t) => t.channelKey));
      syncDmrTrafficTaps(cur.filter((t) => !expiredKeys.has(t.channelKey)));
    }, 500);
    return () => window.clearInterval(timer);
  }, [dmrTier3Traffics.length, finalizeDmrRecSlot, syncDmrTrafficTaps]);

  // Periodically expire stale unfollowed DMR Tier III grant markers when sites omit P_CLEAR
  useEffect(() => {
    if (!dmrTier3TrunkTrack || !dmrConfig.enabled || !dmrState?.tier3?.activeGrants.length) {
      return;
    }
    const timer = window.setInterval(() => {
      setDmrGrantMarkerTick((n) => n + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [dmrTier3TrunkTrack, dmrConfig.enabled, dmrState?.tier3?.activeGrants.length]);

  const handleClearDmrGrantsCache = useCallback(() => {
    freedDmrGrantIdsRef.current.clear();
  }, []);

  const handleToggleDmrRecording = useCallback(() => {
    const nextRec = !dmrRecordingRef.current;
    setDmrRecording(nextRec);
    if (nextRec) {
      // Ensure DMR decoder is enabled so incoming voice bursts are captured
      if (!dmrConfigRef.current.enabled) {
        setDmrConfig((prev) => ({ ...prev, enabled: true }));
        postToWorker({ type: 'config', partial: { dmrDecoderEnabled: true } });
      }
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot: dmrConfigRef.current.voiceSlot,
        recordEnabled: true,
        audioSampleRateHz: audioRef.current?.sampleRate ?? 48_000,
      });
    } else {
      finalizeAllDmrRecSlots();
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot: dmrConfigRef.current.voiceSlot,
        recordEnabled: false,
      });
    }
  }, [finalizeAllDmrRecSlots, postToDecoder, postToWorker]);

  const handleDeleteDmrClip = useCallback((id: string) => {
    setDmrClips((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target) URL.revokeObjectURL(target.blobUrl);
      return prev.filter((c) => c.id !== id);
    });
  }, []);

  const handleClearDmrClips = useCallback(() => {
    setDmrClips((prev) => {
      for (const c of prev) URL.revokeObjectURL(c.blobUrl);
      return [];
    });
  }, []);

  const handleUpsertDmrContact = useCallback(
    (draft: {
      kind: DmrEntityKind;
      id: number;
      alias: string;
      color?: SourceAliasColor;
      notes?: string;
    }) => {
      setDmrContacts((prev) => upsertDmrContact(prev, draft));
      const trimmed = draft.alias.trim().slice(0, 48);
      if (trimmed.length > 0) {
        const sourceKey = draft.kind === 'tg' ? `TG ${Math.round(draft.id)}` : String(Math.round(draft.id));
        handleUpsertSourceAlias({
          protocol: 'dmr',
          sourceKey,
          alias: trimmed,
          color: draft.color ?? (draft.kind === 'tg' ? 'violet' : 'cyan'),
          notes: draft.notes ?? '',
        });
      }
    },
    [handleUpsertSourceAlias],
  );

  const handleDeleteDmrContact = useCallback((key: string) => {
    setDmrContacts((prev) => deleteDmrContact(prev, key));
  }, []);

  const handleImportDmrContacts = useCallback(
    (incoming: readonly DmrContact[]) => {
      setDmrContacts((prev) => {
        let next = [...prev];
        for (const c of incoming) {
          next = upsertDmrContact(next, {
            kind: c.kind,
            id: c.id,
            alias: c.alias,
            color: c.color,
            notes: c.notes,
          });
        }
        return next;
      });
      for (const c of incoming) {
        handleUpsertSourceAlias({
          protocol: 'dmr',
          sourceKey: c.kind === 'tg' ? `TG ${c.id}` : String(c.id),
          alias: c.alias,
          color: c.color,
          notes: c.notes,
        });
      }
    },
    [handleUpsertSourceAlias],
  );

  const handleSetDmrBookLabel = useCallback(
    (kind: DmrEntityKind, id: number, label: string) => {
      const trimmed = label.trim();
      if (trimmed.length === 0) {
        handleDeleteDmrContact(makeDmrBookKey(kind, id));
      } else {
        handleUpsertDmrContact({ kind, id, alias: trimmed });
      }
    },
    [handleDeleteDmrContact, handleUpsertDmrContact],
  );

  const handleClearDmr = useCallback(() => {
    setDmrState(null);
    setDmrTransmissions([]);
    setDmrAudioFocus({ mode: 'auto' });
    dmrActiveTxRef.current.clear();
    lastLiveDmrSpeakerKeyRef.current = null;
    handleClearDmrGrantsCache();
    releaseDmrTrafficTap();
    postToDecoder({ type: 'clearDmr' });
  }, [handleClearDmrGrantsCache, postToDecoder, releaseDmrTrafficTap]);

  const handleUpdateTetraConfig = useCallback(
    (partial: Partial<TetraDecoderConfig>) => {
      setTetraConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { tetraDecoderEnabled: next.enabled },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearTetra = useCallback(() => {
    setTetraState(null);
    postToDecoder({ type: 'clearTetra' });
  }, [postToDecoder]);

  const handleUpdateMpt1327Config = useCallback(
    (partial: Partial<Mpt1327DecoderConfig>) => {
      setMpt1327Config((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { mpt1327DecoderEnabled: next.enabled },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearMpt1327 = useCallback(() => {
    setMpt1327State(null);
    postToDecoder({ type: 'clearMpt1327' });
  }, [postToDecoder]);

  const handleUpdateAprsConfig = useCallback(
    (partial: Partial<AprsDecoderConfig>) => {
      setAprsConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { aprsDecoderEnabled: next.enabled },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearAprs = useCallback(() => {
    setAprsState(null);
    postToDecoder({ type: 'clearAprs' });
  }, [postToDecoder]);

  const handleUpdateTpmsConfig = useCallback(
    (partial: Partial<TpmsDecoderConfig>) => {
      setTpmsConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { tpmsDecoderEnabled: next.enabled },
        });
        postToDecoder({
          type: 'config',
          lora: loraConfigRef.current,
          ism: ismConfigRef.current,
          tpms: next,
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleClearTpms = useCallback(() => {
    setTpmsState(null);
    postToDecoder({ type: 'clearTpms' });
  }, [postToDecoder]);

  const handleUpdateGeoConfig = useCallback(
    (partial: Partial<GeoDecoderConfig>) => {
      setGeoConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { geoDecoderEnabled: next.enabled },
        });
        postToDecoder({
          type: 'config',
          lora: loraConfigRef.current,
          ism: ismConfigRef.current,
          tpms: tpmsConfigRef.current,
          geo: next,
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleClearGeo = useCallback(() => {
    setGeoState(null);
    postToDecoder({ type: 'clearGeo' });
  }, [postToDecoder]);

  const handleUpdateGsmConfig = useCallback(
    (partial: Partial<GsmDecoderConfig>) => {
      setGsmConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: { gsmDecoderEnabled: next.enabled },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearGsm = useCallback(() => {
    setGsmState(null);
    postToDecoder({ type: 'clearGsm' });
  }, [postToDecoder]);

  const handleTuneGsmFreq = useCallback(
    async (freqHz?: number) => {
      const r = radioRef.current;
      const targetFreq = freqHz ?? r.centerFreqHz + r.vfoOffsetHz;
      setGsmConfig({ enabled: true });
      setConsoleOpen(true);

      let actualRate = r.sampleRateHz;
      if (actualRate < 1_024_000) {
        const targetRate = 1_024_000;
        actualRate = sourceRef.current
          ? await sourceRef.current.setSampleRate(targetRate)
          : targetRate;
      }

      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);
      const halfSpan = actualRate * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 80_000) {
        nextCenter = Math.round(targetFreq - 200_000);
        nextVfo = 200_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        sampleRateHz: actualRate,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'WFM',
        bandwidthHz: 200_000,
      }));
      postToWorker({
        type: 'config',
        partial: {
          sampleRateHz: actualRate,
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'WFM',
          bandwidthHz: 200_000,
          gsmDecoderEnabled: true,
        },
      });
    },
    [postToWorker],
  );

  const handleUpdateLteConfig = useCallback(
    (partial: Partial<LteDecoderConfig>) => {
      setLteConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            lteDecoderEnabled: next.enabled,
            lteDecoderMode: next.mode,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearLte = useCallback(() => {
    setLteState(null);
    postToDecoder({ type: 'clearLte' });
  }, [postToDecoder]);

  const handleTuneLteFreq = useCallback(
    async (freqHz?: number, modeOverride?: LteDecoderMode) => {
      const r = radioRef.current;
      const nextMode = modeOverride ?? lteConfigRef.current.mode;
      const targetFreq =
        freqHz ?? (nextMode === 'nbiot' ? r.centerFreqHz + r.vfoOffsetHz : r.centerFreqHz);

      setLteConfig({ enabled: true, mode: nextMode });
      setConsoleOpen(true);

      let actualRate = r.sampleRateHz;
      if (nextMode === 'lte' && Math.abs(actualRate - 2_048_000) > 40_000) {
        const targetRate = 2_048_000;
        actualRate = sourceRef.current
          ? await sourceRef.current.setSampleRate(targetRate)
          : targetRate;
      }

      let nextCenter = r.centerFreqHz;
      let nextVfo = r.vfoOffsetHz;
      if (nextMode === 'lte') {
        nextCenter = Math.round(targetFreq);
        nextVfo = 0;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      } else {
        nextVfo = Math.round(targetFreq - r.centerFreqHz);
        const halfSpan = actualRate * 0.42;
        if (Math.abs(nextVfo) > halfSpan) {
          nextCenter = Math.round(targetFreq - 150_000);
          nextVfo = 150_000;
          if (sourceRef.current) {
            await sourceRef.current.setCenterFrequency(nextCenter);
          }
          setClearSignal((n) => n + 1);
        }
      }

      setRadio((prev) => ({
        ...prev,
        sampleRateHz: actualRate,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
      }));
      postToWorker({
        type: 'config',
        partial: {
          sampleRateHz: actualRate,
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          lteDecoderEnabled: true,
          lteDecoderMode: nextMode,
        },
      });
    },
    [postToWorker],
  );

  const handleUpdateVdl2Config = useCallback(
    (partial: Partial<Vdl2DecoderConfig>) => {
      setVdl2Config((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            vdl2DecoderEnabled: next.enabled,
            vdl2ChannelsHz: next.channelsHz,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleClearVdl2 = useCallback(() => {
    setVdl2State(null);
    postToDecoder({ type: 'clearVdl2' });
  }, [postToDecoder]);

  const handleTuneVdl2Preset = useCallback(
    async (region: Exclude<Vdl2RegionPresetId, 'vfo'>) => {
      setErrorMessage(null);
      const preset = VDL2_REGION_PRESETS[region];
      const targetCenter = preset.centerFreqHz;
      const vfoOffsetHz = preset.primaryFreqHz - targetCenter;
      const targetRate = 1_024_000;

      try {
        let actualRate = targetRate;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
          await sourceRef.current.setCenterFrequency(targetCenter);
        }

        if (radioRef.current.demodPlaying) {
          await audioRef.current?.suspend();
        }

        setRadio((prev) => ({
          ...prev,
          centerFreqHz: targetCenter,
          vfoOffsetHz,
          sampleRateHz: actualRate,
          mode: 'NFM',
          bandwidthHz: 25_000,
          demodPlaying: false,
        }));
        setVdl2Config({
          enabled: true,
          region,
          channelsHz: preset.channelsHz,
        });
        setConsoleOpen(true);
        setClearSignal((n) => n + 1);

        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: targetCenter,
            vfoOffsetHz,
            sampleRateHz: actualRate,
            mode: 'NFM',
            bandwidthHz: 25_000,
            demodPlaying: false,
            vdl2DecoderEnabled: true,
            vdl2ChannelsHz: preset.channelsHz,
          },
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToWorker],
  );

  const handleTuneTetraFreq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      setTetraConfig({ enabled: true });
      setTetraState(null);
      setConsoleOpen(true);

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 25_000,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 25_000,
          tetraDecoderEnabled: true,
        },
      });
      postToDecoder({ type: 'clearTetra' });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneMpt1327Freq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      setMpt1327Config({ enabled: true });
      setMpt1327State(null);
      setConsoleOpen(true);

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 12_500,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 12_500,
          mpt1327DecoderEnabled: true,
        },
      });
      postToDecoder({ type: 'clearMpt1327' });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneAprsFreq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      setAprsConfig({ enabled: true });
      setConsoleOpen(true);

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 12_500,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 12_500,
          aprsDecoderEnabled: true,
        },
      });
    },
    [postToWorker],
  );

  const handleTuneTpmsFreq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      setTpmsConfig((prev) => {
        const next = { ...prev, enabled: true };
        postToDecoder({
          type: 'config',
          lora: loraConfigRef.current,
          ism: ismConfigRef.current,
          tpms: next,
        });
        return next;
      });
      setConsoleOpen(true);

      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 40_000) {
        nextCenter = Math.round(targetFreq - 180_000);
        nextVfo = 180_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 25_000,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 25_000,
          tpmsDecoderEnabled: true,
        },
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneGeoFreq = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? 868_300_000;
      setGeoConfig((prev) => {
        const next = { ...prev, enabled: true };
        postToDecoder({
          type: 'config',
          lora: loraConfigRef.current,
          ism: ismConfigRef.current,
          tpms: tpmsConfigRef.current,
          geo: next,
        });
        return next;
      });
      setConsoleOpen(true);

      const r = radioRef.current;
      let actualRate = r.sampleRateHz;
      // Ensure at least 1.024 MSPS so the 512 kHz GEO FSK tap cleanly captures ±85 kHz deviation
      if (actualRate < 1_024_000) {
        const targetRate = 1_024_000;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
        } else {
          actualRate = targetRate;
        }
      }

      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);
      const halfSpan = actualRate * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 60_000) {
        nextCenter = Math.round(targetFreq - 180_000);
        nextVfo = 180_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        sampleRateHz: actualRate,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'WFM',
        bandwidthHz: 200_000,
      }));
      postToWorker({
        type: 'config',
        partial: {
          sampleRateHz: actualRate,
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'WFM',
          bandwidthHz: 200_000,
          geoDecoderEnabled: true,
        },
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneDmrBand = useCallback(
    async (freqHz?: number) => {
      const targetFreq = freqHz ?? radioRef.current.centerFreqHz + radioRef.current.vfoOffsetHz;
      const nextVoiceSlot: DmrVoiceSlotFilter =
        dmrConfigRef.current.voiceSlot === 'off' ? 'any' : dmrConfigRef.current.voiceSlot;
      setDmrConfig((prev) => ({ ...prev, enabled: true, voiceSlot: nextVoiceSlot }));
      if (!consoleDismissedRef.current) setConsoleOpen(true);

      // Pause analog NFM audio & DAB audio so AMBE+2 digital speech plays cleanly without 4-FSK buzz
      setDabAudioStatus(null);
      postToDecoder({ type: 'selectDabService', service: null });
      let audioRate = 48_000;
      if (audioRef.current) {
        audioRef.current.clearBuffer();
        audioRate = await audioRef.current.ensureStarted();
        audioRef.current.setVolume(radioRef.current.volume);
        audioRef.current.setMuted(radioRef.current.muted);
      }

      // Set NFM 12.5 kHz channel width cleanly for DMR (7.6 kHz occupied BW)
      const r = radioRef.current;
      let nextCenter = r.centerFreqHz;
      let nextVfo = Math.round(targetFreq - r.centerFreqHz);

      // If target frequency is outside safe span or near DC spike, recenter slightly offset (-150 kHz)
      const halfSpan = r.sampleRateHz * 0.42;
      if (Math.abs(nextVfo) > halfSpan || Math.abs(nextVfo) < 20_000) {
        nextCenter = Math.round(targetFreq - 150_000);
        nextVfo = 150_000;
        if (sourceRef.current) {
          await sourceRef.current.setCenterFrequency(nextCenter);
        }
        setClearSignal((n) => n + 1);
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: nextCenter,
        vfoOffsetHz: nextVfo,
        mode: 'NFM',
        bandwidthHz: 12_500,
        demodPlaying: false,
      }));
      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: nextCenter,
          vfoOffsetHz: nextVfo,
          mode: 'NFM',
          bandwidthHz: 12_500,
          demodPlaying: false,
          dmrDecoderEnabled: true,
          dabSelectedSubchannel: null,
        },
      });
      postToDecoder({ type: 'clearDmr' });
      postToDecoder({
        type: 'setDmrVoice',
        voiceSlot: nextVoiceSlot,
        recordEnabled: dmrRecordingRef.current,
        audioSampleRateHz: audioRate,
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleSelectDabService = useCallback(
    async (svc: DabServiceInfo | null) => {
      if (
        !svc ||
        svc.subChId === null ||
        svc.startCu === null ||
        svc.sizeCu === null ||
        svc.bitrateKbps === null ||
        svc.protectionType === null ||
        svc.protectionLevel === null
      ) {
        setDabAudioStatus(null);
        postToWorker({ type: 'config', partial: { dabSelectedSubchannel: null } });
        postToDecoder({ type: 'selectDabService', service: null });
        audioRef.current?.clearBuffer();
        if (!radioRef.current.demodPlaying) {
          await audioRef.current?.suspend();
        }
        return;
      }

      // Stop analog VFO demodulation so FM/AM static never mixes with stereo DAB audio
      if (radioRef.current.demodPlaying) {
        setRadio((prev) => ({ ...prev, demodPlaying: false }));
      }

      audioRef.current?.clearBuffer();
      let audioRate = 48_000;
      if (audioRef.current) {
        audioRate = await audioRef.current.ensureStarted();
        audioRef.current.setVolume(radioRef.current.volume);
        audioRef.current.setMuted(radioRef.current.muted);
      }

      const selected: DabSelectedSubchannel = {
        sid: svc.sid,
        label: svc.label,
        subChId: svc.subChId,
        startCu: svc.startCu,
        sizeCu: svc.sizeCu,
        bitrateKbps: svc.bitrateKbps,
        codec: svc.codec,
        protectionType: svc.protectionType,
        protectionLevel: svc.protectionLevel,
        motAppType: svc.motAppType,
      };

      postToDecoder({
        type: 'selectDabService',
        service: selected,
        audioSampleRateHz: audioRate,
      });
      postToWorker({
        type: 'config',
        partial: {
          demodPlaying: false,
          dabSelectedSubchannel: {
            subChId: selected.subChId,
            startCu: selected.startCu,
            sizeCu: selected.sizeCu,
          },
        },
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleUpdateDabConfig = useCallback(
    (partial: Partial<DabDecoderConfig>) => {
      setDabConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            dabDecoderEnabled: next.enabled,
            ...(next.enabled ? {} : { dabSelectedSubchannel: null }),
          },
        });
        if (!next.enabled) {
          setDabEnsemble(null);
          setDabAudioStatus(null);
          postToDecoder({ type: 'selectDabService', service: null });
          audioRef.current?.clearBuffer();
        }
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneDabChannel = useCallback(
    async (block: string, freqHz: number) => {
      setErrorMessage(null);
      const targetRate = 2_048_000;

      try {
        let actualRate = targetRate;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
          await sourceRef.current.setCenterFrequency(freqHz);
        }

        if (radioRef.current.demodPlaying) {
          await audioRef.current?.suspend();
        }
        audioRef.current?.clearBuffer();

        setRadio((prev) => ({
          ...prev,
          centerFreqHz: freqHz,
          vfoOffsetHz: 0,
          sampleRateHz: actualRate,
          demodPlaying: false,
        }));
        setLoraConfig((prev) => ({ ...prev, enabled: false }));
        setAdsbConfig((prev) => ({ ...prev, enabled: false }));
        setAcarsConfig((prev) => ({ ...prev, enabled: false }));
        setIsmConfig((prev) => ({ ...prev, enabled: false }));
        setDabConfig({ enabled: true, channelBlock: block });
        setDabEnsemble(null);
        setDabAudioStatus(null);
        setClearSignal((n) => n + 1);

        postToDecoder({ type: 'clearDab', freqHz });
        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: freqHz,
            vfoOffsetHz: 0,
            sampleRateHz: actualRate,
            demodPlaying: false,
            loraDecoderEnabled: false,
            adsbDecoderEnabled: false,
            acarsDecoderEnabled: false,
            ismDecoderEnabled: false,
            dabDecoderEnabled: true,
            dabSelectedSubchannel: null,
          },
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToDecoder, postToWorker],
  );

  const handleUpdateIsmConfig = useCallback(
    (partial: Partial<IsmDecoderConfig>) => {
      setIsmConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            ismDecoderEnabled: next.enabled,
            ismBandwidthHz: next.bandwidthHz,
            ismThresholdDb: next.thresholdDb,
          },
        });
        postToDecoder({
          type: 'config',
          lora: loraConfigRef.current,
          ism: next,
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToDecoder, postToWorker],
  );

  const handleTuneIsmPreset = useCallback(
    async (freqHz: number) => {
      setErrorMessage(null);
      // Offset center -120 kHz from target ISM frequency to stay completely clear of RTL-SDR DC spike
      const targetCenter = freqHz - 120_000;
      const vfoOffsetHz = 120_000;
      const targetRate = 1_024_000;

      try {
        let actualRate = targetRate;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
          await sourceRef.current.setCenterFrequency(targetCenter);
        }

        if (radioRef.current.demodPlaying) {
          await audioRef.current?.suspend();
        }

        const nextIsm: IsmDecoderConfig = {
          ...ismConfigRef.current,
          enabled: true,
        };
        setRadio((prev) => ({
          ...prev,
          centerFreqHz: targetCenter,
          vfoOffsetHz,
          sampleRateHz: actualRate,
          mode: 'AM',
          bandwidthHz: 10_000,
          demodPlaying: false,
        }));
        setLoraConfig((prev) => ({ ...prev, enabled: false }));
        setAdsbConfig((prev) => ({ ...prev, enabled: false }));
        setAcarsConfig((prev) => ({ ...prev, enabled: false }));
        setIsmConfig(nextIsm);
        setConsoleOpen(true);
        setClearSignal((n) => n + 1);

        postToDecoder({
          type: 'config',
          lora: { ...loraConfigRef.current, enabled: false },
          ism: nextIsm,
        });
        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: targetCenter,
            vfoOffsetHz,
            sampleRateHz: actualRate,
            mode: 'AM',
            bandwidthHz: 10_000,
            demodPlaying: false,
            loraDecoderEnabled: false,
            adsbDecoderEnabled: false,
            acarsDecoderEnabled: false,
            ismDecoderEnabled: true,
            ismBandwidthHz: nextIsm.bandwidthHz,
            ismThresholdDb: nextIsm.thresholdDb,
          },
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToDecoder, postToWorker],
  );

  const handleUpdateAcarsConfig = useCallback(
    (partial: Partial<AcarsDecoderConfig>) => {
      setAcarsConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            acarsDecoderEnabled: next.enabled,
            acarsChannelsHz: next.channelsHz,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleTuneAcarsPreset = useCallback(
    async (region: Exclude<AcarsRegionPresetId, 'vfo'>) => {
      setErrorMessage(null);
      const preset = ACARS_REGION_PRESETS[region];
      const targetCenter = preset.centerFreqHz;
      const primaryFreq = preset.primaryFreqHz;
      const vfoOffsetHz = primaryFreq - targetCenter;
      const targetRate = 1_024_000;

      try {
        let actualRate = targetRate;
        if (sourceRef.current) {
          actualRate = await sourceRef.current.setSampleRate(targetRate);
          await sourceRef.current.setCenterFrequency(targetCenter);
        }

        setRadio((prev) => ({
          ...prev,
          centerFreqHz: targetCenter,
          vfoOffsetHz,
          sampleRateHz: actualRate,
          mode: 'AM',
          bandwidthHz: 10_000,
        }));
        setLoraConfig((prev) => ({ ...prev, enabled: false }));
        setAdsbConfig((prev) => ({ ...prev, enabled: false }));
        setIsmConfig((prev) => ({ ...prev, enabled: false }));
        setAcarsConfig({
          enabled: true,
          region,
          channelsHz: preset.channelsHz,
        });
        setConsoleOpen(true);
        setClearSignal((n) => n + 1);

        postToWorker({
          type: 'config',
          partial: {
            centerFreqHz: targetCenter,
            vfoOffsetHz,
            sampleRateHz: actualRate,
            mode: 'AM',
            bandwidthHz: 10_000,
            loraDecoderEnabled: false,
            adsbDecoderEnabled: false,
            ismDecoderEnabled: false,
            acarsDecoderEnabled: true,
            acarsChannelsHz: preset.channelsHz,
          },
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    },
    [postToWorker],
  );

  const handleUpdateAdsbConfig = useCallback(
    (partial: Partial<AdsbDecoderConfig>) => {
      setAdsbConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({
          type: 'config',
          partial: {
            adsbDecoderEnabled: next.enabled,
            adsbIncludeDf11: next.includeDf11,
            adsbMinSnrDb: next.minSnrDb,
          },
        });
        if (next.enabled) setConsoleOpen(true);
        return next;
      });
    },
    [postToWorker],
  );

  const handleTuneAdsb1090 = useCallback(async () => {
    setErrorMessage(null);
    const targetFreq = 1_090_000_000;
    const targetRate = 2_000_000;

    try {
      let actualRate = targetRate;
      if (sourceRef.current) {
        actualRate = await sourceRef.current.setSampleRate(targetRate);
        await sourceRef.current.setCenterFrequency(targetFreq);
      }

      // Pause audio demodulation so 1090 MHz pulse static doesn't blast speakers
      if (radioRef.current.demodPlaying) {
        await audioRef.current?.suspend();
      }

      setRadio((prev) => ({
        ...prev,
        centerFreqHz: targetFreq,
        vfoOffsetHz: 0,
        sampleRateHz: actualRate,
        demodPlaying: false,
      }));
      setLoraConfig((prev) => ({ ...prev, enabled: false }));
      setAcarsConfig((prev) => ({ ...prev, enabled: false }));
      setIsmConfig((prev) => ({ ...prev, enabled: false }));
      setAdsbConfig((prev) => ({ ...prev, enabled: true }));
      setConsoleOpen(true);
      setClearSignal((n) => n + 1);

      postToWorker({
        type: 'config',
        partial: {
          centerFreqHz: targetFreq,
          vfoOffsetHz: 0,
          sampleRateHz: actualRate,
          demodPlaying: false,
          loraDecoderEnabled: false,
          acarsDecoderEnabled: false,
          ismDecoderEnabled: false,
          adsbDecoderEnabled: true,
          adsbIncludeDf11: adsbConfigRef.current.includeDf11,
          adsbMinSnrDb: adsbConfigRef.current.minSnrDb,
        },
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, [postToWorker]);

  const handleExportBurst = useCallback((burstId: string) => {
    const burst = savedBurstsRef.current.get(burstId);
    if (!burst) return;
    const payload = {
      version: 1,
      id: burst.id,
      timestampMs: burst.timestampMs,
      centerFreqHz: burst.centerFreqHz,
      channelFreqHz: burst.channelFreqHz,
      sampleRateHz: burst.sampleRateHz,
      bandwidthHz: burst.bandwidthHz,
      peakSnrDb: burst.peakSnrDb,
      iqBase64: float32ToBase64(burst.iq),
    };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lora-burst-${(burst.channelFreqHz / 1_000_000).toFixed(3)}MHz.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleImportBurstFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as {
          id?: string;
          timestampMs?: number;
          centerFreqHz: number;
          channelFreqHz: number;
          sampleRateHz: number;
          bandwidthHz: number;
          peakSnrDb?: number;
          iqBase64: string;
        };
        const iq = base64ToFloat32(parsed.iqBase64);
        const burst: IqBurstCapture = {
          id: parsed.id ?? `replay-${Date.now()}`,
          timestampMs: Date.now(),
          centerFreqHz: parsed.centerFreqHz,
          channelFreqHz: parsed.channelFreqHz,
          sampleRateHz: parsed.sampleRateHz,
          bandwidthHz: parsed.bandwidthHz,
          peakSnrDb: parsed.peakSnrDb ?? 10,
          iq,
        };
        savedBurstsRef.current.set(burst.id, { ...burst, iq: new Float32Array(iq) });
        setConsoleOpen(true);
        postToDecoder({ type: 'burst', burst }, [burst.iq.buffer]);
      } catch (err) {
        setErrorMessage(
          `Failed to replay burst JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [postToDecoder],
  );

  // Global keyboard shortcuts (automatically paused while typing in inputs/selects)
  const shortcutHandlersRef = useRef<{ onKeyDown: (e: KeyboardEvent) => void }>({
    onKeyDown: () => {},
  });
  shortcutHandlersRef.current.onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey) return;

    const target = e.target;
    const isTyping =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (e.key === 'Escape') {
      if (shortcutsOpen) {
        e.preventDefault();
        setShortcutsOpen(false);
        return;
      }
      if (!isTyping && (pinMode || labelMode)) {
        e.preventDefault();
        setPinMode(false);
        setLabelMode(false);
      }
      return;
    }

    if (isTyping) return;

    const key = e.key;
    const lower = key.toLowerCase();

    if (key === '?') {
      e.preventDefault();
      setShortcutsOpen((prev) => !prev);
      return;
    }
    if (shortcutsOpen) return;

    const r = radioRef.current;
    const d = displayRef.current;

    if (lower === 'p') {
      e.preventDefault();
      void handleToggleDemodPlay();
    } else if (lower === 'm') {
      e.preventDefault();
      handleToggleMute();
    } else if (key === '[') {
      e.preventDefault();
      handleChangeVolume(Math.max(0, Number((r.volume - 0.05).toFixed(2))));
    } else if (key === ']') {
      e.preventDefault();
      handleChangeVolume(Math.min(1, Number((r.volume + 0.05).toFixed(2))));
    } else if (lower === 's') {
      e.preventDefault();
      handleToggleSquelch(!r.squelchEnabled);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      e.preventDefault();
      const stepHz = e.shiftKey ? 100_000 : e.altKey ? 1_000 : 10_000;
      const dir = key === 'ArrowRight' ? 1 : -1;
      void handleSetTunedFrequency(Math.max(100_000, r.centerFreqHz + r.vfoOffsetHz + dir * stepHz));
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      e.preventDefault();
      const stepHz = e.shiftKey ? 1_000_000 : 100_000;
      const dir = key === 'ArrowUp' ? 1 : -1;
      handlePanCenterFrequency(r.centerFreqHz + dir * stepHz);
    } else if (lower === 'c') {
      e.preventDefault();
      void handleRecenter();
    } else if (lower === 'f') {
      e.preventDefault();
      freqInputRef.current?.focus();
      freqInputRef.current?.select();
    } else if (key === '1') {
      e.preventDefault();
      handleSelectMode('WFM');
    } else if (key === '2') {
      e.preventDefault();
      handleSelectMode('NFM');
    } else if (key === '3') {
      e.preventDefault();
      handleSelectMode('AM');
    } else if (key === '4') {
      e.preventDefault();
      handleSelectMode('USB');
    } else if (key === '5') {
      e.preventDefault();
      handleSelectMode('LSB');
    } else if (key === ',' || key === '.') {
      e.preventDefault();
      const dir = key === '.' ? 1 : -1;
      const bwStep =
        effectiveModeMeta.maxBandwidthHz > 50_000
          ? 5_000
          : effectiveModeMeta.maxBandwidthHz > 8_000
            ? 1_000
            : 200;
      const nextBw = Math.max(
        effectiveModeMeta.minBandwidthHz,
        Math.min(effectiveModeMeta.maxBandwidthHz, effectiveBandwidthHz + dir * bwStep),
      );
      if (activeBandwidthKind === 'ism') {
        handleUpdateIsmConfig({
          bandwidthHz: Math.max(10_000, Math.min(200_000, Math.round(nextBw / 1000) * 1000)),
        });
      } else if (activeBandwidthKind === 'lora') {
        handleUpdateLoraConfig({
          profile: 'custom',
          bandwidthHz: dir > 0 ? 250_000 : 125_000,
        });
      } else {
        handleChangeBandwidth(nextBw);
      }
    } else if (key === '+' || key === '=' || key === '-') {
      e.preventDefault();
      const factor = key === '-' ? 0.75 : 1.35;
      const nextZoom = Math.max(1, Math.min(32, Number((d.zoom * factor).toFixed(2))));
      const maxPan = Math.max(0, 0.5 - 0.5 / nextZoom);
      handleChangeZoomPan(nextZoom, Math.max(-maxPan, Math.min(maxPan, d.panNormalized)));
    } else if (key === '0') {
      e.preventDefault();
      handleChangeZoomPan(1, 0);
    } else if (lower === 'a') {
      e.preventDefault();
      handleAutoRangeContrast();
    } else if (lower === 'v') {
      e.preventDefault();
      setViewMode((m) =>
        m === 'spectrum'
          ? 'radar'
          : m === 'radar'
            ? 'packets'
            : m === 'packets'
              ? 'astronomy'
              : 'spectrum',
      );
    } else if (lower === 'n') {
      e.preventDefault();
      handlePinCurrentVfo();
    } else if (lower === 'l') {
      e.preventDefault();
      setActiveTab('labels');
    } else if (lower === 'b') {
      e.preventDefault();
      handleQuickBookmarkCurrent();
    } else if (lower === 'r') {
      if (deviceInfo) {
        e.preventDefault();
        handleToggleIqRecord();
      }
    } else if (lower === 'k' || key === '`') {
      e.preventDefault();
      if (viewMode === 'packets') {
        consoleDismissedRef.current = false;
        setViewMode('spectrum');
        setConsoleOpen(true);
      } else {
        setConsoleOpen((o) => {
          const next = !o;
          consoleDismissedRef.current = !next;
          return next;
        });
      }
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => shortcutHandlersRef.current.onKeyDown(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const handleExportFullPacketLog = useCallback(async () => {
    flushPendingPacketLog();
    const stored = await exportAllStoredPacketsFromDb();
    const list = stored.length > 0 ? stored : decodedPacketsRef.current;
    if (list.length === 0) return;
    const jsonl = serializePacketsJsonl(list);
    const blob = new Blob([jsonl], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-packet-log-${new Date().toISOString().slice(0, 10)}.jsonl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [flushPendingPacketLog]);

  const handleExportFullPacketLogClick = useCallback(() => {
    void handleExportFullPacketLog();
  }, [handleExportFullPacketLog]);

  const handleClearPacketLogDbClick = useCallback(() => {
    void handleClearPacketLogDb();
  }, [handleClearPacketLogDb]);

  const handleHasSavedBurst = useCallback((id: string) => savedBurstsRef.current.has(id), []);

  const handleClearAllPackets = useCallback(() => {
    if (pendingUiPacketsTimerRef.current !== null) {
      window.clearTimeout(pendingUiPacketsTimerRef.current);
      pendingUiPacketsTimerRef.current = null;
    }
    pendingUiPacketsRef.current = [];
    setDecodedPackets([]);
    setAdsbAircraft([]);
    setBurstLogs([]);
    setBurstsDetected(0);
    setDmrState(null);
    setTetraState(null);
    setMpt1327State(null);
    setVdl2State(null);
    setAprsState(null);
    setTpmsState(null);
    setGeoState(null);
    setPagerState(null);
    if (packetLogPrefsRef.current.enabled) {
      void handleClearPacketLogDb();
    }
    postToDecoder({ type: 'clearAdsb' });
    postToDecoder({ type: 'clearDmr' });
    postToDecoder({ type: 'clearTetra' });
    postToDecoder({ type: 'clearMpt1327' });
    postToDecoder({ type: 'clearVdl2' });
    postToDecoder({ type: 'clearAprs' });
    postToDecoder({ type: 'clearTpms' });
    postToDecoder({ type: 'clearGeo' });
    postToDecoder({ type: 'clearPager' });
  }, [handleClearPacketLogDb, postToDecoder]);

  const handleDockPacketConsoleBottom = useCallback(() => {
    consoleDismissedRef.current = false;
    setViewMode('spectrum');
    setConsoleOpen(true);
  }, []);

  const handleExpandPacketConsoleFull = useCallback(() => {
    setViewMode('packets');
  }, []);

  const handleClosePacketConsole = useCallback(() => {
    consoleDismissedRef.current = true;
    setConsoleOpen(false);
  }, []);

  const sharedPacketConsoleProps = {
    packets: decodedPackets,
    aircraft: adsbAircraft,
    burstLogs,
    burstsDetected,
    loraEnabled: loraConfig.enabled,
    adsbEnabled: adsbConfig.enabled,
    acarsEnabled: acarsConfig.enabled,
    vdl2Enabled: vdl2Config.enabled,
    aprsEnabled: aprsConfig.enabled,
    tpmsEnabled: tpmsConfig.enabled,
    geoEnabled: geoConfig.enabled,
    gsmEnabled: gsmConfig.enabled,
    lteEnabled: lteConfig.enabled,
    ismEnabled: ismConfig.enabled,
    dmrEnabled: dmrConfig.enabled,
    tetraEnabled: tetraConfig.enabled,
    mpt1327Enabled: mpt1327Config.enabled,
    pagerEnabled: pagerConfig.enabled,
    sstvEnabled: sstvConfig.enabled,
    lrptEnabled: lrptConfig.enabled,
    onClearPackets: handleClearAllPackets,
    onExportBurst: handleExportBurst,
    hasSavedBurst: handleHasSavedBurst,
    sourceAliases,
    onUpsertSourceAlias: handleUpsertSourceAlias,
    onDeleteSourceAlias: handleDeleteSourceAlias,
    onImportSourceAliases: handleImportSourceAliases,
    onClearSourceAliases: handleClearSourceAliases,
    packetLogPrefs,
    storedPacketCount,
    indexedDbAvailable: indexedDbSupported,
    onUpdatePacketLogPrefs: handleUpdatePacketLogPrefs,
    onExportFullPacketLog: handleExportFullPacketLogClick,
    onImportPacketLog: handleImportPacketLog,
    onClearPacketLogDb: handleClearPacketLogDbClick,
  };

  const showDockedConsole = !isMobile && consoleOpen && viewMode !== 'packets';

  const anyDecoderEnabled = Boolean(
    loraConfig.enabled ||
      adsbConfig.enabled ||
      acarsConfig.enabled ||
      vdl2Config.enabled ||
      aprsConfig.enabled ||
      tpmsConfig.enabled ||
      geoConfig.enabled ||
      gsmConfig.enabled ||
      lteConfig.enabled ||
      ismConfig.enabled ||
      dabConfig.enabled ||
      dmrConfig.enabled ||
      tetraConfig.enabled ||
      mpt1327Config.enabled ||
      pagerConfig.enabled ||
      sstvConfig.enabled ||
      lrptConfig.enabled,
  );

  const isCurrentFavourited = favourites.some(
    (f) => f.mode === radio.mode && Math.abs(f.tunedFreqHz - tunedFreqHz) <= 500,
  );

  const handleChangeEffectiveBandwidth = (bw: number) => {
    if (activeBandwidthKind === 'ism') {
      handleUpdateIsmConfig({
        bandwidthHz: Math.max(10_000, Math.min(200_000, Math.round(bw / 1000) * 1000)),
      });
    } else if (activeBandwidthKind === 'lora') {
      handleUpdateLoraConfig({
        profile: 'custom',
        bandwidthHz: bw >= 187_500 ? 250_000 : 125_000,
      });
    } else {
      handleChangeBandwidth(bw);
    }
  };

  // Single-pass memoized protocol counters for DecoderPanel (avoids 14x .filter() on every render)
  const packetCounts = useMemo(() => {
    let lora = 0;
    let adsb = 0;
    let acars = 0;
    let vdl2 = 0;
    let aprs = 0;
    let tpms = 0;
    let geo = 0;
    let gsm = 0;
    let lte = 0;
    let ism = 0;
    let dmr = 0;
    let tetra = 0;
    let mpt1327 = 0;
    let pager = 0;
    for (let i = 0; i < decodedPackets.length; i++) {
      switch (decodedPackets[i].protocol) {
        case 'adsb': adsb++; break;
        case 'acars': acars++; break;
        case 'vdl2': vdl2++; break;
        case 'aprs': aprs++; break;
        case 'tpms': tpms++; break;
        case 'geo': geo++; break;
        case 'gsm': gsm++; break;
        case 'lte': lte++; break;
        case 'ism': ism++; break;
        case 'dmr': dmr++; break;
        case 'tetra': tetra++; break;
        case 'mpt1327': mpt1327++; break;
        case 'pocsag':
        case 'flex': pager++; break;
        case 'sstv':
        case 'lrpt': break;
        default: lora++; break;
      }
    }
    return { lora, adsb, acars, vdl2, aprs, tpms, geo, gsm, lte, ism, dmr, tetra, mpt1327, pager };
  }, [decodedPackets]);

  const radarPacketPings = useMemo<RadarPacketPing[]>(() => {
    if (viewMode !== 'radar') return [];
    const aliasLookup = buildSourceAliasLookup(sourceAliases);
    const pings: RadarPacketPing[] = [];
    for (const pkt of decodedPackets) {
      if (pkt.protocol === 'adsb') continue; // ADS-B aircraft already have dedicated radar blips

      let lat: number | null = null;
      let lon: number | null = null;
      let kind: 'coord' | 'postal' = 'coord';
      let postalLabel: string | undefined;

      const coord = extractPacketCoordinate(pkt);
      if (coord) {
        lat = coord.lat;
        lon = coord.lon;
        kind = 'coord';
      } else if (postalCoordsDb) {
        const postal = extractPacketPostalCode(pkt);
        if (postal) {
          const hit = lookupPostalCoord(postalCoordsDb, postal.kind, postal.normalized);
          if (hit) {
            lat = hit.lat;
            lon = hit.lon;
            kind = 'postal';
            postalLabel = postal.normalized;
          }
        }
      }

      if (lat === null || lon === null) continue;

      const resolved = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
      const messageText =
        typeof pkt.details['Message Text'] === 'string' && pkt.details['Message Text'].trim().length > 0
          ? pkt.details['Message Text'].trim()
          : pkt.summary;
      pings.push({
        id: pkt.id,
        timestampMs: pkt.timestampMs,
        protocol: pkt.protocol,
        sourceLabel: resolved?.alias ?? pkt.sourceLabel,
        rawSourceLabel: pkt.sourceLabel,
        summary: messageText,
        lat,
        lon,
        kind,
        postalLabel,
      });
      if (pings.length >= 30) break;
    }
    return pings;
  }, [viewMode, decodedPackets, sourceAliases, postalCoordsDb]);

  const handleFocusPacketOnRadar = useCallback(
    (pkt?: DecodedPacket) => {
      setViewMode('radar');
      setMobileSheetDetent('closed');
      setMobileRadarListOpen(false);
      if (!pkt) return;
      const coord = extractPacketCoordinate(pkt);
      if (coord) {
        setRadarFocusTarget({ lat: coord.lat, lon: coord.lon, pingId: pkt.id, nonce: Date.now() });
        return;
      }
      const postal = extractPacketPostalCode(pkt);
      if (postal) {
        const resolveAndFocus = (db: PostalCoordsDb | null) => {
          if (!db) return;
          const hit = lookupPostalCoord(db, postal.kind, postal.normalized);
          if (hit) {
            setRadarFocusTarget({ lat: hit.lat, lon: hit.lon, pingId: pkt.id, nonce: Date.now() });
          }
        };
        if (postalCoordsDb) {
          resolveAndFocus(postalCoordsDb);
        } else {
          void loadPostalCoords().then((db) => {
            setPostalCoordsDb(db);
            resolveAndFocus(db);
          });
        }
      }
    },
    [postalCoordsDb],
  );

  // Dynamic D-prefixed Monitor markers for active DMR Tier III grants across ALL monitored TSCC sites
  const waterfallMonitorChannels = useMemo<MonitorChannel[]>(() => {
    void dmrGrantMarkerTick;
    if (!dmrConfig.enabled) return monitorChannels;

    const sites =
      dmrState?.tier3Sites && dmrState.tier3Sites.length > 0
        ? dmrState.tier3Sites.filter((s) => s.detected)
        : dmrState?.tier3?.detected
          ? [dmrState.tier3]
          : [];

    const now = Date.now();
    const freed = freedDmrGrantIdsRef.current;
    const byFreqKey = new Map<number, MonitorChannel>();
    let fallbackIdx = 1;

    // Show extra TSCC markers so the user sees every monitored control channel on the waterfall
    for (let i = 0; i < dmrExtraTsccFreqsHz.length; i++) {
      const f = dmrExtraTsccFreqsHz[i];
      const freqKey = Math.round(f / 1_000);
      const matchedSite = sites.find((s) => Math.abs(s.ccFreqHz - f) <= 4_000);
      byFreqKey.set(freqKey, {
        id: `dmr-tscc-${freqKey}`,
        label: matchedSite?.siteLabel ? `CC ${matchedSite.siteLabel}` : `TSCC ${i + 2}`,
        freqHz: f,
        mode: 'NFM',
        bandwidthHz: 12_500,
        enabled: true,
      });
    }

    if (dmrTier3TrunkTrack && sites.length > 0) {
      for (const site of sites) {
        const sitePlan =
          (site.siteLabel ? dmrTier3Plans[site.siteLabel] : undefined) ??
          dmrTier3Plans.default ??
          DEFAULT_T3_LCN_PLAN;
        for (const g of site.activeGrants) {
          if (g.cleared || freed.has(g.id)) continue;
          const isFollowed = dmrTier3Traffics.some((t) => t.grantId === g.id);
          if (!isFollowed && now - g.timestampMs > 12_000) continue;
          const freqHz = resolveTier3GrantFreqHz(g.lpcn, g.txFreqHz, sitePlan);
          if (freqHz === null) continue;
          const freqKey = Math.round(freqHz / 1_000);
          if (byFreqKey.has(freqKey) && !isFollowed) continue;
          const baseLbl = g.lpcn < 4095 ? `D${g.lpcn}` : `D${fallbackIdx++}`;
          const label = sites.length > 1 && site.siteLabel ? `${site.siteLabel} ${baseLbl}` : baseLbl;
          byFreqKey.set(freqKey, {
            id: `dmr-grant-${freqKey}`,
            label,
            freqHz,
            mode: 'NFM',
            bandwidthHz: 12_500,
            enabled: true,
          });
        }
      }
    }

    if (byFreqKey.size === 0) return monitorChannels;
    return [...monitorChannels, ...byFreqKey.values()];
  }, [
    monitorChannels,
    dmrTier3TrunkTrack,
    dmrConfig.enabled,
    dmrState?.tier3,
    dmrState?.tier3Sites,
    dmrTier3Traffics,
    dmrTier3Plans,
    dmrExtraTsccFreqsHz,
    dmrGrantMarkerTick,
  ]);

  const activeSpeakerTraffic =
    dmrTier3Traffics.find((t) => t.channelKey === dmrState?.activeAudioChannelKey) ??
    dmrTier3Traffics[0] ??
    null;

  const waterfallActiveMonitorId =
    activeMonitorId ??
    (dmrTier3TrunkTrack && activeSpeakerTraffic
      ? `dmr-grant-${Math.round(activeSpeakerTraffic.freqHz / 1_000)}`
      : null);

  const waterfallActiveMonitorIds = useMemo<string[]>(() => {
    if (!dmrConfig.enabled || dmrTier3Traffics.length === 0) return [];
    return dmrTier3Traffics.map((t) => `dmr-grant-${Math.round(t.freqHz / 1_000)}`);
  }, [dmrConfig.enabled, dmrTier3Traffics]);

  // Hydrate saved sweeps from IndexedDB on startup & restore most recent sweep
  useEffect(() => {
    let alive = true;
    void listSavedSweeps().then(async (list) => {
      if (!alive) return;
      setSavedSweeps(list);
      if (list.length > 0 && !sweepSnapshotRef.current) {
        const latest = await loadSavedSweep(list[0].id);
        if (alive && latest) {
          sweepSnapshotRef.current = latest;
          setSweepSnapshot(latest);
          setSweepSnapshotRev((r) => r + 1);
        }
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleChangeSweepRange = useCallback((startHz: number, endHz: number) => {
    setSweepStartHz(startHz);
    setSweepEndHz(endHz);
    try {
      localStorage.setItem('websdr.sweep.startHz.v1', String(startHz));
      localStorage.setItem('websdr.sweep.endHz.v1', String(endHz));
    } catch {
      // ignore
    }
  }, []);

  const handleChangeSweepDwellMs = useCallback((ms: number) => {
    const clamped = Math.max(20, Math.min(30_000, Math.round(ms)));
    setSweepDwellMs(clamped);
    try {
      localStorage.setItem('websdr.sweep.dwellMs.v1', String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const handleStopSweep = useCallback(() => {
    sweepAbortRef.current = true;
    sweepFftListenerRef.current = null;
    sweepIqRecTokenRef.current += 1;
    setSweepIqRecPeakId(null);
    setSweepIqRecTuning(false);
    sweepBulkIdRunningRef.current = false;
    sweepIdTokenRef.current += 1;
    if (sweepIdReportResolverRef.current) {
      const r = sweepIdReportResolverRef.current;
      sweepIdReportResolverRef.current = null;
      r(null);
    }
    setSweepBulkIdStatus({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
    setSweepIdPeakId(null);
    setSweepIdTuning(false);
    sweepRunningRef.current = false;
    setSweepStatus((prev) => ({ ...prev, running: false, currentFreqHz: null, etaMs: 0 }));
  }, []);

  const handleSaveSweepSnapshot = useCallback(async (customName?: string) => {
    const snap = sweepSnapshotRef.current;
    if (!snap) return;
    if (customName && customName.trim()) {
      snap.name = customName.trim();
    }
    const peakCount = extractSweepPeaks(snap, { minSnrDb: 8 }).length;
    await saveSweepToDb(snap, peakCount);
    const list = await listSavedSweeps();
    setSavedSweeps(list);
  }, []);

  const handleStartSweep = useCallback(
    async (overrideRange?: { startFreqHz: number; endFreqHz: number }) => {
      const src = sourceRef.current;
      if (!src || sweepRunningRef.current) return;

      // Cancel any active Bulk Identify / single Identify before starting a fresh sweep
      if (sweepBulkIdRunningRef.current || sweepIdPeakIdRef.current) {
        sweepBulkIdRunningRef.current = false;
        sweepIdTokenRef.current += 1;
        if (sweepIdReportResolverRef.current) {
          const r = sweepIdReportResolverRef.current;
          sweepIdReportResolverRef.current = null;
          r(null);
        }
        setSweepBulkIdStatus({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
        setSweepIdPeakId(null);
        setSweepIdTuning(false);
      }
      setSweepIdentifiedReports({});
      setSweepIdModalPeakId(null);

      const sHz = overrideRange?.startFreqHz ?? sweepStartHz;
      const eHz = overrideRange?.endFreqHz ?? sweepEndHz;
      const r = radioRef.current;
      const fs = r.sampleRateHz;
      const hops = planSweepHops(sHz, eHz, fs);
      if (hops.length === 0) return;

      // Pause live audio so hopping across bands does not emit demod static
      if (r.demodPlaying) {
        setRadio((prev) => ({ ...prev, demodPlaying: false }));
        postToWorker({ type: 'config', partial: { demodPlaying: false } });
        audioRef.current?.clearBuffer();
      }

      const snap = createSweepSnapshot({
        startFreqHz: sHz,
        endFreqHz: eHz,
        sampleRateHz: fs,
        dwellMs: sweepDwellMsRef.current,
        gainTenthsDb: r.gainTenthsDb,
        autoGain: r.autoGain,
        regionId,
      });
      sweepSnapshotRef.current = snap;
      setSweepSnapshot(snap);
      setSweepSnapshotRev((v) => v + 1);

      sweepAbortRef.current = false;
      sweepRunningRef.current = true;

      let measuredMsPerHop = sweepDwellMsRef.current + DEFAULT_HOP_OVERHEAD_MS;
      let passNum = 1;
      setSweepStatus({
        running: true,
        currentFreqHz: hops[0].centerFreqHz,
        hopIndex: 0,
        totalHops: hops.length,
        passNumber: 1,
        measuredMsPerHop,
        etaMs: hops.length * measuredMsPerHop,
      });

      const waitForHopFrames = (
        settleFrames: number,
        dwellMs: number,
      ): Promise<{ avg: Float32Array; max: Float32Array; count: number } | null> => {
        return new Promise((resolve) => {
          let seen = 0;
          let accumCount = 0;
          let sumBuf: Float32Array | null = null;
          let maxBuf: Float32Array | null = null;
          let dwellStartMs = 0;
          let done = false;

          const finish = () => {
            if (done) return;
            done = true;
            sweepFftListenerRef.current = null;
            window.clearTimeout(fallbackTimer);
            if (accumCount > 0 && sumBuf && maxBuf) {
              const avg = new Float32Array(sumBuf.length);
              for (let i = 0; i < sumBuf.length; i++) avg[i] = sumBuf[i] / accumCount;
              resolve({ avg, max: maxBuf, count: accumCount });
            } else {
              resolve(null);
            }
          };

          const fallbackTimer = window.setTimeout(finish, Math.max(900, dwellMs + 1_400));

          sweepFftListenerRef.current = (bins: Float32Array) => {
            if (sweepAbortRef.current) {
              finish();
              return;
            }
            seen++;
            if (seen <= settleFrames) return;
            const now = performance.now();
            if (accumCount === 0) {
              dwellStartMs = now;
              sumBuf = new Float32Array(bins.length);
              maxBuf = new Float32Array(bins.length);
              maxBuf.fill(-Infinity);
            }
            if (sumBuf && maxBuf && bins.length === sumBuf.length) {
              for (let i = 0; i < bins.length; i++) {
                const v = bins[i];
                sumBuf[i] += v;
                if (v > maxBuf[i]) maxBuf[i] = v;
              }
              accumCount++;
            }
            if (now - dwellStartMs >= dwellMs && accumCount >= 1) {
              finish();
            }
          };
        });
      };

      try {
        let lastUiBumpMs = 0;
        while (!sweepAbortRef.current && sourceRef.current === src) {
          for (let hIdx = 0; hIdx < hops.length; hIdx++) {
            if (sweepAbortRef.current || sourceRef.current !== src) break;
            const hop = hops[hIdx];
            const hopStartPerf = performance.now();
            const currentDwell = sweepDwellMsRef.current;

            const actualFreq = await src.setCenterFrequency(hop.centerFreqHz);
            if (sweepAbortRef.current || sourceRef.current !== src) break;
            postToWorker({ type: 'config', partial: { centerFreqHz: actualFreq } });

            const result = await waitForHopFrames(2, currentDwell);
            if (sweepAbortRef.current || sourceRef.current !== src) break;

            if (result) {
              stitchHopIntoSnapshot(
                snap,
                { ...hop, centerFreqHz: actualFreq },
                result.avg,
                result.max,
                result.count,
                fs,
              );
              snap.hopsCompleted = Math.max(snap.hopsCompleted, hIdx + 1);
              snap.dwellMs = currentDwell;
              snap.gainTenthsDb = radioRef.current.gainTenthsDb;
              snap.autoGain = radioRef.current.autoGain;
            }

            const elapsedHopMs = Math.max(20, performance.now() - hopStartPerf);
            measuredMsPerHop =
              hIdx === 0 && passNum === 1
                ? elapsedHopMs
                : measuredMsPerHop * 0.8 + elapsedHopMs * 0.2;
            const remaining = Math.max(0, hops.length - (hIdx + 1));

            setSweepStatus({
              running: true,
              currentFreqHz: actualFreq,
              hopIndex: hIdx + 1,
              totalHops: hops.length,
              passNumber: passNum,
              measuredMsPerHop,
              etaMs: remaining * measuredMsPerHop,
            });

            const nowWall = performance.now();
            if (nowWall - lastUiBumpMs >= 140 || hIdx === hops.length - 1) {
              lastUiBumpMs = nowWall;
              setSweepSnapshotRev((v) => v + 1);
            }
          }

          if (sweepAbortRef.current || sourceRef.current !== src) break;

          snap.passesCompleted = passNum;
          setSweepSnapshotRev((v) => v + 1);
          const peakCount = extractSweepPeaks(snap, { minSnrDb: 8 }).length;
          await saveSweepToDb(snap, peakCount);
          const updatedList = await listSavedSweeps();
          setSavedSweeps(updatedList);

          if (!sweepContinuousRef.current) break;
          passNum++;
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Spectrum sweep failed');
      } finally {
        sweepFftListenerRef.current = null;
        sweepRunningRef.current = false;
        setSweepStatus((prev) => ({ ...prev, running: false, currentFreqHz: null, etaMs: 0 }));
        if (sweepSnapshotRef.current && sweepSnapshotRef.current.hopsCompleted > 0) {
          const pkCount = extractSweepPeaks(sweepSnapshotRef.current, { minSnrDb: 8 }).length;
          void saveSweepToDb(sweepSnapshotRef.current, pkCount).then(() =>
            listSavedSweeps().then(setSavedSweeps),
          );
        }
      }
    },
    [sweepStartHz, sweepEndHz, regionId, postToWorker],
  );

  const handleLoadSavedSweep = useCallback(
    async (id: string) => {
      if (sweepRunningRef.current) handleStopSweep();
      const loaded = await loadSavedSweep(id);
      if (loaded) {
        sweepBulkIdRunningRef.current = false;
        sweepIdTokenRef.current += 1;
        if (sweepIdReportResolverRef.current) {
          const r = sweepIdReportResolverRef.current;
          sweepIdReportResolverRef.current = null;
          r(null);
        }
        setSweepBulkIdStatus({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
        setSweepIdPeakId(null);
        setSweepIdTuning(false);
        sweepSnapshotRef.current = loaded;
        setSweepSnapshot(loaded);
        setSweepSnapshotRev((v) => v + 1);
        setSweepIdentifiedReports({});
        setSweepIdModalPeakId(null);
      }
    },
    [handleStopSweep],
  );

  const handleSelectSweepBaseline = useCallback(async (id: string | null) => {
    if (!id) {
      setSweepBaseline(null);
      return;
    }
    const loaded = await loadSavedSweep(id);
    setSweepBaseline(loaded);
  }, []);

  const handleRenameSavedSweep = useCallback(async (id: string, name: string) => {
    await renameSavedSweep(id, name);
    if (sweepSnapshotRef.current?.id === id) {
      sweepSnapshotRef.current.name = name.trim();
      setSweepSnapshot({ ...sweepSnapshotRef.current });
    }
    const list = await listSavedSweeps();
    setSavedSweeps(list);
  }, []);

  const handleDeleteSavedSweep = useCallback(async (id: string) => {
    await deleteSavedSweep(id);
    setSweepBaseline((prev) => (prev?.id === id ? null : prev));
    const list = await listSavedSweeps();
    setSavedSweeps(list);
  }, []);

  const handleImportSweepFiles = useCallback(
    async (
      files: File[],
      target: 'load' | 'baseline' = 'load',
    ): Promise<{ imported: SweepSnapshot[]; failed: Array<{ name: string; reason: string }> }> => {
      const existing = await listSavedSweeps();
      const usedIds = new Set(existing.map((s) => s.id));
      const imported: SweepSnapshot[] = [];
      const failed: Array<{ name: string; reason: string }> = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          const text = await file.text();
          const snap = deserializeSweepSnapshotJson(text, file.name);
          if (usedIds.has(snap.id)) {
            snap.id = `${snap.id}-imp-${Date.now()}-${i}`;
          }
          usedIds.add(snap.id);
          const peaks = extractSweepPeaks(snap, { minSnrDb: 8, maxPeaks: 800 });
          await saveSweepToDb(snap, peaks.length);
          imported.push(snap);
        } catch (err) {
          failed.push({
            name: file.name,
            reason: err instanceof Error ? err.message : 'Invalid sweep JSON',
          });
        }
      }

      if (imported.length > 0) {
        const refreshed = await listSavedSweeps();
        setSavedSweeps(refreshed);

        const activateSnapshot = (snap: SweepSnapshot) => {
          if (sweepRunningRef.current) handleStopSweep();
          sweepBulkIdRunningRef.current = false;
          sweepIdTokenRef.current += 1;
          if (sweepIdReportResolverRef.current) {
            const r = sweepIdReportResolverRef.current;
            sweepIdReportResolverRef.current = null;
            r(null);
          }
          setSweepBulkIdStatus({
            running: false,
            completed: 0,
            total: 0,
            currentFreqHz: null,
            etaMs: 0,
          });
          setSweepIdPeakId(null);
          setSweepIdTuning(false);
          sweepSnapshotRef.current = snap;
          setSweepSnapshot(snap);
          setSweepSnapshotRev((v) => v + 1);
          setSweepIdentifiedReports({});
          setSweepIdModalPeakId(null);
        };

        if (imported.length >= 2) {
          // Two or more scans imported at once: load #1 as Active and #2 as Baseline for instant comparison!
          activateSnapshot(imported[0]);
          setSweepBaseline(imported[1]);
        } else if (target === 'baseline') {
          setSweepBaseline(imported[0]);
        } else {
          activateSnapshot(imported[0]);
        }
      }

      return { imported, failed };
    },
    [handleStopSweep],
  );

  const handleExportSavedSweep = useCallback(async (id: string) => {
    const snap =
      sweepSnapshotRef.current?.id === id ? sweepSnapshotRef.current : await loadSavedSweep(id);
    if (!snap) return;
    const peaks = extractSweepPeaks(snap, { minSnrDb: 8, maxPeaks: 800 });
    const json = serializeSweepSnapshotJson(snap, peaks);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const safeName = snap.name
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-sweep-${safeName || 'scan'}-${new Date(snap.updatedAtMs).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleSwapSweepWithBaseline = useCallback(() => {
    const curActive = sweepSnapshotRef.current;
    if (!curActive || !sweepBaseline) return;
    if (sweepRunningRef.current) handleStopSweep();
    const nextActive = sweepBaseline;
    const nextBase = curActive;
    sweepSnapshotRef.current = nextActive;
    setSweepSnapshot(nextActive);
    setSweepSnapshotRev((v) => v + 1);
    setSweepBaseline(nextBase);
    setSweepIdentifiedReports({});
    setSweepIdModalPeakId(null);
  }, [sweepBaseline, handleStopSweep]);

  const handleTuneToSweepPeak = useCallback(
    async (freqHz: number, peak?: SweepPeak) => {
      if (sweepRunningRef.current) {
        handleStopSweep();
      }
      setViewMode('spectrum');
      if (peak) {
        setRadio((prev) => ({
          ...prev,
          mode: peak.suggestedMode,
          bandwidthHz: peak.suggestedBandwidthHz,
        }));
        postToWorker({
          type: 'config',
          partial: { mode: peak.suggestedMode, bandwidthHz: peak.suggestedBandwidthHz },
        });
      }
      await handleSetTunedFrequency(freqHz);
    },
    [handleStopSweep, postToWorker],
  );

  const handleRecordSweepPeakIq = useCallback(
    async (peak: SweepPeak) => {
      // Clicking the active row's button stops early and downloads immediately
      if (sweepIqRecPeakId === peak.id) {
        sweepIqRecTokenRef.current += 1;
        if (iqRecording) {
          postToWorker({ type: 'stopIqRecord' });
        } else {
          setSweepIqRecTuning(false);
          setSweepIqRecPeakId(null);
        }
        return;
      }

      const src = sourceRef.current;
      if (!src) return;

      if (sweepRunningRef.current) {
        handleStopSweep();
      }
      if (iqRecording) {
        postToWorker({ type: 'stopIqRecord' });
      }

      const token = ++sweepIqRecTokenRef.current;
      setDetectiveCapturing(false);
      setSweepIqRecPeakId(peak.id);
      setSweepIqRecTuning(true);

      // Offset-tune 200 kHz below target so the RTL-SDR DC spike stays outside the recorded 256 kSPS baseband
      const fs = radioRef.current.sampleRateHz;
      const offsetHz = Math.min(200_000, Math.max(80_000, Math.round(fs * 0.2)));
      const centerFreqHz = Math.max(500_000, Math.round(peak.freqHz - offsetHz));
      const vfoOffsetHz = Math.round(peak.freqHz - centerFreqHz);

      try {
        await src.setCenterFrequency(centerFreqHz);
        if (sweepIqRecTokenRef.current !== token || !sourceRef.current) return;
        setRadio((prev) => ({
          ...prev,
          centerFreqHz,
          vfoOffsetHz,
        }));
        postToWorker({
          type: 'config',
          partial: { centerFreqHz, vfoOffsetHz },
        });

        // Allow PLL & USB transfer buffers to settle before capturing I/Q
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 220);
        });
        if (sweepIqRecTokenRef.current !== token || !sourceRef.current) return;

        setSweepIqRecTuning(false);
        setIqRecording(true);
        setIqRecordElapsedSec(0);
        postToWorker({ type: 'startIqRecord', maxDurationSec: 5, purpose: 'download' });
      } catch (err) {
        if (sweepIqRecTokenRef.current === token) {
          setSweepIqRecTuning(false);
          setSweepIqRecPeakId(null);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [handleStopSweep, iqRecording, postToWorker, sweepIqRecPeakId],
  );

  const handleStopBulkIdentify = useCallback(() => {
    sweepBulkIdRunningRef.current = false;
    sweepIdTokenRef.current += 1;
    if (sweepIdReportResolverRef.current) {
      const r = sweepIdReportResolverRef.current;
      sweepIdReportResolverRef.current = null;
      r(null);
    }
    if (detectiveCapturingRef.current) {
      postToWorker({ type: 'stopIqRecord' });
    }
    setDetectiveCapturing(false);
    setDetectiveAnalyzing(false);
    setSweepIdTuning(false);
    setSweepIdPeakId(null);
    setSweepBulkIdStatus({ running: false, completed: 0, total: 0, currentFreqHz: null, etaMs: 0 });
  }, [postToWorker]);

  const runSingleSweepIdentify = useCallback(
    async (peak: SweepPeak, openModalOnDone: boolean): Promise<SignalDetectiveReport | null> => {
      const src = sourceRef.current;
      if (!src) return null;

      if (sweepRunningRef.current) {
        handleStopSweep();
      }
      if (iqRecording) {
        postToWorker({ type: 'stopIqRecord' });
      }

      const token = ++sweepIdTokenRef.current;
      sweepIdOpenModalRef.current = openModalOnDone;
      if (openModalOnDone) {
        setSweepIdModalPeakId(null);
      }
      setSweepIdPeakId(peak.id);
      setSweepIdTuning(true);
      setDetectiveError(null);
      setDetectiveAnalyzing(false);
      setDetectiveCapturing(false);
      setDetectiveElapsedSec(0);

      // Offset-tune 200 kHz below target so the RTL-SDR DC spike cannot fool Signal Detective
      const fs = radioRef.current.sampleRateHz;
      const offsetHz = Math.min(200_000, Math.max(80_000, Math.round(fs * 0.2)));
      const centerFreqHz = Math.max(500_000, Math.round(peak.freqHz - offsetHz));
      const vfoOffsetHz = Math.round(peak.freqHz - centerFreqHz);

      try {
        await src.setCenterFrequency(centerFreqHz);
        if (sweepIdTokenRef.current !== token || !sourceRef.current) return null;
        setRadio((prev) => ({
          ...prev,
          centerFreqHz,
          vfoOffsetHz,
        }));
        postToWorker({
          type: 'config',
          partial: { centerFreqHz, vfoOffsetHz },
        });

        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 220);
        });
        if (sweepIdTokenRef.current !== token || !sourceRef.current) return null;

        setSweepIdTuning(false);
        setDetectiveCapturing(true);
        setDetectiveElapsedSec(0);
        setIqRecording(false);

        const reportPromise = new Promise<SignalDetectiveReport | null>((resolve) => {
          const timeoutId = window.setTimeout(() => {
            if (sweepIdReportResolverRef.current === finish) {
              sweepIdReportResolverRef.current = null;
              setSweepIdPeakId(null);
              setDetectiveCapturing(false);
              setDetectiveAnalyzing(false);
              resolve(null);
            }
          }, 9_000);
          const finish = (rep: SignalDetectiveReport | null) => {
            window.clearTimeout(timeoutId);
            resolve(rep);
          };
          sweepIdReportResolverRef.current = finish;
        });

        postToWorker({ type: 'startIqRecord', maxDurationSec: 2.5, purpose: 'analyze' });
        return await reportPromise;
      } catch (err) {
        if (sweepIdTokenRef.current === token) {
          setSweepIdTuning(false);
          setSweepIdPeakId(null);
          setDetectiveCapturing(false);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
        return null;
      }
    },
    [handleStopSweep, iqRecording, postToWorker],
  );

  const handleIdentifySweepPeak = useCallback(
    async (peak: SweepPeak, forceRerun = false) => {
      if (!forceRerun && sweepIdentifiedReports[peak.id]) {
        setSweepIdModalPeakId(peak.id);
        return;
      }
      if (sweepBulkIdRunningRef.current) {
        handleStopBulkIdentify();
      }
      await runSingleSweepIdentify(peak, true);
    },
    [handleStopBulkIdentify, runSingleSweepIdentify, sweepIdentifiedReports],
  );

  const handleStartBulkIdentify = useCallback(
    async (peaks: readonly SweepPeak[]) => {
      if (!sourceRef.current || peaks.length === 0) return;
      if (sweepRunningRef.current) {
        handleStopSweep();
      }

      // Prefer un-identified peaks first; if every visible peak already has a report, re-run all of them
      const unIdentified = peaks.filter((p) => !sweepIdentifiedReports[p.id]);
      const queue = unIdentified.length > 0 ? unIdentified : [...peaks];
      if (queue.length === 0) return;

      sweepBulkIdRunningRef.current = true;
      let avgMsPerPeak = 2_950;
      setSweepBulkIdStatus({
        running: true,
        completed: 0,
        total: queue.length,
        currentFreqHz: queue[0].freqHz,
        etaMs: queue.length * avgMsPerPeak,
      });

      try {
        for (let i = 0; i < queue.length; i++) {
          if (!sweepBulkIdRunningRef.current || !sourceRef.current) break;
          const pk = queue[i];
          setSweepBulkIdStatus({
            running: true,
            completed: i,
            total: queue.length,
            currentFreqHz: pk.freqHz,
            etaMs: Math.max(0, (queue.length - i) * avgMsPerPeak),
          });
          const t0 = performance.now();
          const rep = await runSingleSweepIdentify(pk, false);
          if (!sweepBulkIdRunningRef.current || !sourceRef.current) break;
          const elapsed = performance.now() - t0;
          if (rep && elapsed > 500 && elapsed < 10_000) {
            avgMsPerPeak = avgMsPerPeak * 0.65 + elapsed * 0.35;
          }
          setSweepBulkIdStatus({
            running: true,
            completed: i + 1,
            total: queue.length,
            currentFreqHz: i + 1 < queue.length ? queue[i + 1].freqHz : null,
            etaMs: Math.max(0, (queue.length - (i + 1)) * avgMsPerPeak),
          });
        }
      } finally {
        sweepBulkIdRunningRef.current = false;
        setSweepBulkIdStatus({
          running: false,
          completed: 0,
          total: 0,
          currentFreqHz: null,
          etaMs: 0,
        });
      }
    },
    [handleStopSweep, runSingleSweepIdentify, sweepIdentifiedReports],
  );

  const handleUpdateTempestConfig = useCallback(
    (partial: Partial<TempestConfig>) => {
      setTempestConfig((prev) => {
        const next = { ...prev, ...partial };
        postToWorker({ type: 'setTempest', partial: next });
        return next;
      });
      if (partial.enabled === false) {
        setTempestFrame(null);
      }
    },
    [postToWorker],
  );

  const handleResetTempest = useCallback(() => {
    setTempestFrame(null);
    postToWorker({ type: 'resetTempest' });
  }, [postToWorker]);

  const handleOpenDecoderFromSweepIdentify = useCallback(
    async (dec: ActiveDecoderId, freqHz: number) => {
      if (sweepRunningRef.current) {
        handleStopSweep();
      }
      setViewMode(dec === 'dmr' ? 'dmr' : 'spectrum');
      setActiveTab('decoders');
      setActiveDecoder(dec);
      await handleSetTunedFrequency(freqHz);
      if (dec === 'dmr') handleUpdateDmrConfig({ enabled: true });
      else if (dec === 'tetra') handleUpdateTetraConfig({ enabled: true });
      else if (dec === 'mpt1327') handleUpdateMpt1327Config({ enabled: true });
      else if (dec === 'pager') handleUpdatePagerConfig({ enabled: true });
      else if (dec === 'ism') handleUpdateIsmConfig({ enabled: true });
      else if (dec === 'sstv') handleUpdateSstvConfig({ enabled: true });
      else if (dec === 'lrpt') handleUpdateLrptConfig({ enabled: true });
      else if (dec === 'lora') handleUpdateLoraConfig({ enabled: true });
      else if (dec === 'acars') handleUpdateAcarsConfig({ enabled: true });
      else if (dec === 'vdl2') handleUpdateVdl2Config({ enabled: true });
      else if (dec === 'aprs') handleUpdateAprsConfig({ enabled: true });
      else if (dec === 'tpms') handleUpdateTpmsConfig({ enabled: true });
      else if (dec === 'geo') handleUpdateGeoConfig({ enabled: true });
      else if (dec === 'gsm') handleUpdateGsmConfig({ enabled: true });
      else if (dec === 'lte') handleUpdateLteConfig({ enabled: true });
      else if (dec === 'adsb') handleUpdateAdsbConfig({ enabled: true });
      else if (dec === 'dab') handleUpdateDabConfig({ enabled: true });
      else if (dec === 'tempest') handleUpdateTempestConfig({ enabled: true });
    },
    [
      handleSetTunedFrequency,
      handleStopSweep,
      handleUpdateAcarsConfig,
      handleUpdateAdsbConfig,
      handleUpdateAprsConfig,
      handleUpdateDabConfig,
      handleUpdateDmrConfig,
      handleUpdateGeoConfig,
      handleUpdateGsmConfig,
      handleUpdateIsmConfig,
      handleUpdateLoraConfig,
      handleUpdateLrptConfig,
      handleUpdateLteConfig,
      handleUpdateMpt1327Config,
      handleUpdatePagerConfig,
      handleUpdateSstvConfig,
      handleUpdateTempestConfig,
      handleUpdateTetraConfig,
      handleUpdateTpmsConfig,
      handleUpdateVdl2Config,
    ],
  );

  const handleAddLabelFromSweepPeak = useCallback(
    (peak: SweepPeak, customTitle?: string) => {
      const idRep = sweepIdentifiedReports[peak.id];
      const isRfi = peak.isSuspectedRfi || idRep?.verdictKind === 'rfi';
      handleAddLabel({
        name: customTitle
          ? `${customTitle} (${(peak.freqHz / 1e6).toFixed(4)} MHz)`
          : `${(peak.freqHz / 1e6).toFixed(4)} MHz (${peak.bandLabel})`,
        freqHz: peak.freqHz,
        bandwidthHz: Math.min(250_000, Math.max(12_500, peak.estBandwidthHz)),
        notes: idRep
          ? `Signal Detective (${idRep.confidencePct}%): ${idRep.explanation}`
          : `Sweep peak: ${peak.peakDb.toFixed(1)} dB (+${peak.snrDb.toFixed(1)} dB SNR, BW ${(peak.estBandwidthHz / 1000).toFixed(1)} kHz${peak.rfiLabel ? `, ⚠ ${peak.rfiLabel}` : ''})`,
        category: isRfi
          ? 'rfi'
          : peak.bandCategory === 'broadcast'
            ? 'broadcast'
            : peak.profile === 'narrowband'
              ? 'digital'
              : 'utility',
        color: isRfi ? 'rose' : peak.snrDb >= 25 ? 'emerald' : 'cyan',
      });
    },
    [handleAddLabel, sweepIdentifiedReports],
  );

  const handleAddFavouriteFromSweepPeak = useCallback(
    (peak: SweepPeak) => {
      const preset = buildFavouriteFromState({
        name: `${(peak.freqHz / 1e6).toFixed(4)} MHz · ${peak.bandLabel}`,
        radio: {
          ...radioRef.current,
          centerFreqHz: peak.freqHz,
          vfoOffsetHz: 0,
          mode: peak.suggestedMode,
          bandwidthHz: peak.suggestedBandwidthHz,
        },
        monitorChannels: monitorChannelsRef.current,
        monitorConfig: monitorConfigRef.current,
        includeMonitor: false,
      });
      setFavourites((prev) => [preset, ...prev]);
    },
    [],
  );

  // ---------------------------------------------------------------------------
  // WebRTC Remote Server & Client Mode Lifecycle
  // ---------------------------------------------------------------------------

  const appendServerLog = useCallback((msg: string) => {
    const stamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setServerLogs((prev) => [`[${stamp}] ${msg}`, ...prev].slice(0, 60));
  }, []);

  const getLocalHardwareState = useCallback((): RemoteHardwareState => {
    const r = radioRef.current;
    return {
      centerFreqHz: r.centerFreqHz,
      sampleRateHz: r.sampleRateHz,
      gainTenthsDb: r.gainTenthsDb,
      autoGain: r.autoGain,
      ppmCorrection: r.ppmCorrection,
      directSampling: r.directSampling,
      biasTee: r.biasTee,
    };
  }, []);

  // Broadcast hardware state changes from host to all connected remote clients
  useEffect(() => {
    if (!webrtcHostRef.current) return;
    webrtcHostRef.current.broadcastHardwareState({
      centerFreqHz: radio.centerFreqHz,
      sampleRateHz: radio.sampleRateHz,
      gainTenthsDb: radio.gainTenthsDb,
      autoGain: radio.autoGain,
      ppmCorrection: radio.ppmCorrection,
      directSampling: radio.directSampling,
      biasTee: radio.biasTee,
    });
  }, [
    radio.centerFreqHz,
    radio.sampleRateHz,
    radio.gainTenthsDb,
    radio.autoGain,
    radio.ppmCorrection,
    radio.directSampling,
    radio.biasTee,
  ]);

  // Clean up WebRTC host on unmount
  useEffect(() => {
    return () => {
      webrtcHostRef.current?.close();
      webrtcHostRef.current = null;
    };
  }, []);

  const executeRemoteHardwareCommand = useCallback(
    async (op: RemoteHardwareOp, value: number | boolean): Promise<number | void> => {
      const src = sourceRef.current;
      if (!src || src.info.source === 'webrtc') {
        throw new Error('No local SDR hardware connected on host.');
      }
      switch (op) {
        case 'setCenterFreq': {
          const f = Math.round(Number(value));
          const actual = await src.setCenterFrequency(f);
          setRadio((prev) => ({ ...prev, centerFreqHz: actual }));
          postToWorker({ type: 'config', partial: { centerFreqHz: actual } });
          appendServerLog(`Remote CTRL tuned → ${(actual / 1e6).toFixed(4)} MHz`);
          return actual;
        }
        case 'setSampleRate': {
          const sr = Math.round(Number(value));
          const actual = await src.setSampleRate(sr);
          setRadio((prev) => ({ ...prev, sampleRateHz: actual }));
          postToWorker({ type: 'config', partial: { sampleRateHz: actual } });
          appendServerLog(`Remote CTRL sample rate → ${(actual / 1e6).toFixed(3)} MSPS`);
          return actual;
        }
        case 'setGain': {
          const g = Math.round(Number(value));
          const actual = await src.setGain(g);
          setRadio((prev) => ({ ...prev, gainTenthsDb: actual, autoGain: false }));
          appendServerLog(`Remote CTRL gain → ${(actual / 10).toFixed(1)} dB`);
          return actual;
        }
        case 'setAutoGain': {
          const en = Boolean(value);
          await src.setAutoGain(en);
          setRadio((prev) => ({ ...prev, autoGain: en }));
          appendServerLog(`Remote CTRL AGC → ${en ? 'ON' : 'OFF'}`);
          return;
        }
        case 'setPpm': {
          const ppm = Number(value);
          await src.setPpmCorrection(ppm);
          setRadio((prev) => ({ ...prev, ppmCorrection: ppm }));
          return;
        }
        case 'setDirectSampling': {
          const mode = Number(value) as DirectSamplingMode;
          await src.setDirectSampling(mode);
          setRadio((prev) => ({ ...prev, directSampling: mode }));
          return;
        }
        case 'setBiasTee': {
          const en = Boolean(value);
          await src.setBiasTee(en);
          setRadio((prev) => ({ ...prev, biasTee: en }));
          appendServerLog(`Remote CTRL Bias-T → ${en ? 'ON' : 'OFF'}`);
          return;
        }
      }
    },
    [appendServerLog, postToWorker],
  );

  const ensureHostRunning = useCallback(
    async (serverCfg: PeerJsServerConfig) => {
      if (!webrtcHostRef.current) {
        webrtcHostRef.current = new WebRtcSdrHost({
          getDeviceInfo: () => deviceInfoRef.current,
          getHardwareState: getLocalHardwareState,
          onExecuteCommand: async (op, val) => executeRemoteHardwareCommand(op, val),
          onStatusChange: setHostStatus,
          onLog: appendServerLog,
        });
      }
      setHostStatus(webrtcHostRef.current.getStatus());
      try {
        await webrtcHostRef.current.startSignaling(serverCfg);
      } catch (err) {
        appendServerLog(`PeerJS connect error: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [appendServerLog, executeRemoteHardwareCommand, getLocalHardwareState],
  );

  const stopHostIfRunning = useCallback(() => {
    if (webrtcHostRef.current) {
      webrtcHostRef.current.close();
      webrtcHostRef.current = null;
      setHostStatus(null);
    }
  }, []);

  const handleSelectAppMode = useCallback(
    async (mode: AppOperatingMode) => {
      setShowModeSplash(false);
      setAppMode(mode);
      setRemoteConnectError(null);
      setRemoteConnectProgress(null);

      if (mode === 'local') {
        stopHostIfRunning();
        setServerDashboardOpen(false);
        setClientConnectOpen(false);
        if (sourceRef.current?.info.source === 'webrtc') {
          await disconnectCurrent();
        }
      } else if (mode === 'server') {
        setClientConnectOpen(false);
        if (sourceRef.current?.info.source === 'webrtc') {
          await disconnectCurrent();
        }
        setServerDashboardOpen(true);
        void ensureHostRunning(peerServerConfig);
      } else {
        stopHostIfRunning();
        setServerDashboardOpen(false);
        setClientConnectOpen(true);
      }
    },
    [disconnectCurrent, ensureHostRunning, peerServerConfig, stopHostIfRunning],
  );

  const makeRemoteClientCallbacks = useCallback(
    () => ({
      onHardwareState: (hw: RemoteHardwareState) => {
        setRadio((prev) => {
          const half = hw.sampleRateHz * 0.46;
          const clampedVfo = Math.max(-half, Math.min(half, prev.vfoOffsetHz));
          postToWorker({
            type: 'config',
            partial: {
              centerFreqHz: hw.centerFreqHz,
              sampleRateHz: hw.sampleRateHz,
              vfoOffsetHz: clampedVfo,
            },
          });
          return {
            ...prev,
            centerFreqHz: hw.centerFreqHz,
            sampleRateHz: hw.sampleRateHz,
            vfoOffsetHz: clampedVfo,
            gainTenthsDb: hw.gainTenthsDb,
            autoGain: hw.autoGain,
            ppmCorrection: hw.ppmCorrection,
            directSampling: hw.directSampling,
            biasTee: hw.biasTee,
          };
        });
      },
      onRoleChange: (nextRole: RemoteRole) => {
        setRemoteRole(nextRole);
        setErrorMessage(
          nextRole === 'control'
            ? 'Host granted you Control access — full remote tuning enabled.'
            : 'Host switched your session to Read-Only access.',
        );
      },
      onListenKeyChange: (nextListenKey: string | null, nextRoomId?: string) => {
        setRemoteListenKey(nextListenKey);
        if (nextRoomId) setRemoteRoomId(nextRoomId);
        if (!nextListenKey) setRemoteShareModalOpen(false);
      },
      onReaderCountChange: (count: number) => {
        setRemoteReaderCount(count);
      },
      onLinkStats: (st: RemoteLinkStats) => {
        setRemoteLinkStats(st);
      },
      onDisconnected: (reason: string) => {
        setErrorMessage(`Remote SDR disconnected: ${reason}`);
      },
    }),
    [postToWorker],
  );

  const handleConnectRemotePeerJs = useCallback(
    async (joinKey: string, clientName: string) => {
      setIsConnecting(true);
      setRemoteConnectError(null);
      setRemoteConnectProgress('Initializing WebRTC client…');
      try {
        const { source, hwState } = await WebRtcIqSource.connectViaPeerJs({
          joinKey,
          clientName,
          server: peerServerConfig,
          callbacks: makeRemoteClientCallbacks(),
          onProgress: setRemoteConnectProgress,
        });
        await attachAndStartSource(source, hwState);
        persistClientJoinKey(joinKey);
        try {
          localStorage.setItem('websdr.remote.lastTransport.v1', 'peerjs');
        } catch {
          // ignore
        }
        setPendingUrlJoinKey('');
        setClientConnectOpen(false);
        setRemoteConnectProgress(null);
      } catch (err) {
        setRemoteConnectError(err instanceof Error ? err.message : String(err));
        setRemoteConnectProgress(null);
      } finally {
        setIsConnecting(false);
      }
    },
    [attachAndStartSource, makeRemoteClientCallbacks, peerServerConfig, persistClientJoinKey],
  );

  const handleConnectRemoteLanWs = useCallback(
    async (wsUrl: string, joinKey: string, clientName: string) => {
      setIsConnecting(true);
      setRemoteConnectError(null);
      setRemoteConnectProgress('Opening Direct LAN WebSocket…');
      try {
        const { source, hwState } = await LanWsIqSource.connect({
          wsUrl,
          joinKey,
          clientName,
          callbacks: makeRemoteClientCallbacks(),
          onProgress: setRemoteConnectProgress,
        });
        await attachAndStartSource(source, hwState);
        persistClientJoinKey(joinKey);
        try {
          localStorage.setItem('websdr.remote.lastLanWsUrl.v1', wsUrl);
          localStorage.setItem('websdr.remote.lastTransport.v1', 'lanws');
        } catch {
          // ignore
        }
        setPendingUrlJoinKey('');
        setClientConnectOpen(false);
        setRemoteConnectProgress(null);
      } catch (err) {
        setRemoteConnectError(err instanceof Error ? err.message : String(err));
        setRemoteConnectProgress(null);
      } finally {
        setIsConnecting(false);
      }
    },
    [attachAndStartSource, makeRemoteClientCallbacks, persistClientJoinKey],
  );

  const handleCompleteManualRemote = useCallback(
    async (
      handle: ManualClientOfferHandle,
      answerBlob: string,
      key: string,
      clientName: string,
    ) => {
      setIsConnecting(true);
      setRemoteConnectError(null);
      setRemoteConnectProgress('Completing direct P2P handshake…');
      try {
        const { source, hwState } = await handle.completeWithAnswer(
          answerBlob,
          key,
          clientName,
          makeRemoteClientCallbacks(),
          setRemoteConnectProgress,
        );
        await attachAndStartSource(source, hwState);
        persistClientJoinKey(key);
        setPendingUrlJoinKey('');
        setClientConnectOpen(false);
        setRemoteConnectProgress(null);
      } catch (err) {
        setRemoteConnectError(err instanceof Error ? err.message : String(err));
        setRemoteConnectProgress(null);
      } finally {
        setIsConnecting(false);
      }
    },
    [attachAndStartSource, makeRemoteClientCallbacks, persistClientJoinKey],
  );

  const handleQuickReconnectClient = useCallback(() => {
    if (!savedClientJoinKey) return;
    stopHostIfRunning();
    setShowModeSplash(false);
    setAppMode('client');
    setServerDashboardOpen(false);
    setClientConnectOpen(true);
    let name = 'WebSDR Client';
    let lastTransport = 'peerjs';
    let lastLanUrl = '';
    try {
      name = localStorage.getItem('websdr.remote.clientName.v1') || name;
      lastTransport = localStorage.getItem('websdr.remote.lastTransport.v1') || 'peerjs';
      lastLanUrl = localStorage.getItem('websdr.remote.lastLanWsUrl.v1') || '';
    } catch {
      // ignore
    }
    if (lastTransport === 'lanws' && lastLanUrl) {
      void handleConnectRemoteLanWs(lastLanUrl, savedClientJoinKey, name);
    } else {
      void handleConnectRemotePeerJs(savedClientJoinKey, name);
    }
  }, [handleConnectRemoteLanWs, handleConnectRemotePeerJs, savedClientJoinKey, stopHostIfRunning]);

  const handleKickReadersAndRotate = useCallback(async () => {
    const src = sourceRef.current;
    if (!(src instanceof WebRtcIqSource) && !(src instanceof LanWsIqSource)) {
      throw new Error('No active remote control session.');
    }
    return src.rotateListenKeyAndKickReaders(true);
  }, []);

  const activeMainView =
    viewMode === 'radar' ? (
      <AdsbRadarView
        aircraft={adsbAircraft}
        packetPings={radarPacketPings}
        rxPos={rxPos}
        geoStatus={geoStatus}
        geoError={geoError}
        adsbEnabled={adsbConfig.enabled}
        isMobile={isMobile}
        mobileListOpen={mobileRadarListOpen}
        onChangeMobileListOpen={setMobileRadarListOpen}
        focusTarget={radarFocusTarget}
        onRangeChange={setRadarRangeNm}
        onRequestGeolocation={handleRequestGeolocation}
        onSetManualLocation={handleSetManualLocation}
        onQuickStartAdsb={() => void handleTuneAdsb1090()}
      />
    ) : viewMode === 'packets' ? (
      <PacketConsole
        {...sharedPacketConsoleProps}
        variant="full"
        isMobile={isMobile}
        activeSubView={isMobile ? packetSubView : undefined}
        onChangeSubView={isMobile ? setPacketSubView : undefined}
        onExtractedCountChange={setPacketExtractedCount}
        onFocusRadar={handleFocusPacketOnRadar}
        onDockBottom={isMobile ? undefined : handleDockPacketConsoleBottom}
      />
    ) : viewMode === 'dmr' ? (
      <DmrStudioView
        dmrConfig={dmrConfig}
        dmrState={dmrState}
        dmrBook={dmrBook}
        dmrContacts={dmrContacts}
        dmrRecording={dmrRecording}
        dmrClips={dmrClips}
        dmrTransmissions={dmrTransmissions}
        dmrTier3TrunkTrack={dmrTier3TrunkTrack}
        dmrTier3Plan={activeTier3Plan}
        dmrTier3Plans={dmrTier3Plans}
        dmrExtraTsccFreqsHz={dmrExtraTsccFreqsHz}
        dmrTier3Traffics={dmrTier3Traffics}
        dmrAudioFocus={dmrAudioFocus}
        liveWaveRef={dmrLiveWaveRef}
        centerFreqHz={radio.centerFreqHz}
        vfoOffsetHz={radio.vfoOffsetHz}
        sampleRateHz={radio.sampleRateHz}
        audioVolume={radio.volume}
        audioMuted={radio.muted}
        onUpdateDmrConfig={handleUpdateDmrConfig}
        onChangeDmrVoiceSlot={(s) => void handleChangeDmrVoiceSlot(s)}
        onChangeDmrAudioFocus={handleChangeDmrAudioFocus}
        onToggleDmrRecording={handleToggleDmrRecording}
        onDeleteDmrClip={handleDeleteDmrClip}
        onClearDmrClips={handleClearDmrClips}
        onClearDmr={handleClearDmr}
        onTuneDmrBand={(f) => void handleTuneDmrBand(f)}
        onRunDmrLoopback={() => handleRunLoopback('dmr')}
        onToggleDmrTier3TrunkTrack={(en) => void handleToggleDmrTier3TrunkTrack(en)}
        onUpdateDmrTier3Plan={handleUpdateDmrTier3Plan}
        onAddDmrTscc={handleAddDmrTscc}
        onRemoveDmrTscc={handleRemoveDmrTscc}
        onFollowDmrTier3Grant={(g, f, siteLbl) => void handleFollowDmrTier3Grant(g, f, siteLbl)}
        onReleaseDmrTier3Traffic={releaseDmrTrafficTap}
        onUpsertDmrContact={handleUpsertDmrContact}
        onDeleteDmrContact={handleDeleteDmrContact}
        onImportDmrContacts={handleImportDmrContacts}
        onOpenRadar={() => setViewMode('radar')}
      />
    ) : viewMode === 'sweep' ? (
      <SweepView
        connected={deviceInfo !== null}
        sampleRateHz={radio.sampleRateHz}
        regionId={regionId}
        gainTenthsDb={radio.gainTenthsDb}
        autoGain={radio.autoGain}
        gainsTenthsDb={deviceInfo?.gainsTenthsDb}
        onChangeGain={(g) => void handleChangeGain(g)}
        onChangeAutoGain={(en) => void handleToggleAutoGain(en)}
        startFreqHz={sweepStartHz}
        endFreqHz={sweepEndHz}
        dwellMs={sweepDwellMs}
        continuous={sweepContinuous}
        onChangeRange={handleChangeSweepRange}
        onChangeDwellMs={handleChangeSweepDwellMs}
        onChangeContinuous={setSweepContinuous}
        status={sweepStatus}
        snapshot={sweepSnapshot}
        snapshotRevision={sweepSnapshotRev}
        baseline={sweepBaseline}
        savedSweeps={savedSweeps}
        labels={frequencyLabels}
        onStartSweep={(ov) => void handleStartSweep(ov)}
        onStopSweep={handleStopSweep}
        onSaveSnapshot={(name) => void handleSaveSweepSnapshot(name)}
        onLoadSavedSweep={(id) => void handleLoadSavedSweep(id)}
        onSelectBaseline={(id) => void handleSelectSweepBaseline(id)}
        onRenameSavedSweep={(id, name) => void handleRenameSavedSweep(id, name)}
        onDeleteSavedSweep={(id) => void handleDeleteSavedSweep(id)}
        onImportSweepFiles={handleImportSweepFiles}
        onExportSavedSweep={(id) => void handleExportSavedSweep(id)}
        onSwapWithBaseline={handleSwapSweepWithBaseline}
        onTuneToPeak={(f, pk) => void handleTuneToSweepPeak(f, pk)}
        iqRecording={iqRecording}
        iqRecordElapsedSec={iqRecordElapsedSec}
        recordingPeakId={sweepIqRecPeakId}
        recordingPeakTuning={sweepIqRecTuning}
        onRecordPeakIq={(pk) => void handleRecordSweepPeakIq(pk)}
        identifyingPeakId={sweepIdPeakId}
        identifyingTuning={sweepIdTuning}
        identifyingCapturing={detectiveCapturing}
        identifyingElapsedSec={detectiveElapsedSec}
        identifyingAnalyzing={detectiveAnalyzing}
        identifiedReports={sweepIdentifiedReports}
        activeIdentifyModalPeakId={sweepIdModalPeakId}
        bulkIdStatus={sweepBulkIdStatus}
        onIdentifyPeak={(pk, force) => void handleIdentifySweepPeak(pk, force)}
        onStartBulkIdentify={(pks) => void handleStartBulkIdentify(pks)}
        onStopBulkIdentify={handleStopBulkIdentify}
        onCloseIdentifyModal={() => setSweepIdModalPeakId(null)}
        onOpenDecoderFromIdentify={(dec, f) => void handleOpenDecoderFromSweepIdentify(dec, f)}
        onAddLabelFromPeak={handleAddLabelFromSweepPeak}
        onAddFavouriteFromPeak={handleAddFavouriteFromSweepPeak}
      />
    ) : viewMode === 'dj' ? (
      <RadioDjView
        engine={getDjEngine()}
        connected={deviceInfo !== null}
        demodPlaying={radio.demodPlaying}
        tunedFreqHz={radio.centerFreqHz + radio.vfoOffsetHz}
        demodMode={radio.mode}
        onStartDemodAudio={() => void handleToggleDemodPlay()}
      />
    ) : viewMode === 'astronomy' ? (
      <AstronomyView
        isConnected={deviceInfo !== null}
        isSyntheticSource={deviceInfo?.source === 'synthetic'}
        centerFreqHz={radio.centerFreqHz}
        sampleRateHz={radio.sampleRateHz}
        rxPos={rxPos}
        radiometerConfig={radiometerConfig}
        radiometerSnapshot={radiometerSnapshot}
        astroSimConfig={astroSimConfig}
        isMobile={isMobile}
        getSimUtcMs={() =>
          sourceRef.current instanceof SyntheticIqSource
            ? sourceRef.current.getAstroSimUtcMs()
            : Date.now()
        }
        scanRecording={astroScanRecording}
        scanSlices={astroScanSlices}
        onLaunchMilkyWaySim={() => void handleLaunchMilkyWaySim()}
        onTunePreset={(id, freq) => void handleTuneAstroPreset(id, freq)}
        onUpdateRadiometer={handleUpdateRadiometer}
        onCaptureReference={() => postToWorker({ type: 'captureRadiometerRef' })}
        onClearReference={() => postToWorker({ type: 'clearRadiometerRef' })}
        onResetIntegration={() => postToWorker({ type: 'resetRadiometer' })}
        onUpdateAstroSim={handleUpdateAstroSim}
        onToggleScanRecording={() => setAstroScanRecording((r) => !r)}
        onClearScan={() => setAstroScanSlices([])}
        presetId={astroPresetId}
        customRestFreqMHz={astroCustomRestMHz}
        onChangeCustomRestFreqMHz={setAstroCustomRestMHz}
        dishAzDeg={astroDishAzDeg}
        dishElDeg={astroDishElDeg}
        onChangeDishPointing={handleChangeAstroDishPointing}
      />
    ) : (
      <SpectrumWaterfall
        centerFreqHz={radio.centerFreqHz}
        vfoOffsetHz={radio.vfoOffsetHz}
        sampleRateHz={radio.sampleRateHz}
        bandwidthHz={effectiveBandwidthHz}
        modeMeta={effectiveModeMeta}
        display={display}
        regionId={regionId}
        monitorChannels={waterfallMonitorChannels}
        monitorConfig={monitorConfig}
        activeMonitorId={waterfallActiveMonitorId}
        activeMonitorIds={waterfallActiveMonitorIds}
        pinMode={pinMode}
        labels={frequencyLabels}
        highlightedLabelId={highlightedLabelId}
        labelMode={labelMode}
        latestSpectrumRef={latestSpectrumRef}
        spectrumVersionRef={spectrumVersionRef}
        clearSignal={clearSignal}
        onTuneVfoOffset={handleTuneVfoOffset}
        onChangeBandwidth={handleChangeEffectiveBandwidth}
        onChangeZoomPan={handleChangeZoomPan}
        onPanCenterFrequency={handlePanCenterFrequency}
        onAddMonitorAtFreq={handleAddMonitorAtFreq}
        onAddLabelAtFreq={handleAddLabelAtFreq}
      />
    );

  const activeSidebarContent = (
    <>
            {activeTab === 'audio' && (
              <>
                {radio.mode === 'WFM' && (
                  <RdsPanel
                    isConnected={deviceInfo !== null}
                    demodPlaying={radio.demodPlaying}
                    rds={telemetry.rds ?? null}
                    useRbds={regionId === 'us' || regionId === 'ca'}
                    onTuneFrequency={(f) => void handleSetTunedFrequency(f)}
                    onResetRds={handleResetRds}
                  />
                )}
                <AudioPanel
                  isConnected={deviceInfo !== null}
                  demodPlaying={radio.demodPlaying}
                  squelchEnabled={radio.squelchEnabled}
                  squelchDb={radio.squelchDb}
                  audioAgc={radio.audioAgc}
                  telemetry={telemetry}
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
              </>
            )}

            {activeTab === 'favourites' && (
              <FavouritesPanel
                favourites={favourites}
                activeFavouriteId={activeFavouriteId}
                radio={radio}
                monitorChannelCount={monitorChannels.length}
                monitorConfig={monitorConfig}
                isMobile={isMobile}
                onSaveCurrent={handleSaveFavourite}
                onRecallFavourite={(fav) => void handleRecallFavourite(fav)}
                onRenameFavourite={handleRenameFavourite}
                onOverwriteFavourite={handleOverwriteFavourite}
                onDeleteFavourite={handleDeleteFavourite}
                onImportFavourites={handleImportFavourites}
              />
            )}

            {activeTab === 'labels' && (
              <LabelsPanel
                labels={frequencyLabels}
                showLabelsOnFft={display.showLabels}
                labelMode={labelMode}
                vfoFreqHz={radio.centerFreqHz + radio.vfoOffsetHz}
                vfoBandwidthHz={effectiveBandwidthHz}
                spanMinHz={radio.centerFreqHz - radio.sampleRateHz * 0.5}
                spanMaxHz={radio.centerFreqHz + radio.sampleRateHz * 0.5}
                autoEditLabelId={autoEditLabelId}
                isMobile={isMobile}
                onClearAutoEdit={() => setAutoEditLabelId(null)}
                onToggleShowOnFft={(show) => handleUpdateDisplay({ showLabels: show })}
                onToggleLabelMode={() => {
                  setLabelMode((prev) => {
                    const next = !prev;
                    if (next) setPinMode(false);
                    return next;
                  });
                }}
                onAddLabel={handleAddLabel}
                onUpdateLabel={handleUpdateLabel}
                onDeleteLabel={handleDeleteLabel}
                onBulkSetVisible={handleBulkSetLabelsVisible}
                onInspectFrequency={(freqHz) => void handleSetTunedFrequency(freqHz)}
                onHighlightLabel={setHighlightedLabelId}
                onImportLabels={handleImportLabels}
              />
            )}

            {activeTab === 'monitor' && (() => {
              const { viewStartNorm, viewEndNorm } = computeVisibleSpanNorm(
                display.zoom,
                display.panNormalized,
              );
              const visibleRangeHz = {
                minHz: radio.centerFreqHz + (viewStartNorm - 0.5) * radio.sampleRateHz,
                maxHz: radio.centerFreqHz + (viewEndNorm - 0.5) * radio.sampleRateHz,
              };
              const hasParallelEligibleDecoder = Boolean(
                loraConfig.enabled ||
                  ismConfig.enabled ||
                  tpmsConfig.enabled ||
                  geoConfig.enabled ||
                  aprsConfig.enabled ||
                  dmrConfig.enabled ||
                  tetraConfig.enabled ||
                  mpt1327Config.enabled ||
                  pagerConfig.enabled,
              );
              return (
                <MonitorPanel
                  channels={monitorChannels}
                  config={monitorConfig}
                  readings={monitorReadings}
                  activeChannelId={activeMonitorId}
                  activePeak={activeMonitorPeak}
                  strongestVisiblePeak={strongestVisiblePeak}
                  lastReplayedMs={lastMonitorReplayedMs}
                  parallelActiveChannelIds={parallelMonitorIds}
                  hasParallelEligibleDecoder={hasParallelEligibleDecoder}
                  visibleRangeHz={visibleRangeHz}
                  pinMode={pinMode}
                  onUpdateConfig={handleUpdateMonitorConfig}
                  onTogglePinMode={() => {
                    setPinMode((p) => {
                      const next = !p;
                      if (next) setLabelMode(false);
                      return next;
                    });
                  }}
                  onPinCurrentVfo={handlePinCurrentVfo}
                  onPinFrequency={handleAddMonitorAtFreq}
                  onSkipPeakFreq={handleSkipMonitorPeak}
                  onRemoveSkippedFreq={handleRemoveSkippedPeak}
                  onClearSkippedFreqs={handleClearSkippedPeaks}
                  onCenterOnChannels={() => void handleCenterOnMonitorChannels()}
                  onClearAll={handleClearAllMonitorChannels}
                  onJumpToChannel={(ch) => void handleJumpToMonitorChannel(ch)}
                  onToggleChannelEnabled={handleToggleMonitorChannelEnabled}
                  onRenameChannel={handleRenameMonitorChannel}
                  onRemoveChannel={handleRemoveMonitorChannel}
                />
              );
            })()}

            {activeTab === 'rf' && (
              <>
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
                  showAstroOnMobile={showAstroOnMobile}
                  onToggleShowAstroOnMobile={handleToggleShowAstroOnMobile}
                  onUpdateDisplay={handleUpdateDisplay}
                  onAutoRangeContrast={handleAutoRangeContrast}
                  onClearWaterfall={() => setClearSignal((n) => n + 1)}
                />
              </>
            )}

            {activeTab === 'decoders' && (
              <DecoderPanel
                regionProfile={regionProfile}
                activeDecoder={activeDecoder}
                centerFreqHz={radio.centerFreqHz}
                vfoOffsetHz={radio.vfoOffsetHz}
                sampleRateHz={radio.sampleRateHz}
                currentPpm={radio.ppmCorrection}
                loraConfig={loraConfig}
                adsbConfig={adsbConfig}
                acarsConfig={acarsConfig}
                vdl2Config={vdl2Config}
                vdl2State={vdl2State}
                aprsConfig={aprsConfig}
                aprsState={aprsState}
                tpmsConfig={tpmsConfig}
                tpmsState={tpmsState}
                geoConfig={geoConfig}
                geoState={geoState}
                gsmConfig={gsmConfig}
                gsmState={gsmState}
                lteConfig={lteConfig}
                lteState={lteState}
                tempestConfig={tempestConfig}
                tempestFrame={tempestFrame}
                ismConfig={ismConfig}
                dabConfig={dabConfig}
                dabEnsemble={dabEnsemble}
                dabAudioStatus={dabAudioStatus}
                dmrConfig={dmrConfig}
                dmrState={dmrState}
                dmrBook={dmrBook}
                dmrRecording={dmrRecording}
                dmrClips={dmrClips}
                dmrTier3TrunkTrack={dmrTier3TrunkTrack}
                dmrTier3Plan={activeTier3Plan}
                dmrTier3Traffic={activeSpeakerTraffic}
                dmrTier3Traffics={dmrTier3Traffics}
                audioVolume={radio.volume}
                audioMuted={radio.muted}
                tetraConfig={tetraConfig}
                tetraState={tetraState}
                mpt1327Config={mpt1327Config}
                mpt1327State={mpt1327State}
                pagerConfig={pagerConfig}
                pagerState={pagerState}
                sstvConfig={sstvConfig}
                sstvStatus={sstvStatus}
                sstvLiveCanvas={sstvCanvasRef.current}
                sstvLiveRevision={sstvLiveRevision}
                sstvGallery={sstvGallery}
                lrptConfig={lrptConfig}
                lrptState={lrptState}
                lrptLiveCanvas={lrptCanvasRef.current}
                lrptLiveRevision={lrptLiveRevision}
                burstsDetected={burstsDetected}
                loraPacketsDecoded={packetCounts.lora}
                adsbFramesDecoded={packetCounts.adsb}
                acarsMessagesDecoded={packetCounts.acars}
                vdl2FramesDecoded={packetCounts.vdl2}
                aprsPacketsDecoded={packetCounts.aprs}
                tpmsPacketsDecoded={packetCounts.tpms}
                geoPacketsDecoded={packetCounts.geo}
                gsmPacketsDecoded={packetCounts.gsm}
                ltePacketsDecoded={packetCounts.lte}
                ismPacketsDecoded={packetCounts.ism}
                dmrPacketsDecoded={packetCounts.dmr}
                tetraPacketsDecoded={packetCounts.tetra}
                mpt1327PacketsDecoded={packetCounts.mpt1327}
                pagerMessagesDecoded={packetCounts.pager}
                aircraftCount={adsbAircraft.length}
                hasLastBurst={lastBurstId !== null && savedBurstsRef.current.has(lastBurstId)}
                consoleOpen={consoleOpen}
                onSelectDecoder={setActiveDecoder}
                onUpdateLoraConfig={handleUpdateLoraConfig}
                onUpdateAdsbConfig={handleUpdateAdsbConfig}
                onUpdateAcarsConfig={handleUpdateAcarsConfig}
                onUpdateVdl2Config={handleUpdateVdl2Config}
                onTuneVdl2Preset={(r) => void handleTuneVdl2Preset(r)}
                onClearVdl2={handleClearVdl2}
                onUpdateAprsConfig={handleUpdateAprsConfig}
                onTuneAprsFreq={(f) => void handleTuneAprsFreq(f)}
                onClearAprs={handleClearAprs}
                onUpdateTpmsConfig={handleUpdateTpmsConfig}
                onTuneTpmsFreq={(f) => void handleTuneTpmsFreq(f)}
                onClearTpms={handleClearTpms}
                onUpdateGeoConfig={handleUpdateGeoConfig}
                onTuneGeoFreq={(f) => void handleTuneGeoFreq(f)}
                onClearGeo={handleClearGeo}
                onUpdateGsmConfig={handleUpdateGsmConfig}
                onTuneGsmFreq={(f) => void handleTuneGsmFreq(f)}
                onClearGsm={handleClearGsm}
                onUpdateLteConfig={handleUpdateLteConfig}
                onUpdateTempestConfig={handleUpdateTempestConfig}
                onResetTempest={handleResetTempest}
                onTuneLteFreq={(f, m) => void handleTuneLteFreq(f, m)}
                onClearLte={handleClearLte}
                onApplyPpm={(ppm) => void handleChangePpm(ppm)}
                onUpdateIsmConfig={handleUpdateIsmConfig}
                onUpdateDabConfig={handleUpdateDabConfig}
                onUpdateDmrConfig={handleUpdateDmrConfig}
                onUpdateTetraConfig={handleUpdateTetraConfig}
                onTuneTetraFreq={(f) => void handleTuneTetraFreq(f)}
                onClearTetra={handleClearTetra}
                onUpdateMpt1327Config={handleUpdateMpt1327Config}
                onTuneMpt1327Freq={(f) => void handleTuneMpt1327Freq(f)}
                onClearMpt1327={handleClearMpt1327}
                onUpdatePagerConfig={handleUpdatePagerConfig}
                onClearPager={handleClearPager}
                onTunePagerFreq={(f) => void handleTunePagerFreq(f)}
                onUpdateSstvConfig={handleUpdateSstvConfig}
                onTuneSstvPreset={(f, m, bw) => void handleTuneSstvPreset(f, m, bw)}
                onSstvForceStart={handleSstvForceStart}
                onSstvStop={handleSstvStop}
                onClearSstv={handleClearSstv}
                onDeleteSstvGalleryItem={handleDeleteSstvGalleryItem}
                onUpdateLrptConfig={handleUpdateLrptConfig}
                onTuneLrptPreset={(f) => void handleTuneLrptPreset(f)}
                onClearLrpt={handleClearLrpt}
                onChangeDmrVoiceSlot={(s) => void handleChangeDmrVoiceSlot(s)}
                onToggleDmrRecording={handleToggleDmrRecording}
                onDeleteDmrClip={handleDeleteDmrClip}
                onClearDmrClips={handleClearDmrClips}
                onSetDmrBookLabel={handleSetDmrBookLabel}
                onClearDmr={handleClearDmr}
                onTuneDmrBand={(f) => void handleTuneDmrBand(f)}
                onToggleDmrTier3TrunkTrack={(en) => void handleToggleDmrTier3TrunkTrack(en)}
                onUpdateDmrTier3Plan={handleUpdateDmrTier3Plan}
                onFollowDmrTier3Grant={(g, f) => void handleFollowDmrTier3Grant(g, f)}
                onReleaseDmrTier3Traffic={() => releaseDmrTrafficTap()}
                onOpenDmrStudio={() => setViewMode('dmr')}
                onTuneDabChannel={(blk, f) => void handleTuneDabChannel(blk, f)}
                onSelectDabService={(svc) => void handleSelectDabService(svc)}
                onTuneAcarsPreset={(r) => void handleTuneAcarsPreset(r)}
                onTuneIsmPreset={(f) => void handleTuneIsmPreset(f)}
                onJumpToFreq={(f) => void handleSetTunedFrequency(f)}
                onApplyLoraPreset={(p) => void handleApplyLoraPreset(p)}
                onTuneAdsb1090={() => void handleTuneAdsb1090()}
                onRunLoopback={handleRunLoopback}
                onExportLastBurst={() => {
                  if (lastBurstId) handleExportBurst(lastBurstId);
                }}
                onImportBurstFile={(f) => void handleImportBurstFile(f)}
                onToggleConsole={() =>
                  setConsoleOpen((o) => {
                    const next = !o;
                    consoleDismissedRef.current = !next;
                    return next;
                  })
                }
              />
            )}

            {activeTab === 'tune' && (
              <>
                <div className="tune-subtabs">
                  <button
                    className={`tune-subtab ${tuneSubTab === 'detective' ? 'active' : ''}`}
                    onClick={() => setTuneSubTab('detective')}
                  >
                    Signal ID
                  </button>
                  <button
                    className={`tune-subtab ${tuneSubTab === 'antenna' ? 'active' : ''}`}
                    onClick={() => setTuneSubTab('antenna')}
                  >
                    Antenna Tuner
                    {tunerState.toneEnabled && <span className="tab-dot live" />}
                  </button>
                </div>

                {tuneSubTab === 'detective' ? (
                  <SignalDetectivePanel
                    isConnected={deviceInfo !== null}
                    tunedFreqHz={tunedFreqHz}
                    capturing={detectiveCapturing}
                    captureElapsedSec={detectiveElapsedSec}
                    captureTargetSec={2.5}
                    analyzing={detectiveAnalyzing}
                    report={detectiveReport}
                    error={detectiveError}
                    onStartLiveCapture={handleStartSignalAnalyze}
                    onAnalyzeWavFile={(f) => void handleAnalyzeWavFile(f)}
                    onOpenDecoder={(dec) => {
                      setActiveTab('decoders');
                      setActiveDecoder(dec);
                      if (dec === 'dmr') void handleTuneDmrBand();
                      else if (dec === 'tetra') void handleTuneTetraFreq();
                      else if (dec === 'mpt1327') void handleTuneMpt1327Freq();
                      else if (dec === 'pager') void handleTunePagerFreq();
                      else if (dec === 'ism') handleUpdateIsmConfig({ enabled: true });
                      else if (dec === 'sstv') handleUpdateSstvConfig({ enabled: true });
                      else if (dec === 'lrpt') handleUpdateLrptConfig({ enabled: true });
                      else if (dec === 'lora') handleUpdateLoraConfig({ enabled: true });
                      else if (dec === 'acars') handleUpdateAcarsConfig({ enabled: true });
                      else if (dec === 'vdl2') handleUpdateVdl2Config({ enabled: true });
                      else if (dec === 'aprs') void handleTuneAprsFreq();
                      else if (dec === 'tpms') void handleTuneTpmsFreq();
                      else if (dec === 'geo') void handleTuneGeoFreq();
                      else if (dec === 'gsm') void handleTuneGsmFreq();
                      else if (dec === 'lte') void handleTuneLteFreq();
                      else if (dec === 'adsb') handleUpdateAdsbConfig({ enabled: true });
                      else if (dec === 'dab') handleUpdateDabConfig({ enabled: true });
                      else if (dec === 'tempest') handleUpdateTempestConfig({ enabled: true });
                    }}
                    onClearReport={() => {
                      setDetectiveReport(null);
                      setDetectiveError(null);
                    }}
                  />
                ) : (
                  <AntennaTunerPanel
                    isConnected={deviceInfo !== null}
                    tunedFreqHz={tunedFreqHz}
                    autoGain={radio.autoGain}
                    tunerState={tunerState}
                    measurement={tunerMeasurement}
                    historyDb={tunerHistoryDb}
                    onUpdateState={handleUpdateTunerState}
                    onToggleTone={() => void handleToggleTunerTone()}
                    onSetBaseline={handleSetTunerBaseline}
                    onResetPeak={handleResetTunerPeak}
                    onDisableHardwareAgc={() => void handleToggleAutoGain(false)}
                  />
                )}
              </>
            )}
    </>
  );

  if (isMobile) {
    const monitorLive = monitorConfig.enabled || parallelMonitorIds.length > 0;
    return (
      <div
        className={`app-shell mobile-pwa view-${viewMode} sheet-${mobileSheetDetent}`}
      >
        <MobileTopBar
          viewMode={viewMode}
          deviceInfo={deviceInfo}
          isConnecting={isConnecting}
          sampleRateHz={radio.sampleRateHz}
          regionId={regionId}
          telemetry={telemetry}
          iqRecording={iqRecording}
          iqRecordElapsedSec={iqRecordElapsedSec}
          errorMessage={errorMessage}
          aircraftCount={adsbAircraft.length}
          radarRangeNm={radarRangeNm}
          radarListOpen={mobileRadarListOpen}
          onToggleRadarList={() => setMobileRadarListOpen((o) => !o)}
          packetSubView={packetSubView}
          packetCounts={{
            packets: decodedPackets.length,
            extracted: packetExtractedCount,
            aliases: sourceAliases.length,
            aircraft: adsbAircraft.length,
            bursts: burstsDetected,
          }}
          onSelectPacketSubView={setPacketSubView}
          onClearPackets={handleClearAllPackets}
          onOpenDeviceSheet={() => setMobileDeviceSheetOpen(true)}
          onToggleIqRecord={handleToggleIqRecord}
          onDismissError={() => setErrorMessage(null)}
        />

        <main className="m-stage">{activeMainView}</main>

        {viewMode === 'spectrum' && mobileSheetDetent === 'closed' && (
          <MobileMiniTuner
            tunedFreqHz={tunedFreqHz}
            mode={radio.mode}
            bandwidthHz={effectiveBandwidthHz}
            regionId={regionId}
            demodPlaying={radio.demodPlaying}
            digitalAudioActive={dabAudioStatus !== null || dmrConfig.voiceSlot !== 'off'}
            muted={radio.muted}
            isCurrentFavourited={isCurrentFavourited}
            telemetry={telemetry}
            rds={telemetry.rds ?? null}
            onOpenFrequencyModal={() => setMobileFreqModalOpen(true)}
            onOpenControlsSheet={() => setMobileSheetDetent('half')}
            onSetTunedFrequency={(f) => void handleSetTunedFrequency(f)}
            onToggleDemodPlay={() => void handleToggleDemodPlay()}
            onQuickBookmark={handleQuickBookmarkCurrent}
          />
        )}

        <MobileControlSheet
          detent={mobileSheetDetent}
          activeTab={activeTab}
          tunedFreqHz={tunedFreqHz}
          mode={radio.mode}
          demodPlaying={
            radio.demodPlaying ||
            dabAudioStatus !== null ||
            (dmrConfig.enabled && dmrConfig.voiceSlot !== 'off')
          }
          volume={radio.volume}
          muted={radio.muted}
          favouritesCount={favourites.length}
          labelsCount={frequencyLabels.length}
          monitorLive={monitorLive}
          decodersLive={anyDecoderEnabled}
          packetsCount={decodedPackets.length}
          tunerLive={tunerState.toneEnabled}
          onChangeDetent={setMobileSheetDetent}
          onSelectTab={setActiveTab}
          onToggleDemodPlay={() => void handleToggleDemodPlay()}
          onChangeVolume={handleChangeVolume}
          onToggleMute={handleToggleMute}
          onOpenFrequencyModal={() => setMobileFreqModalOpen(true)}
        >
          {activeSidebarContent}
        </MobileControlSheet>

        <MobileBottomDock
          viewMode={viewMode}
          controlsOpen={mobileSheetDetent !== 'closed'}
          aircraftCount={adsbAircraft.length}
          packetCount={decodedPackets.length}
          dmrActive={dmrConfig.enabled && Boolean(dmrState?.active)}
          dmrSpeaking={Boolean(dmrState?.voiceAudioActive)}
          astroScanning={astroScanRecording}
          showAstro={showAstroOnMobile}
          controlsActiveDot={anyDecoderEnabled || monitorLive || tunerState.toneEnabled}
          onSelectView={(mode) => {
            setViewMode(mode);
            setMobileSheetDetent('closed');
          }}
          onToggleControls={() => {
            setMobileSheetDetent((prev) => (prev === 'closed' ? 'half' : 'closed'));
          }}
        />

        <MobileFrequencyModal
          open={mobileFreqModalOpen}
          centerFreqHz={radio.centerFreqHz}
          vfoOffsetHz={radio.vfoOffsetHz}
          mode={radio.mode}
          modes={allModes}
          quickBands={regionProfile.quickBands}
          regionId={regionId}
          bandwidthHz={effectiveBandwidthHz}
          activeModeMeta={effectiveModeMeta}
          isCurrentFavourited={isCurrentFavourited}
          onClose={() => setMobileFreqModalOpen(false)}
          onSetTunedFrequency={(f) => void handleSetTunedFrequency(f)}
          onRecenter={() => void handleRecenter()}
          onQuickBookmark={handleQuickBookmarkCurrent}
          onSelectMode={handleSelectMode}
          onChangeBandwidth={handleChangeEffectiveBandwidth}
        />

        <MobileDeviceSheet
          open={mobileDeviceSheetOpen}
          webUsbSupported={webUsbSupported}
          deviceInfo={deviceInfo}
          isConnecting={isConnecting}
          sampleRateHz={radio.sampleRateHz}
          regionId={regionId}
          telemetry={telemetry}
          gainsTenthsDb={deviceInfo?.gainsTenthsDb ?? R820T_GAINS_TENTHS_DB}
          gainTenthsDb={radio.gainTenthsDb}
          autoGain={radio.autoGain}
          dcRemoval={radio.dcRemoval}
          biasTee={radio.biasTee}
          iqRecording={iqRecording}
          iqRecordElapsedSec={iqRecordElapsedSec}
          showAstroOnMobile={showAstroOnMobile}
          onToggleShowAstroOnMobile={handleToggleShowAstroOnMobile}
          onClose={() => setMobileDeviceSheetOpen(false)}
          onConnectWebUsb={() => {
            void handleConnectWebUsb();
            setMobileDeviceSheetOpen(false);
          }}
          onConnectSynthetic={() => {
            void handleConnectSynthetic();
            setMobileDeviceSheetOpen(false);
          }}
          onDisconnect={() => void disconnectCurrent()}
          onChangeSampleRate={(rate) => void handleChangeSampleRate(rate)}
          onChangeRegion={setRegionId}
          onChangeGain={(g) => void handleChangeGain(g)}
          onToggleAutoGain={(en) => void handleToggleAutoGain(en)}
          onToggleDcRemoval={handleToggleDcRemoval}
          onToggleBiasTee={(en) => void handleToggleBiasTee(en)}
          onToggleIqRecord={handleToggleIqRecord}
          canShareReadOnly={remoteRole === 'control' && Boolean(remoteListenKey)}
          onOpenShareReadOnly={() => setRemoteShareModalOpen(true)}
        />

        {remoteShareModalOpen && remoteListenKey && remoteRoomId && (
          <QrShareModal
            open={true}
            role="readonly"
            roomId={remoteRoomId}
            shareKey={remoteListenKey}
            readerCount={remoteReaderCount}
            onKickReadersAndRotate={handleKickReadersAndRotate}
            onClose={() => setRemoteShareModalOpen(false)}
          />
        )}

        {showModeSplash && (
          <ModeSplashScreen
            webUsbSupported={webUsbSupported}
            savedJoinKey={savedClientJoinKey}
            onSelectMode={(m) => void handleSelectAppMode(m)}
            onQuickReconnectClient={handleQuickReconnectClient}
            onForgetSavedJoinKey={handleForgetSavedJoinKey}
          />
        )}

        {clientConnectOpen && !showModeSplash && (
          <ClientConnectModal
            initialJoinKey={pendingUrlJoinKey}
            savedJoinKey={savedClientJoinKey}
            onForgetSavedJoinKey={handleForgetSavedJoinKey}
            peerServerConfig={peerServerConfig}
            onChangePeerServerConfig={setPeerServerConfig}
            onConnectPeerJs={handleConnectRemotePeerJs}
            onConnectLanWs={handleConnectRemoteLanWs}
            onCompleteManualConnect={handleCompleteManualRemote}
            progressText={remoteConnectProgress}
            error={remoteConnectError}
            connecting={isConnecting}
            onBackToSplash={() => {
              setClientConnectOpen(false);
              setShowModeSplash(true);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <DeviceBar
        webUsbSupported={webUsbSupported}
        deviceInfo={deviceInfo}
        isConnecting={isConnecting}
        demodPlaying={
          radio.demodPlaying ||
          dabAudioStatus !== null ||
          (dmrConfig.enabled && dmrConfig.voiceSlot !== 'off')
        }
        viewMode={viewMode}
        aircraftCount={adsbAircraft.length}
        packetCount={decodedPackets.length}
        dmrActive={dmrConfig.enabled && Boolean(dmrState?.active)}
        dmrSpeaking={Boolean(dmrState?.voiceAudioActive)}
        sweepRunning={sweepStatus.running}
        djActive={viewMode === 'dj'}
        astroScanning={astroScanRecording}
        sampleRateHz={radio.sampleRateHz}
        regionId={regionId}
        telemetry={telemetry}
        iqRecording={iqRecording}
        iqRecordElapsedSec={iqRecordElapsedSec}
        errorMessage={errorMessage}
        onDismissError={() => setErrorMessage(null)}
        onConnectWebUsb={() => void handleConnectWebUsb()}
        onConnectSynthetic={() => void handleConnectSynthetic()}
        onDisconnect={() => void disconnectCurrent()}
        onToggleDemodPlay={() => void handleToggleDemodPlay()}
        onToggleIqRecord={handleToggleIqRecord}
        onChangeViewMode={(m) => {
          setServerDashboardOpen(false);
          setViewMode(m);
        }}
        onChangeSampleRate={(rate) => void handleChangeSampleRate(rate)}
        onChangeRegion={setRegionId}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        appMode={appMode}
        remoteRole={remoteRole}
        remoteLinkStats={remoteLinkStats}
        remoteReaderCount={remoteReaderCount}
        canShareReadOnly={remoteRole === 'control' && Boolean(remoteListenKey)}
        onOpenShareReadOnly={() => setRemoteShareModalOpen(true)}
        serverPeerCount={hostStatus?.peers.length ?? 0}
        onOpenServerDashboard={() => setServerDashboardOpen(true)}
        onOpenModeSplash={() => setShowModeSplash(true)}
      />

      {deviceInfo?.source === 'webrtc' && remoteRole === 'readonly' && (
        <div className="remote-ro-banner mono">
          <span>
            🔒 READ-ONLY REMOTE · Room <strong>{remoteRoomId}</strong> — VFO tuning inside span,
            audio &amp; all decoders work locally; center frequency &amp; gain are controlled by the
            host.
          </span>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => {
              void disconnectCurrent();
              setClientConnectOpen(true);
            }}
          >
            Change Room / Key
          </button>
        </div>
      )}

      {appMode === 'server' && serverDashboardOpen ? (
        <ServerModeView
          webUsbSupported={webUsbSupported}
          deviceInfo={deviceInfo}
          isConnectingHardware={isConnecting}
          hwState={getLocalHardwareState()}
          hostStatus={hostStatus}
          serverLogs={serverLogs}
          peerServerConfig={peerServerConfig}
          onChangePeerServerConfig={setPeerServerConfig}
          onConnectWebUsb={() => void handleConnectWebUsb()}
          onConnectSynthetic={() => void handleConnectSynthetic()}
          onDisconnectHardware={() => void disconnectCurrent()}
          onChangeSampleRate={(rate) => void handleChangeSampleRate(rate)}
          onChangeEncoding={(enc: IqWireEncoding) => webrtcHostRef.current?.setEncoding(enc)}
          onRotateKeys={() => void webrtcHostRef.current?.rotateCredentials()}
          onRotateListenKeyAndKick={() =>
            webrtcHostRef.current?.rotateListenKeyOnly(true, 'Host').kickedCount ?? 0
          }
          onReconnectSignaling={() => void ensureHostRunning(peerServerConfig)}
          onSetPeerRole={(peerId, role) => webrtcHostRef.current?.setPeerRole(peerId, role)}
          onKickPeer={(peerId) => webrtcHostRef.current?.kickPeer(peerId)}
          onAcceptManualOffer={async (blob) => {
            if (!webrtcHostRef.current) {
              await ensureHostRunning(peerServerConfig);
            }
            return webrtcHostRef.current!.acceptManualOffer(blob);
          }}
          onMonitorLocally={() => {
            setServerDashboardOpen(false);
            setViewMode('spectrum');
          }}
          onSwitchMode={() => setShowModeSplash(true)}
        />
      ) : (
      <main className="workspace-grid">
        <section
          className={`visual-column ${showDockedConsole ? 'has-console' : ''} ${viewMode === 'radar' ? 'is-radar-mode' : ''} ${viewMode === 'packets' ? 'is-packets-mode' : ''}`}
          style={
            viewMode === 'radar' && radarHeightPx !== null
              ? ({ '--radar-height': `${radarHeightPx}px` } as React.CSSProperties)
              : undefined
          }
        >
          <div
            ref={radarWrapRef}
            className={`waterfall-flex-wrap ${viewMode === 'radar' ? 'is-radar' : ''} ${viewMode === 'packets' ? 'is-packets' : ''} ${viewMode === 'dmr' ? 'is-dmr' : ''} ${viewMode === 'sweep' ? 'is-sweep' : ''} ${viewMode === 'dj' ? 'is-dj' : ''} ${viewMode === 'astronomy' ? 'is-astronomy' : ''} ${radarHeightPx !== null ? 'has-custom-height' : ''}`}
          >
            {activeMainView}
          </div>

          {viewMode === 'radar' && (
            <div
              className={`radar-resize-handle ${radarResizing ? 'dragging' : ''}`}
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize radar height"
              tabIndex={0}
              title="Drag vertically to resize radar · Double-click to reset height"
              onPointerDown={handleRadarResizePointerDown}
              onPointerMove={handleRadarResizePointerMove}
              onPointerUp={handleRadarResizePointerUp}
              onPointerCancel={handleRadarResizePointerUp}
              onDoubleClick={() => setRadarHeightPx(null)}
              onKeyDown={handleRadarResizeKeyDown}
            >
              <span className="radar-resize-grip" aria-hidden="true" />
              {radarResizing && radarHeightPx !== null && (
                <span className="radar-resize-readout mono">{radarHeightPx} px</span>
              )}
            </div>
          )}

          {showDockedConsole && (
            <PacketConsole
              {...sharedPacketConsoleProps}
              variant="docked"
              onExpandFull={handleExpandPacketConsoleFull}
              onClose={handleClosePacketConsole}
            />
          )}
        </section>

        <aside className="controls-sidebar">
          {/* Always-pinned Tuning + Mode + BW + Inline Volume */}
          <FrequencyPanel
            centerFreqHz={radio.centerFreqHz}
            vfoOffsetHz={radio.vfoOffsetHz}
            mode={radio.mode}
            modes={allModes}
            activeModeMeta={effectiveModeMeta}
            quickBands={regionProfile.quickBands}
            bandwidthHz={effectiveBandwidthHz}
            bandwidthLabel={bandwidthLabel}
            demodPlaying={radio.demodPlaying}
            digitalAudioActive={dabAudioStatus !== null || dmrConfig.voiceSlot !== 'off'}
            volume={radio.volume}
            muted={radio.muted}
            rds={telemetry.rds ?? null}
            isCurrentFavourited={isCurrentFavourited}
            freqInputRef={freqInputRef}
            onSetTunedFrequency={(f) => void handleSetTunedFrequency(f)}
            onRecenter={() => void handleRecenter()}
            onQuickBookmark={handleQuickBookmarkCurrent}
            onSelectMode={handleSelectMode}
            onChangeBandwidth={handleChangeEffectiveBandwidth}
            onToggleDemodPlay={() => void handleToggleDemodPlay()}
            onChangeVolume={handleChangeVolume}
            onToggleMute={handleToggleMute}
          />

          {/* Sidebar Section Switcher (3x2 grid) */}
          <nav className="sidebar-tabs" role="tablist" aria-label="Control sections">
            <button
              role="tab"
              aria-selected={activeTab === 'audio'}
              className={`sidebar-tab ${activeTab === 'audio' ? 'active' : ''}`}
              onClick={() => setActiveTab('audio')}
            >
              Audio
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'favourites'}
              className={`sidebar-tab ${activeTab === 'favourites' ? 'active' : ''}`}
              onClick={() => setActiveTab('favourites')}
            >
              Favs
              {favourites.length > 0 && <span className="tab-count">{favourites.length}</span>}
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'labels'}
              className={`sidebar-tab ${activeTab === 'labels' ? 'active' : ''}`}
              onClick={() => setActiveTab('labels')}
            >
              Labels
              {frequencyLabels.length > 0 && (
                <span className="tab-count">{frequencyLabels.length}</span>
              )}
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'monitor'}
              className={`sidebar-tab ${activeTab === 'monitor' ? 'active' : ''}`}
              onClick={() => setActiveTab('monitor')}
            >
              Monitor
              {(monitorConfig.enabled || parallelMonitorIds.length > 0) && (
                <span className="tab-dot live" />
              )}
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'rf'}
              className={`sidebar-tab ${activeTab === 'rf' ? 'active' : ''}`}
              onClick={() => setActiveTab('rf')}
            >
              RF
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'decoders'}
              className={`sidebar-tab ${activeTab === 'decoders' ? 'active' : ''}`}
              onClick={() => setActiveTab('decoders')}
            >
              Decode
              {anyDecoderEnabled && <span className="tab-dot live" />}
              {decodedPackets.length > 0 && (
                <span className="tab-count">{decodedPackets.length}</span>
              )}
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'tune'}
              className={`sidebar-tab ${activeTab === 'tune' ? 'active' : ''}`}
              onClick={() => setActiveTab('tune')}
            >
              Tune
              {tunerState.toneEnabled && <span className="tab-dot live" />}
            </button>
          </nav>

          {/* Active Tab Content */}
          <div className="sidebar-tab-body">{activeSidebarContent}</div>
        </aside>
      </main>
      )}
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {remoteShareModalOpen && remoteListenKey && remoteRoomId && (
        <QrShareModal
          open={true}
          role="readonly"
          roomId={remoteRoomId}
          shareKey={remoteListenKey}
          readerCount={remoteReaderCount}
          onKickReadersAndRotate={handleKickReadersAndRotate}
          onClose={() => setRemoteShareModalOpen(false)}
        />
      )}

      {showModeSplash && (
        <ModeSplashScreen
          webUsbSupported={webUsbSupported}
          savedJoinKey={savedClientJoinKey}
          onSelectMode={(m) => void handleSelectAppMode(m)}
          onQuickReconnectClient={handleQuickReconnectClient}
          onForgetSavedJoinKey={handleForgetSavedJoinKey}
        />
      )}

      {clientConnectOpen && !showModeSplash && (
        <ClientConnectModal
          initialJoinKey={pendingUrlJoinKey}
          savedJoinKey={savedClientJoinKey}
          onForgetSavedJoinKey={handleForgetSavedJoinKey}
          peerServerConfig={peerServerConfig}
          onChangePeerServerConfig={setPeerServerConfig}
          onConnectPeerJs={handleConnectRemotePeerJs}
          onConnectLanWs={handleConnectRemoteLanWs}
          onCompleteManualConnect={handleCompleteManualRemote}
          progressText={remoteConnectProgress}
          error={remoteConnectError}
          connecting={isConnecting}
          onBackToSplash={() => {
            setClientConnectOpen(false);
            setShowModeSplash(true);
          }}
        />
      )}
    </div>
  );
};
