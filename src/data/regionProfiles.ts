import type {
  AcarsRegionPresetId,
  LoraProfileId,
  LoraSpreadFactor,
} from '../decoders/types';
import type { DemodulationMode } from '../types/sdr';

export type RegionId =
  | 'global'
  | 'uk'
  | 'de'
  | 'fr'
  | 'nl'
  | 'ch'
  | 'no'
  | 'it'
  | 'au'
  | 'us'
  | 'ca'
  | 'jp';

export interface QuickBandPreset {
  label: string;
  freqHz: number;
  mode: DemodulationMode;
  title?: string;
}

export interface DabRegionalMux {
  block: string;
  freqHz: number;
  name: string;
}

export interface LoraRegionalPreset {
  label: string;
  freqHz: number;
  centerFreqHz: number;
  profile: LoraProfileId;
  bandwidthHz: 125_000 | 250_000;
  spreadingFactors: LoraSpreadFactor[];
}

export interface IsmRegionalPreset {
  label: string;
  freqHz: number;
}

export interface AcarsPresetConfig {
  label: string;
  centerFreqHz: number;
  primaryFreqHz: number;
  channelsHz: number[];
}

export const ACARS_REGION_PRESETS: Record<
  Exclude<AcarsRegionPresetId, 'vfo'>,
  AcarsPresetConfig
> = {
  europe: {
    label: 'Europe',
    centerFreqHz: 131_650_000,
    primaryFreqHz: 131_725_000,
    channelsHz: [131_450_000, 131_525_000, 131_725_000, 131_825_000, 131_850_000],
  },
  north_america: {
    label: 'North America',
    centerFreqHz: 131_450_000,
    primaryFreqHz: 131_550_000,
    channelsHz: [131_125_000, 131_450_000, 131_475_000, 131_550_000, 131_725_000],
  },
  asia_pacific: {
    label: 'Asia-Pacific',
    centerFreqHz: 131_500_000,
    primaryFreqHz: 131_450_000,
    channelsHz: [131_250_000, 131_450_000, 131_550_000, 131_725_000],
  },
  global: {
    label: 'Global Mix',
    centerFreqHz: 131_600_000,
    primaryFreqHz: 131_550_000,
    channelsHz: [131_450_000, 131_525_000, 131_550_000, 131_725_000, 131_825_000],
  },
};

export interface RegionProfile {
  id: RegionId;
  name: string;
  shortName: string;
  quickBands: readonly QuickBandPreset[];
  dab: {
    broadcastAvailable: boolean;
    note?: string;
    primaryMux: DabRegionalMux | null;
    multiplexes: readonly DabRegionalMux[];
    blockHints: Readonly<Record<string, string>>;
  };
  acarsRegion: Exclude<AcarsRegionPresetId, 'vfo'>;
  acarsTip: string;
  ism: {
    primaryFreqHz: number;
    primaryLabel: string;
    presets: readonly IsmRegionalPreset[];
  };
  lora: {
    bandLabel: string;
    presets: readonly LoraRegionalPreset[];
  };
}

const EU868_LORA_PRESETS: readonly LoraRegionalPreset[] = [
  {
    label: 'Meshtastic 869.525',
    freqHz: 869_525_000,
    centerFreqHz: 868_600_000,
    profile: 'meshtastic_eu868',
    bandwidthHz: 250_000,
    spreadingFactors: [11],
  },
  {
    label: 'LoRaWAN 868.1',
    freqHz: 868_100_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 868.3',
    freqHz: 868_300_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 868.5',
    freqHz: 868_500_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
];

const US915_LORA_PRESETS: readonly LoraRegionalPreset[] = [
  {
    label: 'Meshtastic 906.875',
    freqHz: 906_875_000,
    centerFreqHz: 906_500_000,
    profile: 'meshtastic_eu868',
    bandwidthHz: 250_000,
    spreadingFactors: [11],
  },
  {
    label: 'LoRaWAN 903.9',
    freqHz: 903_900_000,
    centerFreqHz: 904_500_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10],
  },
  {
    label: 'LoRaWAN 904.3',
    freqHz: 904_300_000,
    centerFreqHz: 904_500_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10],
  },
  {
    label: 'LoRaWAN 905.3',
    freqHz: 905_300_000,
    centerFreqHz: 904_500_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10],
  },
];

