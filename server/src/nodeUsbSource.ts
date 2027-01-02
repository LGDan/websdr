import { RTLSDR_USB_FILTERS } from '../../src/sdr/rtl2832u/constants';
import { WebUsbRtlSdrSource } from '../../src/sdr/rtl2832u/rtlSdrSource';

export interface NodeUsbOpenOptions {
  deviceIndex?: number;
  serial?: string;
}

/**
 * Opens an RTL-SDR dongle in Node.js via the optional `usb` package's W3C WebUSB shim,
 * driving WebSDR's exact native TypeScript RTL2832U + R820T/R820T2 driver with zero
 * external binaries required.
 */
export async function openNodeWebUsbRtlSdr(
  opts: NodeUsbOpenOptions = {},
): Promise<WebUsbRtlSdrSource> {
  let usbMod: { WebUSB: new (config: { allowAllDevices?: boolean; devicesFound?: (devices: USBDevice[]) => Promise<USBDevice | undefined> }) => { getDevices: () => Promise<USBDevice[]> } };
  try {
    usbMod = (await import('usb')) as unknown as typeof usbMod;
  } catch {
    throw new Error(
      'Optional Node package "usb" is not installed. Run "cd server && npm install --omit=dev" or use "--driver rtlsdr".',
    );
  }

  const webusb = new usbMod.WebUSB({ allowAllDevices: true });
  const allDevices = await webusb.getDevices();
  const matching = allDevices.filter((d) =>
    RTLSDR_USB_FILTERS.some(
      (f) =>
        (f.vendorId === undefined || d.vendorId === f.vendorId) &&
        (f.productId === undefined || d.productId === f.productId),
    ),
  );

  if (matching.length === 0) {
    throw new Error(
      'No RTL-SDR USB dongle detected via libusb. Check USB OTG connection, udev permissions, or try "--sim".',
    );
  }

  let chosen: USBDevice | undefined;
  if (opts.serial) {
    chosen = matching.find((d) => d.serialNumber === opts.serial);
    if (!chosen) {
      const avail = matching.map((d, i) => `#${i}:${d.serialNumber || 'no-serial'}`).join(', ');
      throw new Error(`No RTL-SDR matched serial "${opts.serial}". Found: ${avail}`);
    }
  } else {
    const idx = opts.deviceIndex ?? 0;
    chosen = matching[idx];
    if (!chosen) {
      throw new Error(
        `RTL-SDR device index ${idx} out of range (found ${matching.length} device${matching.length === 1 ? '' : 's'}).`,
      );
    }
  }

  try {
    return await WebUsbRtlSdrSource.openDevice(chosen);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/LIBUSB_ERROR_ACCESS|permission|access/i.test(msg)) {
      throw new Error(
        `USB permission denied (${msg}). On Raspberry Pi / Linux, add a udev rule:\n` +
          `  echo 'SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0666"' | sudo tee /etc/udev/rules.d/20-rtlsdr.rules\n` +
          `  sudo udevadm control --reload-rules && sudo udevadm trigger`,
      );
    }
    if (/LIBUSB_ERROR_BUSY|claimInterface|busy/i.test(msg)) {
      throw new Error(
        `RTL-SDR USB interface is busy (${msg}). Blacklist the kernel DVB driver:\n` +
          `  echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/blacklist-rtlsdr.conf && sudo modprobe -r dvb_usb_rtl28xxu`,
      );
    }
    throw err;
  }
}
