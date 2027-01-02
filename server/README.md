# WebSDR Headless CLI Server (Raspberry Pi Zero 2 W / Linux / macOS)

A lightweight, command-line-only build of WebSDR Server Mode designed for low-RAM devices like the **Raspberry Pi Zero 2 W** (512 MB RAM).

It shares WebSDR's exact WebRTC DataChannel protocol (`src/remote/*`) — Control Keys, Read-Only Keys, key rotation, and 8/6/4-bit IQ packing — so any WebSDR Client browser connects with zero browser/Chromium overhead on the Pi.

---

## Raspberry Pi Zero 2 W Setup (64-bit Raspberry Pi OS Lite)

1. **Install Node.js & npm** (stock Debian/Raspberry Pi OS Trixie `nodejs 20.19+` works out of the box — `server/run.mjs` automatically enables `--experimental-websocket` on Node 20, or use Node 22+):
   ```bash
   sudo apt-get update && sudo apt-get install -y nodejs npm
   ```

2. **Install only the server's lean dependencies** (no React, Vite, or Rollup needed on the Pi!):
   ```bash
   cd websdr/server
   npm install
   cd ..
   ```
   > **Note:** `node-datachannel` and `usb` ship prebuilt `linux-arm64` binaries. If you prefer using Debian's `librtlsdr` (`rtl_tcp`) instead of direct `libusb`, install `sudo apt install rtl-sdr` and run with `--driver rtlsdr` (or let `--driver auto` fall back to it automatically).

3. **Allow non-root USB access to the RTL-SDR & blacklist the DVB-T TV kernel module**:
   ```bash
   echo 'SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0666"' \
     | sudo tee /etc/udev/rules.d/20-rtlsdr.rules
   echo 'blacklist dvb_usb_rtl28xxu' \
     | sudo tee /etc/modprobe.d/blacklist-rtlsdr.conf
   sudo udevadm control --reload-rules && sudo udevadm trigger
   sudo modprobe -r dvb_usb_rtl28xxu 2>/dev/null || true
   ```

4. **Start the server**:
   ```bash
   npm run server -- --gain 28 --qr
   ```
   - **Direct LAN WebSocket (`ws://<pi-ip>:8080`)** is enabled automatically alongside WebRTC! On a Raspberry Pi Zero 2 W over 2.4 GHz Wi-Fi, connecting via WebSDR Client's **Direct LAN (WS)** tab uses Linux kernel TCP (CUBIC) instead of userspace WebRTC DTLS/SCTP — giving roughly **2× higher Wi-Fi throughput** and **< 10 ms latency**.
   - Pass **`--ws-only`** to skip PeerJS/WebRTC completely (zero internet needed, ~20 MB RAM), `--ws-port <port>` to change the port, or `--no-ws` for WebRTC-only.
   - Room keys are saved automatically to `~/.websdr-server-keys.json` so your WebSDR client reconnects with the same key after reboots (pass `--rotate` to mint fresh keys).

---

## Testing Without an SDR Dongle
```bash
npm run server -- --sim --qr
```

---

## Running on Boot with `systemd` (Automated)

Pass `--install` along with any RF/room flags you want baked into the service — it automatically configures RTL-SDR udev permissions, blacklists `dvb_usb_rtl28xxu`, writes `/etc/systemd/system/websdr-server.service`, and enables/starts it:

```bash
sudo npm run server -- --install --encoding 6 --gain 28
journalctl -u websdr-server -f
```

To stop, disable, and remove the service later:

```bash
sudo npm run server -- --uninstall
```
*(Add `--purge-udev` to also remove the udev and modprobe blacklist files.)*

---

## Interactive Terminal Keys
While running in an interactive terminal:
- **`8` / `6` / `4`** — Switch IQ wire bit-depth live
- **`c`** — Print Control Key + scannable terminal QR code
- **`r`** — Print Read-Only Key + scannable terminal QR code
- **`k`** — Kick all Read-Only listeners & rotate Read-Only key
- **`q`** or **`Ctrl+C`** — Clean shutdown