const AU915_LORA_PRESETS: readonly LoraRegionalPreset[] = [
  {
    label: 'Meshtastic 919.875',
    freqHz: 919_875_000,
    centerFreqHz: 919_500_000,
    profile: 'meshtastic_eu868',
    bandwidthHz: 250_000,
    spreadingFactors: [11],
  },
  {
    label: 'LoRaWAN 916.8',
    freqHz: 916_800_000,
    centerFreqHz: 917_200_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 917.2',
    freqHz: 917_200_000,
    centerFreqHz: 917_200_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 917.4',
    freqHz: 917_400_000,
    centerFreqHz: 917_200_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
];

const AS923_LORA_PRESETS: readonly LoraRegionalPreset[] = [
  {
    label: 'Meshtastic 920.8',
    freqHz: 920_800_000,
    centerFreqHz: 921_200_000,
    profile: 'meshtastic_eu868',
    bandwidthHz: 250_000,
    spreadingFactors: [11],
  },
  {
    label: 'LoRaWAN 923.2',
    freqHz: 923_200_000,
    centerFreqHz: 923_000_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 923.4',
    freqHz: 923_400_000,
    centerFreqHz: 923_000_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
];

const GLOBAL_LORA_PRESETS: readonly LoraRegionalPreset[] = [
  EU868_LORA_PRESETS[0],
  EU868_LORA_PRESETS[1],
  US915_LORA_PRESETS[0],
  US915_LORA_PRESETS[1],
];

const EU_ISM_PRESETS: readonly IsmRegionalPreset[] = [
  { label: '433.92 MHz', freqHz: 433_920_000 },
  { label: '868.30 MHz', freqHz: 868_300_000 },
  { label: '315.00 MHz', freqHz: 315_000_000 },
  { label: '915.00 MHz', freqHz: 915_000_000 },
];

const NA_ISM_PRESETS: readonly IsmRegionalPreset[] = [
  { label: '315.00 MHz', freqHz: 315_000_000 },
  { label: '433.92 MHz', freqHz: 433_920_000 },
  { label: '915.00 MHz', freqHz: 915_000_000 },
  { label: '868.30 MHz', freqHz: 868_300_000 },
];

function makeDabHints(muxes: readonly DabRegionalMux[]): Readonly<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const m of muxes) map[m.block] = m.name;
  return map;
}

function makeQuickBands(opts: {
  fmLabel?: string;
  fmHz?: number;
  maritimeLabel?: string;
  maritimeHz?: number;
  dabHz?: number;
  uhfLabel?: string;
  uhfHz?: number;
  loraLabel?: string;
  loraHz?: number;
}): readonly QuickBandPreset[] {
  return [
    { label: opts.fmLabel ?? 'FM 100.0', freqHz: opts.fmHz ?? 100_000_000, mode: 'WFM', title: 'Broadcast FM' },
    { label: 'Air 118.5', freqHz: 118_500_000, mode: 'AM', title: 'VHF Airband (118–137 MHz AM)' },
    { label: '2m 145.5', freqHz: 145_500_000, mode: 'NFM', title: '2m Amateur Band (144–148 MHz)' },
    {
      label: opts.maritimeLabel ?? 'Marine 156.8',
      freqHz: opts.maritimeHz ?? 156_800_000,
      mode: 'NFM',
      title: opts.maritimeLabel?.startsWith('WX') ? 'NOAA Weather Radio' : 'VHF Marine Ch 16',
    },
    { label: 'DAB', freqHz: opts.dabHz ?? 225_648_000, mode: 'WFM', title: 'DAB / DAB+ Band III (174–239 MHz)' },
    { label: '433 ISM', freqHz: 433_920_000, mode: 'AM', title: '433.92 MHz ISM OOK/FSK sensors & remotes' },
    {
      label: opts.uhfLabel ?? 'UHF 446',
      freqHz: opts.uhfHz ?? 446_006_250,
      mode: 'NFM',
      title: 'UHF licence-free / 70cm band',
    },
    {
      label: opts.loraLabel ?? 'LoRa 868',
      freqHz: opts.loraHz ?? 868_100_000,
      mode: 'NFM',
      title: 'LoRa / Meshtastic ISM band',
    },
    { label: 'ADS-B 1090', freqHz: 1_090_000_000, mode: 'AM', title: '1090 MHz Aircraft Mode S / ADS-B' },
  ];
}

const UK_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '12B', freqHz: 225_648_000, name: 'BBC National' },
  { block: '11D', freqHz: 222_064_000, name: 'D1 National' },
  { block: '11A', freqHz: 216_928_000, name: 'SDL National' },
  { block: '12C', freqHz: 227_360_000, name: 'Regional 12C' },
  { block: '12A', freqHz: 223_936_000, name: 'Regional 12A' },
  { block: '11B', freqHz: 218_640_000, name: 'Regional 11B' },
];

const DE_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '5C', freqHz: 178_352_000, name: 'DR Deutschland' },
  { block: '5D', freqHz: 180_064_000, name: 'Antenne DE (N/E)' },
  { block: '9B', freqHz: 204_640_000, name: 'Antenne DE (W/S)' },
  { block: '7D', freqHz: 194_064_000, name: 'rbb / Regional' },
  { block: '11D', freqHz: 222_064_000, name: 'BR / WDR Regional' },
];

