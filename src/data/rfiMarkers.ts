/**
 * Common electronics, display, USB, Ethernet, and RTL-SDR internal oscillator
 * frequencies that frequently appear as narrowband RFI spurs on SDR waterfalls.
 *
 * Displayed as optional amber warning markers on the spectrum plot so users can
 * immediately distinguish local hardware emissions from over-the-air transmissions.
 */

export interface RfiMarker {
  /** Nominal RFI frequency in Hz. */
  freqHz: number;
  /** Short pill label rendered on the spectrum plot. */
  shortLabel: string;
  /** Human-readable description shown on hover. */
  detail: string;
  /** Optional broadband/tolerance half-width in Hz (for hover matching). */
  toleranceHz?: number;
}

export const COMMON_RFI_MARKERS: readonly RfiMarker[] = [
  {
    freqHz: 24_000_000,
    shortLabel: 'USB 24M',
    detail: '24 MHz USB / microcontroller base crystal oscillator',
  },
  {
    freqHz: 25_000_000,
    shortLabel: 'Eth 25M',
    detail: '25 MHz Ethernet PHY base crystal oscillator',
  },
  {
    freqHz: 27_000_000,
    shortLabel: 'Video 27M',
    detail: '27 MHz SD video / HDMI / set-top box reference clock',
  },
  {
    freqHz: 28_800_000,
    shortLabel: 'RTL XO',
    detail: '28.8 MHz RTL-SDR internal crystal oscillator fundamental',
  },
  {
    freqHz: 48_000_000,
    shortLabel: 'USB 48M',
    detail: '48 MHz USB Full-Speed clock (2×24 MHz)',
  },
  {
    freqHz: 50_000_000,
    shortLabel: 'Eth 50M',
    detail: '50 MHz 100BASE-TX Ethernet RMII / system clock harmonic',
  },
  {
    freqHz: 57_600_000,
    shortLabel: 'RTL 2×XO',
    detail: '57.6 MHz RTL-SDR internal oscillator 2nd harmonic',
  },
  {
    freqHz: 60_000_000,
    shortLabel: 'USB 60M',
    detail: '60 MHz USB 2.0 ULPI transceiver clock (often with ±1 kHz SOF sidebands)',
  },
  {
    freqHz: 64_000_000,
    shortLabel: 'Clk 64M',
    detail: '64 MHz digital / CPU / audio clock harmonic (4×16 MHz)',
  },
  {
    freqHz: 74_175_824,
    shortLabel: 'HDMI 720p',
    detail: '74.176 MHz HDMI 720p/1080i 59.94 Hz pixel clock (74.25/1.001)',
  },
  {
    freqHz: 74_250_000,
    shortLabel: 'HDMI 720p',
    detail: '74.25 MHz HDMI 720p/1080i 60 Hz pixel clock',
  },
  {
    freqHz: 86_400_000,
    shortLabel: 'RTL 3×XO',
    detail: '86.4 MHz RTL-SDR internal oscillator 3rd harmonic',
  },
  {
    freqHz: 96_000_000,
    shortLabel: 'USB 96M',
    detail: '96 MHz USB clock harmonic (4×24 MHz)',
  },
  {
    freqHz: 100_000_000,
    shortLabel: 'PCIe/Eth 100M',
    detail: '100 MHz PCIe reference / Ethernet 4th harmonic',
  },
  {
    freqHz: 115_200_000,
    shortLabel: 'RTL 4×XO',
    detail: '115.2 MHz RTL-SDR internal oscillator 4th harmonic',
  },
  {
    freqHz: 120_000_000,
    shortLabel: 'USB 120M',
    detail: '120 MHz USB 2.0 clock 2nd harmonic',
  },
  {
    freqHz: 125_000_000,
    shortLabel: 'GbE 125M',
    detail: '125 MHz Gigabit Ethernet GMII/RGMII clock (often with broadband sidebands)',
  },
  {
    freqHz: 128_000_000,
    shortLabel: 'Clk 128M',
    detail: '128 MHz digital / DDR / microcontroller clock harmonic',
  },
  {
    freqHz: 144_000_000,
    shortLabel: 'RTL 5×XO',
    detail: '144.0 MHz RTL-SDR internal oscillator 5th harmonic',
  },
  {
    freqHz: 148_351_648,
    shortLabel: 'HDMI 1080p59',
    detail: '148.352 MHz HDMI 1080p 59.94 Hz pixel clock (148.5/1.001)',
  },
  {
    freqHz: 148_500_000,
    shortLabel: 'HDMI 1080p60',
    detail: '148.500 MHz HDMI 1080p 60 Hz pixel clock',
  },
  {
    freqHz: 150_000_000,
    shortLabel: 'Eth 150M',
    detail: '150 MHz Ethernet / clock 3rd harmonic (3×50 MHz)',
  },
  {
    freqHz: 172_800_000,
    shortLabel: 'RTL 6×XO',
    detail: '172.8 MHz RTL-SDR internal oscillator 6th harmonic',
  },
  {
    freqHz: 200_000_000,
    shortLabel: 'PCIe 200M',
    detail: '200 MHz PCIe / system bus 2nd harmonic',
  },
  {
    freqHz: 240_000_000,
    shortLabel: 'USB 240M',
    detail: '240 MHz USB 2.0 clock 4th harmonic',
  },
  {
    freqHz: 250_000_000,
    shortLabel: 'GbE 250M',
    detail: '250 MHz Gigabit Ethernet 2nd harmonic',
  },
  {
    freqHz: 296_703_297,
    shortLabel: 'HDMI 2×1080p',
    detail: '296.703 MHz HDMI 1080p59.94 2nd harmonic / 4K30 pixel clock',
  },
  {
    freqHz: 297_000_000,
    shortLabel: 'HDMI 4K30',
    detail: '297.000 MHz HDMI 4K 30 Hz / 1080p60 2nd harmonic pixel clock',
  },
  {
    freqHz: 375_000_000,
    shortLabel: 'GbE 375M',
    detail: '375 MHz Gigabit Ethernet 3rd harmonic',
  },
  {
    freqHz: 445_054_945,
    shortLabel: 'HDMI 3×59',
    detail: '445.055 MHz HDMI 1080p 59.94 Hz pixel clock 3rd harmonic (3×148.352 MHz)',
  },
  {
    freqHz: 445_500_000,
    shortLabel: 'HDMI 3×60',
    detail: '445.500 MHz HDMI 1080p 60 Hz pixel clock 3rd harmonic (3×148.5 MHz)',
  },
  {
    freqHz: 450_000_000,
    shortLabel: 'Eth 18×25M',
    detail: '450.000 MHz Ethernet / PC clock harmonic (18×25 MHz / 9×50 MHz)',
    toleranceHz: 30_000,
  },
  {
    freqHz: 459_000_000,
    shortLabel: 'Video 17×27M',
    detail: '459.000 MHz 27 MHz video / HDMI / STB reference clock 17th harmonic',
    toleranceHz: 20_000,
  },
  {
    freqHz: 460_800_000,
    shortLabel: 'RTL 16×XO',
    detail: '460.800 MHz RTL-SDR internal 28.8 MHz TCXO 16th harmonic',
  },
  {
    freqHz: 480_000_000,
    shortLabel: 'USB HS 480M',
    detail: '480 MHz USB 2.0 High-Speed bus clock',
  },
  {
    freqHz: 500_000_000,
    shortLabel: 'GbE 500M',
    detail: '500 MHz Gigabit Ethernet 4th harmonic',
  },
  {
    freqHz: 594_000_000,
    shortLabel: 'HDMI 4K60',
    detail: '594.000 MHz HDMI 2.0 4K 60 Hz pixel clock',
  },
  {
    freqHz: 742_500_000,
    shortLabel: 'HDMI 5×',
    detail: '742.500 MHz HDMI 1080p 5th harmonic',
  },
  {
    freqHz: 960_000_000,
    shortLabel: 'USB 960M',
    detail: '960 MHz USB 2.0 High-Speed 2nd harmonic',
  },
];

/** Returns all RFI markers inside the visible frequency range [minFreqHz, maxFreqHz]. */
export function getVisibleRfiMarkers(minFreqHz: number, maxFreqHz: number): RfiMarker[] {
  const result: RfiMarker[] = [];
  for (const m of COMMON_RFI_MARKERS) {
    if (m.freqHz >= minFreqHz && m.freqHz <= maxFreqHz) {
      result.push(m);
    }
  }
  return result;
}

/** Finds the closest RFI marker within `thresholdHz` of `freqHz`, or null. */
export function findNearestRfiMarker(freqHz: number, thresholdHz: number): RfiMarker | null {
  let best: RfiMarker | null = null;
  let bestDist = Infinity;
  for (const m of COMMON_RFI_MARKERS) {
    const limit = Math.max(thresholdHz, m.toleranceHz ?? 0);
    const d = Math.abs(freqHz - m.freqHz);
    if (d <= limit && d < bestDist) {
      best = m;
      bestDist = d;
    }
  }
  return best;
}
