import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVICE_NAME = 'websdr-server';
const SERVICE_PATH = `/etc/systemd/system/${SERVICE_NAME}.service`;
const UDEV_RULE_PATH = '/etc/udev/rules.d/20-rtlsdr.rules';
const BLACKLIST_PATH = '/etc/modprobe.d/blacklist-rtlsdr.conf';

const UDEV_RULES_CONTENT = `# Managed by WebSDR CLI Server (--install)
SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0666"
SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2832", MODE="0666"
`;

const BLACKLIST_CONTENT = `# Managed by WebSDR CLI Server (--install)
blacklist dvb_usb_rtl28xxu
blacklist rtl2832
blacklist rtl2830
`;

function resolveUserHome(username: string): string {
  try {
    const passwd = fs.readFileSync('/etc/passwd', 'utf8');
    for (const line of passwd.split('\n')) {
      const parts = line.split(':');
      if (parts[0] === username && parts[5]) {
        return parts[5];
      }
    }
  } catch {
    // fallback below
  }
  return username === 'root' ? '/root' : `/home/${username}`;
}

function resolveRepoPaths(): { repoRoot: string; runScript: string } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Bundled at server/dist/websdr-server.mjs -> repoRoot is two levels up
  const parent = path.basename(here);
  const serverDir = parent === 'dist' || parent === 'src' ? path.resolve(here, '..') : here;
  const repoRoot = path.resolve(serverDir, '..');
  const runScript = path.join(serverDir, 'run.mjs');
  return { repoRoot, runScript };
}

function runCmd(bin: string, args: string[], ignoreError = false): void {
  try {
    execFileSync(bin, args, { stdio: 'inherit' });
  } catch (err) {
    if (!ignoreError) throw err;
  }
}

