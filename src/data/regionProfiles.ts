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

export interface GsmRegionalPreset {
  label: string;
  freqHz: number;
  hint: string;
}

export interface LteRegionalPreset {
  label: string;
  freqHz: number;
  hint: string;
  mode: 'lte' | 'nbiot';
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
  gsm: {
    available: boolean;
    note?: string;
    presets: readonly GsmRegionalPreset[];
  };
  lte: {
    presets: readonly LteRegionalPreset[];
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
    gsm: {
      available: true,
      presets: [
        { label: 'P-GSM 935–960', freqHz: 940_000_000, hint: 'Primary GSM-900 downlink (ARFCN 25)' },
        { label: 'E-GSM 925–935', freqHz: 930_000_000, hint: 'Extended GSM-900 downlink (ARFCN 999)' },
        { label: 'GSM-R 921–925', freqHz: 923_000_000, hint: 'Railway GSM-R downlink' },
        { label: 'GSM-850 869–894', freqHz: 874_000_000, hint: 'Americas GSM-850 downlink (ARFCN 153)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 806M', freqHz: 806_000_000, mode: 'lte', hint: 'LTE Band 20 800 MHz DL (EARFCN 6300)' },
        { label: 'B8 935M', freqHz: 935_000_000, mode: 'lte', hint: 'LTE Band 8 900 MHz DL (EARFCN 3550)' },
        { label: 'B28 773M', freqHz: 773_000_000, mode: 'lte', hint: 'LTE Band 28 700 MHz APT DL (EARFCN 9360)' },
        { label: 'B12 739M', freqHz: 739_000_000, mode: 'lte', hint: 'LTE Band 12 700 MHz DL (EARFCN 5110)' },
        { label: 'B5 881.5M', freqHz: 881_500_000, mode: 'lte', hint: 'LTE Band 5 850 MHz DL (EARFCN 2525)' },
      ],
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
    gsm: {
      available: true,
      presets: [
        { label: 'O2 / Voda 935–960', freqHz: 940_000_000, hint: 'UK P-GSM-900 downlink (O2 & Vodafone, ARFCN 25)' },
        { label: 'E-GSM 925–935', freqHz: 930_000_000, hint: 'UK Extended GSM-900 downlink (ARFCN 999)' },
        { label: 'Network Rail GSM-R', freqHz: 923_000_000, hint: 'UK Railways GSM-R downlink (921–925 MHz)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 Voda 806M', freqHz: 806_000_000, mode: 'lte', hint: 'UK Band 20 Vodafone 10 MHz (EARFCN 6300)' },
        { label: 'B20 O2 816M', freqHz: 816_000_000, mode: 'lte', hint: 'UK Band 20 O2 10 MHz (EARFCN 6400)' },
        { label: 'B20 EE 793.5M', freqHz: 793_500_000, mode: 'lte', hint: 'UK Band 20 EE 5 MHz (EARFCN 6175)' },
        { label: 'B8 930.1M', freqHz: 930_100_000, mode: 'lte', hint: 'UK Band 8 900 MHz LTE center (EARFCN 3501)' },
        { label: 'NB-IoT Voda 801.4M', freqHz: 801_402_500, mode: 'nbiot', hint: 'UK Vodafone Band 20 Guard-Band NB-IoT PRB (-4.5975 MHz from 806 MHz)' },
        { label: 'NB-IoT O2 811.4M', freqHz: 811_402_500, mode: 'nbiot', hint: 'UK O2 Band 20 Guard-Band NB-IoT PRB (-4.5975 MHz from 816 MHz)' },
      ],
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
    gsm: {
      available: true,
      presets: [
        { label: 'Telekom / Voda 940M', freqHz: 940_000_000, hint: 'Germany P-GSM-900 (Telekom & Vodafone)' },
        { label: 'O2 DE E-GSM 930M', freqHz: 930_000_000, hint: 'Germany Extended GSM-900 (O2 / Telefónica DE)' },
        { label: 'DB GSM-R 923M', freqHz: 923_000_000, hint: 'Deutsche Bahn GSM-R downlink (921–925 MHz)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 O2 796M', freqHz: 796_000_000, mode: 'lte', hint: 'Germany Band 20 O2 10 MHz (EARFCN 6200)' },
        { label: 'B20 Voda 806M', freqHz: 806_000_000, mode: 'lte', hint: 'Germany Band 20 Vodafone 10 MHz (EARFCN 6300)' },
        { label: 'B20 Telekom 816M', freqHz: 816_000_000, mode: 'lte', hint: 'Germany Band 20 Telekom 10 MHz (EARFCN 6400)' },
        { label: 'B8 947.5M', freqHz: 947_500_000, mode: 'lte', hint: 'Germany Band 8 900 MHz LTE (EARFCN 3675)' },
        { label: 'NB-IoT DT 811.4M', freqHz: 811_402_500, mode: 'nbiot', hint: 'Germany Telekom Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      presets: [
        { label: 'Orange / SFR 945M', freqHz: 945_000_000, hint: 'France P-GSM-900 (Orange, SFR, Bouygues)' },
        { label: 'E-GSM 930M', freqHz: 930_000_000, hint: 'France Extended GSM-900 downlink' },
        { label: 'SNCF GSM-R 923M', freqHz: 923_000_000, hint: 'France SNCF Railways GSM-R (921–925 MHz)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 Bouygues 796M', freqHz: 796_000_000, mode: 'lte', hint: 'France Band 20 Bouygues 10 MHz (EARFCN 6200)' },
        { label: 'B20 SFR 806M', freqHz: 806_000_000, mode: 'lte', hint: 'France Band 20 SFR 10 MHz (EARFCN 6300)' },
        { label: 'B20 Orange 816M', freqHz: 816_000_000, mode: 'lte', hint: 'France Band 20 Orange 10 MHz (EARFCN 6400)' },
        { label: 'B28 Free 773M', freqHz: 773_000_000, mode: 'lte', hint: 'France Band 28 700 MHz LTE Free Mobile (EARFCN 9360)' },
        { label: 'NB-IoT B20 811.4M', freqHz: 811_402_500, mode: 'nbiot', hint: 'France Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      presets: [
        { label: 'KPN / Odido 940M', freqHz: 940_000_000, hint: 'Netherlands P-GSM-900 downlink' },
        { label: 'E-GSM 930M', freqHz: 930_000_000, hint: 'Netherlands Extended GSM-900 downlink' },
        { label: 'ProRail GSM-R 923M', freqHz: 923_000_000, hint: 'Netherlands ProRail GSM-R (921–925 MHz)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 Voda 796M', freqHz: 796_000_000, mode: 'lte', hint: 'Netherlands Band 20 Vodafone 10 MHz (EARFCN 6200)' },
        { label: 'B20 KPN 806M', freqHz: 806_000_000, mode: 'lte', hint: 'Netherlands Band 20 KPN 10 MHz (EARFCN 6300)' },
        { label: 'B20 Odido 816M', freqHz: 816_000_000, mode: 'lte', hint: 'Netherlands Band 20 Odido 10 MHz (EARFCN 6400)' },
        { label: 'B28 773M', freqHz: 773_000_000, mode: 'lte', hint: 'Netherlands Band 28 700 MHz LTE (EARFCN 9360)' },
        { label: 'NB-IoT B20 801.4M', freqHz: 801_402_500, mode: 'nbiot', hint: 'Netherlands Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      note: 'Public 2G GSM networks in Switzerland have been retired; SBB railway GSM-R (921–925 MHz) remains active.',
      presets: [
        { label: 'SBB GSM-R 923M', freqHz: 923_000_000, hint: 'Swiss Federal Railways (SBB) GSM-R downlink' },
        { label: 'P-GSM 940M (Border)', freqHz: 940_000_000, hint: 'Cross-border DE/FR/IT GSM-900' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 Salt 796M', freqHz: 796_000_000, mode: 'lte', hint: 'Switzerland Band 20 Salt 10 MHz (EARFCN 6200)' },
        { label: 'B20 Sunrise 806M', freqHz: 806_000_000, mode: 'lte', hint: 'Switzerland Band 20 Sunrise 10 MHz (EARFCN 6300)' },
        { label: 'B20 Swisscom 816M', freqHz: 816_000_000, mode: 'lte', hint: 'Switzerland Band 20 Swisscom 10 MHz (EARFCN 6400)' },
        { label: 'B8 935M', freqHz: 935_000_000, mode: 'lte', hint: 'Switzerland Band 8 900 MHz LTE (EARFCN 3550)' },
        { label: 'NB-IoT B20 811.4M', freqHz: 811_402_500, mode: 'nbiot', hint: 'Switzerland Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      note: 'Public 2G GSM is phasing out in Norway (2025–2027); Bane NOR railway GSM-R (921–925 MHz) remains active.',
      presets: [
        { label: 'Telenor / Telia 940M', freqHz: 940_000_000, hint: 'Norway P-GSM-900 downlink' },
        { label: 'E-GSM 930M', freqHz: 930_000_000, hint: 'Norway Extended GSM-900 downlink' },
        { label: 'Bane NOR GSM-R 923M', freqHz: 923_000_000, hint: 'Norway Bane NOR Railway GSM-R' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 Ice 796M', freqHz: 796_000_000, mode: 'lte', hint: 'Norway Band 20 Ice 10 MHz (EARFCN 6200)' },
        { label: 'B20 Telenor 806M', freqHz: 806_000_000, mode: 'lte', hint: 'Norway Band 20 Telenor 10 MHz (EARFCN 6300)' },
        { label: 'B20 Telia 816M', freqHz: 816_000_000, mode: 'lte', hint: 'Norway Band 20 Telia 10 MHz (EARFCN 6400)' },
        { label: 'B28 773M', freqHz: 773_000_000, mode: 'lte', hint: 'Norway Band 28 700 MHz LTE (EARFCN 9360)' },
        { label: 'NB-IoT B20 801.4M', freqHz: 801_402_500, mode: 'nbiot', hint: 'Norway Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      presets: [
        { label: 'TIM / Voda / Wind 945M', freqHz: 945_000_000, hint: 'Italy P-GSM-900 downlink' },
        { label: 'E-GSM 930M', freqHz: 930_000_000, hint: 'Italy Extended GSM-900 downlink' },
        { label: 'RFI GSM-R 923M', freqHz: 923_000_000, hint: 'Italy Rete Ferroviaria Italiana GSM-R' },
      ],
    },
    lte: {
      presets: [
        { label: 'B20 WindTre 796M', freqHz: 796_000_000, mode: 'lte', hint: 'Italy Band 20 WindTre 10 MHz (EARFCN 6200)' },
        { label: 'B20 Voda 806M', freqHz: 806_000_000, mode: 'lte', hint: 'Italy Band 20 Vodafone IT 10 MHz (EARFCN 6300)' },
        { label: 'B20 TIM 816M', freqHz: 816_000_000, mode: 'lte', hint: 'Italy Band 20 TIM 10 MHz (EARFCN 6400)' },
        { label: 'B28 773M', freqHz: 773_000_000, mode: 'lte', hint: 'Italy Band 28 700 MHz LTE (EARFCN 9360)' },
        { label: 'NB-IoT B20 801.4M', freqHz: 801_402_500, mode: 'nbiot', hint: 'Italy Band 20 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: false,
      note: 'Public 2G GSM networks in Australia were retired in 2016–2018 (Telstra, Optus, Vodafone). Private railway GSM-R operates in select regions.',
      presets: [
        { label: 'GSM-R 923M', freqHz: 923_000_000, hint: 'Private railway GSM-R downlink' },
        { label: 'P-GSM 940M', freqHz: 940_000_000, hint: 'GSM-900 band (retired in AU)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B28 Telstra 768M', freqHz: 768_000_000, mode: 'lte', hint: 'Australia Band 28 Telstra 20 MHz (EARFCN 9310)' },
        { label: 'B28 Optus 783M', freqHz: 783_000_000, mode: 'lte', hint: 'Australia Band 28 Optus 10 MHz (EARFCN 9460)' },
        { label: 'B5 881.5M', freqHz: 881_500_000, mode: 'lte', hint: 'Australia Band 5 850 MHz LTE (EARFCN 2525)' },
        { label: 'B8 947.5M', freqHz: 947_500_000, mode: 'lte', hint: 'Australia Band 8 900 MHz LTE (EARFCN 3675)' },
        { label: 'NB-IoT B28 777.4M', freqHz: 777_402_500, mode: 'nbiot', hint: 'Australia Band 28 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      note: 'Most US 2G GSM-850 networks have been retired; remaining T-Mobile 2G operates primarily on 1900 MHz (above standard RTL-SDR range).',
      presets: [
        { label: 'GSM-850 874M', freqHz: 874_000_000, hint: 'US GSM-850 downlink (869–894 MHz)' },
        { label: 'GSM-850 884M', freqHz: 884_000_000, hint: 'US GSM-850 upper downlink block' },
      ],
    },
    lte: {
      presets: [
        { label: 'B12 734M', freqHz: 734_000_000, mode: 'lte', hint: 'US Band 12 700 MHz (T-Mobile / AT&T, EARFCN 5060)' },
        { label: 'B13 Verizon 751M', freqHz: 751_000_000, mode: 'lte', hint: 'US Band 13 Verizon 10 MHz (EARFCN 5230)' },
        { label: 'B71 T-Mob 622M', freqHz: 622_000_000, mode: 'lte', hint: 'US Band 71 600 MHz T-Mobile (EARFCN 68636)' },
        { label: 'B5 881.5M', freqHz: 881_500_000, mode: 'lte', hint: 'US Band 5 850 MHz LTE (AT&T / Verizon, EARFCN 2525)' },
        { label: 'NB-IoT B13 746.4M', freqHz: 746_402_500, mode: 'nbiot', hint: 'US Band 13 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: true,
      note: 'Rogers operates limited legacy GSM-850 (869–894 MHz) in parts of Canada; Bell and Telus have retired 2G.',
      presets: [
        { label: 'Rogers GSM-850 874M', freqHz: 874_000_000, hint: 'Canada GSM-850 downlink (869–894 MHz)' },
        { label: 'GSM-850 884M', freqHz: 884_000_000, hint: 'Canada GSM-850 upper downlink block' },
      ],
    },
    lte: {
      presets: [
        { label: 'B12 734M', freqHz: 734_000_000, mode: 'lte', hint: 'Canada Band 12 700 MHz (Rogers / Bell / Telus, EARFCN 5060)' },
        { label: 'B13 751M', freqHz: 751_000_000, mode: 'lte', hint: 'Canada Band 13 700 MHz (Bell / Telus, EARFCN 5230)' },
        { label: 'B71 622M', freqHz: 622_000_000, mode: 'lte', hint: 'Canada Band 71 600 MHz LTE (EARFCN 68636)' },
        { label: 'B5 881.5M', freqHz: 881_500_000, mode: 'lte', hint: 'Canada Band 5 850 MHz LTE (EARFCN 2525)' },
        { label: 'NB-IoT B12 729.4M', freqHz: 729_402_500, mode: 'nbiot', hint: 'Canada Band 12 Guard-Band NB-IoT PRB' },
      ],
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
    gsm: {
      available: false,
      note: '2G GSM was never deployed in Japan (Japan used PDC and moved directly to 3G/4G/5G).',
      presets: [
        { label: 'P-GSM 940M', freqHz: 940_000_000, hint: 'International GSM-900 (not used in Japan)' },
      ],
    },
    lte: {
      presets: [
        { label: 'B19 Docomo 882.5M', freqHz: 882_500_000, mode: 'lte', hint: 'Japan Band 19 NTT Docomo 15 MHz (EARFCN 6075)' },
        { label: 'B18 KDDI 867.5M', freqHz: 867_500_000, mode: 'lte', hint: 'Japan Band 18 KDDI au 15 MHz (EARFCN 5925)' },
        { label: 'B8 SoftBank 952.5M', freqHz: 952_500_000, mode: 'lte', hint: 'Japan Band 8 SoftBank 15 MHz (EARFCN 3725)' },
        { label: 'B28 778M', freqHz: 778_000_000, mode: 'lte', hint: 'Japan Band 28 700 MHz LTE (EARFCN 9410)' },
        { label: 'NB-IoT B8 945.4M', freqHz: 945_402_500, mode: 'nbiot', hint: 'Japan Band 8 Guard-Band NB-IoT PRB' },
      ],
    },
  },
];

export function getRegionProfile(id: RegionId): RegionProfile {
  return REGION_PROFILES.find((r) => r.id === id) ?? REGION_PROFILES[0];
}

export function isValidRegionId(val: unknown): val is RegionId {
  return typeof val === 'string' && REGION_PROFILES.some((r) => r.id === val);
}
