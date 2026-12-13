# WebSDR — Browser RTL-SDR Receiver (WebUSB)

A modular, browser-native Software Defined Radio (SDR) web application built with **WebUSB**, **Web Workers**, **WebGL2**, and **Web Audio (`AudioWorklet`)**. Designed for direct control of an **RTL-SDR Blog V3** (`RTL2832U` + `R820T2`) without host OS drivers on macOS (or WinUSB on Windows / udev on Linux).

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in **Chrome, Edge, Brave, or Arc** (WebUSB requires a Chromium-based browser on `localhost` or `https://`).

- Click **Connect RTL-SDR (WebUSB)** to select and stream directly from your RTL-SDR Blog V3.
- Click **Start Demo Simulator** to test the spectrum, WebGL2 waterfall, contrast, zoom, and passband controls using simulated RF carriers without plugging in hardware.

## Scripts

- `npm run dev` — Start Vite development server
- `npm run build` — Typecheck (`tsc -b`) and build production bundle
- `npm test` — Run Vitest unit tests (`tests/`)
- `npm run typecheck` — Strict TypeScript check

## Architecture Overview

| Directory | Responsibility |
| :--- | :--- |
| `src/sdr/rtl2832u/` | Zero-dependency custom WebUSB `RTL2832U` baseband + `R820T/R820T2` tuner driver (discrete 29-step gain table, AGC, PPM, Direct Sampling Q-ADC HF mode, GPIO 0 Bias-T, serialized I2C repeater). |
| `src/sdr/sources/` | `IQSource` implementations (`SyntheticIqSource`, extensible to IQ file playback or `rtl_tcp`). |
| `src/dsp/` | Off-thread Dedicated Web Worker (`worker.ts`) running `DspPipeline`: U8 → F32 IQ + DC offset removal, Blackman-Harris Radix-2 FFT, NCO frequency shifter, multi-stage FIR channel decimator, fractional audio resampler, and post-processing (`SpectralDenoiser` → `AudioAgc` → `SquelchGate`). |
| `src/dsp/demodulators/` | Modular `DemodulatorRegistry` and live demodulators for `WFM`, `NFM`, `AM`, `USB`, and `LSB`. |
| `src/audio/` | `AudioWorklet` circular ring-buffer audio sink (`SdrAudioEngine`) with underrun muting and drift trimming. |
| `src/ui/waterfall/` | GPU-accelerated WebGL2 ring-buffer waterfall (`WaterfallGlRenderer`) with real-time shader-driven contrast, colormaps, and horizontal zoom/pan, paired with a Canvas 2D spectrum & interactive passband overlay. |
| `src/ui/controls/` | Modular control panels (`DeviceBar`, `FrequencyPanel`, `GainPanel`, `DisplayPanel`, `AudioPanel`). |

## OS Driver Notes

- **macOS:** Works out of the box with no driver installation (ensure no native tool like `rtl_tcp` is currently holding the dongle).
- **Windows:** Bind Interface 0 of the dongle to `WinUSB` using [Zadig](https://zadig.akeo.ie/).
- **Linux:** Add a udev rule granting non-root USB access to `0bda:2838` and blacklist the kernel `dvb_usb_rtl28xxu` driver.
