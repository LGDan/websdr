import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { IQSource, IqChunkCallback } from '../../src/sdr/iqSource';
import { R820T_GAINS_TENTHS_DB } from '../../src/sdr/rtl2832u/r820t';
import type { DeviceInfo, DirectSamplingMode } from '../../src/types/sdr';

const RTL_TCP_CHUNK_BYTES = 32_768; // 16,384 complex IQ pairs (always even!)

const RTL_TCP_TUNERS: Record<number, { name: string; minHz: number; maxHz: number }> = {
  1: { name: 'Elonics E4000', minHz: 52_000_000, maxHz: 2_200_000_000 },
  2: { name: 'Fitipower FC0012', minHz: 22_000_000, maxHz: 948_600_000 },
  3: { name: 'Fitipower FC0013', minHz: 22_000_000, maxHz: 1_100_000_000 },
  4: { name: 'FCI FC2580', minHz: 146_000_000, maxHz: 924_000_000 },
  5: { name: 'Rafael Micro R820T / R820T2', minHz: 24_000_000, maxHz: 1_766_000_000 },
  6: { name: 'Rafael Micro R828D', minHz: 24_000_000, maxHz: 1_766_000_000 },
};

export interface RtlTcpConnectOptions {
  host: string;
  port: number;
  spawnLocal?: boolean;
  deviceIndex?: number;
  onLog?: (msg: string) => void;
}

/**
 * Pure-Node TCP IQSource speaking the standard `rtl_tcp` protocol.
 * Can connect to an existing `rtl_tcp` instance or auto-spawn a local
 * managed `rtl_tcp` process (installed via `sudo apt install rtl-sdr` on Raspberry Pi OS).
 */
export class RtlTcpIqSource implements IQSource {
  readonly info: DeviceInfo;

  private readonly socket: net.Socket;
  private readonly childProc: ChildProcess | null;
  private _isStreaming = false;
  private onChunk: IqChunkCallback | null = null;
  private onError: ((err: Error) => void) | null = null;
  private pendingCarry: Uint8Array | null = null;
  private closed = false;

  private constructor(
    socket: net.Socket,
    info: DeviceInfo,
    childProc: ChildProcess | null,
  ) {
    this.socket = socket;
    this.childProc = childProc;
    this.info = info;

    this.socket.on('data', (buf: Buffer) => {
      if (!this._isStreaming || !this.onChunk) return;
      this.handleIncomingData(buf);
    });
    this.socket.on('error', (err) => {
      if (!this.closed) {
        this._isStreaming = false;
        this.onError?.(err);
      }
    });
    this.socket.on('close', () => {
      if (!this.closed && this._isStreaming) {
        this._isStreaming = false;
        this.onError?.(new Error('rtl_tcp connection closed unexpectedly.'));
      }
    });
  }

  get isStreaming(): boolean {
    return this._isStreaming;
  }

  static async connect(opts: RtlTcpConnectOptions): Promise<RtlTcpIqSource> {
    let child: ChildProcess | null = null;

    if (opts.spawnLocal) {
      const args = [
        '-a',
        opts.host,
        '-p',
        String(opts.port),
        '-d',
        String(opts.deviceIndex ?? 0),
        '-n',
        '64',
      ];
      opts.onLog?.(`Spawning local rtl_tcp (${args.join(' ')})…`);
      child = spawn('rtl_tcp', args, { stdio: ['ignore', 'pipe', 'pipe'] });

      let stderrBuf = '';
      child.stderr?.on('data', (d: Buffer) => {
        stderrBuf += d.toString('utf8');
      });

      const spawnErr = await new Promise<Error | null>((resolve) => {
        let settled = false;
        const finish = (err: Error | null) => {
          if (settled) return;
          settled = true;
          resolve(err);
        };
        child!.once('error', (err) => finish(err));
        child!.once('exit', (code) => {
          finish(
            new Error(
              `rtl_tcp exited early (code ${code ?? 'unknown'}): ${stderrBuf.trim() || 'no SDR found or device busy'}`,
            ),
          );
        });
        // Wait briefly for rtl_tcp to open its listening socket
        const tryConnectWait = () => {
          if (settled) return;
          const probe = net.createConnection({ host: opts.host, port: opts.port });
          probe.once('connect', () => {
            probe.destroy();
            finish(null);
          });
          probe.once('error', () => {
            probe.destroy();
            setTimeout(tryConnectWait, 120);
          });
        };
        setTimeout(tryConnectWait, 150);
        setTimeout(() => {
          finish(new Error(`Timed out waiting for local rtl_tcp on ${opts.host}:${opts.port}. ${stderrBuf.trim()}`));
        }, 6_000);
      });

      if (spawnErr) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        throw spawnErr;
      }
    }

