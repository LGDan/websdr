import { generateQrMatrix } from '../../src/utils/qrCode';

/**
 * Renders a scannable QR code directly to an SSH / terminal screen using
 * Unicode half-block characters (`▀`, `▄`, `█`, ` `) with a 2-module quiet zone.
 */
export function renderTerminalQr(text: string): string {
  const qr = generateQrMatrix(text);
  const quiet = 2;
  const total = qr.size + quiet * 2;

  const isDark = (r: number, c: number): boolean => {
    const mr = r - quiet;
    const mc = c - quiet;
    if (mr < 0 || mc < 0 || mr >= qr.size || mc >= qr.size) return false;
    return qr.modules[mr * qr.size + mc] === 1;
  };

  // Standard terminals are dark-background with light foreground:
  // invert pixels so quiet-zone + light modules render bright ('█') and dark modules render dark (' '),
  // which phone cameras scan reliably off dark SSH windows!
  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = '  ';
    for (let c = 0; c < total; c++) {
      const topLight = !isDark(r, c);
      const botLight = r + 1 < total ? !isDark(r + 1, c) : true;
      if (topLight && botLight) line += '█';
      else if (topLight && !botLight) line += '▀';
      else if (!topLight && botLight) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
