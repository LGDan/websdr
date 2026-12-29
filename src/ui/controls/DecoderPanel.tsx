import React, { useEffect, useRef, useState } from 'react';
import {
  ACARS_REGION_PRESETS,
  type LoraRegionalPreset,
  type RegionProfile,
} from '../../data/regionProfiles';
import { DAB_BAND3_CHANNELS } from '../../decoders/dab/dabTables';
import {
  formatDmrClipFilename,
  type DmrVoiceClip,
} from '../../decoders/dmr/dmrAudioRecorder';
import {
  lookupAmateurDmrCountry,
  resolveDmrLabel,
  type DmrBookLabels,
  type DmrEntityKind,
} from '../../decoders/dmr/dmrBook';
import type { SstvStatusSnapshot } from '../../decoders/sstv/sstvDecoder';
import type { SstvModeId } from '../../decoders/sstv/sstvModes';
import type {
  AcarsDecoderConfig,
  AcarsRegionPresetId,
  ActiveDecoderId,
  AdsbDecoderConfig,
  AprsDecoderConfig,
  AprsLiveState,
  DabAudioStatus,
  DabDecoderConfig,
  DabEnsembleState,
  DabServiceInfo,
  DmrDecoderConfig,
  DmrLiveState,
  DmrTier3ActiveTraffic,
  DmrTier3Grant,
  DmrTier3LcnPlan,
  DmrVoiceSlotFilter,
  GeoDecoderConfig,
  GeoLiveState,
  GsmDecoderConfig,
  GsmLiveState,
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
} from '../../decoders/types';
import type { TempestConfig, TempestRasterFrame } from '../../decoders/tempest/tempestEngine';
import type { DemodulationMode } from '../../types/sdr';
import { AprsPanel } from './AprsPanel';
import { ErrorStrip } from './ErrorStrip';
import { GeoPanel } from './GeoPanel';
import { GsmPanel } from './GsmPanel';
import { LrptPanel } from './LrptPanel';
import { LtePanel } from './LtePanel';
import { Mpt1327Panel } from './Mpt1327Panel';
import { SstvPanel, type SstvGalleryItem } from './SstvPanel';
import { TempestPanel } from './TempestPanel';
import { TetraPanel } from './TetraPanel';
import { ToggleSwitch } from './ToggleSwitch';
import { TpmsPanel } from './TpmsPanel';
import { Vdl2Panel } from './Vdl2Panel';

interface DecoderPanelProps {
  regionProfile: RegionProfile;
  activeDecoder: ActiveDecoderId;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  currentPpm: number;
  loraConfig: LoraDecoderConfig;
  adsbConfig: AdsbDecoderConfig;
  acarsConfig: AcarsDecoderConfig;
  vdl2Config: Vdl2DecoderConfig;
  vdl2State: Vdl2LiveState | null;
  aprsConfig: AprsDecoderConfig;
  aprsState: AprsLiveState | null;
  tpmsConfig: TpmsDecoderConfig;
  tpmsState: TpmsLiveState | null;
  geoConfig: GeoDecoderConfig;
  geoState: GeoLiveState | null;
  gsmConfig: GsmDecoderConfig;
  gsmState: GsmLiveState | null;
  lteConfig: LteDecoderConfig;
  lteState: LteLiveState | null;
  tempestConfig: TempestConfig;
  tempestFrame: TempestRasterFrame | null;
  ismConfig: IsmDecoderConfig;
  dabConfig: DabDecoderConfig;
  dabEnsemble: DabEnsembleState | null;
  dabAudioStatus: DabAudioStatus | null;
  dmrConfig: DmrDecoderConfig;
  dmrState: DmrLiveState | null;
  dmrBook: DmrBookLabels;
  dmrRecording: boolean;
  dmrClips: readonly DmrVoiceClip[];
  dmrTier3TrunkTrack: boolean;
  dmrTier3Plan: DmrTier3LcnPlan;
  dmrTier3Traffic: DmrTier3ActiveTraffic | null;
  dmrTier3Traffics?: readonly DmrTier3ActiveTraffic[];
  audioVolume?: number;
  audioMuted?: boolean;
  tetraConfig: TetraDecoderConfig;
  tetraState: TetraLiveState | null;
  mpt1327Config: Mpt1327DecoderConfig;
  mpt1327State: Mpt1327LiveState | null;
  pagerConfig: PagerDecoderConfig;
  pagerState: PagerLiveState | null;
  sstvConfig: SstvDecoderConfig;
  sstvStatus: SstvStatusSnapshot | null;
  sstvLiveCanvas: HTMLCanvasElement | null;
  sstvLiveRevision: number;
  sstvGallery: readonly SstvGalleryItem[];
  lrptConfig: LrptDecoderConfig;
  lrptState: LrptLiveState | null;
  lrptLiveCanvas: HTMLCanvasElement | null;
  lrptLiveRevision: number;
  burstsDetected: number;
  loraPacketsDecoded: number;
  adsbFramesDecoded: number;
  acarsMessagesDecoded: number;
  vdl2FramesDecoded: number;
  aprsPacketsDecoded: number;
  tpmsPacketsDecoded: number;
  geoPacketsDecoded: number;
  gsmPacketsDecoded: number;
  ltePacketsDecoded: number;
  ismPacketsDecoded: number;
  dmrPacketsDecoded: number;
  tetraPacketsDecoded: number;
  mpt1327PacketsDecoded: number;
  pagerMessagesDecoded: number;
  aircraftCount: number;
  hasLastBurst: boolean;
  consoleOpen: boolean;
  onSelectDecoder: (id: ActiveDecoderId) => void;
  onUpdateLoraConfig: (partial: Partial<LoraDecoderConfig>) => void;
  onUpdateAdsbConfig: (partial: Partial<AdsbDecoderConfig>) => void;
  onUpdateAcarsConfig: (partial: Partial<AcarsDecoderConfig>) => void;
  onUpdateVdl2Config: (partial: Partial<Vdl2DecoderConfig>) => void;
  onTuneVdl2Preset: (region: Exclude<Vdl2RegionPresetId, 'vfo'>) => void;
  onClearVdl2: () => void;
  onUpdateAprsConfig: (partial: Partial<AprsDecoderConfig>) => void;
  onTuneAprsFreq: (freqHz?: number) => void;
  onClearAprs: () => void;
  onUpdateTpmsConfig: (partial: Partial<TpmsDecoderConfig>) => void;
  onTuneTpmsFreq: (freqHz?: number) => void;
  onClearTpms: () => void;
  onUpdateGeoConfig: (partial: Partial<GeoDecoderConfig>) => void;
  onTuneGeoFreq: (freqHz?: number) => void;
  onClearGeo: () => void;
  onUpdateGsmConfig: (partial: Partial<GsmDecoderConfig>) => void;
  onTuneGsmFreq: (freqHz?: number) => void;
  onClearGsm: () => void;
  onUpdateLteConfig: (partial: Partial<LteDecoderConfig>) => void;
  onUpdateTempestConfig: (partial: Partial<TempestConfig>) => void;
  onResetTempest: () => void;
  onTuneLteFreq: (freqHz?: number, mode?: LteDecoderMode) => void;
  onClearLte: () => void;
  onApplyPpm: (ppm: number) => void;
  onUpdateIsmConfig: (partial: Partial<IsmDecoderConfig>) => void;
  onUpdateDabConfig: (partial: Partial<DabDecoderConfig>) => void;
  onUpdateDmrConfig: (partial: Partial<DmrDecoderConfig>) => void;
  onUpdateTetraConfig: (partial: Partial<TetraDecoderConfig>) => void;
  onTuneTetraFreq: (freqHz?: number) => void;
  onClearTetra: () => void;
  onUpdateMpt1327Config: (partial: Partial<Mpt1327DecoderConfig>) => void;
  onTuneMpt1327Freq: (freqHz?: number) => void;
  onClearMpt1327: () => void;
  onUpdatePagerConfig: (partial: Partial<PagerDecoderConfig>) => void;
  onClearPager: () => void;
  onTunePagerFreq: (freqHz?: number) => void;
  onUpdateSstvConfig: (partial: Partial<SstvDecoderConfig>) => void;
  onTuneSstvPreset: (freqHz?: number, mode?: DemodulationMode, bandwidthHz?: number) => void;
  onSstvForceStart: (modeId: SstvModeId) => void;
  onSstvStop: () => void;
  onClearSstv: () => void;
  onDeleteSstvGalleryItem: (id: string) => void;
  onUpdateLrptConfig: (partial: Partial<LrptDecoderConfig>) => void;
  onTuneLrptPreset: (freqHz: number) => void;
  onClearLrpt: () => void;
  onChangeDmrVoiceSlot: (slot: DmrVoiceSlotFilter) => void;
  onToggleDmrRecording: () => void;
  onDeleteDmrClip: (id: string) => void;
  onClearDmrClips: () => void;
  onSetDmrBookLabel: (kind: DmrEntityKind, id: number, label: string) => void;
  onClearDmr: () => void;
  onTuneDmrBand: (freqHz?: number) => void;
  onToggleDmrTier3TrunkTrack: (enabled: boolean) => void;
  onUpdateDmrTier3Plan: (partial: Partial<DmrTier3LcnPlan>) => void;
  onFollowDmrTier3Grant: (grant: DmrTier3Grant, freqHz: number) => void;
  onReleaseDmrTier3Traffic: () => void;
  onOpenDmrStudio?: () => void;
  onTuneDabChannel: (block: string, freqHz: number) => void;
  onSelectDabService: (service: DabServiceInfo | null) => void;
  onTuneAcarsPreset: (region: Exclude<AcarsRegionPresetId, 'vfo'>) => void;
  onTuneIsmPreset: (freqHz: number) => void;
  onJumpToFreq: (freqHz: number) => void;
  onApplyLoraPreset: (preset: LoraRegionalPreset) => void;
  onTuneAdsb1090: () => void;
  onRunLoopback: (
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
  ) => void;
  onExportLastBurst: () => void;
  onImportBurstFile: (file: File) => void;
  onToggleConsole: () => void;
}

