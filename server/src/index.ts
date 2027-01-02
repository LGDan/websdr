import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  DEFAULT_PEERJS_SERVER,
  generateRoomCredentials,
  type IqWireEncoding,
  type PeerJsServerConfig,
  type RemoteHardwareOp,
  type RemoteHardwareState,
  type RoomCredentials,
} from '../../src/remote/remoteProtocol';
import { WebRtcSdrHost, type WebRtcHostStatus } from '../../src/remote/webrtcHost';
import type { IQSource } from '../../src/sdr/iqSource';
import { SyntheticIqSource } from '../../src/sdr/sources/syntheticSource';
import type { DirectSamplingMode } from '../../src/types/sdr';
import { getLanIpv4Addresses, LanWsSdrHost } from './lanWsHost';
import { openNodeWebUsbRtlSdr } from './nodeUsbSource';
import { RtlTcpIqSource } from './rtlTcpSource';
import { installSystemdService, uninstallSystemdService } from './serviceInstall';
import { renderTerminalQr } from './terminalQr';

type DriverMode = 'auto' | 'usb' | 'rtlsdr' | 'sim';

interface CliOptions {
  driver: DriverMode;
  rtlTcpHost: string;
  rtlTcpPort: number;
  rtlTcpExternal: boolean;
  deviceIndex: number;
  serial?: string;
  freqHz: number;
  sampleRateHz: number;
  gainTenthsDb: number;
  autoGain: boolean;
  ppm: number;
  directSampling: DirectSamplingMode;
  biasTee: boolean;
  encoding: IqWireEncoding;
  keyFile: string;
  rotateKeys: boolean;
  fixedRoom?: string;
  appUrl?: string;
  showQr: boolean;
  wsPort: number | null;
  wsHost: string;
  wsOnly: boolean;
  quiet: boolean;
  installService: boolean;
  uninstallService: boolean;
  serviceUser?: string;
  skipUdev: boolean;
  purgeUdev: boolean;
  peerJs: PeerJsServerConfig;
}

