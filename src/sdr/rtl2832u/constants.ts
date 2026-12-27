/**
 * Known RTL2832U USB Vendor/Product IDs for WebUSB device filtering.
 * Covers RTL-SDR Blog V3/V4, Nooelec NESDR, and common DVB-T clones.
 */
export const RTLSDR_USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x0bda, productId: 0x2838 }, // Generic RTL2832U OEM / RTL-SDR Blog V3 & V4 / Nooelec
  { vendorId: 0x0bda, productId: 0x2832 }, // Generic RTL2832U
  { vendorId: 0x0ccd, productId: 0x00a9 }, // Terratec Cinergy T Stick Black
  { vendorId: 0x0ccd, productId: 0x00b3 }, // Terratec NOXON DAB/DAB+
  { vendorId: 0x0ccd, productId: 0x00d7 }, // Terratec Cinergy T Stick+
  { vendorId: 0x1d19, productId: 0x1101 }, // Dexatek DK DVB-T Dongle
  { vendorId: 0x1d19, productId: 0x1102 }, // Dexatek DK DVB-T Dongle (Logilink)
  { vendorId: 0x1d19, productId: 0x1103 }, // Dexatek DK Mini DVB-T Dongle
  { vendorId: 0x1f4d, productId: 0xb803 }, // GTek T803
  { vendorId: 0x1f4d, productId: 0xc803 }, // Lifeview LV5TDeluxe
  { vendorId: 0x1b80, productId: 0xd3a4 }, // Twintech UT-40
];

/** Default RTL2832U crystal oscillator frequency (28.8 MHz TCXO on Blog V3) */
export const DEFAULT_XTAL_FREQ = 28_800_000;

/** Bulk IN endpoint for raw 8-bit I/Q samples (EP1 IN = 0x81 -> endpointNumber 1) */
export const BULK_ENDPOINT_NUMBER = 1;

/** RTL2832U register address blocks */
export const enum Block {
  DEMOD = 0,
  USB = 1,
  SYS = 2,
  TUN = 3,
  ROM = 4,
  IR = 5,
  IIC = 6,
}

/** USB block registers (Block.USB) */
export const enum UsbReg {
  SYSCTL = 0x2000,
  CTRL = 0x2010,
  STAT = 0x2014,
  EPA_CFG = 0x2144,
  EPA_CTL = 0x2148,
  EPA_MAXPKT = 0x2158,
  EPA_MAXPKT_2 = 0x215a,
  EPA_FIFO_CFG = 0x2160,
}

/** SYS block registers (Block.SYS) */
export const enum SysReg {
  DEMOD_CTL = 0x3000,
  GPO = 0x3001,
  GPI = 0x3002,
  GPOE = 0x3003,
  GPD = 0x3004,
  SYSINTE = 0x3005,
  SYSINTS = 0x3006,
  GP_CFG0 = 0x3007,
  GP_CFG1 = 0x3008,
  SYSINTE_1 = 0x3009,
  SYSINTS_1 = 0x300a,
  DEMOD_CTL_1 = 0x300b,
  IR_SUSPEND = 0x300c,
}

/**
 * Default 16-tap anti-aliasing FIR filter coefficients from librtlsdr.
 * First 8 taps are 8-bit signed; last 8 taps are 12-bit signed.
 */
export const DEFAULT_FIR_COEFFS: readonly number[] = [
  -54, -36, -41, -40, -32, -14, 14, 53,
  101, 156, 215, 273, 327, 372, 404, 421,
];

/** I2C addresses for supported/known tuner chips */
export const R820T_I2C_ADDR = 0x34;
export const R828D_I2C_ADDR = 0x74;
export const R82XX_CHECK_ADDR = 0x00;
export const R82XX_CHECK_VAL = 0x69;
export const R82XX_IF_FREQ = 3_570_000;
