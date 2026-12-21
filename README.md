# WebSDR — Browser-Native RTL-SDR Receiver & Protocol Decoder

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A modular, browser-native Software Defined Radio (SDR) web application powered by **WebUSB**, **Dedicated Web Workers**, **WebGL2**, **WebAssembly**, and **Web Audio (`AudioWorklet`)**. Plug an **RTL-SDR Blog V3** (or compatible `RTL2832U` + `R820T/R820T2` dongle) straight into your browser with zero backend servers and zero host drivers required on macOS.

Run it now, needs a chrome-based browser: [Access it here!](https://lgdan.github.io/websdr/)

## Beware!

> [!WARNING]
> 🤖 This project is vibe-coded.

![image](/examples/websdr_fm.png)

---

## Features

### Core SDR & Spectrum Display
- **Direct WebUSB RTL-SDR Driver:** Custom `RTL2832U` + `R820T/R820T2` driver with 29-step manual gain, hardware AGC, PPM correction, Direct Sampling Q-ADC HF mode, Bias-T toggle, and selectable sample rates (`250 kSPS` – `2.56 MSPS`).
- **Demo Simulator:** Built-in synthetic RF signal source so anyone can explore the spectrum, waterfall, demodulators, and protocol loopback tests without plugging in hardware.
- **GPU-Accelerated WebGL2 Waterfall & Spectrum:** 4-term Blackman-Harris Radix-2 FFT (`1024`–`8192` bins), configurable colormaps, auto-contrast, peak hold, `1×`–`32×` cursor-anchored scroll zoom, middle-click/Shift-drag panning, draggable passband bandwidth edges, region-aware **RF Band Plan** brackets, and common **RFI frequency** warning markers.
- **Analog Audio Demodulation & Voice Clarity:** Live **WFM (with 19 kHz stereo pilot + 57 kHz RDS/RBDS)**, **NFM**, **AM**, **USB**, and **LSB** demodulation with hang-AGC, soft-ramped squelch, impulse noise blanker, NLMS auto-notch, speech clarity EQ, MMSE-LSA spectral denoiser, and **RNNoise WASM AI neural denoising**.

### Workflow & RF Tools
- **In-Worker Auto-Monitor Scanner:**
  - **Pinned Channels Mode** and **Visible Spectrum Peak Hunt** mode (with DC lockout and frequency skip list).
  - Runs synchronously inside the DSP worker with a **150 ms pre-trigger raw IQ ring buffer** so digital decoders catch bursts from sample 0 on jumps.
  - **Parallel Multi-Channel Decode (up to 6 channels):** Continuously decode all enabled in-span pinned channels simultaneously even while audio stays parked on one frequency.
- **Frequency Labels & Favourites:**
  - **Labels:** Colour-coded, searchable FFT & waterfall frequency annotations with optional bandwidth shading, hover notes, Label-on-Click placement, and JSON import/export.
  - **Favourites:** Save, recall, rename, and share complete radio + squelch + noise filter + monitor presets via JSON.
- **Sonic Antenna Tuner:** Real-time SNR/power gauge with pitch-tracked audio feedback and peak chime for hands-free antenna positioning.
- **Signal Detective & Baseband IQ Recorder:** Record live baseband IQ to `.wav` and run automated modulation/baud/bandwidth/band-plan/RFI classification on live captures or dropped `.wav` files.

### Built-In Digital Protocol Decoders
All decoders run off-thread in dedicated Web Workers and include built-in synthetic **Loopback** self-tests:

| Category | Decoders |
| :--- | :--- |
| **Broadcast** | **DAB / DAB+** (OFDM Mode I, FIC/FIG ensemble parser, live MP2 & HE-AAC audio, DLS text, MOT slides, TII mast IDs), **FM RDS / RBDS** |
| **Aviation** | **ADS-B 1090 MHz** (live aircraft table + interactive **Radar View** with geolocation, airports, country borders, and heading vectors), **VHF ACARS** (multi-channel + human-readable parsers), **VDL Mode 2** (multi-channel D8PSK + RS + AVLC/ACARS/CPDLC) |
| **Digital Voice & Trunking** | **DMR Tier II** (4-FSK, TS1/TS2, voice clip recorder, custom ID/TG book), **TETRA V+D** (π/4-DQPSK cell/BSCH/timeslot/SSI monitor), **MPT-1327** (1200 bps FFSK trunking control channel) |
| **Amateur & Satellites** | **APRS** (1200 bps Bell 202 AFSK / AX.25), **SSTV** (live image decoder + gallery), **Meteor-M2-4 LRPT** (72 ksps OQPSK/QPSK CCSDS + live MSU-MR RGB imagery) |
| **ISM, IoT & Paging** | **LoRa** (Meshtastic + LoRaWAN burst decoder & JSON burst replay), **433/868 MHz ISM OOK**, **TPMS** (433/315 MHz FSK + OOK tire sensors), **GEO Legato / Minim+** (868 MHz home energy monitor + live power sparkline), **POCSAG & FLEX Pagers** |

---

### More Screenshots

#### ADSB

![ADSB](/examples/websdr_adsb.png)

## Quick Start

### Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in a Chromium-based browser (**Chrome, Edge, Brave** — WebUSB requires a secure context on `localhost` or `https://`).

### Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Vite development server |
| `npm run build` | Typecheck (`tsc -b`) and build production bundle into `dist/` |
| `npm run preview` | Preview the built production bundle locally |
| `npm test` | Run the Vitest unit test suite (`tests/`) |
| `npm run typecheck` | Run strict TypeScript typechecking (`tsc --noEmit`) |

---

## Deploying to GitHub Pages

This repository includes a ready-to-use GitHub Actions workflow ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)) that runs `npm run typecheck`, `npm test`, builds the Vite production bundle with the exact repository base path, and deploys to **GitHub Pages** automatically on every push to `main` (and runs CI checks on pull requests).

