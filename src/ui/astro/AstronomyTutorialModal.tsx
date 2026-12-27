import React, { useEffect } from 'react';

interface AstronomyTutorialModalProps {
  open: boolean;
  onClose: () => void;
}

export const AstronomyTutorialModal: React.FC<AstronomyTutorialModalProps> = ({
  open,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="kbd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Radio Astronomy Guide"
      onClick={onClose}
    >
      <div className="kbd-modal astro-guide-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kbd-modal-header">
          <h2>Radio Astronomy Guide — 21 cm Milky Way &amp; Drift Scans</h2>
          <button
            type="button"
            className="btn-tiny"
            onClick={onClose}
            aria-label="Close Radio Astronomy guide"
          >
            Esc ×
          </button>
        </div>

        <div className="astro-guide-body">
          <section className="astro-guide-card">
            <h3>1. Top Plot — Integrated Spectrum (Doppler Velocity)</h3>
            <p>
              Cold neutral hydrogen gas throughout the Milky Way naturally emits a faint radio
              signal at <strong>1420.4058 MHz</strong> (the 21 cm HI line). Because the galaxy is
              rotating, gas in different spiral arms is Doppler-shifted slightly higher or lower in
              frequency:
            </p>
            <ul>
              <li>
                <strong>0 km/s (yellow dashed line)</strong> — hydrogen at rest relative to the
                Local Standard of Rest (<code>V_LSR</code>).
              </li>
              <li>
                <strong>Negative velocity (− km/s, left)</strong> — spiral-arm gas moving{' '}
                <strong>toward</strong> us (blue-shifted above 1420.406 MHz).
              </li>
              <li>
                <strong>Positive velocity (+ km/s, right)</strong> — gas moving{' '}
                <strong>away</strong> from us (red-shifted below 1420.406 MHz).
              </li>
              <li>
                <strong>Vertical axis (ΔdB or ΔK)</strong> — signal brightness above the empty-sky
                thermal noise floor. Notice how the faint grey <strong>Raw Trace</strong> is pure
                static, while linear-power averaging (<code>N</code> frames) pulls the hidden signal
                cleanly out of the noise.
              </li>
            </ul>
          </section>

          <section className="astro-guide-card">
            <h3>2. Bottom Plot — 2D Drift-Scan Image &amp; Colours</h3>
            <p>
              Every time an integration slice completes, the top spectrum is rotated vertically and
              stamped as one colour column on the 2D image. As Earth rotates, the sky drifts past
              your fixed dish, painting a false-color radio map of the Milky Way&apos;s spiral arms:
            </p>
            <ul>
              <li>
                <strong>Left → Right (X-axis)</strong>: Sky sweeping overhead in{' '}
                <strong>Right Ascension (RA)</strong> and <strong>Galactic Longitude (l)</strong>.
              </li>
              <li>
                <strong>Top → Bottom (Y-axis)</strong>: Doppler velocity (<code>−180</code> to{' '}
                <code>+180 km/s</code>). Look for glowing S-shaped arcs as the Galactic plane
                crosses your beam!
              </li>
            </ul>
            <div className="astro-guide-colorbar">
              <div className="astro-guide-gradient" />
              <div className="astro-guide-cb-labels mono">
                <span>Black / Purple (~0 dB): Empty cold sky</span>
                <span>Red / Magenta (+0.5 dB): Faint halo</span>
                <span>Orange / Yellow (+1.0–2.0 dB): Dense spiral arms</span>
              </div>
            </div>
          </section>

          <section className="astro-guide-card">
            <h3>3. Quick Simulator Walkthrough</h3>
            <ol>
              <li>
                Click <strong>▶ Launch Milky Way HI Simulator</strong> (uses <code>900×</code>{' '}
                time-lapse so a full 24-hour sky rotation paints ~96 sharp slices in ~90 seconds).
              </li>
              <li>
                <strong>Try real flat-field calibration</strong>: click{' '}
                <strong>Sky Beam</strong> to switch to <strong>50 Ω Load ON</strong> (blocks the
                sky so only the receiver&apos;s curved filter remains), wait 2 seconds, click{' '}
                <strong>Capture Ref</strong>, then click <strong>50 Ω Load ON</strong> again to
                switch back to <strong>Sky Beam</strong>. Now toggle <strong>Poly Flatten</strong>{' '}
                off — your captured reference flattens the bandpass completely!
              </li>
              <li>
                Click <strong>Auto</strong> beside Min/Max contrast anytime to stretch the image,
                hover any pixel to inspect <code>RA / Gal (l, b) / V_LSR</code>, and click{' '}
                <strong>PNG</strong> or <strong>CSV</strong> to export your scan.
              </li>
            </ol>
          </section>

          <section className="astro-guide-card">
            <h3>4. Going Live with Real Hardware</h3>
            <ul>
              <li>
                <strong>Milky Way 21 cm HI (1420.4 MHz)</strong>: RTL-SDR Blog V3 +{' '}
                <strong>Bias-Tee ON</strong> (RF tab) + filtered LNA (e.g. Nooelec SAWbird+ H1) +
                2.4 GHz Wi-Fi grid dish or DIY 1420 MHz horn. Set <strong>Slice</strong> to{' '}
                <code>30s</code> or <code>60s</code> and leave running overnight.
              </li>
              <li>
                <strong>Sun / Moon Continuum</strong>: Switch preset to{' '}
                <strong>Continuum (Sun / Moon)</strong> with a Ku-band Sky/satellite dish + LNB +
                12–18 V power injector to record thermal transit strips.
              </li>
            </ul>
          </section>
        </div>

        <div className="kbd-modal-footer">
          <span>Tip: Hover over either plot for live velocity, frequency, and Galactic coordinates.</span>
          <span>Press Esc to close</span>
        </div>
      </div>
    </div>
  );
};