function printHelp(): void {
  console.log(`
WebSDR Headless CLI Server (Pi Zero 2 W / Linux / macOS)
Streams live RTL-SDR IQ over WebRTC DataChannels to any WebSDR Client browser.

Usage:
  npm run server -- [options]
  node server/dist/websdr-server.mjs [options]

SDR Input Options:
  --driver <mode>        auto (default) | usb | rtlsdr | sim
  --sim                  Shortcut for --driver sim (built-in RF simulator, no dongle needed)
  --rtl-tcp [host:port]  Connect to an existing rtl_tcp (default 127.0.0.1:1234)
  --device-index <n>     RTL-SDR dongle index (default: 0)
  --serial <str>         Select specific RTL-SDR USB serial number

RF & Stream Options:
  --freq <MHz>           Initial center frequency in MHz (default: 100.0)
  --rate <Hz>            Sample rate in Hz: 1024000, 2048000, 2400000 (default: 2048000)
  --gain <dB>            Initial manual RF gain in dB (default: 28.0)
  --agc                  Start with Auto Gain enabled
  --ppm <n>              Crystal frequency correction in PPM (default: 0)
  --direct-sampling <m>  0 = Off (default), 1 = I-branch, 2 = Q-branch (HF)
  --bias-tee             Enable 4.5V bias-tee power on startup
  --encoding <8|6|4>     IQ wire bit-depth (default: 8; use 6 or 4 on Pi Zero 2 W Wi-Fi!)

Room & Networking Options:
  --ws-port <port>       Direct LAN WebSocket port (default: 8080 — fastest on Pi Wi-Fi!)
  --ws-host <addr>       Bind address for LAN WebSocket server (default: 0.0.0.0)
  --ws-only              Run ONLY Direct LAN WebSocket (skips PeerJS/WebRTC & internet)
  --no-ws                Disable Direct LAN WebSocket server (WebRTC/PeerJS only)
  --key-file <path>      Persist Control/Read-Only keys (default: ~/.websdr-server-keys.json)
  --room <phrase>        Override room phrase (e.g. "attic-pi-01")
  --rotate               Generate fresh Control & Read-Only keys on startup
  --app-url <url>        WebSDR client URL (makes terminal QR code auto-joinable)
  --qr                   Print Control Key QR code in terminal on startup
  --peerjs-host <host>   PeerJS signaling host (default: 0.peerjs.com)
  --peerjs-port <port>   PeerJS signaling port (default: 443)
  --peerjs-path <path>   PeerJS signaling path (default: /)
  --peerjs-key <key>     PeerJS server key (default: peerjs)
  --peerjs-insecure      Use ws:// instead of wss:// for self-hosted LAN PeerJS
  --quiet                Line-oriented logs only (ideal for systemd / journalctl)
  -h, --help             Show this help

Linux / Raspberry Pi Service Management:
  --install              Install udev/modprobe rules + enable systemd service (pass RF flags too!)
  --uninstall            Stop, disable, and remove the systemd service
  --service-user <user>  Linux user to run the systemd service as (default: SUDO_USER / pi)
  --no-udev              With --install: skip writing udev & dvb_usb_rtl28xxu blacklist rules
  --purge-udev           With --uninstall: also remove udev & modprobe blacklist files
`);
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    driver: 'auto',
    rtlTcpHost: '127.0.0.1',
    rtlTcpPort: 1234,
    rtlTcpExternal: false,
    deviceIndex: 0,
    freqHz: 100_000_000,
    sampleRateHz: 2_048_000,
    gainTenthsDb: 280,
    autoGain: false,
    ppm: 0,
    directSampling: 0,
    biasTee: false,
    encoding: 8,
    keyFile: path.join(os.homedir(), '.websdr-server-keys.json'),
    rotateKeys: false,
    showQr: false,
    wsPort: 8080,
    wsHost: '0.0.0.0',
    wsOnly: false,
    quiet: !process.stdout.isTTY,
    installService: false,
    uninstallService: false,
    skipUdev: false,
    purgeUdev: false,
    peerJs: { ...DEFAULT_PEERJS_SERVER },
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value after ${a}`);
      return argv[++i];
    };

    switch (a) {
      case '-h':
      case '--help':
        printHelp();
        process.exit(0);
      case '--driver': {
        const d = next().toLowerCase();
        if (d !== 'auto' && d !== 'usb' && d !== 'rtlsdr' && d !== 'sim') {
          throw new Error(`Invalid --driver "${d}" (expected auto, usb, rtlsdr, or sim)`);
        }
        opts.driver = d;
        break;
      }
      case '--sim':
        opts.driver = 'sim';
        break;
      case '--rtl-tcp': {
        opts.driver = 'rtlsdr';
        opts.rtlTcpExternal = true;
        if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
          const raw = argv[++i];
          const [h, p] = raw.split(':');
          if (h) opts.rtlTcpHost = h;
          if (p) opts.rtlTcpPort = Number.parseInt(p, 10) || 1234;
        }
        break;
      }
      case '--device-index':
        opts.deviceIndex = Math.max(0, Number.parseInt(next(), 10) || 0);
        break;
      case '--serial':
        opts.serial = next();
        break;
      case '--freq': {
        const mhz = Number.parseFloat(next());
        if (!Number.isFinite(mhz) || mhz <= 0) throw new Error('Invalid --freq MHz value');
        opts.freqHz = Math.round(mhz * 1e6);
        break;
      }
      case '--rate': {
        const sr = Number.parseInt(next(), 10);
        if (!Number.isFinite(sr) || sr < 225_000 || sr > 3_200_000) {
          throw new Error('Invalid --rate Hz value (expected 225000..3200000)');
        }
        opts.sampleRateHz = sr;
        break;
      }
      case '--gain': {
        const db = Number.parseFloat(next());
        if (!Number.isFinite(db)) throw new Error('Invalid --gain dB value');
        opts.gainTenthsDb = Math.round(db * 10);
        opts.autoGain = false;
        break;
      }
      case '--agc':
        opts.autoGain = true;
        break;
      case '--ppm':
        opts.ppm = Number.parseInt(next(), 10) || 0;
        break;
      case '--direct-sampling': {
        const m = Number.parseInt(next(), 10);
        opts.directSampling = m === 1 ? 1 : m === 2 ? 2 : 0;
        break;
      }
      case '--bias-tee':
        opts.biasTee = true;
        break;
      case '--encoding': {
        const enc = Number.parseInt(next(), 10);
        if (enc !== 8 && enc !== 6 && enc !== 4) {
          throw new Error('Invalid --encoding value (expected 8, 6, or 4)');
        }
        opts.encoding = enc;
        break;
      }
      case '--key-file':
        opts.keyFile = path.resolve(next());
        break;
      case '--room':
        opts.fixedRoom = next()
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-');
        break;
      case '--rotate':
        opts.rotateKeys = true;
        break;
      case '--app-url':
        opts.appUrl = next().trim();
        break;
      case '--qr':
        opts.showQr = true;
        break;
      case '--ws-port': {
        const p = Number.parseInt(next(), 10);
        if (!Number.isFinite(p) || p < 1 || p > 65535) {
          throw new Error('Invalid --ws-port value (expected 1..65535)');
        }
        opts.wsPort = p;
        break;
      }
      case '--ws-host':
        opts.wsHost = next();
        break;
      case '--ws-only':
        opts.wsOnly = true;
        if (opts.wsPort === null) opts.wsPort = 8080;
        break;
      case '--no-ws':
        opts.wsPort = null;
        break;
      case '--peerjs-host':
        opts.peerJs.host = next();
        break;
      case '--peerjs-port':
        opts.peerJs.port = Number.parseInt(next(), 10) || 443;
        break;
      case '--peerjs-path':
        opts.peerJs.path = next();
        break;
      case '--peerjs-key':
        opts.peerJs.key = next();
        break;
      case '--peerjs-insecure':
        opts.peerJs.secure = false;
        break;
      case '--quiet':
        opts.quiet = true;
        break;
      case '--install':
        opts.installService = true;
        break;
      case '--uninstall':
        opts.uninstallService = true;
        break;
      case '--service-user':
        opts.serviceUser = next();
        break;
      case '--no-udev':
        opts.skipUdev = true;
        break;
      case '--purge-udev':
        opts.purgeUdev = true;
        break;
      default:
        throw new Error(`Unknown option: ${a} (run with --help)`);
    }
  }
  return opts;
}

function loadOrCreateCredentials(opts: CliOptions): RoomCredentials {
  if (!opts.rotateKeys && fs.existsSync(opts.keyFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(opts.keyFile, 'utf8')) as Partial<RoomCredentials>;
      if (
        parsed.roomId &&
        parsed.hostPeerId &&
        parsed.controlToken &&
        parsed.listenToken &&
        parsed.controlKey &&
        parsed.listenKey
      ) {
        if (!opts.fixedRoom || parsed.roomId === opts.fixedRoom) {
          return parsed as RoomCredentials;
        }
      }
    } catch {
      // Fall through to regenerate
    }
  }

  const creds = generateRoomCredentials();
  if (opts.fixedRoom) {
    creds.roomId = opts.fixedRoom;
    creds.hostPeerId = `websdr-${opts.fixedRoom}`;
    creds.controlKey = `${opts.fixedRoom}:ctrl-${creds.controlToken}`;
    creds.listenKey = `${opts.fixedRoom}:rx-${creds.listenToken}`;
  }
  saveCredentials(opts.keyFile, creds);
  return creds;
}

function saveCredentials(keyFile: string, creds: RoomCredentials): void {
  try {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify(creds, null, 2), { mode: 0o600 });
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

function buildJoinTarget(key: string, appUrl?: string): string {
  if (!appUrl) return key;
  try {
    const u = new URL(appUrl);
    u.searchParams.set('join', key);
    return u.toString();
  } catch {
    return key;
  }
}

async function installNodeWebRtcPolyfill(): Promise<void> {
  if (typeof globalThis.RTCPeerConnection !== 'undefined') return;
  try {
    const mod = (await import('node-datachannel/polyfill')) as {
      default?: Record<string, unknown>;
      RTCPeerConnection?: unknown;
      RTCSessionDescription?: unknown;
      RTCIceCandidate?: unknown;
    };
    const poly = mod.default ?? mod;
    const g = globalThis as Record<string, unknown>;
    if (poly.RTCPeerConnection) g.RTCPeerConnection = poly.RTCPeerConnection;
    if (poly.RTCSessionDescription) g.RTCSessionDescription = poly.RTCSessionDescription;
    if (poly.RTCIceCandidate) g.RTCIceCandidate = poly.RTCIceCandidate;
  } catch (err) {
    throw new Error(
      `Missing Node WebRTC runtime ("node-datachannel"). Install server dependencies first:\n` +
        `  cd server && npm install --omit=dev\n` +
        `(${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (typeof globalThis.WebSocket === 'undefined') {
    throw new Error(
      `Node.js ${process.version} lacks global WebSocket. Run via "npm run server" or pass "--experimental-websocket" on Node 20 (built-in by default on Node 22+).`,
    );
  }
}

async function openSdrSource(opts: CliOptions, log: (m: string) => void): Promise<IQSource> {
  if (opts.driver === 'sim') {
    log('Starting built-in Synthetic RF Simulator (--sim)');
    return new SyntheticIqSource();
  }

  if (opts.driver === 'rtlsdr') {
    return RtlTcpIqSource.connect({
      host: opts.rtlTcpHost,
      port: opts.rtlTcpPort,
      spawnLocal: !opts.rtlTcpExternal,
      deviceIndex: opts.deviceIndex,
      onLog: log,
    });
  }

  if (opts.driver === 'usb') {
    return openNodeWebUsbRtlSdr({
      deviceIndex: opts.deviceIndex,
      serial: opts.serial,
    });
  }

  // Auto mode: try native libusb/WebUSB first, then fall back to managed local rtl_tcp
  try {
    return await openNodeWebUsbRtlSdr({
      deviceIndex: opts.deviceIndex,
      serial: opts.serial,
    });
  } catch (usbErr) {
    const usbMsg = usbErr instanceof Error ? usbErr.message : String(usbErr);
    log(`Direct USB driver unavailable (${usbMsg.split('\n')[0]}). Trying local rtl_tcp…`);
    try {
      return await RtlTcpIqSource.connect({
        host: '127.0.0.1',
        port: 1234 + (opts.deviceIndex % 100),
        spawnLocal: true,
        deviceIndex: opts.deviceIndex,
        onLog: log,
      });
    } catch (tcpErr) {
      const tcpMsg = tcpErr instanceof Error ? tcpErr.message : String(tcpErr);
      throw new Error(
        `Could not open an RTL-SDR via libusb or rtl_tcp.\n` +
          `  • libusb: ${usbMsg}\n` +
          `  • rtl_tcp: ${tcpMsg}\n` +
          `Tip: Run with "--sim" to test WebRTC streaming without hardware.`,
      );
    }
  }
}

function estimateMbps(sampleRateHz: number, encoding: IqWireEncoding): string {
  const rawMbps = (sampleRateHz * 2 * encoding) / 1_000_000;
  return rawMbps.toFixed(1);
}

async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  const opts = parseArgs(rawArgv);

  if (opts.installService && opts.uninstallService) {
    throw new Error('Cannot pass both --install and --uninstall at the same time.');
  }
  if (opts.installService) {
    installSystemdService({
      rawArgv,
      serviceUser: opts.serviceUser,
      skipUdev: opts.skipUdev,
    });
    return;
  }
  if (opts.uninstallService) {
    uninstallSystemdService({ purgeUdev: opts.purgeUdev });
    return;
  }

  const ts = () => new Date().toISOString().slice(11, 19);
  const log = (msg: string) => console.log(`[${ts()}] ${msg}`);

  if (!opts.wsOnly) {
    await installNodeWebRtcPolyfill();
  }

  const source = await openSdrSource(opts, log);
  const hwState: RemoteHardwareState = {
    centerFreqHz: opts.freqHz,
    sampleRateHz: opts.sampleRateHz,
    gainTenthsDb: opts.gainTenthsDb,
    autoGain: opts.autoGain,
    ppmCorrection: opts.ppm,
    directSampling: opts.directSampling,
    biasTee: opts.biasTee,
  };

  // Apply initial RF configuration
  hwState.sampleRateHz = await source.setSampleRate(hwState.sampleRateHz);
  hwState.centerFreqHz = await source.setCenterFrequency(hwState.centerFreqHz);
  if (hwState.autoGain) {
    await source.setAutoGain(true);
  } else {
    await source.setAutoGain(false);
    hwState.gainTenthsDb = await source.setGain(hwState.gainTenthsDb);
  }
  if (hwState.ppmCorrection !== 0) {
    await source.setPpmCorrection(hwState.ppmCorrection);
  }
  if (hwState.directSampling !== 0) {
    await source.setDirectSampling(hwState.directSampling);
  }
  if (hwState.biasTee) {
    await source.setBiasTee(true);
  }

  let credentials = loadOrCreateCredentials(opts);
  let lastStatusPrintMs = 0;
  let activeEncoding: IqWireEncoding = opts.encoding;
  let webrtcHost: WebRtcSdrHost | null = null;
  let lanWsHost: LanWsSdrHost | null = null;

  const executeHwCommand = async (
    op: RemoteHardwareOp,
    value: number | boolean,
    peer: { name: string },
  ): Promise<number | void> => {
    let result: number | void;
    switch (op) {
      case 'setCenterFreq': {
        const actual = await source.setCenterFrequency(Number(value));
        hwState.centerFreqHz = actual;
        log(`${peer.name} tuned → ${(actual / 1e6).toFixed(4)} MHz`);
        result = actual;
        break;
      }
      case 'setSampleRate': {
        const actual = await source.setSampleRate(Number(value));
        hwState.sampleRateHz = actual;
        log(`${peer.name} set rate → ${(actual / 1e6).toFixed(3)} MSPS`);
        result = actual;
        break;
      }
      case 'setGain': {
        hwState.autoGain = false;
        await source.setAutoGain(false);
        const actual = await source.setGain(Number(value));
        hwState.gainTenthsDb = actual;
        log(`${peer.name} set gain → ${(actual / 10).toFixed(1)} dB`);
        result = actual;
        break;
      }
      case 'setAutoGain': {
        const en = Boolean(value);
        hwState.autoGain = en;
        await source.setAutoGain(en);
        log(`${peer.name} set AGC → ${en ? 'ON' : 'OFF'}`);
        break;
      }
      case 'setPpm': {
        const ppm = Math.round(Number(value));
        hwState.ppmCorrection = ppm;
        await source.setPpmCorrection(ppm);
        log(`${peer.name} set PPM → ${ppm}`);
        result = ppm;
        break;
      }
      case 'setDirectSampling': {
        const m = Number(value) === 1 ? 1 : Number(value) === 2 ? 2 : 0;
        hwState.directSampling = m;
        await source.setDirectSampling(m);
        log(`${peer.name} set direct sampling → ${m}`);
        result = m;
        break;
      }
      case 'setBiasTee': {
        const en = Boolean(value);
        hwState.biasTee = en;
        await source.setBiasTee(en);
        log(`${peer.name} set bias-tee → ${en ? 'ON' : 'OFF'}`);
        break;
      }
    }
    // Keep both WebRTC and LAN WS clients synced on hardware changes
    webrtcHost?.broadcastHardwareState({ ...hwState });
    lanWsHost?.broadcastHardwareState({ ...hwState });
    return result;
  };

  if (!opts.wsOnly) {
    webrtcHost = new WebRtcSdrHost(
      {
        getDeviceInfo: () => source.info,
        getHardwareState: () => ({ ...hwState }),
        onExecuteCommand: executeHwCommand,
        onStatusChange: (st: WebRtcHostStatus) => {
          credentials = st.credentials;
          saveCredentials(opts.keyFile, credentials);
        },
        onLog: log,
      },
      credentials,
    );
    webrtcHost.setEncoding(activeEncoding);
    await webrtcHost.startSignaling(opts.peerJs);
  }

  let actualWsPort: number | null = null;
  if (opts.wsPort !== null) {
    lanWsHost = new LanWsSdrHost({
      getDeviceInfo: () => source.info,
      getHardwareState: () => ({ ...hwState }),
      getCredentials: () => credentials,
      setCredentials: (next) => {
        credentials = next;
        saveCredentials(opts.keyFile, credentials);
      },
      onExecuteCommand: executeHwCommand,
      onLog: log,
    });
    lanWsHost.setEncoding(activeEncoding);
    actualWsPort = await lanWsHost.listen(opts.wsPort, opts.wsHost);
  }

  // Periodic combined telemetry log (WebRTC + LAN WS)
  const statusTimer = globalThis.setInterval(() => {
    if (opts.quiet) return;
    const now = Date.now();
    if (now - lastStatusPrintMs < 4_500) return;
    const allPeers = [
      ...(webrtcHost?.getStatus().peers ?? []).map((p) => ({ ...p, via: 'RTC' })),
      ...(lanWsHost?.getPeers() ?? []).map((p) => ({ ...p, via: 'WS' })),
    ];
    if (allPeers.length === 0) return;
    lastStatusPrintMs = now;
    const totalMbps =
      (webrtcHost?.getStatus().totalUploadMbps ?? 0) + (lanWsHost?.getUploadMbps() ?? 0);
    const summary = allPeers
      .map(
        (p) =>
          `${p.name}[${p.via}/${p.role === 'control' ? 'CTRL' : 'RX'} ${p.mbps.toFixed(1)}Mbps drop=${p.droppedChunks}]`,
      )
      .join(', ');
    log(
      `TX ${totalMbps.toFixed(1)} Mbps (${activeEncoding}-bit) | ${(hwState.centerFreqHz / 1e6).toFixed(3)} MHz | ${summary}`,
    );
  }, 1_500);

  await source.startStreaming(
    (chunk) => {
      webrtcHost?.broadcastIq(chunk);
      lanWsHost?.broadcastIq(chunk);
    },
    (err) => {
      log(`SDR stream error: ${err.message}`);
    },
  );

  const lanIps = getLanIpv4Addresses();
  const primaryLanIp = lanIps[0] ?? '127.0.0.1';

  const printBanner = () => {
    const creds = credentials;
    const est = estimateMbps(hwState.sampleRateHz, activeEncoding);
    console.log('');
    console.log('====================================================================');
    console.log('  WebSDR Headless Server ONLINE');
    console.log('====================================================================');
    console.log(`  Hardware    : ${source.info.name} (${source.info.tunerName})`);
    console.log(
      `  RF Config   : ${(hwState.centerFreqHz / 1e6).toFixed(3)} MHz · ${(hwState.sampleRateHz / 1e6).toFixed(3)} MSPS · ${hwState.autoGain ? 'AGC' : `${(hwState.gainTenthsDb / 10).toFixed(1)} dB`}`,
    );
    console.log(
      `  IQ Wire     : ${activeEncoding}-bit (~${est} Mbps/client)${opts.wsOnly ? ' · Mode: LAN WebSocket ONLY' : ` · Signaling: ${opts.peerJs.host}`}`,
    );
    if (actualWsPort !== null) {
      const wsUrls = (lanIps.length > 0 ? lanIps : ['127.0.0.1']).map(
        (ip) => `ws://${ip}:${actualWsPort}`,
      );
      console.log(`  LAN WS URL  : ${wsUrls.join('  |  ')}`);
    }
    console.log(`  Room ID     : ${creds.roomId}`);
    console.log(`  Control Key : ${creds.controlKey}`);
    console.log(`  Read-Only   : ${creds.listenKey}`);
    if (actualWsPort !== null) {
      console.log(`  LAN Control : ws://${primaryLanIp}:${actualWsPort}#${creds.controlKey}`);
    }
    if (opts.appUrl) {
      console.log(`  Control URL : ${buildJoinTarget(creds.controlKey, opts.appUrl)}`);
      console.log(`  Read URL    : ${buildJoinTarget(creds.listenKey, opts.appUrl)}`);
    }
    console.log(`  Key File    : ${opts.keyFile}`);
    console.log('====================================================================');
    if (process.stdin.isTTY && !opts.quiet) {
      console.log(
        '  Keys: [8/6/4] bit-depth  [c] Control QR  [r] Read-Only QR  [k] Rotate RX & Kick  [q] Quit',
      );
      console.log('');
    }
  };

  printBanner();
  if (opts.showQr) {
    console.log('  Control Key QR:');
    console.log(renderTerminalQr(buildJoinTarget(credentials.controlKey, opts.appUrl)));
    console.log('');
  }

  let shuttingDown = false;
  const shutdown = async (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Shutting down (${reason})…`);
    globalThis.clearInterval(statusTimer);
    try {
      webrtcHost?.close();
    } catch {
      // ignore
    }
    try {
      lanWsHost?.close();
    } catch {
      // ignore
    }
    try {
      await source.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  if (process.stdin.isTTY && !opts.quiet) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.on('keypress', (_str: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === 'c') {
        void shutdown('Ctrl+C');
        return;
      }
      if (key.name === 'q') {
        void shutdown('user quit');
      } else if (key.name === '8' || key.name === '6' || key.name === '4') {
        activeEncoding = Number(key.name) as IqWireEncoding;
        webrtcHost?.setEncoding(activeEncoding);
        lanWsHost?.setEncoding(activeEncoding);
        log(
          `IQ wire encoding → ${activeEncoding}-bit (~${estimateMbps(hwState.sampleRateHz, activeEncoding)} Mbps/client)`,
        );
      } else if (key.name === 'c') {
        console.log(`\n  Control Key: ${credentials.controlKey}`);
        console.log(renderTerminalQr(buildJoinTarget(credentials.controlKey, opts.appUrl)));
        console.log('');
      } else if (key.name === 'r') {
        console.log(`\n  Read-Only Key: ${credentials.listenKey}`);
        console.log(renderTerminalQr(buildJoinTarget(credentials.listenKey, opts.appUrl)));
        console.log('');
      } else if (key.name === 'k') {
        let kickedTotal = 0;
        if (webrtcHost) {
          const r = webrtcHost.rotateListenKeyOnly(true, 'CLI Host');
          credentials = webrtcHost.getCredentials();
          kickedTotal += r.kickedCount;
        }
        if (lanWsHost) {
          kickedTotal += lanWsHost.kickReadOnlyPeers('Read-Only key rotated by CLI Host');
          lanWsHost.notifyListenKeyUpdated(
            credentials.listenKey,
            credentials.roomId,
            0,
          );
        }
        saveCredentials(opts.keyFile, credentials);
        log(`Rotated Read-Only key (${kickedTotal} kicked) → ${credentials.listenKey}`);
      }
    });
  }
}

main().catch((err) => {
  console.error(`\nWebSDR Server error:\n${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