    const { socket, tunerType } = await new Promise<{ socket: net.Socket; tunerType: number }>(
      (resolve, reject) => {
        const sock = net.createConnection({ host: opts.host, port: opts.port });
        sock.setNoDelay(true);
        const headerChunks: Buffer[] = [];
        let headerBytes = 0;
        let done = false;

        const fail = (err: Error) => {
          if (done) return;
          done = true;
          sock.destroy();
          reject(err);
        };

        const timer = setTimeout(() => fail(new Error(`rtl_tcp handshake timed out (${opts.host}:${opts.port})`)), 5_000);

        sock.on('error', (err) => {
          clearTimeout(timer);
          fail(err);
        });

        const onHeader = (chunk: Buffer) => {
          headerChunks.push(chunk);
          headerBytes += chunk.byteLength;
          if (headerBytes < 12) return;

          clearTimeout(timer);
          sock.off('data', onHeader);
          const full = Buffer.concat(headerChunks);
          const magic = full.subarray(0, 4).toString('ascii');
          if (magic !== 'RTL0') {
            fail(new Error(`Unexpected rtl_tcp magic "${magic}" (expected "RTL0").`));
            return;
          }
          const tType = full.readUInt32BE(4);
          done = true;
          resolve({ socket: sock, tunerType: tType });
        };

        sock.on('data', onHeader);
      },
    );

    const tuner = RTL_TCP_TUNERS[tunerType] ?? {
      name: `RTL-SDR (tuner #${tunerType})`,
      minHz: 24_000_000,
      maxHz: 1_766_000_000,
    };

    const info: DeviceInfo = {
      source: 'webusb',
      name: opts.spawnLocal
        ? 'RTL-SDR (librtlsdr)'
        : `RTL-SDR (rtl_tcp ${opts.host}:${opts.port})`,
      manufacturer: 'Realtek',
      tunerName: tuner.name,
      gainsTenthsDb: R820T_GAINS_TENTHS_DB,
      minFreqHz: tuner.minHz,
      maxFreqHz: tuner.maxHz,
      supportsDirectSampling: true,
      supportsBiasTee: true,
    };

    return new RtlTcpIqSource(socket, info, child);
  }

  private sendCmd(opcode: number, param: number): void {
    if (this.closed || this.socket.destroyed) return;
    const buf = Buffer.allocUnsafe(5);
    buf.writeUInt8(opcode & 0xff, 0);
    // Support signed values (e.g. negative PPM) via 32-bit two's complement
    buf.writeInt32BE(Math.round(param), 1);
    this.socket.write(buf);
  }

  private handleIncomingData(buf: Buffer): void {
    let data: Uint8Array;
    if (this.pendingCarry && this.pendingCarry.byteLength > 0) {
      const merged = new Uint8Array(this.pendingCarry.byteLength + buf.byteLength);
      merged.set(this.pendingCarry, 0);
      merged.set(buf, this.pendingCarry.byteLength);
      this.pendingCarry = null;
      data = merged;
    } else {
      data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    let off = 0;
    while (data.byteLength - off >= RTL_TCP_CHUNK_BYTES) {
      const slice = new Uint8Array(RTL_TCP_CHUNK_BYTES);
      slice.set(data.subarray(off, off + RTL_TCP_CHUNK_BYTES));
      this.onChunk?.(slice);
      off += RTL_TCP_CHUNK_BYTES;
    }

    if (off < data.byteLength) {
      const rem = new Uint8Array(data.byteLength - off);
      rem.set(data.subarray(off));
      this.pendingCarry = rem;
    }
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    const hz = Math.round(freqHz);
    this.sendCmd(0x01, hz);
    return hz;
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    const sr = Math.round(sampleRateHz);
    this.sendCmd(0x02, sr);
    return sr;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    const g = Math.round(gainTenthsDb);
    this.sendCmd(0x03, 1); // manual tuner gain mode
    this.sendCmd(0x04, g);
    return g;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    this.sendCmd(0x03, enabled ? 0 : 1); // 0 = auto tuner gain, 1 = manual
    this.sendCmd(0x08, enabled ? 1 : 0); // RTL2832U digital AGC
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    this.sendCmd(0x05, Math.round(ppm));
  }

  async setDirectSampling(mode: DirectSamplingMode): Promise<void> {
    this.sendCmd(0x09, mode);
  }

  async setBiasTee(enabled: boolean): Promise<void> {
    this.sendCmd(0x0e, enabled ? 1 : 0);
  }

  async startStreaming(onChunk: IqChunkCallback, onError?: (err: Error) => void): Promise<void> {
    this.onChunk = onChunk;
    this.onError = onError ?? null;
    this.pendingCarry = null;
    this._isStreaming = true;
  }

  async stopStreaming(): Promise<void> {
    this._isStreaming = false;
    this.onChunk = null;
    this.pendingCarry = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    this._isStreaming = false;
    this.onChunk = null;
    this.pendingCarry = null;
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
    if (this.childProc && !this.childProc.killed) {
      try {
        this.childProc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}