To enable it in your GitHub repository:

1. Push your repository to GitHub (default branch `main`).
2. Open **Settings → Pages** in your GitHub repository.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` or manually trigger **Deploy to GitHub Pages** from the **Actions** tab.

GitHub Pages serves over `https://`, which satisfies the browser secure-context requirement for **WebUSB** out of the box.

---

## Browser & OS Driver Notes

WebUSB requires a Chromium-based browser (Chrome, Edge, Brave, Opera, or Arc). Firefox and Safari do not currently implement WebUSB.

- **macOS:** Works out of the box with no driver installation. Make sure no native SDR process (`rtl_tcp`, `rtl_433`, SDR++, etc.) is currently holding the dongle.
- **Windows:** Use [Zadig](https://zadig.akeo.ie/) to bind **Interface 0** of your RTL-SDR (`Bulk-In, Interface (Interface 0)`) to the **`WinUSB`** driver.
- **Linux:** Add a udev rule granting non-root USB access to `0bda:2838` and blacklist the kernel DVB TV driver (`dvb_usb_rtl28xxu`):
  ```bash
  echo 'SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0666"' | sudo tee /etc/udev/rules.d/20-rtlsdr.rules
  echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/blacklist-rtlsdr.conf
  sudo udevadm control --reload-rules && sudo udevadm trigger
  ```

---

## Architecture Overview

| Directory | Responsibility |
| :--- | :--- |
| `src/sdr/rtl2832u/` | Zero-dependency custom WebUSB `RTL2832U` baseband + `R820T/R820T2` tuner driver. |
| `src/sdr/` | IQ sources (`SyntheticIqSource`), Auto-Monitor scanner engine, Favourites store, and Frequency Labels store. |
| `src/dsp/` | Dedicated DSP Web Worker (`worker.ts`) running `DspPipeline`: U8 → F32 IQ + DC removal, Blackman-Harris FFT, in-worker Auto-Monitor + 150 ms pre-trigger IQ ring buffer, parallel pinned-channel tap bank, channelizer, demodulators (`WFM`/`NFM`/`AM`/`USB`/`LSB`), RDS, Voice Clarity, RNNoise, IQ recorder, and Signal Detective. |
| `src/decoders/` | Dedicated Decoder Web Worker (`worker.ts`) and modular protocol PHYs & dissectors (`dab`, `adsb`, `acars`, `vdl2`, `aprs`, `tpms`, `geo`, `ism`, `lora`, `dmr`, `tetra`, `mpt1327`, `pager`, `sstv`, `lrpt`). |
| `src/audio/` | `AudioWorklet` circular ring-buffer audio engine (`SdrAudioEngine`) and sonic antenna tuner tone generator. |
| `src/ui/` | GPU-accelerated WebGL2 waterfall & Canvas 2D spectrum overlay (`waterfall/`), ADS-B radar view (`radar/`), and modular sidebar control panels (`controls/`). |
| `tests/` | Vitest unit & end-to-end DSP/decoder test suite. |

---

## Legal Notice

Radio reception laws vary by jurisdiction. This software is receive-only and intended for amateur radio, educational experimentation, and decoding unencrypted public/personal signals in compliance with local regulations.

## Data Attribution

- Offline airport & runway data derived from [OurAirports](https://ourairports.com/) (Public Domain).
- Offline coastlines & country borders derived from [Natural Earth](https://www.naturalearthdata.com/) (Public Domain).
- Offline UK postcode sector/district and US ZIP code centroids derived from [GeoNames](https://www.geonames.org/) (CC BY 4.0).

## License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.
