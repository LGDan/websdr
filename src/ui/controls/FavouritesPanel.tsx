import React, { useMemo, useRef, useState } from 'react';
import {
  exportFavouritesJson,
  formatDefaultFavouriteName,
  parseImportedFavouritesJson,
  type FavouritePreset,
} from '../../sdr/favouritesStore';
import type { MonitorConfig, RadioConfig } from '../../types/sdr';

interface FavouritesPanelProps {
  favourites: readonly FavouritePreset[];
  activeFavouriteId: string | null;
  radio: RadioConfig;
  monitorChannelCount: number;
  monitorConfig: MonitorConfig;
  onSaveCurrent: (name: string, includeMonitor: boolean) => void;
  onRecallFavourite: (fav: FavouritePreset) => void;
  onRenameFavourite: (id: string, newName: string) => void;
  onOverwriteFavourite: (id: string, includeMonitor: boolean) => void;
  onDeleteFavourite: (id: string) => void;
  onImportFavourites: (presets: FavouritePreset[]) => {
    addedCount: number;
    updatedCount: number;
  };
}

function formatFreqMhz(hz: number): string {
  const mhz = hz / 1_000_000;
  // Show 3 decimals when aligned to 1 kHz, 4 decimals otherwise
  return Math.abs(hz % 1_000) < 50 ? mhz.toFixed(3) : mhz.toFixed(4);
}

