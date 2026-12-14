/**
 * Region-aware RF Band Plan database for the FFT spectrum top bracket overlay.
 * Covers HF (Direct Sampling), VHF, and UHF allocations across RTL-SDR range (500 kHz – 1.75 GHz).
 */

import type { RegionId } from './regionProfiles';

export type BandCategory =
  | 'broadcast'
  | 'aviation'
  | 'amateur'
  | 'satellite'
  | 'marine'
  | 'pmr'
  | 'ism'
  | 'utility';

export interface BandAllocation {
  id: string;
  startHz: number;
  endHz: number;
  /** Primary display label inside the bracket. */
  label: string;
  /** Compact fallback label when bracket width is tight. */
  shortLabel: string;
  /** Typical modulation / decoder hint shown on hover. */
  usage: string;
  category: BandCategory;
  /** 0 = primary broad band (top row), 1 = nested sub-band (second row when visible). */
  tier: 0 | 1;
}

export const BAND_CATEGORY_COLORS: Record<
  BandCategory,
  { stroke: string; fill: string; text: string }
> = {
  broadcast: {
    stroke: 'rgba(56, 189, 248, 0.85)',
    fill: 'rgba(14, 165, 233, 0.14)',
    text: '#bae6fd',
  },
  aviation: {
    stroke: 'rgba(167, 139, 250, 0.88)',
    fill: 'rgba(139, 92, 246, 0.15)',
    text: '#ddd6fe',
  },
  amateur: {
    stroke: 'rgba(52, 211, 153, 0.88)',
    fill: 'rgba(16, 185, 129, 0.14)',
    text: '#a7f3d0',
  },
  satellite: {
    stroke: 'rgba(244, 114, 182, 0.88)',
    fill: 'rgba(236, 72, 153, 0.15)',
    text: '#fbcfe8',
  },
  marine: {
    stroke: 'rgba(96, 165, 250, 0.88)',
    fill: 'rgba(59, 130, 246, 0.15)',
    text: '#bfdbfe',
  },
  pmr: {
    stroke: 'rgba(251, 191, 36, 0.86)',
    fill: 'rgba(245, 158, 11, 0.13)',
    text: '#fde68a',
  },
  ism: {
    stroke: 'rgba(45, 212, 191, 0.88)',
    fill: 'rgba(20, 184, 166, 0.15)',
    text: '#99f6e4',
  },
  utility: {
    stroke: 'rgba(148, 163, 184, 0.72)',
    fill: 'rgba(100, 116, 139, 0.12)',
    text: '#cbd5e1',
  },
};

type ItuRegion = 1 | 2 | 3;

function getItuRegion(regionId: RegionId): ItuRegion {
  if (regionId === 'us' || regionId === 'ca') return 2;
  if (regionId === 'au' || regionId === 'jp') return 3;
  return 1; // global defaults to ITU Region 1 + global core bands
}

/**
 * Builds the ordered list of RF band allocations tailored to the selected region.
 */
