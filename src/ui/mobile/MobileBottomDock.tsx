import React from 'react';
import type { MainViewMode } from '../controls/DeviceBar';

interface MobileBottomDockProps {
  viewMode: MainViewMode;
  controlsOpen: boolean;
  aircraftCount: number;
  packetCount: number;
  dmrActive?: boolean;
  dmrSpeaking?: boolean;
  astroScanning: boolean;
  showAstro?: boolean;
  controlsActiveDot: boolean;
  onSelectView: (mode: MainViewMode) => void;
  onToggleControls: () => void;
}

export const MobileBottomDock: React.FC<MobileBottomDockProps> = ({
  viewMode,
  controlsOpen,
  aircraftCount,
  packetCount,
  dmrActive = false,
  dmrSpeaking = false,
  astroScanning,
  showAstro = false,
  controlsActiveDot,
  onSelectView,
  onToggleControls,
}) => {
  return (
    <nav className="m-bottom-dock-wrap" aria-label="Primary navigation">
      <div className={`m-bottom-dock ${showAstro ? 'cols-6' : 'cols-5'}`}>
        <button
          type="button"
          className={`m-dock-btn ${viewMode === 'spectrum' && !controlsOpen ? 'active' : ''}`}
          onClick={() => onSelectView('spectrum')}
          aria-current={viewMode === 'spectrum' ? 'page' : undefined}
        >
          <span className="m-dock-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 16l4-2 3-7 3 9 3-11 3 10 4-3" />
              <line x1="2" y1="20" x2="22" y2="20" strokeOpacity="0.45" />
            </svg>
          </span>
          <span className="m-dock-label">Spectrum</span>
        </button>

        <button
          type="button"
          className={`m-dock-btn ${viewMode === 'radar' && !controlsOpen ? 'active' : ''}`}
          onClick={() => onSelectView('radar')}
          aria-current={viewMode === 'radar' ? 'page' : undefined}
        >
          <span className="m-dock-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="4" strokeOpacity="0.55" />
              <line x1="12" y1="12" x2="18.5" y2="6.5" />
            </svg>
          </span>
          <span className="m-dock-label">Radar</span>
          {aircraftCount > 0 && (
            <span className="m-dock-badge live">{aircraftCount > 99 ? '99+' : aircraftCount}</span>
          )}
        </button>

        <button
          type="button"
          className={`m-dock-btn ${viewMode === 'packets' && !controlsOpen ? 'active' : ''}`}
          onClick={() => onSelectView('packets')}
          aria-current={viewMode === 'packets' ? 'page' : undefined}
        >
          <span className="m-dock-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <line x1="7" y1="9" x2="17" y2="9" />
              <line x1="7" y1="13" x2="14" y2="13" />
              <line x1="7" y1="17" x2="11" y2="17" />
            </svg>
          </span>
          <span className="m-dock-label">Packets</span>
          {packetCount > 0 && (
            <span className="m-dock-badge">{packetCount > 99 ? '99+' : packetCount}</span>
          )}
        </button>

        <button
          type="button"
          className={`m-dock-btn ${viewMode === 'dmr' && !controlsOpen ? 'active' : ''}`}
          onClick={() => onSelectView('dmr')}
          aria-current={viewMode === 'dmr' ? 'page' : undefined}
        >
          <span className="m-dock-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
              <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
              <circle cx="12" cy="12" r="2" fill="currentColor" />
              <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
              <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
            </svg>
          </span>
          <span className="m-dock-label">DMR</span>
          {(dmrSpeaking || dmrActive) && <span className="m-dock-dot live" />}
        </button>

        {showAstro && (
          <button
            type="button"
            className={`m-dock-btn ${viewMode === 'astronomy' && !controlsOpen ? 'active' : ''}`}
            onClick={() => onSelectView('astronomy')}
            aria-current={viewMode === 'astronomy' ? 'page' : undefined}
          >
            <span className="m-dock-icon" aria-hidden="true">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" />
              </svg>
            </span>
            <span className="m-dock-label">Astro</span>
            {astroScanning && <span className="m-dock-dot live" />}
          </button>
        )}

        <button
          type="button"
          className={`m-dock-btn ${controlsOpen ? 'active controls-open' : ''}`}
          onClick={onToggleControls}
          aria-expanded={controlsOpen}
        >
          <span className="m-dock-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="4" y1="7" x2="20" y2="7" />
              <circle cx="9" cy="7" r="2.2" fill="currentColor" />
              <line x1="4" y1="17" x2="20" y2="17" />
              <circle cx="15" cy="17" r="2.2" fill="currentColor" />
            </svg>
          </span>
          <span className="m-dock-label">Controls</span>
          {controlsActiveDot && <span className="m-dock-dot live" />}
        </button>
      </div>
    </nav>
  );
};