const ALL_SFS: readonly LoraSpreadFactor[] = [7, 8, 9, 10, 11, 12];

export const DecoderPanel: React.FC<DecoderPanelProps> = ({
  regionProfile,
  activeDecoder,
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  currentPpm,
  loraConfig,
  adsbConfig,
  acarsConfig,
  vdl2Config,
  vdl2State,
  aprsConfig,
  aprsState,
  tpmsConfig,
  tpmsState,
  geoConfig,
  geoState,
  gsmConfig,
  gsmState,
  lteConfig,
  lteState,
  tempestConfig,
  tempestFrame,
  ismConfig,
  dabConfig,
  dabEnsemble,
  dabAudioStatus,
  dmrConfig,
  dmrState,
  dmrBook,
  dmrRecording,
  dmrClips,
  dmrTier3TrunkTrack,
  dmrTier3Plan,
  dmrTier3Traffic,
  dmrTier3Traffics,
  audioVolume = 0.6,
  audioMuted = false,
  tetraConfig,
  tetraState,
  mpt1327Config,
  mpt1327State,
  pagerConfig,
  pagerState,
  sstvConfig,
  sstvStatus,
  sstvLiveCanvas,
  sstvLiveRevision,
  sstvGallery,
  lrptConfig,
  lrptState,
  lrptLiveCanvas,
  lrptLiveRevision,
  burstsDetected,
  loraPacketsDecoded,
  adsbFramesDecoded,
  acarsMessagesDecoded,
  vdl2FramesDecoded,
  aprsPacketsDecoded,
  tpmsPacketsDecoded,
  geoPacketsDecoded,
  gsmPacketsDecoded,
  ltePacketsDecoded,
  ismPacketsDecoded,
  dmrPacketsDecoded,
  tetraPacketsDecoded,
  mpt1327PacketsDecoded,
  pagerMessagesDecoded,
  aircraftCount,
  hasLastBurst,
  consoleOpen,
  onSelectDecoder,
  onUpdateLoraConfig,
  onUpdateAdsbConfig,
  onUpdateAcarsConfig,
  onUpdateVdl2Config,
  onTuneVdl2Preset,
  onClearVdl2,
  onUpdateAprsConfig,
  onTuneAprsFreq,
  onClearAprs,
  onUpdateTpmsConfig,
  onTuneTpmsFreq,
  onClearTpms,
  onUpdateGeoConfig,
  onTuneGeoFreq,
  onClearGeo,
  onUpdateGsmConfig,
  onTuneGsmFreq,
  onClearGsm,
  onUpdateLteConfig,
  onUpdateTempestConfig,
  onResetTempest,
  onTuneLteFreq,
  onClearLte,
  onApplyPpm,
  onUpdateIsmConfig,
  onUpdateDabConfig,
  onUpdateDmrConfig,
  onUpdateTetraConfig,
  onTuneTetraFreq,
  onClearTetra,
  onUpdateMpt1327Config,
  onTuneMpt1327Freq,
  onClearMpt1327,
  onUpdatePagerConfig,
  onClearPager,
  onTunePagerFreq,
  onUpdateSstvConfig,
  onTuneSstvPreset,
  onSstvForceStart,
  onSstvStop,
  onClearSstv,
  onDeleteSstvGalleryItem,
  onUpdateLrptConfig,
  onTuneLrptPreset,
  onClearLrpt,
  onChangeDmrVoiceSlot,
  onToggleDmrRecording,
  onDeleteDmrClip,
  onClearDmrClips,
  onSetDmrBookLabel,
  onClearDmr,
  onTuneDmrBand,
  onToggleDmrTier3TrunkTrack,
  onUpdateDmrTier3Plan,
  onFollowDmrTier3Grant,
  onReleaseDmrTier3Traffic,
  onOpenDmrStudio,
  onTuneDabChannel,
  onSelectDabService,
  onTuneAcarsPreset,
  onTuneIsmPreset,
  onJumpToFreq,
  onApplyLoraPreset,
  onTuneAdsb1090,
  onRunLoopback,
  onExportLastBurst,
  onImportBurstFile,
  onToggleConsole,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const [playingClipId, setPlayingClipId] = useState<string | null>(null);
  const [editingRadioId, setEditingRadioId] = useState<number | null>(null);
  const [editingRadioLabel, setEditingRadioLabel] = useState('');
  const [t3PlanOpen, setT3PlanOpen] = useState(false);

  const resolveT3GrantFreqHz = (lpcn: number, absTxFreqHz: number | null): number | null => {
    if (absTxFreqHz !== null) return absTxFreqHz;
    if (lpcn >= 4095) return null;
    const baseMhz = Number.parseFloat(dmrTier3Plan.baseMhz);
    const refLcn = Number.parseInt(dmrTier3Plan.refLcn, 10);
    const stepKhz = Number.parseFloat(dmrTier3Plan.stepKhz);
    if (!Number.isFinite(baseMhz) || baseMhz < 30 || baseMhz > 1700) return null;
    if (!Number.isFinite(stepKhz) || stepKhz <= 0 || stepKhz > 100) return null;
    const r = Number.isFinite(refLcn) ? refLcn : 0;
    const hz = Math.round(baseMhz * 1_000_000 + (lpcn - r) * stepKhz * 1000);
    return hz >= 24_000_000 && hz <= 1_766_000_000 ? hz : null;
  };

  useEffect(() => {
    return () => {
      if (clipAudioRef.current) {
        clipAudioRef.current.pause();
        clipAudioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (clipAudioRef.current) {
      clipAudioRef.current.volume = audioMuted ? 0 : Math.max(0, Math.min(1, audioVolume));
      clipAudioRef.current.muted = audioMuted;
    }
  }, [audioVolume, audioMuted]);

  const handleTogglePlayClip = (clip: DmrVoiceClip) => {
    if (playingClipId === clip.id) {
      clipAudioRef.current?.pause();
      setPlayingClipId(null);
      return;
    }
    if (clipAudioRef.current) {
      clipAudioRef.current.pause();
    }
    const el = new Audio(clip.blobUrl);
    el.volume = audioMuted ? 0 : Math.max(0, Math.min(1, audioVolume));
    el.muted = audioMuted;
    clipAudioRef.current = el;
    setPlayingClipId(clip.id);
    el.onended = () => {
      setPlayingClipId((curr) => (curr === clip.id ? null : curr));
    };
    el.onerror = () => {
      setPlayingClipId((curr) => (curr === clip.id ? null : curr));
    };
    void el.play();
  };

  const handleDownloadClip = (clip: DmrVoiceClip, srcLabel: string | null) => {
    const a = document.createElement('a');
    a.href = clip.blobUrl;
    a.download = formatDmrClipFilename(clip, srcLabel);
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleProfileChange = (profile: LoraProfileId) => {
    if (profile === 'meshtastic_eu868') {
      onUpdateLoraConfig({
        profile,
        bandwidthHz: 250_000,
        spreadingFactors: [11],
      });
    } else if (profile === 'lorawan_eu868_auto') {
      onUpdateLoraConfig({
        profile,
        bandwidthHz: 125_000,
        spreadingFactors: [7, 8, 9, 10, 11, 12],
      });
    } else {
      onUpdateLoraConfig({ profile });
    }
  };

  const toggleSf = (sf: LoraSpreadFactor) => {
    const exists = loraConfig.spreadingFactors.includes(sf);
    let next: LoraSpreadFactor[];
    if (exists) {
      if (loraConfig.spreadingFactors.length <= 1) return;
      next = loraConfig.spreadingFactors.filter((s) => s !== sf);
    } else {
      next = [...loraConfig.spreadingFactors, sf].sort((a, b) => a - b);
    }
    onUpdateLoraConfig({ profile: 'custom', spreadingFactors: next });
  };

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Protocol Decoders</h3>
        <button className="btn-tiny" onClick={onToggleConsole}>
          {consoleOpen ? 'Hide Log' : 'Show Log'}
        </button>
      </div>

      {/* Modular Protocol Selector */}
      <div className="decoder-mode-grid">
        <button
          className={`mode-btn ${activeDecoder === 'dab' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('dab')}
        >
          DAB {dabConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'adsb' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('adsb')}
        >
          ADS-B {adsbConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'acars' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('acars')}
        >
          ACARS {acarsConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'vdl2' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('vdl2')}
        >
          VDL2 {vdl2Config.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'aprs' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('aprs')}
        >
          APRS {aprsConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'tpms' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('tpms')}
        >
          TPMS {tpmsConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'geo' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('geo')}
        >
          GEO {geoConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'dmr' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('dmr')}
        >
          DMR {dmrConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'tetra' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('tetra')}
        >
          TETRA {tetraConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'mpt1327' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('mpt1327')}
        >
          MPT1327 {mpt1327Config.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'pager' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('pager')}
        >
          Pager {pagerConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'sstv' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('sstv')}
        >
          SSTV {sstvConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'lrpt' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('lrpt')}
        >
          Meteor {lrptConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'ism' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('ism')}
        >
          ISM {ismConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'lora' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('lora')}
        >
          LoRa {loraConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'gsm' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('gsm')}
        >
          2G GSM {gsmConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'lte' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('lte')}
        >
          4G LTE {lteConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'tempest' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('tempest')}
        >
          TEMPEST {tempestConfig.enabled ? '●' : ''}
        </button>
      </div>

      <div className="divider" />

      {activeDecoder === 'dab' ? (
        <>
          <div className="card-header">
            <span className="device-meta">DAB / DAB+ Mode I Ensemble Scanner</span>
            <ToggleSwitch
              checked={dabConfig.enabled}
              onChange={(enabled) => onUpdateDabConfig({ enabled })}
              onLabel="Scanning"
              offLabel="Off"
              ariaLabel="Enable DAB+ decoder"
            />
          </div>

          {(() => {
            const primaryMux = regionProfile.dab.primaryMux;
            const selectedEntry =
              DAB_BAND3_CHANNELS.find((c) => c.block === dabConfig.channelBlock) ??
              DAB_BAND3_CHANNELS[0];
            const btnBlock = primaryMux ? primaryMux.block : selectedEntry.block;
            const btnFreq = primaryMux ? primaryMux.freqHz : selectedEntry.freqHz;
            const btnLabel = primaryMux
              ? `Tune ${primaryMux.block} ${primaryMux.name} & Start (2.048 MSPS)`
              : `Tune ${selectedEntry.block} (${(selectedEntry.freqHz / 1_000_000).toFixed(3)} MHz) & Start DAB`;
            return (
              <button
                className="btn btn-primary"
                onClick={() => onTuneDabChannel(btnBlock, btnFreq)}
                title={`Tunes to Band III block ${btnBlock} (${(btnFreq / 1_000_000).toFixed(3)} MHz) at 2.048 MSPS and locks OFDM Mode I`}
              >
                {btnLabel}
              </button>
            );
          })()}

          {Math.abs(sampleRateHz - 2_048_000) > 50_000 && (
            <ErrorStrip
              message={`DAB Mode I requires 2.048 MSPS sample rate (currently ${(sampleRateHz / 1_000_000).toFixed(3)} MSPS).`}
            />
          )}

          {regionProfile.dab.note && (
            <div className="monitor-empty">{regionProfile.dab.note}</div>
          )}

          {regionProfile.dab.multiplexes.length > 0 && (
            <>
              <div className="field-label-row">
                <span>{regionProfile.name} Multiplexes</span>
              </div>
              <div className="preset-row">
                {regionProfile.dab.multiplexes.map((ch) => (
                  <button
                    key={ch.block}
                    className={`btn-chip ${dabConfig.channelBlock === ch.block && dabConfig.enabled ? 'active' : ''}`}
                    onClick={() => onTuneDabChannel(ch.block, ch.freqHz)}
                    title={`${ch.block} ${ch.name} (${(ch.freqHz / 1_000_000).toFixed(3)} MHz)`}
                  >
                    {ch.block} {ch.name.replace(' National', '')}
                  </button>
                ))}
              </div>
            </>
          )}

          <label className="stack-field">
            <span>Band III Channel (5A–13F)</span>
            <select
              value={dabConfig.channelBlock}
              onChange={(e) => {
                const entry = DAB_BAND3_CHANNELS.find((c) => c.block === e.target.value);
                if (entry) onTuneDabChannel(entry.block, entry.freqHz);
              }}
            >
              {DAB_BAND3_CHANNELS.map((c) => {
                const hint = regionProfile.dab.blockHints[c.block];
                return (
                  <option key={c.block} value={c.block}>
                    {c.block} — {(c.freqHz / 1_000_000).toFixed(3)} MHz
                    {hint ? ` (${hint})` : ''}
                  </option>
                );
              })}
            </select>
          </label>

          {/* Live Now Playing DAB / DAB+ Audio Bar */}
          {dabAudioStatus && dabAudioStatus.playingSid && (
            <div className="dab-player-card">
              <div className="card-header">
                <div className="dab-player-title">
                  <span className="dab-live-dot" />
                  <strong className="dab-station-name">{dabAudioStatus.label}</strong>
                </div>
                <button
                  className="btn-tiny btn-danger"
                  onClick={() => onSelectDabService(null)}
                  title="Stop DAB audio playback"
                >
                  ■ Stop
                </button>
              </div>

              <div className="dab-metrics-row mono">
                <span>{dabAudioStatus.codecDetail ?? dabAudioStatus.codec}</span>
                <span>
                  {dabAudioStatus.bitrateKbps ? `${dabAudioStatus.bitrateKbps} kbps` : ''}
                  {dabAudioStatus.codec === 'DAB+' && dabAudioStatus.rsCorrected > 0
                    ? ` · RS ${dabAudioStatus.rsCorrected}`
                    : ''}
                </span>
              </div>

              {/* Live MOT Slideshow (Album Art / Station Logo / News Slides) */}
              {dabAudioStatus.motSlide && (
                <div className="dab-slide-wrap">
                  {dabAudioStatus.motSlide.clickThroughUrl &&
                  /^https?:\/\//i.test(dabAudioStatus.motSlide.clickThroughUrl) ? (
                    <a
                      href={dabAudioStatus.motSlide.clickThroughUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={dabAudioStatus.motSlide.clickThroughUrl}
                    >
                      <img
                        src={dabAudioStatus.motSlide.dataUrl}
                        alt={
                          dabAudioStatus.motSlide.categoryTitle ??
                          dabAudioStatus.motSlide.contentName ??
                          'DAB Slideshow'
                        }
                        className="dab-slide-img"
                      />
                    </a>
                  ) : (
                    <img
                      src={dabAudioStatus.motSlide.dataUrl}
                      alt={
                        dabAudioStatus.motSlide.categoryTitle ??
                        dabAudioStatus.motSlide.contentName ??
                        'DAB Slideshow'
                      }
                      className="dab-slide-img"
                    />
                  )}
                  <div className="dab-slide-caption mono">
                    <span>
                      {dabAudioStatus.motSlide.categoryTitle ??
                        dabAudioStatus.motSlide.contentName ??
                        'MOT Slideshow'}
                    </span>
                    <span>Slide #{dabAudioStatus.motSlideCount}</span>
                  </div>
                </div>
              )}

              {/* DL Plus Structured Track / Artist / Show Metadata */}
              {dabAudioStatus.dlPlusItems.length > 0 && (
                <div className="dab-dlplus-list">
                  {dabAudioStatus.dlPlusItems.map((item, idx) => (
                    <div key={`${item.contentType}-${idx}`} className="dab-dlplus-row">
                      <span className="dab-dlplus-tag">{item.label}</span>
                      <span className="dab-dlplus-val">{item.text}</span>
                    </div>
                  ))}
                </div>
              )}

              {dabAudioStatus.dlsText ? (
                <div className="dab-dls-banner" title={dabAudioStatus.dlsText}>
                  {dabAudioStatus.dlsText}
                </div>
              ) : (
                <div className="dab-dls-placeholder">
                  {dabAudioStatus.audioLocked
                    ? 'Waiting for station DLS / album art…'
                    : 'Locking MSC audio superframe…'}
                </div>
              )}

              <ErrorStrip message={dabAudioStatus.error} />
            </div>
          )}

          {/* Live Ensemble Lock & Station List */}
          <div className="dab-ensemble-card">
            <div className="card-header">
              <strong className="mono accent-text">
                {dabEnsemble?.ensembleLabel ?? 'No Ensemble Locked'}
              </strong>
              <span
                className={`badge ${
                  dabEnsemble?.synced ? 'badge-live' : 'badge-scan'
                }`}
              >
                {dabEnsemble?.synced ? 'OFDM LOCK' : 'SEARCHING'}
              </span>
            </div>

            <div className="dab-metrics-row mono">
              <span>
                EId: {dabEnsemble?.ensembleId ?? '—'}
                {dabEnsemble?.eccHex ? ` (${dabEnsemble.eccHex})` : ''}
              </span>
              <span>SNR: {dabEnsemble?.synced ? `+${dabEnsemble.snrDb.toFixed(1)} dB` : '—'}</span>
              <span>
                CFO:{' '}
                {dabEnsemble?.synced
                  ? `${dabEnsemble.cfoHz >= 0 ? '+' : ''}${dabEnsemble.cfoHz} Hz`
                  : '—'}
              </span>
              <span>FIB: {dabEnsemble ? `${dabEnsemble.fibCrcRatePct}%` : '—'}</span>
            </div>

            <div className="dab-meta-line mono">
              <span className="dab-meta-key">Clock</span>
              <span>{dabEnsemble?.dateTimeLabel ?? '—'}</span>
            </div>

            {dabEnsemble && dabEnsemble.services.length > 0 ? (
              <div className="dab-station-list">
                {dabEnsemble.services.map((svc) => {
                  const playable =
                    svc.subChId !== null &&
                    svc.startCu !== null &&
                    svc.sizeCu !== null &&
                    svc.bitrateKbps !== null &&
                    svc.protectionType !== null;
                  const isPlaying = dabAudioStatus?.playingSid === svc.sid;
                  return (
                    <button
                      key={svc.sid}
                      type="button"
                      disabled={!playable}
                      className={`dab-station-row ${playable ? 'playable' : ''} ${
                        isPlaying ? 'playing' : ''
                      }`}
                      onClick={() => onSelectDabService(isPlaying ? null : svc)}
                      title={
                        playable
                          ? isPlaying
                            ? `Stop ${svc.label}`
                            : `Play ${svc.label} (${svc.codec} ${svc.bitrateKbps} kbps ${svc.protection ?? ''})`
                          : 'Waiting for subchannel metadata…'
                      }
                    >
                      <span className="dab-play-glyph">{isPlaying ? '■' : '▶'}</span>
                      <div className="dab-station-main">
                        <span className="dab-station-name">{svc.label}</span>
                        <span className="dab-station-sub mono">
                          {svc.pty ?? `SId ${svc.sid}`}
                          {svc.protection ? ` · ${svc.protection}` : ''}
                        </span>
                      </div>
                      <div className="dab-station-badges">
                        <span
                          className={`proto-pill ${svc.codec === 'DAB+' ? 'proto-meshtastic' : 'proto-lorawan'}`}
                        >
                          {svc.codec}
                        </span>
                        {svc.bitrateKbps !== null && (
                          <span className="mono dab-bitrate">{svc.bitrateKbps}k</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="monitor-empty">
                Select a Band III channel above (or choose a <strong>Region</strong> in the top bar
                for local multiplex presets), or click <strong>Test DAB</strong> below.
              </div>
            )}

            <div className="dab-tii-box">
              <span className="dab-meta-key mono">TII Masts</span>
              <div className="dab-tii-chips">
                {dabEnsemble && dabEnsemble.tiiTransmitters.length > 0 ? (
                  dabEnsemble.tiiTransmitters.map((tx) => {
                    const code = `${String(tx.mainId).padStart(2, '0')}-${String(tx.subId).padStart(2, '0')}`;
                    return (
                      <span
                        key={code}
                        className="dab-tii-chip mono"
                        title={`MainId ${tx.mainId}, SubId ${tx.subId} (+${tx.strengthDb.toFixed(1)} dB)`}
                      >
                        <strong>{code}</strong>
                        {tx.siteHint ? ` ${tx.siteHint}` : ''}
                        <span className="dab-tii-db">+{tx.strengthDb.toFixed(0)}dB</span>
                      </span>
                    );
                  })
                ) : (
                  <span className="dab-tii-empty mono">
                    {dabEnsemble?.synced ? 'Scanning null symbol…' : '—'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="toggle-row">
            <span className="device-meta">DAB+ HE-AACv2 &amp; DAB MP2 Audio</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('dab')}
              title="Synthesize a noisy, +2.35 kHz CFO-shifted ETSI Mode I DAB frame and decode it"
            >
              Test DAB
            </button>
          </div>
        </>
      ) : activeDecoder === 'adsb' ? (
        <>
          <div className="card-header">
            <span className="device-meta">Mode S Extended Squitter (1090 MHz)</span>
            <ToggleSwitch
              checked={adsbConfig.enabled}
              onChange={(enabled) => onUpdateAdsbConfig({ enabled })}
              onLabel="Listening"
              offLabel="Off"
              ariaLabel="Enable ADS-B decoder"
            />
          </div>

          <button
            className="btn btn-primary"
            onClick={onTuneAdsb1090}
            title="Tunes to 1090.000 MHz at 2.0 MSPS, enables ADS-B decoding, and opens the Packet Console"
          >
            Tune 1090 MHz &amp; Start ADS-B (2.0 MSPS)
          </button>

          {sampleRateHz < 1_950_000 && (
            <ErrorStrip
              message={`ADS-B requires at least 2.0 MSPS sample rate (currently ${(sampleRateHz / 1_000_000).toFixed(3)} MSPS).`}
            />
          )}

          <div className="kv-row">
            <span>Decoded / Aircraft</span>
            <span className="mono">
              {adsbFramesDecoded} frames ·{' '}
              <strong className="accent-text">{aircraftCount} aircraft</strong>
            </span>
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>Min Preamble SNR</span>
              <span className="mono">+{adsbConfig.minSnrDb.toFixed(1)} dB</span>
            </div>
            <input
              type="range"
              min={2.0}
              max={12.0}
              step={0.5}
              value={adsbConfig.minSnrDb}
              onChange={(e) => onUpdateAdsbConfig({ minSnrDb: Number(e.target.value) })}
            />
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Also log 56-bit DF11 Mode S All-Call replies alongside 112-bit DF17/DF18 ADS-B frames"
            >
              <input
                type="checkbox"
                checked={adsbConfig.includeDf11}
                onChange={(e) => onUpdateAdsbConfig({ includeDf11: e.target.checked })}
              />
              <span>Include DF11 All-Call</span>
            </label>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('adsb')}
              title="Modulate and decode synthetic DF17 callsign, CPR position, and velocity frames"
            >
              Test ADS-B
            </button>
          </div>

          <p className="monitor-empty">
            Tip: At 1090 MHz, a short vertical dipole (~6.5–7 cm per element) with gain around 38–48
            dB picks up nearby aircraft transponders cleanly. Open the <strong>Aircraft</strong>{' '}
            tab or switch to <strong>Radar</strong> view for live per-ICAO telemetry.
          </p>
        </>
      ) : activeDecoder === 'acars' ? (
        <>
          <div className="card-header">
            <span className="device-meta">VHF ACARS 2400 bps AM-MSK (Multi-Ch)</span>
            <ToggleSwitch
              checked={acarsConfig.enabled}
              onChange={(enabled) => onUpdateAcarsConfig({ enabled })}
              onLabel="Listening"
              offLabel="Off"
              ariaLabel="Enable ACARS decoder"
            />
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneAcarsPreset(regionProfile.acarsRegion)}
            title={`Tunes center to ${(ACARS_REGION_PRESETS[regionProfile.acarsRegion].centerFreqHz / 1_000_000).toFixed(3)} MHz at 1.024 MSPS and decodes all active ${ACARS_REGION_PRESETS[regionProfile.acarsRegion].label} ACARS channels simultaneously`}
          >
            Tune {ACARS_REGION_PRESETS[regionProfile.acarsRegion].label} ACARS &amp; Start
          </button>

          <div className="kv-row">
            <span>Decoded Messages</span>
            <span className="mono">
              <strong className="accent-text">{acarsMessagesDecoded} msgs</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>Region Channel Bank</span>
          </div>
          <div className="preset-row">
            {(['europe', 'north_america', 'asia_pacific', 'global'] as const).map((key) => (
              <button
                key={key}
                className={`btn-chip ${acarsConfig.region === key ? 'active' : ''}`}
                onClick={() => onTuneAcarsPreset(key)}
              >
                {ACARS_REGION_PRESETS[key].label}
              </button>
            ))}
            <button
              className={`btn-chip ${acarsConfig.region === 'vfo' ? 'active' : ''}`}
              onClick={() =>
                onUpdateAcarsConfig({
                  region: 'vfo',
                  channelsHz: [],
                  enabled: true,
                })
              }
              title="Decode only the single frequency your VFO is currently tuned to"
            >
              Current VFO
            </button>
          </div>

          <div className="field-label-row">
            <span>Monitored Channels (green = in span)</span>
          </div>
          <div className="preset-row">
            {(acarsConfig.region === 'vfo'
              ? [centerFreqHz + vfoOffsetHz]
              : acarsConfig.channelsHz
            ).map((f) => {
              const inSpan = Math.abs(f - centerFreqHz) <= sampleRateHz * 0.46;
              return (
                <button
                  key={f}
                  className={`acars-channel-chip ${inSpan ? 'in-span' : ''}`}
                  onClick={() => onJumpToFreq(f)}
                  title="Click to tune audio VFO to this ACARS channel"
                >
                  {(f / 1_000_000).toFixed(3)}
                </button>
              );
            })}
          </div>

          <div className="toggle-row">
            <span className="device-meta">ARINC 618/620 + 1-bit CRC FEC</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('acars')}
              title="Synthesize simultaneous multi-channel VHF ACARS bursts and decode through the scanner"
            >
              Test ACARS
            </button>
          </div>

          <p className="monitor-empty">{regionProfile.acarsTip}</p>
        </>
      ) : activeDecoder === 'vdl2' ? (
        <Vdl2Panel
          config={vdl2Config}
          state={vdl2State}
          centerFreqHz={centerFreqHz}
          sampleRateHz={sampleRateHz}
          framesDecoded={vdl2FramesDecoded}
          onUpdateConfig={onUpdateVdl2Config}
          onTuneVdl2Preset={onTuneVdl2Preset}
          onClearVdl2={onClearVdl2}
          onRunLoopback={() => onRunLoopback('vdl2')}
        />
      ) : activeDecoder === 'aprs' ? (
        <AprsPanel
          config={aprsConfig}
          state={aprsState}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          packetsDecoded={aprsPacketsDecoded}
          onUpdateConfig={onUpdateAprsConfig}
          onTuneAprsFreq={onTuneAprsFreq}
          onClearAprs={onClearAprs}
          onRunLoopback={() => onRunLoopback('aprs')}
        />
      ) : activeDecoder === 'tpms' ? (
        <TpmsPanel
          config={tpmsConfig}
          state={tpmsState}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          packetsDecoded={tpmsPacketsDecoded}
          onUpdateConfig={onUpdateTpmsConfig}
          onTuneTpmsFreq={onTuneTpmsFreq}
          onClearTpms={onClearTpms}
          onRunLoopback={() => onRunLoopback('tpms')}
        />
      ) : activeDecoder === 'geo' ? (
        <GeoPanel
          config={geoConfig}
          state={geoState}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          packetsDecoded={geoPacketsDecoded}
          onUpdateConfig={onUpdateGeoConfig}
          onTuneGeoFreq={onTuneGeoFreq}
          onClearGeo={onClearGeo}
          onRunLoopback={() => onRunLoopback('geo')}
        />
      ) : activeDecoder === 'dmr' ? (
        <>
          <div className="card-header">
            <span className="device-meta">
              DMR Tier II / III (4-FSK · 9600 bps)
              {dmrState?.tier3?.detected && (
                <span className="dmr-t3-badge">TIER III TSCC</span>
              )}
            </span>
            <div className="header-actions">
              {dmrState && dmrState.framesDecoded > 0 && (
                <button className="btn-tiny" onClick={onClearDmr} title="Reset DMR slot display">
                  Reset
                </button>
              )}
              <ToggleSwitch
                checked={dmrConfig.enabled}
                onChange={(enabled) => onUpdateDmrConfig({ enabled })}
                onLabel="Listening"
                offLabel="Off"
                ariaLabel="Enable DMR decoder"
              />
            </div>
          </div>

          {onOpenDmrStudio && (
            <button
              type="button"
              className="btn btn-secondary dmr-open-studio-btn"
              onClick={onOpenDmrStudio}
              title="Open full DMR Studio view with live TDMA visualizer, conversations, timeline, recordings, and contacts"
            >
              Open DMR Studio ↗
            </button>
          )}

          <button
            className="btn btn-primary"
            onClick={() => onTuneDmrBand()}
            title="Set 12.5 kHz narrowband channel on the current VFO and start decoding DMR frames"
          >
            {dmrConfig.enabled
              ? `Monitoring ${((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(4)} MHz`
              : 'Start DMR on Current VFO (12.5 kHz)'}
          </button>

          <div className="kv-row">
            <span>Decoded Events</span>
            <span className="mono">
              <strong className="accent-text">{dmrPacketsDecoded}</strong>
              {dmrState && dmrState.framesDecoded > 0
                ? ` (${dmrState.framesDecoded} bursts · CC ${dmrState.colorCode ?? '—'})`
                : ''}
            </span>
          </div>

          <div className="kv-row">
            <span title="Log CSBK / MBC control-channel traffic (Tier III ALOHA, broadcasts, grants, beacons) to Packet Console & DB. DMR Studio still tracks all sites and grants when off.">
              Log control packets to console
            </span>
            <ToggleSwitch
              checked={dmrConfig.logControlPackets}
              onChange={(logControlPackets) => onUpdateDmrConfig({ logControlPackets })}
              onLabel="On"
              offLabel="Off"
              ariaLabel="Log DMR control packets to console"
              title="Toggle logging of DMR control signalling (CSBK / Tier III TSCC beacons, broadcasts, grants) to Packet Console and DB. Voice headers, SMS, GPS, and Talker Aliases are still logged."
            />
          </div>

          {/* Live AMBE+2 Voice Audio & Clip Recorder */}
          <div className="dmr-voice-box">
            <div className="field-label-row">
              <span>Voice Audio (AMBE+2)</span>
              <div className="dmr-voice-header-right">
                <span className="mono">
                  {dmrConfig.voiceSlot === 'off' ? (
                    dmrRecording ? 'Silent Rec' : 'Muted'
                  ) : dmrState?.voiceAudioActive ? (
                    <strong className="dmr-voice-live">● SPEAKING</strong>
                  ) : (
                    `Live (${dmrConfig.voiceSlot.toUpperCase()})`
                  )}
                </span>
                <button
                  className={`btn-tiny dmr-rec-btn ${dmrRecording ? 'recording' : ''}`}
                  onClick={onToggleDmrRecording}
                  title={
                    dmrRecording
                      ? 'Stop recording DMR voice clips (finalizes any in-progress call)'
                      : 'Record incoming unencrypted DMR voice calls into playable WAV clips'
                  }
                >
                  {dmrRecording ? '■ Stop Rec' : '● Record'}
                </button>
              </div>
            </div>
            <div className="agc-grid">
              {(
                [
                  { id: 'off', label: 'Off' },
                  { id: 'any', label: 'Any' },
                  { id: 'ts1', label: 'TS1' },
                  { id: 'ts2', label: 'TS2' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  className={`mode-btn ${dmrConfig.voiceSlot === opt.id ? 'active' : ''}`}
                  onClick={() => onChangeDmrVoiceSlot(opt.id)}
                  title={
                    opt.id === 'off'
                      ? 'Mute live DMR AMBE+2 speaker playback'
                      : `Play unencrypted DMR AMBE+2 voice on ${opt.label} (mutes raw NFM buzz automatically)`
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Recorded DMR Voice Clips */}
          {(dmrRecording || dmrClips.length > 0) && (
            <div className="dmr-clips-box">
              <div className="field-label-row">
                <span>
                  Voice Clips ({dmrClips.length})
                  {dmrRecording && <span className="dmr-rec-dot" title="Recording armed" />}
                </span>
                {dmrClips.length > 0 && (
                  <button
                    className="btn-tiny"
                    onClick={() => {
                      clipAudioRef.current?.pause();
                      setPlayingClipId(null);
                      onClearDmrClips();
                    }}
                    title="Clear all recorded DMR voice clips"
                  >
                    Clear
                  </button>
                )}
              </div>

              {dmrClips.length === 0 ? (
                <p className="dmr-clips-empty">
                  Recording armed — unencrypted DMR calls will be auto-saved as playable clips here.
                </p>
              ) : (
                <div className="dmr-clips-list">
                  {dmrClips.map((clip) => {
                    const isPlaying = playingClipId === clip.id;
                    const srcLabel = resolveDmrLabel(
                      'radio',
                      clip.srcId,
                      dmrBook,
                      clip.talkerAlias,
                    );
                    const dstLabel = resolveDmrLabel(
                      clip.dstIsGroup ? 'tg' : 'radio',
                      clip.dstId,
                      dmrBook,
                    );
                    const timeStr = new Date(clip.timestampMs).toTimeString().slice(0, 8);
                    return (
                      <div
                        key={clip.id}
                        className={`dmr-clip-row ${isPlaying ? 'playing' : ''}`}
                      >
                        <button
                          className={`dmr-clip-play ${isPlaying ? 'playing' : ''}`}
                          onClick={() => handleTogglePlayClip(clip)}
                          title={isPlaying ? 'Stop playback' : 'Play recorded voice clip'}
                          aria-label={isPlaying ? 'Stop clip' : 'Play clip'}
                        >
                          {isPlaying ? '■' : '▶'}
                        </button>
                        <div className="dmr-clip-info">
                          <div
                            className="dmr-clip-title mono"
                            title={`${clip.srcId ?? '—'} → ${clip.dstIsGroup ? 'TG ' : ''}${clip.dstId ?? '—'}`}
                          >
                            {srcLabel ?? clip.srcId ?? 'Voice'} →{' '}
                            {dstLabel ?? `${clip.dstIsGroup ? 'TG ' : ''}${clip.dstId ?? '—'}`}
                          </div>
                          <div className="dmr-clip-meta mono">
                            TS{clip.timeslot}·CC{clip.colorCode} · {clip.durationSec.toFixed(1)}s ·{' '}
                            {timeStr}
                          </div>
                        </div>
                        <div className="dmr-clip-actions">
                          <button
                            className="btn-tiny"
                            onClick={() => handleDownloadClip(clip, srcLabel)}
                            title="Save clip as 16-bit PCM WAV file"
                          >
                            Save
                          </button>
                          <button
                            className="fav-icon-btn danger"
                            onClick={() => {
                              if (playingClipId === clip.id) {
                                clipAudioRef.current?.pause();
                                setPlayingClipId(null);
                              }
                              onDeleteDmrClip(clip.id);
                            }}
                            title="Delete recorded clip"
                            aria-label="Delete recorded clip"
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* DMR Tier III Trunking Site Card & Active Channel Grants */}
          {dmrState?.tier3?.detected && (
            <div className="dmr-t3-box">
              <div className="field-label-row">
                <span>
                  Tier III Site{' '}
                  <strong className="accent-text mono">
                    {dmrState.tier3.siteLabel ?? 'Detected'}
                  </strong>
                </span>
                <div className="dmr-voice-header-right">
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => setT3PlanOpen((v) => !v)}
                    title="Configure saved LCN base frequency and channel step for this Tier III site"
                  >
                    {t3PlanOpen ? 'Hide LCN' : 'LCN Map'}
                  </button>
                  <ToggleSwitch
                    checked={dmrTier3TrunkTrack}
                    onChange={onToggleDmrTier3TrunkTrack}
                    onLabel="Auto-Follow"
                    offLabel="Track"
                    ariaLabel="Enable dual-tap Tier III voice trunk tracking"
                  />
                </div>
              </div>

              {dmrTier3Traffic && (
                <div className="dmr-t3-following-bar">
                  <div className="dmr-t3-following-info">
                    <div className="dmr-t3-following-title mono">
                      <span className="dmr-t3-live-dot" aria-hidden="true" />
                      FOLLOWING {(dmrTier3Traffic.freqHz / 1e6).toFixed(4)} MHz · LCN{' '}
                      {dmrTier3Traffic.lpcn} · TS{dmrTier3Traffic.timeslot}
                      {dmrTier3Traffics && dmrTier3Traffics.length > 1
                        ? ` (+${dmrTier3Traffics.length - 1} TCH)`
                        : ''}
                    </div>
                    <div className="dmr-t3-following-sub mono">
                      {resolveDmrLabel('radio', dmrTier3Traffic.srcId, dmrBook) ??
                        dmrTier3Traffic.srcId}{' '}
                      →{' '}
                      {resolveDmrLabel(
                        dmrTier3Traffic.dstIsGroup ? 'tg' : 'radio',
                        dmrTier3Traffic.dstId,
                        dmrBook,
                      ) ?? `${dmrTier3Traffic.dstIsGroup ? 'TG ' : ''}${dmrTier3Traffic.dstId}`}{' '}
                      (CC stays locked)
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={onReleaseDmrTier3Traffic}
                    title="Release dual-tap traffic channel and wait for next grant"
                  >
                    Release
                  </button>
                </div>
              )}

              <div className="dmr-t3-meta-grid mono">
                <div className="dmr-t3-meta-item">
                  <span>Model</span>
                  <strong>
                    {dmrState.tier3.model ?? '—'} · Net {dmrState.tier3.netId ?? '—'} / Site{' '}
                    {dmrState.tier3.siteId ?? '—'}
                  </strong>
                </div>
                <div className="dmr-t3-meta-item">
                  <span>SysCode</span>
                  <strong>
                    {dmrState.tier3.sysCodeHex ?? '—'} ({dmrState.tier3.par ?? '—'})
                  </strong>
                </div>
                <div className="dmr-t3-meta-item">
                  <span>Service</span>
                  <strong>
                    {dmrState.tier3.serviceFunction ?? '—'}
                    {dmrState.tier3.regRequired ? ' · Reg' : ''}
                    {dmrState.tier3.capacityMax ? ' · CapMax' : ''}
                    {dmrState.tier3.rasDetected ? ' · RAS' : ''}
                  </strong>
                </div>
                <div className="dmr-t3-meta-item">
                  <span>TSCC</span>
                  <strong>
                    {dmrState.tier3.alohaCount} Aloha · {dmrState.tier3.grantCount} Grants
                  </strong>
                </div>
              </div>

              {t3PlanOpen && (
                <div className="dmr-t3-plan-row">
                  <label className="dmr-t3-plan-field">
                    <span>Base MHz</span>
                    <input
                      type="text"
                      className="mono"
                      placeholder="e.g. 140.219"
                      value={dmrTier3Plan.baseMhz}
                      onChange={(e) => onUpdateDmrTier3Plan({ baseMhz: e.target.value })}
                    />
                  </label>
                  <label className="dmr-t3-plan-field">
                    <span>Ref LCN</span>
                    <input
                      type="text"
                      className="mono"
                      placeholder="0"
                      value={dmrTier3Plan.refLcn}
                      onChange={(e) => onUpdateDmrTier3Plan({ refLcn: e.target.value })}
                    />
                  </label>
                  <label className="dmr-t3-plan-field">
                    <span>Step kHz</span>
                    <input
                      type="text"
                      className="mono"
                      placeholder="12.5"
                      value={dmrTier3Plan.stepKhz}
                      onChange={(e) => onUpdateDmrTier3Plan({ stepKhz: e.target.value })}
                    />
                  </label>
                </div>
              )}

              {dmrState.tier3.activeGrants.length > 0 && (
                <div className="dmr-t3-grants">
                  {dmrState.tier3.activeGrants.slice(0, 8).map((g) => {
                    const srcLabel = resolveDmrLabel('radio', g.srcId, dmrBook);
                    const dstLabel = resolveDmrLabel(g.dstIsGroup ? 'tg' : 'radio', g.dstId, dmrBook);
                    const targetFreqHz = resolveT3GrantFreqHz(g.lpcn, g.txFreqHz);
                    const inSpan =
                      targetFreqHz !== null &&
                      Math.abs(targetFreqHz - centerFreqHz) <= sampleRateHz * 0.46;
                    const activeList =
                      dmrTier3Traffics && dmrTier3Traffics.length > 0
                        ? dmrTier3Traffics
                        : dmrTier3Traffic
                          ? [dmrTier3Traffic]
                          : [];
                    const followedTap = activeList.find(
                      (t) =>
                        t.grantId === g.id ||
                        (targetFreqHz !== null && Math.abs(t.freqHz - targetFreqHz) <= 500),
                    );
                    const isFollowing = Boolean(followedTap);
                    const isManualFollow = Boolean(followedTap?.manual);
                    return (
                      <div
                        key={g.id}
                        className={`dmr-t3-grant-row ${g.cleared ? 'cleared' : ''} ${g.emergency ? 'emergency' : ''} ${isFollowing ? 'following' : ''}`}
                      >
                        <div className="dmr-t3-grant-main">
                          <div className="dmr-t3-grant-ids mono">
                            {srcLabel ?? g.srcId} →{' '}
                            {dstLabel ?? `${g.dstIsGroup ? 'TG ' : ''}${g.dstId}`}
                          </div>
                          <div className="dmr-t3-grant-sub mono">
                            LCN {g.lpcn} · TS{g.timeslot} · {g.callType.split(' ')[0]}
                            {g.emergency ? ' · EMERG' : ''}
                            {g.cleared ? ' · Cleared' : ''}
                            {targetFreqHz !== null
                              ? ` · ${(targetFreqHz / 1e6).toFixed(4)} MHz${inSpan ? '' : ' (out of span)'}`
                              : ''}
                          </div>
                        </div>
                        {targetFreqHz !== null && (
                          <button
                            type="button"
                            className={`btn-tiny ${isFollowing ? 'btn-play' : ''}`}
                            onClick={() => onFollowDmrTier3Grant(g, targetFreqHz)}
                            title={
                              isManualFollow
                                ? `Locked onto ${(targetFreqHz / 1e6).toFixed(5)} MHz — click to unfollow`
                                : isFollowing
                                  ? `Auto-following ${(targetFreqHz / 1e6).toFixed(5)} MHz — click to keep locked until you unfollow`
                                  : inSpan
                                    ? `Follow ${(targetFreqHz / 1e6).toFixed(5)} MHz (LCN ${g.lpcn} TS${g.timeslot}) and stay locked until you click Unfollow`
                                    : `Retune Main VFO to ${(targetFreqHz / 1e6).toFixed(5)} MHz (outside current SDR span)`
                            }
                          >
                            {isManualFollow
                              ? 'Unfollow'
                              : isFollowing
                                ? 'Pin Live'
                                : inSpan
                                  ? 'Follow'
                                  : 'Tune'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {dmrState.tier3.adjacentSites.length > 0 && (
                <div className="dmr-t3-adj-list mono">
                  {dmrState.tier3.adjacentSites.map((adj) => (
                    <span key={adj.sysCodeHex} className="dmr-t3-adj-pill">
                      Adj {adj.siteLabel}
                      {adj.lpcn !== null ? ` LCN ${adj.lpcn}` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Live Timeslot 1 & Timeslot 2 Cards */}
          <div className="dmr-slots-grid">
            {([1, 2] as const).map((slotNum) => {
              const info = slotNum === 1 ? dmrState?.slot1 ?? null : dmrState?.slot2 ?? null;
              const srcLabel = info
                ? resolveDmrLabel('radio', info.srcId, dmrBook, info.talkerAlias)
                : null;
              const dstLabel = info
                ? resolveDmrLabel(info.dstIsGroup ? 'tg' : 'radio', info.dstId, dmrBook)
                : null;
              const country = info ? lookupAmateurDmrCountry(info.srcId) : null;
              return (
                <div
                  key={slotNum}
                  className={`dmr-slot-card ${info?.active ? 'is-live' : info ? 'has-data' : ''}`}
                >
                  <div className="dmr-slot-top">
                    <span className="dmr-slot-title mono">
                      TS{slotNum}
                      {info ? ` · CC${info.colorCode}` : ''}
                    </span>
                    {info ? (
                      <span className={`dmr-sec-pill ${info.encrypted ? 'enc' : 'clear'}`}>
                        {info.encrypted ? 'ENC' : 'CLEAR'}
                      </span>
                    ) : (
                      <span className="dmr-idle-label">Idle</span>
                    )}
                  </div>
                  {info ? (
                    <>
                      <div className="dmr-slot-call">
                        {info.sourceType} · {info.callType}
                        {country ? ` (${country})` : ''}
                      </div>
                      <div
                        className="dmr-slot-ids mono"
                        title={`${info.srcId ?? '—'} → ${info.dstIsGroup ? 'TG ' : ''}${info.dstId ?? '—'}`}
                      >
                        {srcLabel ?? info.srcId ?? '—'} →{' '}
                        {dstLabel ?? `${info.dstIsGroup ? 'TG ' : ''}${info.dstId ?? '—'}`}
                      </div>
                      {info.gps && (
                        <div className="dmr-slot-gps mono">
                          GPS {info.gps.lat.toFixed(4)}°, {info.gps.lon.toFixed(4)}°
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="dmr-slot-empty">Waiting for 4-FSK sync…</div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Recent Decoded SMS / Short Data Messages */}
          {dmrState && dmrState.recentMessages.length > 0 && (
            <div className="dmr-sms-box">
              <div className="field-label-row">
                <span>SMS / Short Data ({dmrState.recentMessages.length})</span>
              </div>
              <div className="dmr-sms-list">
                {dmrState.recentMessages.slice(0, 5).map((m) => {
                  const sender = resolveDmrLabel('radio', m.srcId, dmrBook) ?? `${m.srcId}`;
                  return (
                    <div key={m.id} className="dmr-sms-item">
                      <span className="mono dmr-sms-from">
                        TS{m.timeslot} {sender}:
                      </span>{' '}
                      <span className="dmr-sms-text">{m.text}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Seen Radios & Persistent Radio Book */}
          {dmrState && dmrState.seenRadios.length > 0 && (
            <div className="dmr-book-box">
              <div className="field-label-row">
                <span>Seen Radios ({dmrState.seenRadios.length})</span>
                <span className="device-meta">Click ✎ to nickname</span>
              </div>
              <div className="dmr-book-list">
                {dmrState.seenRadios.slice(0, 8).map((r) => {
                  const isEditing = editingRadioId === r.id;
                  const savedLabel = dmrBook[`radio:${r.id}`] ?? '';
                  const displayAlias = savedLabel || r.talkerAlias || null;
                  const country = lookupAmateurDmrCountry(r.id);

                  return (
                    <div key={r.id} className="dmr-book-row">
                      {isEditing ? (
                        <div className="fav-rename-row">
                          <input
                            className="fav-rename-input"
                            type="text"
                            value={editingRadioLabel}
                            maxLength={48}
                            autoFocus
                            placeholder={`Name for ${r.id}…`}
                            onChange={(e) => setEditingRadioLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                onSetDmrBookLabel('radio', r.id, editingRadioLabel);
                                setEditingRadioId(null);
                              } else if (e.key === 'Escape') {
                                setEditingRadioId(null);
                              }
                            }}
                          />
                          <button
                            className="btn-tiny btn-fav-save"
                            onClick={() => {
                              onSetDmrBookLabel('radio', r.id, editingRadioLabel);
                              setEditingRadioId(null);
                            }}
                          >
                            OK
                          </button>
                          <button className="btn-tiny" onClick={() => setEditingRadioId(null)}>
                            ×
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="dmr-book-main">
                            <span className="mono dmr-book-id">
                              {r.id}
                              {country ? ` [${country}]` : ''}
                            </span>
                            {displayAlias && (
                              <span className="dmr-book-name" title={displayAlias}>
                                {displayAlias}
                              </span>
                            )}
                            {r.lastGps && (
                              <span
                                className="dmr-book-gps mono"
                                title={`GPS (${r.lastGps.source}): ${r.lastGps.lat}, ${r.lastGps.lon}`}
                              >
                                {r.lastGps.lat.toFixed(3)}°, {r.lastGps.lon.toFixed(3)}°
                              </span>
                            )}
                          </div>
                          <div className="dmr-book-right">
                            <span className="mono device-meta">
                              TS{r.lastTimeslot}·{r.callsCount}×
                            </span>
                            <button
                              className="fav-icon-btn"
                              onClick={() => {
                                setEditingRadioId(r.id);
                                setEditingRadioLabel(savedLabel || r.talkerAlias || '');
                              }}
                              title={`Nickname Radio ID ${r.id}`}
                              aria-label={`Nickname Radio ID ${r.id}`}
                            >
                              ✎
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="field-label-row">
            <span>Common DMR Bands (12.5 kHz grid)</span>
          </div>
          <div className="preset-row">
            {[
              { label: '2m 145.6', freqHz: 145_600_000 },
              { label: 'VHF 148.6', freqHz: 148_593_750 },
              { label: '70cm 439.0', freqHz: 439_000_000 },
              { label: 'UHF 446.1', freqHz: 446_100_000 },
            ].map((b) => (
              <button
                key={b.label}
                className="btn-chip"
                onClick={() => onTuneDmrBand(b.freqHz)}
                title={`Jump to ${(b.freqHz / 1_000_000).toFixed(4)} MHz and enable DMR decoding`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="toggle-row">
            <span className="device-meta">ETSI TS 102 361 · BS/MS/Direct</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('dmr')}
              title="Synthesize BS Voice LC Header + MS CSBK 4-FSK IQ bursts and decode through the DMR worker"
            >
              Test DMR
            </button>
          </div>

          <p className="monitor-empty">
            Tune your VFO onto any 12.5 kHz DMR channel (7.6 kHz wide pulsing 4-FSK on the
            waterfall) to decode Color Code, Timeslots, Call Type, Talkgroup &amp; Radio IDs,
            CSBK, and Data Headers.
          </p>
        </>
      ) : activeDecoder === 'tetra' ? (
        <TetraPanel
          config={tetraConfig}
          state={tetraState}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          packetsDecoded={tetraPacketsDecoded}
          onUpdateConfig={onUpdateTetraConfig}
          onTuneTetraFreq={onTuneTetraFreq}
          onClearTetra={onClearTetra}
          onRunLoopback={() => onRunLoopback('tetra')}
        />
      ) : activeDecoder === 'mpt1327' ? (
        <Mpt1327Panel
          config={mpt1327Config}
          state={mpt1327State}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          packetsDecoded={mpt1327PacketsDecoded}
          onUpdateConfig={onUpdateMpt1327Config}
          onTuneMpt1327Freq={onTuneMpt1327Freq}
          onClearMpt1327={onClearMpt1327}
          onRunLoopback={() => onRunLoopback('mpt1327')}
        />
      ) : activeDecoder === 'pager' ? (
        <>
          <div className="card-header">
            <span className="device-meta">Pager (POCSAG + Motorola FLEX)</span>
            <div className="header-actions">
              {pagerState &&
                (pagerState.flexSyncCount > 0 ||
                  pagerState.pocsagBatchesDecoded > 0 ||
                  pagerState.recentMessages.length > 0) && (
                  <button className="btn-tiny" onClick={onClearPager} title="Clear pager state">
                    Reset
                  </button>
                )}
              <ToggleSwitch
                checked={pagerConfig.enabled}
                onChange={(enabled) => onUpdatePagerConfig({ enabled })}
                onLabel="Listening"
                offLabel="Off"
                ariaLabel="Enable Pager decoder"
              />
            </div>
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTunePagerFreq()}
            title="Set 16 kHz NFM passband on the current VFO and enable simultaneous POCSAG + FLEX decoding"
          >
            {pagerConfig.enabled
              ? `Monitoring ${((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(4)} MHz`
              : 'Start Pager on Current VFO (16 kHz)'}
          </button>

          <div className="kv-row">
            <span>Decoded Pages</span>
            <span className="mono">
              <strong className="accent-text">
                {Math.max(pagerMessagesDecoded, pagerState?.messagesDecoded ?? 0)} msgs
              </strong>
              {pagerState && pagerState.flexSyncCount > 0
                ? ` · ${pagerState.flexSyncCount} FLEX`
                : ''}
              {pagerState && pagerState.pocsagBatchesDecoded > 0
                ? ` · ${pagerState.pocsagBatchesDecoded} POCSAG`
                : ''}
            </span>
          </div>

          <div className="pager-proto-toggles">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={pagerConfig.pocsagEnabled}
                onChange={(e) => onUpdatePagerConfig({ pocsagEnabled: e.target.checked })}
              />
              <span>POCSAG (512 / 1200 / 2400)</span>
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={pagerConfig.flexEnabled}
                onChange={(e) => onUpdatePagerConfig({ flexEnabled: e.target.checked })}
              />
              <span>FLEX (1600 / 3200 / 6400)</span>
            </label>
          </div>

          {/* Live FLEX / POCSAG Sync Status Banner */}
          <div className={`pager-sync-box ${pagerState?.flexSynced ? 'is-locked' : ''}`}>
            {pagerState?.flexSynced ? (
              <>
                <div className="pager-sync-top">
                  <span className="pager-lock-badge">FLEX LOCK</span>
                  <span className="mono pager-sync-mode">{pagerState.flexMode}</span>
                  <span className="mono pager-sync-snr">
                    +{pagerState.flexSnrDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="pager-sync-meta mono">
                  Cycle {pagerState.flexCycle ?? '—'} · Frame {pagerState.flexFrame ?? '—'}/127
                </div>
              </>
            ) : (
              <div className="pager-sync-idle">
                {pagerConfig.enabled
                  ? 'Scanning 2-FSK / 4-FSK for POCSAG & FLEX sync words…'
                  : 'Waiting for POCSAG / FLEX sync…'}
              </div>
            )}
          </div>

          {/* Recent Decoded Pages */}
          {pagerState && pagerState.recentMessages.length > 0 && (
            <div className="pager-msg-box">
              <div className="field-label-row">
                <span>Recent Pages ({pagerState.recentMessages.length})</span>
              </div>
              <div className="pager-msg-list">
                {pagerState.recentMessages.slice(0, 8).map((m) => (
                  <div key={m.id} className="pager-msg-item">
                    <div className="pager-msg-head">
                      <span className={`proto-pill proto-${m.protocol}`}>
                        {m.protocol.toUpperCase()}
                      </span>
                      <span className="mono pager-msg-cap">#{m.capcode}</span>
                      <span className="mono pager-msg-baud">{m.baudLabel}</span>
                    </div>
                    <div className="pager-msg-text">{m.text}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="field-label-row">
            <span>Common Paging Channels</span>
          </div>
          <div className="preset-row">
            {[
              { label: '153.025', freqHz: 153_025_000 },
              { label: '153.350', freqHz: 153_350_000 },
              { label: '152.180', freqHz: 152_180_000 },
              { label: '929.6125', freqHz: 929_612_500 },
            ].map((b) => (
              <button
                key={b.label}
                className="btn-chip"
                onClick={() => onTunePagerFreq(b.freqHz)}
                title={`Jump to ${(b.freqHz / 1_000_000).toFixed(4)} MHz and enable POCSAG/FLEX decoding`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="toggle-row">
            <span className="device-meta">BCH(31,21) 2-bit FEC · Auto Polarity</span>
            <div className="header-actions">
              <button
                className="btn-tiny"
                onClick={() => onRunLoopback('pocsag')}
                title="Synthesize a CFO-shifted noisy POCSAG-1200 alpha+numeric burst and decode it through the Pager PHY"
              >
                Test POCSAG
              </button>
              <button
                className="btn-tiny"
                onClick={() => onRunLoopback('flex')}
                title="Synthesize a CFO-shifted noisy Motorola FLEX 1600/2-FSK frame and decode it through the Pager PHY"
              >
                Test FLEX
              </button>
            </div>
          </div>

          <p className="monitor-empty">
            Tune onto any VHF/UHF paging channel (typically 12.5–25 kHz wide FSK bursts every
            1.875 s for FLEX or rapid chirps for POCSAG). Automatically handles normal &amp;
            inverted polarity and BCH(31,21) error correction.
          </p>
        </>
      ) : activeDecoder === 'sstv' ? (
        <SstvPanel
          centerFreqHz={centerFreqHz}
          vfoOffsetHz={vfoOffsetHz}
          config={sstvConfig}
          status={sstvStatus}
          liveCanvas={sstvLiveCanvas}
          liveRevision={sstvLiveRevision}
          gallery={sstvGallery}
          onUpdateConfig={onUpdateSstvConfig}
          onTunePreset={onTuneSstvPreset}
          onForceStart={onSstvForceStart}
          onStopCurrent={onSstvStop}
          onClear={onClearSstv}
          onDeleteGalleryItem={onDeleteSstvGalleryItem}
          onRunLoopback={onRunLoopback}
        />
      ) : activeDecoder === 'lrpt' ? (
        <LrptPanel
          centerFreqHz={centerFreqHz}
          vfoOffsetHz={vfoOffsetHz}
          config={lrptConfig}
          state={lrptState}
          liveCanvas={lrptLiveCanvas}
          liveRevision={lrptLiveRevision}
          onUpdateConfig={onUpdateLrptConfig}
          onTunePreset={onTuneLrptPreset}
          onClear={onClearLrpt}
          onRunLoopback={() => onRunLoopback('lrpt')}
        />
      ) : activeDecoder === 'ism' ? (
        <>
          <div className="card-header">
            <span className="device-meta">ISM OOK Sensors &amp; Remotes</span>
            <ToggleSwitch
              checked={ismConfig.enabled}
              onChange={(enabled) => onUpdateIsmConfig({ enabled })}
              onLabel="Listening"
              offLabel="Off"
              ariaLabel="Enable ISM decoder"
            />
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneIsmPreset(regionProfile.ism.primaryFreqHz)}
            title={`Tunes VFO to ${regionProfile.ism.primaryLabel} (offset from DC spike) at 1.024 MSPS and starts OOK sensor decoding`}
          >
            Tune {regionProfile.ism.primaryLabel} &amp; Start ISM
          </button>

          <div className="kv-row">
            <span>Decoded Devices</span>
            <span className="mono">
              <strong className="accent-text">{ismPacketsDecoded} pkts</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>ISM Quick Tune</span>
          </div>
          <div className="preset-row">
            {regionProfile.ism.presets.map((p) => (
              <button key={p.freqHz} className="btn-chip" onClick={() => onTuneIsmPreset(p.freqHz)}>
                {p.label}
              </button>
            ))}
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>OOK Burst Trigger SNR</span>
              <span className="mono">+{ismConfig.thresholdDb} dB</span>
            </div>
            <input
              type="range"
              min={5}
              max={18}
              step={1}
              value={ismConfig.thresholdDb}
              onChange={(e) => onUpdateIsmConfig({ thresholdDb: Number(e.target.value) })}
            />
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Also log unrecognised repeating OOK-PWM / OOK-PPM bursts with hex & pulse timing signatures"
            >
              <input
                type="checkbox"
                checked={ismConfig.includeUnknown}
                onChange={(e) => onUpdateIsmConfig({ includeUnknown: e.target.checked })}
              />
              <span>Log Generic OOK Bursts</span>
            </label>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('ism')}
              title="Synthesize Fine Offset WH2, Nexus Weather, and EV1527 keyfob 433 MHz bursts through the OOK slicer"
            >
              Test ISM
            </button>
          </div>

          <p className="monitor-empty">
            Decodes <strong>Fine Offset / Ecowitt WH2</strong> (CRC-8),{' '}
            <strong>Nexus / Rubicson / Auriol</strong> weather sensors,{' '}
            <strong>EV1527 / PT2262</strong> doorbells &amp; fobs, plus a generic OOK pulse/hex
            analyzer across your <strong>{(ismConfig.bandwidthHz / 1000).toFixed(0)} kHz</strong>{' '}
            ISM passband (drag waterfall edges or BW slider to narrow out interferers).
          </p>
        </>
      ) : activeDecoder === 'gsm' ? (
        <GsmPanel
          regionProfile={regionProfile}
          config={gsmConfig}
          state={gsmState}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          currentPpm={currentPpm}
          packetsDecoded={gsmPacketsDecoded}
          onUpdateConfig={onUpdateGsmConfig}
          onTuneGsmFreq={onTuneGsmFreq}
          onJumpToFreq={onJumpToFreq}
          onApplyPpm={onApplyPpm}
          onClearGsm={onClearGsm}
          onRunLoopback={() => onRunLoopback('gsm')}
        />
      ) : activeDecoder === 'lte' ? (
        <LtePanel
          regionProfile={regionProfile}
          config={lteConfig}
          state={lteState}
          centerFreqHz={centerFreqHz}
          vfoOffsetHz={vfoOffsetHz}
          sampleRateHz={sampleRateHz}
          currentPpm={currentPpm}
          packetsDecoded={ltePacketsDecoded}
          onUpdateConfig={onUpdateLteConfig}
          onTuneLteFreq={onTuneLteFreq}
          onJumpToFreq={onJumpToFreq}
          onApplyPpm={onApplyPpm}
          onClearLte={onClearLte}
          onRunLoopback={(k) => onRunLoopback(k)}
        />
      ) : activeDecoder === 'tempest' ? (
        <TempestPanel
          config={tempestConfig}
          frame={tempestFrame}
          sampleRateHz={sampleRateHz}
          tunedFreqHz={centerFreqHz + vfoOffsetHz}
          onUpdateConfig={onUpdateTempestConfig}
          onReset={onResetTempest}
        />
      ) : (
        <>
          <div className="card-header">
            <span className="device-meta">
              LoRa CSS ({regionProfile.lora.bandLabel} · LoRaWAN / Meshtastic)
            </span>
            <ToggleSwitch
              checked={loraConfig.enabled}
              onChange={(enabled) => onUpdateLoraConfig({ enabled })}
              onLabel="Listening"
              offLabel="Off"
              ariaLabel="Enable LoRa decoder"
            />
          </div>

          <div className="kv-row">
            <span>Bursts / Decoded</span>
            <span className="mono">
              {burstsDetected} bursts ·{' '}
              <strong className="accent-text">{loraPacketsDecoded} pkts</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>{regionProfile.lora.bandLabel} Quick Tune</span>
          </div>
          <div className="preset-row">
            {regionProfile.lora.presets.map((p) => (
              <button
                key={p.label}
                className="btn-chip"
                onClick={() => onApplyLoraPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="divider" />

          <div className="two-col">
            <label className="stack-field">
              <span>Profile</span>
              <select
                value={loraConfig.profile}
                onChange={(e) => handleProfileChange(e.target.value as LoraProfileId)}
              >
                <option value="meshtastic_eu868">Meshtastic LongFast</option>
                <option value="lorawan_eu868_auto">LoRaWAN Auto (SF7–12)</option>
                <option value="custom">Custom</option>
              </select>
            </label>

            <label className="stack-field">
              <span>LoRa Bandwidth</span>
              <select
                value={loraConfig.bandwidthHz}
                onChange={(e) =>
                  onUpdateLoraConfig({
                    profile: 'custom',
                    bandwidthHz: Number(e.target.value) as 125_000 | 250_000,
                  })
                }
              >
                <option value={125_000}>125 kHz</option>
                <option value={250_000}>250 kHz</option>
              </select>
            </label>
          </div>

          <div className="field-label-row">
            <span>Spreading Factors</span>
            <span className="mono">
              {loraConfig.spreadingFactors.map((s) => `SF${s}`).join(', ')}
            </span>
          </div>
          <div className="sf-grid">
            {ALL_SFS.map((sf) => (
              <button
                key={sf}
                className={`mode-btn ${loraConfig.spreadingFactors.includes(sf) ? 'active' : ''}`}
                onClick={() => toggleSf(sf)}
              >
                {sf}
              </button>
            ))}
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>Burst Trigger SNR</span>
              <span className="mono">+{loraConfig.burstThresholdDb} dB</span>
            </div>
            <input
              type="range"
              min={4}
              max={18}
              step={1}
              value={loraConfig.burstThresholdDb}
              onChange={(e) => onUpdateLoraConfig({ burstThresholdDb: Number(e.target.value) })}
            />
          </div>

          <div className="divider" />

          <div className="field-label-row">
            <span>Verify &amp; Replay</span>
          </div>
          <div className="preset-row">
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('meshtastic')}
              title="Synthesize a noisy CFO-shifted Meshtastic EU868 packet and decode it through the worker"
            >
              Test Meshtastic
            </button>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('lorawan')}
              title="Synthesize a noisy CFO-shifted LoRaWAN SF7 packet and decode it through the worker"
            >
              Test LoRaWAN
            </button>
            <button
              className="btn-tiny"
              disabled={!hasLastBurst}
              onClick={onExportLastBurst}
              title="Download the most recent captured IQ burst (even if undecoded) as JSON"
            >
              Save Last Burst
            </button>
            <button
              className="btn-tiny"
              onClick={() => fileInputRef.current?.click()}
              title="Load a previously exported burst JSON file and replay it through the LoRa decoder"
            >
              Replay JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportBurstFile(file);
                e.target.value = '';
              }}
            />
          </div>
        </>
      )}
    </section>
  );
};
