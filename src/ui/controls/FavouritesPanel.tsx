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
  isMobile?: boolean;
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
  isMobile = false,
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
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);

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
    return favourites.filter((fav) => {
      if (modeFilter !== 'all' && fav.mode !== modeFilter) return false;
      if (!q) return true;
      const mhz = formatFreqMhz(fav.tunedFreqHz);
      return (
        fav.name.toLowerCase().includes(q) ||
        fav.mode.toLowerCase().includes(q) ||
        mhz.includes(q)
      );
    });
  }, [favourites, searchQuery, modeFilter]);

  const activeFavFilterCount =
    (searchQuery.trim().length > 0 ? 1 : 0) + (modeFilter !== 'all' ? 1 : 0);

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

  if (isMobile) {
    const editingFav = editingId ? favourites.find((f) => f.id === editingId) ?? null : null;
    return (
      <div className="m-sheet-list-shell">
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

        {activeFavFilterCount > 0 && (
          <div className="m-pkt-active-filters" style={{ padding: '0 0 6px' }}>
            {modeFilter !== 'all' && (
              <button
                type="button"
                className="m-active-filter-chip"
                onClick={() => setModeFilter('all')}
              >
                {modeFilter} ×
              </button>
            )}
            {searchQuery.trim().length > 0 && (
              <button
                type="button"
                className="m-active-filter-chip"
                onClick={() => setSearchQuery('')}
              >
                &ldquo;{searchQuery.trim()}&rdquo; ×
              </button>
            )}
          </div>
        )}

        {feedback && (
          <div className={`m-alias-status-banner ${feedback.kind === 'err' ? 'err' : ''}`} style={{ margin: '0 0 8px' }}>
            <span>{feedback.text}</span>
            <button
              type="button"
              className="m-error-close"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss message"
            >
              ✕
            </button>
          </div>
        )}

        {favourites.length === 0 ? (
          <div className="packet-empty">
            No saved favourites yet. Tap <strong>+ Save Current</strong> below to bookmark your
            current frequency, mode, bandwidth, squelch &amp; monitor setup.
          </div>
        ) : filteredFavourites.length === 0 ? (
          <div className="packet-empty">No favourites match the current filter.</div>
        ) : (
          <div className="m-compact-list">
            {filteredFavourites.map((fav) => {
              const isActive = fav.id === activeFavouriteId;
              const noiseLabel = summarizeNoise(fav.noise);
              const metaParts = [formatBandwidth(fav.bandwidthHz)];
              if (fav.squelch.enabled) metaParts.push(`SQ ${fav.squelch.thresholdDb}dB`);
              if (noiseLabel) metaParts.push(noiseLabel);
              if (fav.monitor) metaParts.push(`Mon ${fav.monitor.channels.length}ch`);
              return (
                <div
                  key={fav.id}
                  className={`m-compact-row m-fav-row ${isActive ? 'active' : ''}`}
                  onClick={() => onRecallFavourite(fav)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onRecallFavourite(fav);
                    }
                  }}
                >
                  <div className="m-compact-row-main">
                    <div className="m-compact-row-top">
                      <span className="m-compact-name">{fav.name}</span>
                      <span className="m-compact-pill">{fav.mode}</span>
                      <span className="m-compact-freq mono">
                        {formatFreqMhz(fav.tunedFreqHz)}
                      </span>
                    </div>
                    <div className="m-compact-sub mono">{metaParts.join(' · ')}</div>
                  </div>
                  <div
                    className="m-compact-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="m-compact-ico-btn"
                      aria-label={`Edit ${fav.name}`}
                      onClick={() => {
                        setEditingId(fav.id);
                        setEditingName(fav.name);
                        setMobileAddOpen(true);
                      }}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="m-compact-ico-btn danger"
                      aria-label={`Delete ${fav.name}`}
                      onClick={() => onDeleteFavourite(fav.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Separate Floating Filter & Add Favourite Buttons */}
        <div className="m-sheet-fab-row">
          <button
            type="button"
            className={`m-alias-filter-fab ${activeFavFilterCount > 0 ? 'has-active' : ''}`}
            onClick={() => setMobileFilterOpen(true)}
          >
            <span>⚡ Filter</span>
            {activeFavFilterCount > 0 && (
              <span className="m-pkt-filter-badge">{activeFavFilterCount}</span>
            )}
          </button>
          <button
            type="button"
            className="m-alias-add-fab"
            onClick={() => {
              setEditingId(null);
              setNewName('');
              setMobileAddOpen(true);
            }}
          >
            ★ Save Current
          </button>
        </div>

        {/* Mobile Favourites Filter & Import/Export Sheet */}
        {mobileFilterOpen && (
          <div
            className="m-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Filter favourites"
            onClick={() => setMobileFilterOpen(false)}
          >
            <div className="m-filter-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="m-sheet-grabber-row">
                <span className="m-sheet-grabber" />
              </div>
              <div className="m-modal-header">
                <h2>Filter Favourites</h2>
                <div className="m-filter-head-actions">
                  <button
                    type="button"
                    className="m-pill-done-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setModeFilter('all');
                    }}
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    className="m-pill-apply-btn"
                    onClick={() => setMobileFilterOpen(false)}
                  >
                    Apply
                  </button>
                </div>
              </div>

              <input
                type="text"
                className="m-filter-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, MHz, or mode…"
                aria-label="Filter favourites"
              />

              <div className="m-card-eyebrow">MODULATION MODE</div>
              <div className="m-region-grid">
                {['all', 'WFM', 'NFM', 'AM', 'USB', 'LSB'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`m-seg-pill ${modeFilter === m ? 'active' : ''}`}
                    onClick={() => setModeFilter(m)}
                  >
                    {m === 'all' ? `All (${favourites.length})` : m}
                  </button>
                ))}
              </div>

              <div className="m-card-eyebrow" style={{ marginTop: 6 }}>
                BACKUP &amp; SHARE
              </div>
              <div className="m-alias-io-row">
                <button
                  type="button"
                  className="m-btn secondary"
                  onClick={() => {
                    setMobileFilterOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  Import JSON
                </button>
                <button
                  type="button"
                  className="m-btn secondary"
                  disabled={favourites.length === 0}
                  onClick={handleExport}
                >
                  Export JSON
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Mobile Save Current / Edit Favourite Sheet */}
        {mobileAddOpen && (
          <div
            className="m-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={editingFav ? 'Edit favourite' : 'Save favourite'}
            onClick={() => setMobileAddOpen(false)}
          >
            <form
              className="m-filter-sheet"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault();
                if (editingFav) {
                  commitRename(editingFav.id);
                  setFeedback({ kind: 'ok', text: `Updated "${editingName.trim() || editingFav.name}".` });
                } else {
                  handleSave();
                }
                setMobileAddOpen(false);
              }}
            >
              <div className="m-sheet-grabber-row">
                <span className="m-sheet-grabber" />
              </div>
              <div className="m-modal-header">
                <h2>{editingFav ? 'Edit Favourite' : 'Save Current Setup'}</h2>
                <button
                  type="button"
                  className="m-pill-done-btn"
                  onClick={() => setMobileAddOpen(false)}
                >
                  Cancel
                </button>
              </div>

              <div className="m-card-eyebrow">NAME</div>
              <input
                type="text"
                className="m-filter-search-input"
                maxLength={80}
                value={editingFav ? editingName : newName}
                placeholder={editingFav ? editingFav.name : defaultName}
                onChange={(e) =>
                  editingFav ? setEditingName(e.target.value) : setNewName(e.target.value)
                }
                autoFocus
              />

              <div className="m-card-eyebrow">CURRENT RADIO SNAPSHOT</div>
              <div className="fav-snapshot-preview mono" style={{ fontSize: 11.5 }}>
                {formatFreqMhz(tunedFreqHz)} MHz · {radio.mode} · {formatBandwidth(radio.bandwidthHz)}
                {radio.squelchEnabled ? ` · SQ ${radio.squelchDb}dB` : ''}
                {currentNoiseSummary ? ` · ${currentNoiseSummary}` : ''}
              </div>

              <label className="m-device-toggle-row" style={{ borderBottom: 'none' }}>
                <span className="m-device-toggle-title">
                  Include Monitor ({monitorChannelCount} ch{monitorConfig.enabled ? ', ON' : ''})
                </span>
                <input
                  type="checkbox"
                  checked={includeMonitor}
                  onChange={(e) => setIncludeMonitor(e.target.checked)}
                />
              </label>

              {editingFav && (
                <button
                  type="button"
                  className="m-btn secondary"
                  onClick={() => {
                    onOverwriteFavourite(editingFav.id, includeMonitor);
                    setFeedback({ kind: 'ok', text: `Updated RF settings for "${editingFav.name}".` });
                    setMobileAddOpen(false);
                  }}
                >
                  Overwrite RF Settings with Current VFO
                </button>
              )}

              <button type="submit" className="m-keypad-tune-cta">
                {editingFav ? 'Save Changes' : '★ Save Favourite'}
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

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