export function getBandPlanForRegion(regionId: RegionId): BandAllocation[] {
  const itu = getItuRegion(regionId);
  const isNorthAmerica = itu === 2;
  const isJapan = regionId === 'jp';
  const isAu = regionId === 'au';
  const isEuUk =
    regionId === 'global' ||
    regionId === 'uk' ||
    regionId === 'de' ||
    regionId === 'fr' ||
    regionId === 'nl' ||
    regionId === 'ch' ||
    regionId === 'no' ||
    regionId === 'it';

  const bands: BandAllocation[] = [
    // ---------------- HF (Direct Sampling Q-branch) ----------------
    {
      id: 'mw-am',
      startHz: 530_000,
      endHz: 1_710_000,
      label: 'AM Broadcast (MW)',
      shortLabel: 'MW AM',
      usage: 'Medium Wave AM broadcast stations',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'ham-160m',
      startHz: 1_800_000,
      endHz: 2_000_000,
      label: '160m Amateur',
      shortLabel: '160m',
      usage: 'Amateur radio (LSB / CW / FT8)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'ham-80m',
      startHz: 3_500_000,
      endHz: isNorthAmerica ? 4_000_000 : 3_800_000,
      label: '80m Amateur',
      shortLabel: '80m',
      usage: 'Amateur radio (LSB / CW / Digital)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'sw-49m',
      startHz: 5_900_000,
      endHz: 6_200_000,
      label: '49m Shortwave',
      shortLabel: '49m SW',
      usage: 'International AM shortwave broadcast',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'ham-40m',
      startHz: 7_000_000,
      endHz: isNorthAmerica ? 7_300_000 : 7_200_000,
      label: '40m Amateur',
      shortLabel: '40m',
      usage: 'Amateur radio (LSB / CW / FT8)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'sw-41m',
      startHz: 7_200_000,
      endHz: 7_450_000,
      label: '41m Shortwave',
      shortLabel: '41m SW',
      usage: 'International AM shortwave broadcast',
      category: 'broadcast',
      tier: isNorthAmerica ? 1 : 0,
    },
    {
      id: 'sw-31m',
      startHz: 9_400_000,
      endHz: 9_900_000,
      label: '31m Shortwave',
      shortLabel: '31m SW',
      usage: 'International AM shortwave broadcast',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'ham-30m',
      startHz: 10_100_000,
      endHz: 10_150_000,
      label: '30m Amateur',
      shortLabel: '30m',
      usage: 'Amateur CW & narrowband digital',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'sw-25m',
      startHz: 11_600_000,
      endHz: 12_100_000,
      label: '25m Shortwave',
      shortLabel: '25m SW',
      usage: 'International AM shortwave broadcast',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'ham-20m',
      startHz: 14_000_000,
      endHz: 14_350_000,
      label: '20m Amateur',
      shortLabel: '20m',
      usage: 'Primary DX band (USB / CW / FT8 / 14.230 SSTV)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'ham-15m',
      startHz: 21_000_000,
      endHz: 21_450_000,
      label: '15m Amateur',
      shortLabel: '15m',
      usage: 'HF DX amateur band (USB / CW / Digital)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'cb-27',
      startHz: 26_965_000,
      endHz: 27_405_000,
      label: 'CB Radio (27 MHz)',
      shortLabel: 'CB 27M',
      usage: 'Citizens Band (AM / FM / SSB)',
      category: 'pmr',
      tier: 0,
    },
    {
      id: 'ham-10m',
      startHz: 28_000_000,
      endHz: 29_700_000,
      label: '10m Amateur',
      shortLabel: '10m',
      usage: 'Amateur radio (USB / CW / FM repeaters)',
      category: 'amateur',
      tier: 0,
    },

    // ---------------- Low VHF ----------------
    {
      id: 'ham-6m',
      startHz: 50_000_000,
      endHz: isNorthAmerica || isAu || isJapan ? 54_000_000 : 52_000_000,
      label: '6m Amateur',
      shortLabel: '6m',
      usage: 'VHF Magic Band (USB / CW / NFM / FT8)',
      category: 'amateur',
      tier: 0,
    },
    ...(isEuUk
      ? [
          {
            id: 'ham-4m',
            startHz: 70_000_000,
            endHz: 70_500_000,
            label: '4m Amateur',
            shortLabel: '4m',
            usage: 'Region 1 VHF amateur band (NFM / USB / CW)',
            category: 'amateur' as const,
            tier: 0 as const,
          },
        ]
      : []),

    // ---------------- FM Broadcast & Aviation ----------------
    {
      id: 'fm-broadcast',
      startHz: isJapan ? 76_000_000 : 87_500_000,
      endHz: isJapan ? 95_000_000 : 108_000_000,
      label: 'FM Broadcast (WFM)',
      shortLabel: 'FM Radio',
      usage: 'Commercial & public WFM radio with RDS/RBDS',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'air-nav',
      startHz: 108_000_000,
      endHz: 117_975_000,
      label: 'Aviation Nav (VOR / ILS)',
      shortLabel: 'VOR/ILS',
      usage: 'Aircraft VOR beacons & ILS localizers (AM)',
      category: 'aviation',
      tier: 0,
    },
    {
      id: 'air-voice',
      startHz: 117_975_000,
      endHz: 137_000_000,
      label: 'Civil Airband (AM)',
      shortLabel: 'Airband',
      usage: 'ATC Tower, Approach, ATIS, En-Route & Emergency 121.5 (AM)',
      category: 'aviation',
      tier: 0,
    },
    {
      id: 'air-guard',
      startHz: 121_450_000,
      endHz: 121_550_000,
      label: '121.5 Guard',
      shortLabel: '121.5',
      usage: 'International Aviation Emergency frequency (AM)',
      category: 'aviation',
      tier: 1,
    },
    {
      id: 'air-acars',
      startHz: 131_400_000,
      endHz: 131_900_000,
      label: 'VHF ACARS',
      shortLabel: 'ACARS',
      usage: 'Aircraft text datalink (Decode → ACARS)',
      category: 'aviation',
      tier: 1,
    },

    // ---------------- 137 MHz Satellites & 2m Amateur ----------------
    {
      id: 'wx-sat-137',
      startHz: 137_000_000,
      endHz: 138_000_000,
      label: 'Weather Satellites (137 MHz)',
      shortLabel: 'Wx Sat',
      usage: 'Meteor-M2-4 LRPT (137.9 / 137.1 MHz) & Orbcomm downlinks',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'ham-2m',
      startHz: 144_000_000,
      endHz: isNorthAmerica || isAu || isJapan ? 148_000_000 : 146_000_000,
      label: '2m Amateur',
      shortLabel: '2m Ham',
      usage: 'VHF amateur voice, DMR, APRS, SSTV (NFM / USB)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'aprs-2m',
      startHz: isNorthAmerica ? 144_370_000 : isAu ? 145_150_000 : 144_780_000,
      endHz: isNorthAmerica ? 144_410_000 : isAu ? 145_200_000 : 144_820_000,
      label: 'APRS',
      shortLabel: 'APRS',
      usage: 'Amateur Packet Reporting System (1200 bps AFSK)',
      category: 'amateur',
      tier: 1,
    },
    {
      id: 'iss-sat',
      startHz: 145_780_000,
      endHz: 146_000_000,
      label: 'ISS / Amateur Satellites',
      shortLabel: 'ISS / Sat',
      usage: 'ISS Downlink 145.800 (SSTV PD120 / Voice) & LEO ham satellites',
      category: 'satellite',
      tier: 1,
    },

    // ---------------- VHF Business, Paging, Marine & Weather ----------------
    {
      id: 'vhf-pmr-low',
      startHz: isNorthAmerica || isAu || isJapan ? 148_000_000 : 146_000_000,
      endHz: 156_000_000,
      label: 'VHF Business / DMR / Paging',
      shortLabel: 'VHF LMR',
      usage: 'Commercial VHF NFM / DMR two-way radio & paging',
      category: 'pmr',
      tier: 0,
    },
    {
      id: 'vhf-paging',
      startHz: isNorthAmerica ? 152_000_000 : 153_000_000,
      endHz: isNorthAmerica ? 152_860_000 : 153_500_000,
      label: 'VHF Pagers (POCSAG/FLEX)',
      shortLabel: 'Pagers',
      usage: 'Wide-area POCSAG & Motorola FLEX paging (Decode → Pager)',
      category: 'utility',
      tier: 1,
    },
    {
      id: 'vhf-marine',
      startHz: 156_000_000,
      endHz: 162_050_000,
      label: 'VHF Marine (NFM)',
      shortLabel: 'Marine',
      usage: 'Maritime voice (Ch 16 = 156.8 MHz), Coastguard & AIS',
      category: 'marine',
      tier: 0,
    },
    {
      id: 'vhf-ais',
      startHz: 161_950_000,
      endHz: 162_050_000,
      label: 'Marine AIS',
      shortLabel: 'AIS',
      usage: 'Ship transponder tracking (161.975 / 162.025 MHz GMSK)',
      category: 'marine',
      tier: 1,
    },
    ...(isNorthAmerica
      ? [
          {
            id: 'noaa-wxr',
            startHz: 162_380_000,
            endHz: 162_570_000,
            label: 'NOAA Weather Radio',
            shortLabel: 'NOAA Wx',
            usage: 'Continuous NFM weather forecasts (162.400–162.550 MHz)',
            category: 'broadcast' as const,
            tier: 0 as const,
          },
        ]
      : []),
    {
      id: 'vhf-pmr-high',
      startHz: isNorthAmerica ? 162_570_000 : 162_050_000,
      endHz: 174_000_000,
      label: 'VHF High Business / DMR',
      shortLabel: 'VHF High',
      usage: 'Commercial VHF NFM / DMR / utility & transport radio',
      category: 'pmr',
      tier: 0,
    },

    // ---------------- Band III DAB / TV & Military Air ----------------
    {
      id: 'dab-band3',
      startHz: 174_000_000,
      endHz: isNorthAmerica ? 216_000_000 : 230_000_000,
      label: isNorthAmerica ? 'VHF-High DTV (Ch 7–13)' : 'DAB / DAB+ Band III',
      shortLabel: isNorthAmerica ? 'VHF DTV' : 'DAB III',
      usage: isNorthAmerica
        ? 'ATSC Digital Television (6 MHz channels)'
        : 'Digital Audio Broadcasting blocks 5A–12D (Decode → DAB)',
      category: 'broadcast',
      tier: 0,
    },
    ...(isNorthAmerica
      ? [
          {
            id: 'ham-125m',
            startHz: 222_000_000,
            endHz: 225_000_000,
            label: '1.25m Amateur',
            shortLabel: '220 MHz',
            usage: 'North America VHF amateur band (NFM / SSB)',
            category: 'amateur' as const,
            tier: 0 as const,
          },
        ]
      : []),
    {
      id: 'mil-air',
      startHz: 230_000_000,
      endHz: 380_000_000,
      label: 'Military Airband / Satcom (UHF)',
      shortLabel: 'Mil Air',
      usage: 'UHF Military Aviation (AM 25 kHz) & UHF FLTSATCOM (240–270 MHz)',
      category: 'aviation',
      tier: 0,
    },
    {
      id: 'tetra-emergency',
      startHz: 380_000_000,
      endHz: 400_000_000,
      label: isEuUk ? 'Emergency TETRA / Mil' : 'UHF Government / Mil',
      shortLabel: isEuUk ? 'TETRA' : 'UHF Gov',
      usage: isEuUk
        ? 'Encrypted emergency services TETRA & military UHF'
        : 'Government / military trunked radio',
      category: 'utility',
      tier: 0,
    },
    {
      id: 'radiosonde-400',
      startHz: 400_000_000,
      endHz: 406_000_000,
      label: 'Weather Balloons (Radiosondes)',
      shortLabel: 'Sondes',
      usage: 'Meteorological radiosonde telemetry (RS41 / DFM / M20)',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'uhf-pmr-low',
      startHz: 406_100_000,
      endHz: isNorthAmerica ? 420_000_000 : 430_000_000,
      label: 'UHF Commercial / TETRA / DMR',
      shortLabel: 'UHF LMR',
      usage: 'Commercial UHF trunked radio, TETRA & DMR',
      category: 'pmr',
      tier: 0,
    },

    // ---------------- 70cm Amateur, ISM 433 & UHF PMR / DMR ----------------
    {
      id: 'ham-70cm',
      startHz: isNorthAmerica ? 420_000_000 : 430_000_000,
      endHz: isNorthAmerica || isAu ? 450_000_000 : 440_000_000,
      label: '70cm Amateur',
      shortLabel: '70cm Ham',
      usage: 'UHF amateur repeaters, DMR, SSTV, satellites (NFM / USB)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'ism-433',
      startHz: 433_050_000,
      endHz: 434_790_000,
      label: 'ISM 433 (Sensors / Fobs)',
      shortLabel: 'ISM 433',
      usage: '433.92 MHz OOK weather sensors, keyfobs & remotes (Decode → ISM)',
      category: 'ism',
      tier: 1,
    },
    {
      id: 'uhf-business',
      startHz: isNorthAmerica || isAu ? 450_000_000 : 440_000_000,
      endHz: 470_000_000,
      label: 'UHF Business / DMR / PMR',
      shortLabel: 'UHF DMR',
      usage: 'Commercial UHF NFM & DMR Tier II/III two-way radio',
      category: 'pmr',
      tier: 0,
    },
    ...(isEuUk
      ? [
          {
            id: 'pmr446',
            startHz: 446_000_000,
            endHz: 446_200_000,
            label: 'PMR446 (Analog & dPMR/DMR)',
            shortLabel: 'PMR446',
            usage: 'License-free walkie-talkies (446.0–446.1 NFM, 446.1–446.2 Digital)',
            category: 'pmr' as const,
            tier: 1 as const,
          },
        ]
      : []),
    ...(isNorthAmerica
      ? [
          {
            id: 'frs-gmrs',
            startHz: 462_540_000,
            endHz: 467_730_000,
            label: 'FRS / GMRS',
            shortLabel: 'FRS/GMRS',
            usage: 'North America family & general mobile radio (NFM)',
            category: 'pmr' as const,
            tier: 1 as const,
          },
        ]
      : []),
    ...(isAu
      ? [
          {
            id: 'uhf-cb-au',
            startHz: 476_425_000,
            endHz: 477_412_500,
            label: 'AU UHF CB (80 ch)',
            shortLabel: 'UHF CB',
            usage: 'Australian 477 MHz UHF Citizens Band (NFM)',
            category: 'pmr' as const,
            tier: 1 as const,
          },
        ]
      : []),

    // ---------------- UHF TV, ISM 868/915, Cellular & L-Band ----------------
    {
      id: 'uhf-tv',
      startHz: 470_000_000,
      endHz: 694_000_000,
      label: 'UHF Digital TV (DVB-T / ATSC)',
      shortLabel: 'UHF DTV',
      usage: 'Wideband 6–8 MHz terrestrial digital television multiplexes',
      category: 'broadcast',
      tier: 0,
    },
    {
      id: 'lte-700-800',
      startHz: 703_000_000,
      endHz: 862_000_000,
      label: '4G LTE / 5G Cellular',
      shortLabel: 'LTE/5G',
      usage: 'Mobile cellular uplink/downlink wideband OFDM carriers',
      category: 'utility',
      tier: 0,
    },
    ...(isEuUk
      ? [
          {
            id: 'ism-eu868',
            startHz: 863_000_000,
            endHz: 870_000_000,
            label: 'ISM / LoRa EU868',
            shortLabel: 'EU868 LoRa',
            usage: 'LoRaWAN (868.1–868.5) & Meshtastic (869.525) (Decode → LoRa)',
            category: 'ism' as const,
            tier: 0 as const,
          },
        ]
      : []),
    ...(isNorthAmerica || isAu
      ? [
          {
            id: 'ism-915',
            startHz: 902_000_000,
            endHz: 928_000_000,
            label: isAu ? 'ISM / LoRa AU915' : 'ISM / LoRa US915 & 33cm',
            shortLabel: '915 LoRa',
            usage: 'LoRaWAN, Meshtastic, smart meters & 33cm amateur (Decode → LoRa)',
            category: 'ism' as const,
            tier: 0 as const,
          },
        ]
      : []),
    ...(isJapan
      ? [
          {
            id: 'ism-jp920',
            startHz: 920_000_000,
            endHz: 928_000_000,
            label: 'ISM / LoRa JP920',
            shortLabel: 'JP920 LoRa',
            usage: 'LoRaWAN & sub-GHz IoT telemetry',
            category: 'ism' as const,
            tier: 0 as const,
          },
        ]
      : []),
    {
      id: 'cellular-900',
      startHz: 925_000_000,
      endHz: 960_000_000,
      label: isNorthAmerica ? '929–932 Paging / Utility' : 'GSM / LTE 900 Downlink',
      shortLabel: isNorthAmerica ? '929 Pager' : 'GSM 900',
      usage: isNorthAmerica
        ? '929/931 MHz FLEX & POCSAG paging (Decode → Pager)'
        : 'Cellular 900 MHz base station downlinks',
      category: 'utility',
      tier: isNorthAmerica || isAu || isJapan ? 1 : 0,
    },
    ...(isNorthAmerica
      ? [
          {
            id: 'uat-978',
            startHz: 977_500_000,
            endHz: 978_500_000,
            label: 'UAT 978 (ADS-B)',
            shortLabel: 'UAT 978',
            usage: 'US general aviation ADS-B / FIS-B weather',
            category: 'aviation' as const,
            tier: 0 as const,
          },
        ]
      : []),
    {
      id: 'adsb-1090',
      startHz: 1_088_000_000,
      endHz: 1_092_000_000,
      label: 'ADS-B 1090 MHz',
      shortLabel: 'ADS-B',
      usage: 'Aircraft Mode S / ADS-B transponders (Decode → ADS-B + Radar)',
      category: 'aviation',
      tier: 0,
    },
    {
      id: 'ham-23cm',
      startHz: 1_240_000_000,
      endHz: 1_300_000_000,
      label: '23cm Amateur',
      shortLabel: '23cm',
      usage: 'Amateur L-band (ATV / DATV / SSB / NFM / Satellites)',
      category: 'amateur',
      tier: 0,
    },
    {
      id: 'hydrogen-line',
      startHz: 1_419_500_000,
      endHz: 1_421_500_000,
      label: 'Hydrogen Line (1420.4 MHz)',
      shortLabel: 'HI 1420',
      usage: 'Radio astronomy 21 cm neutral hydrogen spectral line',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'inmarsat-l',
      startHz: 1_525_000_000,
      endHz: 1_559_000_000,
      label: 'Inmarsat L-Band',
      shortLabel: 'Inmarsat',
      usage: 'Geostationary maritime/aero satellites (STD-C / Aero)',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'gps-l1',
      startHz: 1_574_400_000,
      endHz: 1_576_450_000,
      label: 'GPS L1 / Galileo E1',
      shortLabel: 'GPS L1',
      usage: 'GNSS navigation satellite downlink (1575.42 MHz)',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'iridium',
      startHz: 1_616_000_000,
      endHz: 1_626_500_000,
      label: 'Iridium Satellite',
      shortLabel: 'Iridium',
      usage: 'LEO satellite voice & paging bursts (1626 MHz ring alert)',
      category: 'satellite',
      tier: 0,
    },
    {
      id: 'hrpt-lband',
      startHz: 1_690_000_000,
      endHz: 1_710_000_000,
      label: 'Weather Sat L-Band (HRPT / GOES)',
      shortLabel: 'HRPT/GOES',
      usage: 'High-resolution weather satellite downlinks (requires dish + LNA)',
      category: 'satellite',
      tier: 0,
    },
  ];

  return bands.sort((a, b) => a.tier - b.tier || a.startHz - b.startHz);
}

const REGION_BAND_CACHE = new Map<RegionId, BandAllocation[]>();

function getCachedBands(regionId: RegionId): BandAllocation[] {
  let list = REGION_BAND_CACHE.get(regionId);
  if (!list) {
    list = getBandPlanForRegion(regionId);
    REGION_BAND_CACHE.set(regionId, list);
  }
  return list;
}

/** Returns all band allocations overlapping `[minFreqHz, maxFreqHz]` for the selected region. */
export function getVisibleBands(
  minFreqHz: number,
  maxFreqHz: number,
  regionId: RegionId,
): BandAllocation[] {
  const all = getCachedBands(regionId);
  const out: BandAllocation[] = [];
  for (const b of all) {
    if (b.endHz >= minFreqHz && b.startHz <= maxFreqHz) {
      out.push(b);
    }
  }
  return out;
}

/** Returns matching band allocation(s) at `freqHz` (broadest first, most specific last). */
export function findBandsAtFrequency(freqHz: number, regionId: RegionId): BandAllocation[] {
  const all = getCachedBands(regionId);
  const out: BandAllocation[] = [];
  for (const b of all) {
    if (freqHz >= b.startHz && freqHz <= b.endHz) {
      out.push(b);
    }
  }
  return out;
}
