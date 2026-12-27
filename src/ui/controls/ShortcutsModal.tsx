import React from 'react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutEntry {
  keys: string[];
  label: string;
}

const GROUPS: readonly { title: string; items: readonly ShortcutEntry[] }[] = [
  {
    title: 'Audio & Squelch',
    items: [
      { keys: ['P'], label: 'Play / Stop audio' },
      { keys: ['M'], label: 'Mute / Unmute' },
      { keys: ['[', ']'], label: 'Volume − / + 5%' },
      { keys: ['S'], label: 'Toggle squelch' },
    ],
  },
  {
    title: 'Tuning & Frequency',
    items: [
      { keys: ['←', '→'], label: 'Tune VFO ±10 kHz (Shift: 100k, Alt: 1k)' },
      { keys: ['↑', '↓'], label: 'Step RF center ±100 kHz (Shift: 1 MHz)' },
      { keys: ['C'], label: 'Center RF on current VFO' },
      { keys: ['F'], label: 'Focus frequency MHz input' },
    ],
  },
  {
    title: 'Mode & Bandwidth',
    items: [
      { keys: ['1', '–', '5'], label: 'WFM · NFM · AM · USB · LSB' },
      { keys: [',', '.'], label: 'Narrow / Widen bandwidth' },
    ],
  },
  {
    title: 'Spectrum, Touchpad & View',
    items: [
      { keys: ['Space', 'Drag'], label: 'Hand-pan spectrum & RF center' },
      { keys: ['2-Finger', 'Swipe'], label: 'Touchpad horizontal pan' },
      { keys: ['+', '-', '0'], label: 'Zoom in / out / reset 1× (or Pinch)' },
      { keys: ['A'], label: 'Auto-range waterfall contrast' },
      { keys: ['V'], label: 'Cycle Spectrum → Radar → Packets → Astro' },
    ],
  },
  {
    title: 'Workflow & Tools',
    items: [
      { keys: ['N'], label: 'Pin current VFO to Monitor' },
      { keys: ['L'], label: 'Open Frequency Labels tab' },
      { keys: ['B'], label: 'Quick-save Favourite bookmark' },
      { keys: ['R'], label: 'Start / Save IQ WAV recording' },
      { keys: ['K'], label: 'Toggle Packet Console' },
      { keys: ['Esc'], label: 'Exit Pin / Label mode or close dialog' },
    ],
  },
  {
    title: 'Touchscreen Gestures',
    items: [
      { keys: ['Tap / Drag'], label: 'Tune VFO (or drag passband edges)' },
      { keys: ['Pinch'], label: '2-finger zoom & pan simultaneously' },
      { keys: ['Long-Press'], label: 'Open + Pin / + Label / Tune menu' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="kbd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts and touchpad gestures"
      onClick={onClose}
    >
      <div className="kbd-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kbd-modal-header">
          <h2>Keyboard Shortcuts &amp; Touchpad Gestures</h2>
          <button
            type="button"
            className="btn-tiny"
            onClick={onClose}
            aria-label="Close shortcuts dialog"
          >
            Esc ×
          </button>
        </div>

        <div className="kbd-modal-body">
          {GROUPS.map((g) => (
            <div key={g.title} className="kbd-group">
              <h3>{g.title}</h3>
              {g.items.map((item) => (
                <div key={item.label} className="kbd-row">
                  <span>{item.label}</span>
                  <span className="kbd-keys">
                    {item.keys.map((k, idx) => (
                      <kbd key={`${k}-${idx}`} className="kbd-key">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="kbd-modal-footer">
          <span>Shortcuts automatically pause while typing in text inputs.</span>
          <span>Press ? anytime to toggle</span>
        </div>
      </div>
    </div>
  );
};