function formatBandwidth(hz: number): string {
  if (hz >= 1_000) {
    const khz = hz / 1_000;
    return Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function summarizeNoise(noise: FavouritePreset['noise']): string | null {
  const tags: string[] = [];
  if (noise.denoiseEngine === 'mmse') tags.push('MMSE');
  else if (noise.denoiseEngine === 'rnnoise') tags.push('RNNoise');
  if (noise.voiceEqEnabled) tags.push('EQ');
  if (noise.noiseBlankerEnabled) tags.push('NB');
  if (noise.autoNotchEnabled) tags.push('Notch');
  if (tags.length === 0) return null;
  const joined = tags.join('+');
  return noise.clarityBypass ? `${joined} (off)` : joined;
}

export const FavouritesPanel: React.FC<FavouritesPanelProps> = ({
  favourites,
  activeFavouriteId,
  radio,
  monitorChannelCount,
  monitorConfig,
  onSaveCurrent,
  onRecallFavourite,
  onRenameFavourite,
  onOverwriteFavourite,
  onDeleteFavourite,
  onImportFavourites,
}) => {
  const [newName, setNewName] = useState('');
  const [includeMonitor, setIncludeMonitor] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const defaultName = useMemo(() => formatDefaultFavouriteName(radio), [radio]);

  const currentNoiseSummary = useMemo(
    () =>
      summarizeNoise({
        clarityBypass: radio.clarityBypass,
        noiseBlankerEnabled: radio.noiseBlankerEnabled,
        noiseBlankerThreshold: radio.noiseBlankerThreshold,
        autoNotchEnabled: radio.autoNotchEnabled,
        voiceEqEnabled: radio.voiceEqEnabled,
        voiceEqPresenceDb: radio.voiceEqPresenceDb,
        denoiseEngine: radio.denoiseEngine,
        denoiseStrength: radio.denoiseStrength,
        denoiseMix: radio.denoiseMix,
      }),
    [radio],
  );

  const filteredFavourites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return favourites;
    return favourites.filter((fav) => {
      const mhz = formatFreqMhz(fav.tunedFreqHz);
      return (
        fav.name.toLowerCase().includes(q) ||
        fav.mode.toLowerCase().includes(q) ||
        mhz.includes(q)
      );
    });
  }, [favourites, searchQuery]);

  const handleSave = () => {
    onSaveCurrent(newName, includeMonitor);
    const savedLabel = newName.trim() || defaultName;
    setNewName('');
    setFeedback({ kind: 'ok', text: `Saved "${savedLabel}".` });
  };

  const startRename = (fav: FavouritePreset) => {
    setEditingId(fav.id);
    setEditingName(fav.name);
  };

  const commitRename = (id: string) => {
    const trimmed = editingName.trim();
    if (trimmed.length > 0) {
      onRenameFavourite(id, trimmed);
    }
    setEditingId(null);
    setEditingName('');
  };

  const handleExport = () => {
    if (favourites.length === 0) {
      setFeedback({ kind: 'err', text: 'No favourites to export yet.' });
      return;
    }
    try {
      const json = exportFavouritesJson(favourites);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = url;
      a.download = `websdr-favourites-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        kind: 'ok',
        text: `Exported ${favourites.length} favourite${favourites.length === 1 ? '' : 's'} to JSON.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export favourites.',
      });
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const { presets, skipped } = parseImportedFavouritesJson(text);
      const { addedCount, updatedCount } = onImportFavourites(presets);
      const parts: string[] = [];
      if (addedCount > 0) parts.push(`${addedCount} added`);
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      setFeedback({
        kind: 'ok',
        text: `Imported favourites: ${parts.join(', ') || 'no changes'}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not parse favourites JSON file.',
      });
    }
  };

  const tunedFreqHz = radio.centerFreqHz + radio.vfoOffsetHz;

  return (
    <section className="control-card fav-card">
      <div className="card-header">
        <h3>Favourites</h3>
        <div className="header-actions">
          <button
            className="btn-tiny"
            onClick={handleExport}
            disabled={favourites.length === 0}
            title="Export all favourites to a shareable JSON file"
          >
            Export
          </button>
          <button
            className="btn-tiny"
            onClick={() => fileInputRef.current?.click()}
            title="Import favourites from a JSON file"
          >
            Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Save current radio setup */}
      <div className="fav-save-box">
        <div className="fav-save-row">
          <input
            className="fav-name-input"
            type="text"
            value={newName}
            maxLength={80}
            placeholder={defaultName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSave();
            }}
            aria-label="Favourite name"
          />
          <button
            className="btn-tiny btn-fav-save"
            onClick={handleSave}
            title="Save current frequency, mode, bandwidth, squelch, noise filter, and monitor settings"
          >
            ★ Save
          </button>
        </div>

        <div className="fav-save-meta">
          <label
            className="checkbox-label"
            title="Store current Auto-Monitor threshold, hang time, and pinned channels inside this favourite"
          >
            <input
              type="checkbox"
              checked={includeMonitor}
              onChange={(e) => setIncludeMonitor(e.target.checked)}
            />
            <span>
              Include Monitor ({monitorChannelCount} ch{monitorConfig.enabled ? ', ON' : ''})
            </span>
          </label>
        </div>

        <div className="fav-snapshot-preview mono">
          {formatFreqMhz(tunedFreqHz)} MHz · {radio.mode} · {formatBandwidth(radio.bandwidthHz)}
          {radio.squelchEnabled ? ` · SQ ${radio.squelchDb}dB` : ''}
          {currentNoiseSummary ? ` · ${currentNoiseSummary}` : ''}
        </div>
      </div>

      {feedback && (
        <div className={`fav-feedback ${feedback.kind === 'err' ? 'is-error' : 'is-ok'}`}>
          <span>{feedback.text}</span>
          <button
            className="fav-feedback-close"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
          >
            ×
          </button>
        </div>
      )}

      {favourites.length >= 4 && (
        <input
          className="fav-search-input"
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter by name, frequency, or mode…"
          aria-label="Filter favourites"
        />
      )}

      {favourites.length === 0 ? (
        <p className="monitor-empty">
          Save your current frequency, mode, bandwidth, squelch, noise filter, and monitor setup
          here — or <strong>Import</strong> a shared JSON file.
        </p>
      ) : filteredFavourites.length === 0 ? (
        <p className="monitor-empty">No favourites match “{searchQuery}”.</p>
      ) : (
        <div className="fav-list">
          {filteredFavourites.map((fav) => {
            const isActive = fav.id === activeFavouriteId;
            const isEditing = fav.id === editingId;
            const noiseLabel = summarizeNoise(fav.noise);

            return (
              <div key={fav.id} className={`fav-item ${isActive ? 'active' : ''}`}>
                <div className="fav-item-top">
                  {isEditing ? (
                    <div className="fav-rename-row">
                      <input
                        className="fav-rename-input"
                        type="text"
                        value={editingName}
                        maxLength={80}
                        autoFocus
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(fav.id);
                          else if (e.key === 'Escape') {
                            setEditingId(null);
                            setEditingName('');
                          }
                        }}
                        aria-label="Rename favourite"
                      />
                      <button
                        className="btn-tiny btn-fav-save"
                        onClick={() => commitRename(fav.id)}
                        title="Save new name"
                      >
                        OK
                      </button>
                      <button
                        className="btn-tiny"
                        onClick={() => {
                          setEditingId(null);
                          setEditingName('');
                        }}
                        title="Cancel rename"
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        className="fav-title-btn"
                        onClick={() => onRecallFavourite(fav)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startRename(fav);
                        }}
                        title="Click to tune & apply all saved settings (double-click to rename)"
                      >
                        {isActive && <span className="fav-star-active">★</span>}
                        <span className="fav-title-text">{fav.name}</span>
                      </button>
                      <div className="fav-item-actions">
                        <button
                          className="fav-icon-btn"
                          onClick={() => startRename(fav)}
                          title="Rename favourite"
                          aria-label={`Rename ${fav.name}`}
                        >
                          ✎
                        </button>
                        <button
                          className="fav-icon-btn"
                          onClick={() => {
                            onOverwriteFavourite(fav.id, includeMonitor);
                            setFeedback({
                              kind: 'ok',
                              text: `Updated "${fav.name}" with current settings.`,
                            });
                          }}
                          title="Update this favourite with current live settings"
                          aria-label={`Update ${fav.name}`}
                        >
                          ↻
                        </button>
                        <button
                          className="fav-icon-btn danger"
                          onClick={() => onDeleteFavourite(fav.id)}
                          title="Delete favourite"
                          aria-label={`Delete ${fav.name}`}
                        >
                          ×
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  className="fav-pills"
                  onClick={() => onRecallFavourite(fav)}
                  title="Recall this favourite"
                >
                  <span className="fav-pill freq mono">{formatFreqMhz(fav.tunedFreqHz)} MHz</span>
                  <span className="fav-pill mode mono">
                    {fav.mode} · {formatBandwidth(fav.bandwidthHz)}
                  </span>
                  {fav.squelch.enabled && (
                    <span className="fav-pill mono">SQ {fav.squelch.thresholdDb}dB</span>
                  )}
                  {noiseLabel && <span className="fav-pill noise">{noiseLabel}</span>}
                  {fav.monitor && (
                    <span className={`fav-pill monitor ${fav.monitor.config.enabled ? 'on' : ''}`}>
                      Mon {fav.monitor.channels.length}ch
                      {fav.monitor.config.enabled ? ' ON' : ''}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