const FR_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '8C', freqHz: 199_360_000, name: 'Métropolitain 1' },
  { block: '8D', freqHz: 201_072_000, name: 'Métropolitain 2' },
  { block: '6A', freqHz: 181_936_000, name: 'Paris Étendu' },
  { block: '6D', freqHz: 187_072_000, name: 'Local 6D' },
  { block: '9A', freqHz: 202_928_000, name: 'Local 9A' },
];

const NL_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '12C', freqHz: 227_360_000, name: 'NPO' },
  { block: '11C', freqHz: 220_352_000, name: 'DAB+ Commercial' },
  { block: '9C', freqHz: 206_352_000, name: '9C National' },
  { block: '7D', freqHz: 194_064_000, name: 'MTVNL' },
];

const CH_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '12C', freqHz: 227_360_000, name: 'SRG SSR D01' },
  { block: '7D', freqHz: 194_064_000, name: 'SMC D02' },
  { block: '12A', freqHz: 223_936_000, name: 'SRG SSR F01' },
  { block: '7A', freqHz: 188_928_000, name: 'SMC D03 N-CH' },
];

const NO_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '12D', freqHz: 229_072_000, name: 'Riks' },
  { block: '13F', freqHz: 239_200_000, name: 'NRK National' },
  { block: '12C', freqHz: 227_360_000, name: 'NRK Regional' },
  { block: '13B', freqHz: 232_496_000, name: 'NRK Reg 13B' },
];

const IT_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '12C', freqHz: 227_360_000, name: 'DAB Italia' },
  { block: '12B', freqHz: 225_648_000, name: 'DAB+ RAI' },
  { block: '12A', freqHz: 223_936_000, name: 'EuroDAB Italia' },
  { block: '13E', freqHz: 237_488_000, name: 'EuroDAB (S)' },
];

const AU_DAB_MUXES: readonly DabRegionalMux[] = [
  { block: '9A', freqHz: 202_928_000, name: 'Commercial 9A' },
  { block: '9B', freqHz: 204_640_000, name: 'Commercial 9B' },
  { block: '9C', freqHz: 206_352_000, name: 'ABC / SBS 9C' },
];