function quoteSystemdArg(arg: string): string {
  return /[\s"'\\]/.test(arg) ? `"${arg.replace(/(["\\])/g, '\\$1')}"` : arg;
}

/**
 * Strips installer-only flags from raw CLI argv so any RF/room flags passed alongside
 * `--install` (e.g. `--encoding 6 --gain 28 --room attic-pi`) are baked into the systemd unit.
 */
function buildServiceRuntimeArgs(rawArgv: string[], defaultKeyFile: string): string[] {
  const out: string[] = [];
  let hasQuiet = false;
  let hasKeyFile = false;

  for (let i = 0; i < rawArgv.length; i++) {
    const a = rawArgv[i];
    if (
      a === '--install' ||
      a === '--uninstall' ||
      a === '--no-udev' ||
      a === '--purge-udev'
    ) {
      continue;
    }
    if (a === '--service-user') {
      i++; // skip value
      continue;
    }
    if (a === '--quiet') hasQuiet = true;
    if (a === '--key-file') hasKeyFile = true;
    out.push(a);
  }

  if (!hasKeyFile) {
    out.push('--key-file', defaultKeyFile);
  }
  if (!hasQuiet) {
    out.push('--quiet');
  }
  return out;
}

export function installSystemdService(opts: {
  rawArgv: string[];
  serviceUser?: string;
  skipUdev?: boolean;
}): void {
  if (process.platform !== 'linux') {
    throw new Error(
      `--install configures a Linux systemd service, but this machine is "${process.platform}".`,
    );
  }
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const { runScript } = resolveRepoPaths();
    const argsStr = opts.rawArgv.map(quoteSystemdArg).join(' ');
    throw new Error(
      `Root privileges are required to install the systemd service and USB rules.\n` +
        `Run:\n  sudo ${process.execPath} ${runScript} ${argsStr}`,
    );
  }

  const { repoRoot, runScript } = resolveRepoPaths();
  // Ensure server/dist isn't left root-owned if run.mjs auto-built under sudo
  const sudoUid = Number.parseInt(process.env.SUDO_UID ?? '', 10);
  const sudoGid = Number.parseInt(process.env.SUDO_GID ?? '', 10);
  if (Number.isFinite(sudoUid) && Number.isFinite(sudoGid)) {
    const distDir = path.join(repoRoot, 'server', 'dist');
    const distFile = path.join(distDir, 'websdr-server.mjs');
    try {
      if (fs.existsSync(distDir)) fs.chownSync(distDir, sudoUid, sudoGid);
      if (fs.existsSync(distFile)) fs.chownSync(distFile, sudoUid, sudoGid);
    } catch {
      // ignore if filesystem doesn't support chown
    }
  }
  const serviceUser =
    opts.serviceUser?.trim() ||
    process.env.SUDO_USER ||
    os.userInfo().username ||
    'pi';
  const userHome = resolveUserHome(serviceUser);
  const defaultKeyFile = path.join(userHome, '.websdr-server-keys.json');
  const runtimeArgs = buildServiceRuntimeArgs(opts.rawArgv, defaultKeyFile);

  if (!opts.skipUdev) {
    console.log(`Installing RTL-SDR udev rules → ${UDEV_RULE_PATH}`);
    fs.mkdirSync(path.dirname(UDEV_RULE_PATH), { recursive: true });
    fs.writeFileSync(UDEV_RULE_PATH, UDEV_RULES_CONTENT, { mode: 0o644 });

    console.log(`Blacklisting DVB-T kernel module → ${BLACKLIST_PATH}`);
    fs.mkdirSync(path.dirname(BLACKLIST_PATH), { recursive: true });
    fs.writeFileSync(BLACKLIST_PATH, BLACKLIST_CONTENT, { mode: 0o644 });

    runCmd('udevadm', ['control', '--reload-rules'], true);
    runCmd('udevadm', ['trigger'], true);
    runCmd('modprobe', ['-r', 'dvb_usb_rtl28xxu'], true);
  }

  const execParts = [process.execPath, runScript, ...runtimeArgs].map(quoteSystemdArg);
  const unitContent = `[Unit]
Description=WebSDR Headless WebRTC RTL-SDR Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${serviceUser}
WorkingDirectory=${repoRoot}
ExecStart=${execParts.join(' ')}
Restart=always
RestartSec=4
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
`;

  console.log(`Writing systemd unit → ${SERVICE_PATH}`);
  fs.writeFileSync(SERVICE_PATH, unitContent, { mode: 0o644 });

  console.log('Enabling and starting systemd service…');
  runCmd('systemctl', ['daemon-reload']);
  runCmd('systemctl', ['enable', '--now', SERVICE_NAME]);

  console.log('');
  console.log('====================================================================');
  console.log(`  ✓ ${SERVICE_NAME} installed and started!`);
  console.log('====================================================================');
  console.log(`  Unit File : ${SERVICE_PATH}`);
  console.log(`  Run User  : ${serviceUser}`);
  console.log(`  ExecStart : ${execParts.join(' ')}`);
  console.log(`  Logs      : journalctl -u ${SERVICE_NAME} -f`);
  console.log(`  Status    : systemctl status ${SERVICE_NAME}`);
  console.log(`  Remove    : sudo ${process.execPath} ${runScript} --uninstall`);
  console.log('====================================================================');
  console.log('');
}

export function uninstallSystemdService(opts: { purgeUdev?: boolean } = {}): void {
  if (process.platform !== 'linux') {
    throw new Error(
      `--uninstall removes the Linux systemd service, but this machine is "${process.platform}".`,
    );
  }
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const { runScript } = resolveRepoPaths();
    const extra = opts.purgeUdev ? ' --purge-udev' : '';
    throw new Error(
      `Root privileges are required to remove the systemd service.\n` +
        `Run:\n  sudo ${process.execPath} ${runScript} --uninstall${extra}`,
    );
  }

  console.log(`Stopping and disabling ${SERVICE_NAME}…`);
  runCmd('systemctl', ['disable', '--now', SERVICE_NAME], true);

  if (fs.existsSync(SERVICE_PATH)) {
    fs.unlinkSync(SERVICE_PATH);
    console.log(`Removed ${SERVICE_PATH}`);
  } else {
    console.log(`Service file not present (${SERVICE_PATH})`);
  }

  runCmd('systemctl', ['daemon-reload'], true);
  runCmd('systemctl', ['reset-failed', SERVICE_NAME], true);

  if (opts.purgeUdev) {
    for (const p of [UDEV_RULE_PATH, BLACKLIST_PATH]) {
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
        console.log(`Removed ${p}`);
      }
    }
    runCmd('udevadm', ['control', '--reload-rules'], true);
    runCmd('udevadm', ['trigger'], true);
  }

  console.log('');
  console.log(`✓ ${SERVICE_NAME} service removed.`);
  if (!opts.purgeUdev) {
    console.log(
      '  (Kept RTL-SDR udev/modprobe rules so manual runs still work — pass --purge-udev to remove them too.)',
    );
  }
  console.log('');
}