export const REGION_PROFILES: readonly RegionProfile[] = [
  {
    id: 'global',
    name: 'Global (None)',
    shortName: 'Global',
    quickBands: makeQuickBands({}),
    dab: {
      broadcastAvailable: true,
      primaryMux: null,
      multiplexes: [],
      blockHints: {},
    },
    acarsRegion: 'global',
    acarsTip:
      'All green frequencies inside your current SDR span are decoded simultaneously. Select a Region in the top bar for local channel presets.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'Global (EU868 / US915)',
      presets: GLOBAL_LORA_PRESETS,
    },
  },
  {
    id: 'uk',
    name: 'United Kingdom',
    shortName: 'UK',
    quickBands: makeQuickBands({ dabHz: 225_648_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: UK_DAB_MUXES[0],
      multiplexes: UK_DAB_MUXES,
      blockHints: makeDabHints(UK_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz carry the heaviest traffic). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'de',
    name: 'Germany',
    shortName: 'Germany',
    quickBands: makeQuickBands({ dabHz: 178_352_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: DE_DAB_MUXES[0],
      multiplexes: DE_DAB_MUXES,
      blockHints: makeDabHints(DE_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz carry the heaviest traffic). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'fr',
    name: 'France',
    shortName: 'France',
    quickBands: makeQuickBands({ dabHz: 199_360_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: FR_DAB_MUXES[0],
      multiplexes: FR_DAB_MUXES,
      blockHints: makeDabHints(FR_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz carry the heaviest traffic). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'nl',
    name: 'Netherlands',
    shortName: 'Netherlands',
    quickBands: makeQuickBands({ dabHz: 227_360_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: NL_DAB_MUXES[0],
      multiplexes: NL_DAB_MUXES,
      blockHints: makeDabHints(NL_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'ch',
    name: 'Switzerland',
    shortName: 'Switzerland',
    quickBands: makeQuickBands({ dabHz: 227_360_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: CH_DAB_MUXES[0],
      multiplexes: CH_DAB_MUXES,
      blockHints: makeDabHints(CH_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'no',
    name: 'Norway',
    shortName: 'Norway',
    quickBands: makeQuickBands({ dabHz: 229_072_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: NO_DAB_MUXES[0],
      multiplexes: NO_DAB_MUXES,
      blockHints: makeDabHints(NO_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'it',
    name: 'Italy',
    shortName: 'Italy',
    quickBands: makeQuickBands({ dabHz: 227_360_000, uhfLabel: 'PMR 446', uhfHz: 446_006_250, loraLabel: 'LoRa 868', loraHz: 868_100_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: IT_DAB_MUXES[0],
      multiplexes: IT_DAB_MUXES,
      blockHints: makeDabHints(IT_DAB_MUXES),
    },
    acarsRegion: 'europe',
    acarsTip:
      'Primary European VHF ACARS channels (131.725 & 131.525 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'EU868',
      presets: EU868_LORA_PRESETS,
    },
  },
  {
    id: 'au',
    name: 'Australia',
    shortName: 'Australia',
    quickBands: makeQuickBands({ dabHz: 202_928_000, uhfLabel: 'UHF CB', uhfHz: 476_425_000, loraLabel: 'LoRa 915', loraHz: 919_875_000 }),
    dab: {
      broadcastAvailable: true,
      primaryMux: AU_DAB_MUXES[0],
      multiplexes: AU_DAB_MUXES,
      blockHints: makeDabHints(AU_DAB_MUXES),
    },
    acarsRegion: 'asia_pacific',
    acarsTip:
      'Asia-Pacific VHF ACARS channels (131.450 & 131.550 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 433_920_000,
      primaryLabel: '433.920 MHz',
      presets: EU_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'AU915',
      presets: AU915_LORA_PRESETS,
    },
  },
  {
    id: 'us',
    name: 'United States',
    shortName: 'US',
    quickBands: makeQuickBands({
      maritimeLabel: 'WX 162.55',
      maritimeHz: 162_550_000,
      dabHz: 225_648_000,
      uhfLabel: 'FRS 462.5',
      uhfHz: 462_562_500,
      loraLabel: 'LoRa 915',
      loraHz: 906_875_000,
    }),
    dab: {
      broadcastAvailable: false,
      note: 'DAB/DAB+ is not broadcast in the US (HD Radio is used on FM/AM), though all Band III channels remain freely tunable.',
      primaryMux: null,
      multiplexes: [],
      blockHints: {},
    },
    acarsRegion: 'north_america',
    acarsTip:
      'North American VHF ACARS channels (131.550 MHz primary + 131.125 / 131.450 / 131.475 / 131.725 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 315_000_000,
      primaryLabel: '315.000 MHz',
      presets: NA_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'US915',
      presets: US915_LORA_PRESETS,
    },
  },
  {
    id: 'ca',
    name: 'Canada',
    shortName: 'Canada',
    quickBands: makeQuickBands({
      maritimeLabel: 'WX 162.40',
      maritimeHz: 162_400_000,
      dabHz: 225_648_000,
      uhfLabel: 'FRS 462.5',
      uhfHz: 462_562_500,
      loraLabel: 'LoRa 915',
      loraHz: 906_875_000,
    }),
    dab: {
      broadcastAvailable: false,
      note: 'Band III DAB/DAB+ is not currently broadcast in Canada, though all Band III channels remain freely tunable.',
      primaryMux: null,
      multiplexes: [],
      blockHints: {},
    },
    acarsRegion: 'north_america',
    acarsTip:
      'North American VHF ACARS channels (131.550 MHz primary + 131.125 / 131.450 / 131.475 / 131.725 MHz). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 315_000_000,
      primaryLabel: '315.000 MHz',
      presets: NA_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'US915',
      presets: US915_LORA_PRESETS,
    },
  },
  {
    id: 'jp',
    name: 'Japan',
    shortName: 'Japan',
    quickBands: makeQuickBands({
      fmLabel: 'FM 80.0',
      fmHz: 80_000_000,
      dabHz: 225_648_000,
      uhfLabel: '70cm 433',
      uhfHz: 433_000_000,
      loraLabel: 'LoRa 923',
      loraHz: 923_200_000,
    }),
    dab: {
      broadcastAvailable: false,
      note: 'DAB/DAB+ is not broadcast in Japan (ISDB-T is used), though all Band III channels remain freely tunable.',
      primaryMux: null,
      multiplexes: [],
      blockHints: {},
    },
    acarsRegion: 'asia_pacific',
    acarsTip:
      'Asia-Pacific VHF ACARS channels (131.450 & 131.250 MHz primary). All green channels in span are decoded simultaneously.',
    ism: {
      primaryFreqHz: 315_000_000,
      primaryLabel: '315.000 MHz',
      presets: NA_ISM_PRESETS,
    },
    lora: {
      bandLabel: 'AS923',
      presets: AS923_LORA_PRESETS,
    },
  },
];

export function getRegionProfile(id: RegionId): RegionProfile {
  return REGION_PROFILES.find((r) => r.id === id) ?? REGION_PROFILES[0];
}

export function isValidRegionId(val: unknown): val is RegionId {
  return typeof val === 'string' && REGION_PROFILES.some((r) => r.id === val);
}
