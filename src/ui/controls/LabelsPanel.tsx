import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import {
  exportLabelsJson,
  formatDefaultLabelName,
  getCategoryMeta,
  LABEL_CATEGORIES,
  LABEL_COLOR_LIST,
  LABEL_COLOR_PALETTES,
  parseImportedLabelsJson,
  type FrequencyLabel,
  type LabelCategory,
  type LabelColor,
} from '../../sdr/labelsStore';

interface LabelsPanelProps {
  labels: readonly FrequencyLabel[];
  showLabelsOnFft: boolean;
  labelMode: boolean;
  vfoFreqHz: number;
  vfoBandwidthHz: number;
  spanMinHz: number;
  spanMaxHz: number;
  autoEditLabelId: string | null;
  isMobile?: boolean;
  onClearAutoEdit: () => void;
  onToggleShowOnFft: (show: boolean) => void;
  onToggleLabelMode: () => void;
  onAddLabel: (input: {
    name: string;
    freqHz: number;
    bandwidthHz?: number;
    notes: string;
    category: LabelCategory;
    color: LabelColor;
  }) => void;
  onUpdateLabel: (
    id: string,
    partial: Partial<Omit<FrequencyLabel, 'id' | 'createdAtMs'>>,
  ) => void;
  onDeleteLabel: (id: string) => void;
  onBulkSetVisible: (ids: readonly string[], visible: boolean) => void;
  onInspectFrequency: (freqHz: number) => void;
  onHighlightLabel: (id: string | null) => void;
  onImportLabels: (labels: FrequencyLabel[]) => {
    addedCount: number;
    updatedCount: number;
  };
}

function formatFreqMhz(hz: number): string {
  const mhz = hz / 1_000_000;
  return Math.abs(hz % 1_000) < 50 ? mhz.toFixed(3) : mhz.toFixed(4);
}

function formatBwKhz(hz: number): string {
  const khz = hz / 1_000;
  return Math.abs(khz - Math.round(khz)) < 0.05 ? `${Math.round(khz)} kHz` : `${khz.toFixed(1)} kHz`;
}

function parseFreqMhzInput(raw: string): number | null {
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num < 0.1 || num > 2200) return null;
  return Math.round(num * 1_000_000);
}

function parseBwKhzInput(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.round(num * 1_000);
}

export const LabelsPanel: React.FC<LabelsPanelProps> = ({
  labels,
  showLabelsOnFft,
  labelMode,
  vfoFreqHz,
  vfoBandwidthHz,
  spanMinHz,
  spanMaxHz,
  autoEditLabelId,
  isMobile = false,
  onClearAutoEdit,
  onToggleShowOnFft,
  onToggleLabelMode,
  onAddLabel,
  onUpdateLabel,
  onDeleteLabel,
  onBulkSetVisible,
  onInspectFrequency,
  onHighlightLabel,
  onImportLabels,
}) => {
  // Quick-add form state
  const [name, setName] = useState('');
  const [freqMhzText, setFreqMhzText] = useState(() => (vfoFreqHz / 1_000_000).toFixed(4));
  const [freqTouched, setFreqTouched] = useState(false);
  const [bwKhzText, setBwKhzText] = useState('');
  const [notes, setNotes] = useState('');
  const [category, setCategory] = useState<LabelCategory>('voice');
  const [color, setColor] = useState<LabelColor>('emerald');

  // Filtering & scope
  const [scope, setScope] = useState<'all' | 'inSpan'>('all');
  const [categoryFilter, setCategoryFilter] = useState<LabelCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Inline editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editFreqMhz, setEditFreqMhz] = useState('');
  const [editBwKhz, setEditBwKhz] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editCategory, setEditCategory] = useState<LabelCategory>('other');
  const [editColor, setEditColor] = useState<LabelColor>('cyan');

  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Follow live VFO frequency in the add form unless the user manually typed a custom frequency
  useEffect(() => {
    if (!freqTouched) {
      setFreqMhzText((vfoFreqHz / 1_000_000).toFixed(4));
    }
  }, [vfoFreqHz, freqTouched]);

  // Auto-open inline editor when a new label is dropped via Label-on-Click
  useEffect(() => {
    if (!autoEditLabelId) return;
    const target = labels.find((l) => l.id === autoEditLabelId);
    if (target) {
      setEditingId(target.id);
      setEditName(target.name);
      setEditFreqMhz((target.freqHz / 1_000_000).toFixed(4));
      setEditBwKhz(target.bandwidthHz ? String(Number((target.bandwidthHz / 1000).toFixed(2))) : '');
      setEditNotes(target.notes);
      setEditCategory(target.category);
      setEditColor(target.color);
      if (isMobile) setMobileAddOpen(true);
    }
    onClearAutoEdit();
  }, [autoEditLabelId, labels, onClearAutoEdit, isMobile]);

  const isInSpan = (lbl: FrequencyLabel): boolean => {
    const halfBw = lbl.bandwidthHz ? lbl.bandwidthHz * 0.5 : 0;
    return lbl.freqHz + halfBw >= spanMinHz && lbl.freqHz - halfBw <= spanMaxHz;
  };

  const inSpanCount = useMemo(
    () => labels.filter((l) => isInSpan(l)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labels, spanMinHz, spanMaxHz],
  );

  const filteredLabels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return labels.filter((lbl) => {
      if (scope === 'inSpan' && !isInSpan(lbl)) return false;
      if (categoryFilter !== 'all' && lbl.category !== categoryFilter) return false;
      if (!q) return true;
      const mhz = formatFreqMhz(lbl.freqHz);
      const cat = getCategoryMeta(lbl.category).label.toLowerCase();
      return (
        lbl.name.toLowerCase().includes(q) ||
        lbl.notes.toLowerCase().includes(q) ||
        mhz.includes(q) ||
        cat.includes(q)
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labels, scope, categoryFilter, searchQuery, spanMinHz, spanMaxHz]);

  const allFilteredVisible =
    filteredLabels.length > 0 && filteredLabels.every((l) => l.visible);

  const handleAdd = () => {
    const parsedFreq = parseFreqMhzInput(freqMhzText);
    if (parsedFreq === null) {
      setFeedback({ kind: 'err', text: 'Enter a valid frequency in MHz (0.1 – 2200).' });
      return;
    }
    const bwHz = parseBwKhzInput(bwKhzText);
    const displayName = name.trim() || formatDefaultLabelName(parsedFreq);
    onAddLabel({
      name: displayName,
      freqHz: parsedFreq,
      bandwidthHz: bwHz,
      notes: notes.trim(),
      category,
      color,
    });
    setName('');
    setNotes('');
    setBwKhzText('');
    setFreqTouched(false);
    setFeedback({ kind: 'ok', text: `Added label "${displayName}".` });
  };

  const startEdit = (lbl: FrequencyLabel) => {
    setEditingId(lbl.id);
    setEditName(lbl.name);
    setEditFreqMhz((lbl.freqHz / 1_000_000).toFixed(4));
    setEditBwKhz(lbl.bandwidthHz ? String(Number((lbl.bandwidthHz / 1000).toFixed(2))) : '');
    setEditNotes(lbl.notes);
    setEditCategory(lbl.category);
    setEditColor(lbl.color);
  };

  const commitEdit = (id: string) => {
    const parsedFreq = parseFreqMhzInput(editFreqMhz);
    if (parsedFreq === null) {
      setFeedback({ kind: 'err', text: 'Invalid frequency in MHz.' });
      return;
    }
    const bwHz = parseBwKhzInput(editBwKhz);
    onUpdateLabel(id, {
      name: editName.trim() || formatDefaultLabelName(parsedFreq),
      freqHz: parsedFreq,
      bandwidthHz: bwHz,
      notes: editNotes.trim(),
      category: editCategory,
      color: editColor,
    });
    setEditingId(null);
  };

  const handleExport = () => {
    if (labels.length === 0) {
      setFeedback({ kind: 'err', text: 'No labels to export yet.' });
      return;
    }
    try {
      const json = exportLabelsJson(labels);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = url;
      a.download = `websdr-labels-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        kind: 'ok',
        text: `Exported ${labels.length} label${labels.length === 1 ? '' : 's'} to JSON.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export labels.',
      });
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const { labels: imported, skipped } = parseImportedLabelsJson(text);
      const { addedCount, updatedCount } = onImportLabels(imported);
      const parts: string[] = [];
      if (addedCount > 0) parts.push(`${addedCount} added`);
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      setFeedback({
        kind: 'ok',
        text: `Imported labels: ${parts.join(', ') || 'no changes'}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not parse labels JSON file.',
      });
    }
  };

  const activeLabelFilterCount =
    (searchQuery.trim().length > 0 ? 1 : 0) +
    (categoryFilter !== 'all' ? 1 : 0) +
    (scope === 'inSpan' ? 1 : 0);

  if (isMobile) {
    const isEditingMobile = editingId !== null;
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

        {/* Compact 1-line Labels Toolbar: Show on FFT switch + Tap-to-Place */}
        <div className="m-lbl-top-strip">
          <ToggleSwitch
            checked={showLabelsOnFft}
            onChange={onToggleShowOnFft}
            label="Show on FFT"
            variant="accent"
          />
          <button
            type="button"
            className={`m-lbl-pin-chip ${labelMode ? 'active' : ''}`}
            onClick={onToggleLabelMode}
          >
            {labelMode ? '● Tap FFT…' : '+ Tap FFT'}
          </button>
          <span className="m-lbl-count mono">{labels.length}</span>
        </div>

        {activeLabelFilterCount > 0 && (
          <div className="m-pkt-active-filters" style={{ padding: '0 0 6px' }}>
            {scope === 'inSpan' && (
              <button
                type="button"
                className="m-active-filter-chip"
                onClick={() => setScope('all')}
              >
                In Span ({inSpanCount}) ×
              </button>
            )}
            {categoryFilter !== 'all' && (
              <button
                type="button"
                className="m-active-filter-chip"
                onClick={() => setCategoryFilter('all')}
              >
                {getCategoryMeta(categoryFilter).label} ×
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
          <div
            className={`m-alias-status-banner ${feedback.kind === 'err' ? 'err' : ''}`}
            style={{ margin: '0 0 8px' }}
          >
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

        {labels.length === 0 ? (
          <div className="packet-empty">
            No frequency labels yet. Tap <strong>+ Add Label</strong> below, or long-press anywhere
            on the waterfall.
          </div>
        ) : filteredLabels.length === 0 ? (
          <div className="packet-empty">No labels match the current filter.</div>
        ) : (
          <div className="m-compact-list">
            {filteredLabels.map((lbl) => {
              const pal = LABEL_COLOR_PALETTES[lbl.color];
              const catMeta = getCategoryMeta(lbl.category);
              const inSpan = isInSpan(lbl);
              const subParts = [catMeta.label];
              if (lbl.bandwidthHz) subParts.push(formatBwKhz(lbl.bandwidthHz));
              if (lbl.notes) subParts.push(lbl.notes);
              return (
                <div
                  key={lbl.id}
                  className={`m-compact-row m-lbl-row ${!lbl.visible ? 'dimmed' : ''}`}
                  style={{ borderLeftColor: pal.swatch }}
                  onClick={() => onInspectFrequency(lbl.freqHz)}
                  onMouseEnter={() => onHighlightLabel(lbl.id)}
                  onMouseLeave={() => onHighlightLabel(null)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onInspectFrequency(lbl.freqHz);
                    }
                  }}
                >
                  <div
                    className="m-lbl-vis-wrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={lbl.visible}
                      onChange={(e) => onUpdateLabel(lbl.id, { visible: e.target.checked })}
                      aria-label={`Show ${lbl.name} on FFT`}
                    />
                  </div>
                  <div className="m-compact-row-main">
                    <div className="m-compact-row-top">
                      <span className="m-compact-name">{lbl.name}</span>
                      {inSpan && <span className="m-lbl-inspan-dot" title="In current span" />}
                      <span className="m-compact-freq mono">{formatFreqMhz(lbl.freqHz)}</span>
                    </div>
                    <div className="m-compact-sub">{subParts.join(' · ')}</div>
                  </div>
                  <div
                    className="m-compact-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="m-compact-ico-btn"
                      aria-label={`Edit ${lbl.name}`}
                      onClick={() => {
                        startEdit(lbl);
                        setMobileAddOpen(true);
                      }}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="m-compact-ico-btn danger"
                      aria-label={`Delete ${lbl.name}`}
                      onClick={() => onDeleteLabel(lbl.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Separate Floating Filter & Add Label Buttons */}
        <div className="m-sheet-fab-row">
          <button
            type="button"
            className={`m-alias-filter-fab ${activeLabelFilterCount > 0 ? 'has-active' : ''}`}
            onClick={() => setMobileFilterOpen(true)}
          >
            <span>⚡ Filter</span>
            {activeLabelFilterCount > 0 && (
              <span className="m-pkt-filter-badge">{activeLabelFilterCount}</span>
            )}
          </button>
          <button
            type="button"
            className="m-alias-add-fab"
            onClick={() => {
              setEditingId(null);
              setFreqTouched(false);
              setFreqMhzText((vfoFreqHz / 1_000_000).toFixed(4));
              setName('');
              setNotes('');
              setBwKhzText('');
              setMobileAddOpen(true);
            }}
          >
            + Add Label
          </button>
        </div>

        {/* Mobile Labels Filter & Bulk Tools Sheet */}
        {mobileFilterOpen && (
          <div
            className="m-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Filter frequency labels"
            onClick={() => setMobileFilterOpen(false)}
          >
            <div className="m-filter-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="m-sheet-grabber-row">
                <span className="m-sheet-grabber" />
              </div>
              <div className="m-modal-header">
                <h2>Filter Labels</h2>
                <div className="m-filter-head-actions">
                  <button
                    type="button"
                    className="m-pill-done-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setCategoryFilter('all');
                      setScope('all');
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
                placeholder="Search name, MHz, notes…"
                aria-label="Filter labels"
              />

              <div className="m-card-eyebrow">SPAN SCOPE</div>
              <div className="m-seg-grid cols-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <button
                  type="button"
                  className={`m-seg-pill ${scope === 'all' ? 'active' : ''}`}
                  onClick={() => setScope('all')}
                >
                  All ({labels.length})
                </button>
                <button
                  type="button"
                  className={`m-seg-pill ${scope === 'inSpan' ? 'active' : ''}`}
                  onClick={() => setScope('inSpan')}
                >
                  In Span ({inSpanCount})
                </button>
              </div>

              <div className="m-card-eyebrow">CATEGORY</div>
              <div className="m-region-grid">
                <button
                  type="button"
                  className={`m-seg-pill ${categoryFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setCategoryFilter('all')}
                >
                  All
                </button>
                {LABEL_CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`m-seg-pill ${categoryFilter === c.id ? 'active' : ''}`}
                    onClick={() => setCategoryFilter(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              <div className="m-card-eyebrow" style={{ marginTop: 6 }}>
                VISIBILITY &amp; BACKUP
              </div>
              <div className="m-alias-io-row">
                {filteredLabels.length > 0 && (
                  <button
                    type="button"
                    className="m-btn secondary"
                    onClick={() =>
                      onBulkSetVisible(
                        filteredLabels.map((l) => l.id),
                        !allFilteredVisible,
                      )
                    }
                  >
                    {allFilteredVisible ? 'Hide Shown' : 'Show All'}
                  </button>
                )}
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
                  disabled={labels.length === 0}
                  onClick={handleExport}
                >
                  Export JSON
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Mobile Add / Edit Label Sheet */}
        {mobileAddOpen && (
          <div
            className="m-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={isEditingMobile ? 'Edit frequency label' : 'Add frequency label'}
            onClick={() => {
              setMobileAddOpen(false);
              setEditingId(null);
            }}
          >
            <form
              className="m-filter-sheet"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault();
                if (isEditingMobile && editingId) {
                  commitEdit(editingId);
                } else {
                  handleAdd();
                }
                setMobileAddOpen(false);
              }}
            >
              <div className="m-sheet-grabber-row">
                <span className="m-sheet-grabber" />
              </div>
              <div className="m-modal-header">
                <h2>{isEditingMobile ? 'Edit Label' : 'New Frequency Label'}</h2>
                <button
                  type="button"
                  className="m-pill-done-btn"
                  onClick={() => {
                    setMobileAddOpen(false);
                    setEditingId(null);
                  }}
                >
                  Cancel
                </button>
              </div>

              <div className="m-card-eyebrow">LABEL NAME</div>
              <input
                type="text"
                className="m-filter-search-input"
                maxLength={64}
                value={isEditingMobile ? editName : name}
                onChange={(e) => (isEditingMobile ? setEditName(e.target.value) : setName(e.target.value))}
                placeholder="Label name"
                autoFocus
              />

              <div className="m-lbl-form-pair">
                <div>
                  <div className="m-card-eyebrow" style={{ marginBottom: 6 }}>
                    FREQ (MHz)
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="m-filter-search-input mono"
                    value={isEditingMobile ? editFreqMhz : freqMhzText}
                    onChange={(e) => {
                      if (isEditingMobile) {
                        setEditFreqMhz(e.target.value);
                      } else {
                        setFreqMhzText(e.target.value);
                        setFreqTouched(true);
                      }
                    }}
                  />
                </div>
                <div>
                  <div className="m-card-eyebrow" style={{ marginBottom: 6 }}>
                    BW (kHz, opt)
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="m-filter-search-input mono"
                    placeholder={`${Math.round(vfoBandwidthHz / 1000)}`}
                    value={isEditingMobile ? editBwKhz : bwKhzText}
                    onChange={(e) =>
                      isEditingMobile ? setEditBwKhz(e.target.value) : setBwKhzText(e.target.value)
                    }
                  />
                </div>
              </div>

              <div className="m-card-eyebrow">CATEGORY</div>
              <div className="m-region-grid">
                {LABEL_CATEGORIES.map((c) => {
                  const cur = isEditingMobile ? editCategory : category;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`m-seg-pill ${cur === c.id ? 'active' : ''}`}
                      onClick={() =>
                        isEditingMobile ? setEditCategory(c.id) : setCategory(c.id)
                      }
                    >
                      {c.label}
                    </button>
                  );
                })}
              </div>

              <div className="m-card-eyebrow">NOTES (OPTIONAL)</div>
              <input
                type="text"
                className="m-filter-search-input"
                maxLength={160}
                value={isEditingMobile ? editNotes : notes}
                onChange={(e) => (isEditingMobile ? setEditNotes(e.target.value) : setNotes(e.target.value))}
                placeholder="Optional notes…"
              />

              <div className="m-card-eyebrow">COLOR</div>
              <div className="m-alias-color-row">
                {LABEL_COLOR_LIST.map((pal) => {
                  const cur = isEditingMobile ? editColor : color;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      className={`m-alias-color-swatch ${cur === pal.id ? 'active' : ''}`}
                      style={{ background: pal.swatch }}
                      aria-label={pal.label}
                      onClick={() => (isEditingMobile ? setEditColor(pal.id) : setColor(pal.id))}
                    />
                  );
                })}
              </div>

              <button type="submit" className="m-keypad-tune-cta" style={{ marginTop: 4 }}>
                {isEditingMobile ? 'Save Label' : '+ Add Label'}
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
        <h3>Frequency Labels</h3>
        <div className="header-actions">
          <ToggleSwitch
            checked={showLabelsOnFft}
            onChange={onToggleShowOnFft}
            label="FFT"
            variant="accent"
            ariaLabel="Show frequency labels on FFT"
            title="Show or hide all user frequency labels on the FFT spectrum and waterfall"
          />
          <button
            className="btn-tiny"
            onClick={handleExport}
            disabled={labels.length === 0}
            title="Export all frequency labels to a shareable JSON file"
          >
            Export
          </button>
          <button
            className="btn-tiny"
            onClick={() => fileInputRef.current?.click()}
            title="Import frequency labels from a JSON file"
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

      {/* Add New Label Box */}
      <div className="fav-save-box">
        <div className="fav-save-row">
          <input
            className="fav-name-input"
            type="text"
            value={name}
            maxLength={64}
            placeholder="Label name (e.g. Local DMR, HDMI RFI)…"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleAdd();
            }}
            aria-label="Frequency label name"
          />
        </div>

        <div className="label-form-grid">
          <label className="label-mini-field">
            <span>Freq (MHz)</span>
            <div className="label-freq-input-wrap">
              <input
                className="fav-name-input mono"
                type="text"
                inputMode="decimal"
                value={freqMhzText}
                onChange={(e) => {
                  setFreqMhzText(e.target.value);
                  setFreqTouched(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAdd();
                }}
                aria-label="Label frequency in MHz"
              />
              {freqTouched && (
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => {
                    setFreqTouched(false);
                    setFreqMhzText((vfoFreqHz / 1_000_000).toFixed(4));
                  }}
                  title="Sync back to live VFO frequency"
                >
                  VFO
                </button>
              )}
            </div>
          </label>

          <label className="label-mini-field">
            <span>BW (kHz, opt)</span>
            <div className="label-freq-input-wrap">
              <input
                className="fav-name-input mono"
                type="text"
                inputMode="decimal"
                placeholder="Point"
                value={bwKhzText}
                onChange={(e) => setBwKhzText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAdd();
                }}
                aria-label="Optional bandwidth in kHz"
              />
              <button
                type="button"
                className="btn-tiny"
                onClick={() =>
                  setBwKhzText(String(Number((vfoBandwidthHz / 1000).toFixed(1))))
                }
                title={`Fill with current VFO bandwidth (${formatBwKhz(vfoBandwidthHz)})`}
              >
                VFO
              </button>
            </div>
          </label>
        </div>

        <input
          className="fav-name-input"
          type="text"
          value={notes}
          maxLength={240}
          placeholder="Notes shown on hover (optional)…"
          onChange={(e) => setNotes(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAdd();
          }}
          aria-label="Optional notes"
        />

        <div className="label-cat-color-row">
          <select
            className="label-cat-select"
            value={category}
            onChange={(e) => {
              const nextCat = e.target.value as LabelCategory;
              setCategory(nextCat);
              setColor(getCategoryMeta(nextCat).defaultColor);
            }}
            aria-label="Label category"
          >
            {LABEL_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>

          <div className="label-swatches" role="radiogroup" aria-label="Label color">
            {LABEL_COLOR_LIST.map((pal) => (
              <button
                key={pal.id}
                type="button"
                className={`label-swatch ${color === pal.id ? 'active' : ''}`}
                style={{ background: pal.swatch }}
                onClick={() => setColor(pal.id)}
                title={pal.label}
                aria-label={`Color ${pal.label}`}
                aria-checked={color === pal.id}
              />
            ))}
          </div>
        </div>

        <div className="preset-row">
          <button
            type="button"
            className="btn-tiny btn-fav-save"
            onClick={handleAdd}
            title="Add this frequency label to the FFT"
          >
            + Add Label
          </button>
          <button
            type="button"
            className={`btn-tiny ${labelMode ? 'btn-warn' : ''}`}
            onClick={onToggleLabelMode}
            title="Click directly on the FFT or waterfall to drop a frequency label at that exact frequency"
          >
            {labelMode ? 'Done Placing' : 'Label on Click'}
          </button>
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

      {/* Scope Switcher (In Span vs All) & Filter Controls */}
      {labels.length > 0 && (
        <>
          <div className="tune-subtabs">
            <button
              className={`tune-subtab ${scope === 'inSpan' ? 'active' : ''}`}
              onClick={() => setScope('inSpan')}
              title="Show only labels visible inside the current RF spectrum span"
            >
              In Span ({inSpanCount})
            </button>
            <button
              className={`tune-subtab ${scope === 'all' ? 'active' : ''}`}
              onClick={() => setScope('all')}
              title="Show all saved labels across all bands"
            >
              All ({labels.length})
            </button>
          </div>

          <div className="label-filter-row">
            <input
              className="fav-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, notes, MHz…"
              aria-label="Search labels"
            />
            <select
              className="label-cat-select compact"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as LabelCategory | 'all')}
              aria-label="Filter by category"
            >
              <option value="all">All types</option>
              {LABEL_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          {filteredLabels.length > 0 && (
            <div className="toggle-row">
              <span className="device-meta">
                Showing {filteredLabels.length} of {labels.length}
              </span>
              <button
                type="button"
                className="btn-tiny"
                onClick={() =>
                  onBulkSetVisible(
                    filteredLabels.map((l) => l.id),
                    !allFilteredVisible,
                  )
                }
              >
                {allFilteredVisible ? 'Hide Listed' : 'Show Listed'}
              </button>
            </div>
          )}
        </>
      )}

      {/* Label List */}
      {labels.length === 0 ? (
        <p className="monitor-empty">
          Annotate frequencies you recognise on the spectrum — click{' '}
          <strong>+ Add Label</strong> or use <strong>Label on Click</strong> to tag peaks directly
          on the FFT. Hover any label on the spectrum to read its notes.
        </p>
      ) : filteredLabels.length === 0 ? (
        <p className="monitor-empty">
          {scope === 'inSpan'
            ? 'No saved labels fall inside the current RF span.'
            : 'No labels match your current filter.'}
        </p>
      ) : (
        <div className="fav-list">
          {filteredLabels.map((lbl) => {
            const pal = LABEL_COLOR_PALETTES[lbl.color];
            const catMeta = getCategoryMeta(lbl.category);
            const inSpan = isInSpan(lbl);
            const isEditing = editingId === lbl.id;

            return (
              <div
                key={lbl.id}
                className={`label-item ${inSpan ? 'in-span' : ''} ${!lbl.visible ? 'is-hidden' : ''}`}
                style={{ borderLeftColor: pal.swatch }}
                onMouseEnter={() => onHighlightLabel(lbl.id)}
                onMouseLeave={() => onHighlightLabel(null)}
              >
                {isEditing ? (
                  <div className="label-edit-form">
                    <input
                      className="fav-rename-input"
                      type="text"
                      value={editName}
                      maxLength={64}
                      autoFocus
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitEdit(lbl.id);
                        else if (e.key === 'Escape') setEditingId(null);
                      }}
                      aria-label="Edit label name"
                    />
                    <div className="label-form-grid">
                      <label className="label-mini-field">
                        <span>Freq (MHz)</span>
                        <input
                          className="fav-rename-input mono"
                          type="text"
                          inputMode="decimal"
                          value={editFreqMhz}
                          onChange={(e) => setEditFreqMhz(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit(lbl.id);
                            else if (e.key === 'Escape') setEditingId(null);
                          }}
                        />
                      </label>
                      <label className="label-mini-field">
                        <span>BW (kHz)</span>
                        <input
                          className="fav-rename-input mono"
                          type="text"
                          inputMode="decimal"
                          placeholder="Point"
                          value={editBwKhz}
                          onChange={(e) => setEditBwKhz(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit(lbl.id);
                            else if (e.key === 'Escape') setEditingId(null);
                          }}
                        />
                      </label>
                    </div>
                    <input
                      className="fav-rename-input"
                      type="text"
                      value={editNotes}
                      maxLength={240}
                      placeholder="Notes (optional)…"
                      onChange={(e) => setEditNotes(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitEdit(lbl.id);
                        else if (e.key === 'Escape') setEditingId(null);
                      }}
                    />
                    <div className="label-cat-color-row">
                      <select
                        className="label-cat-select"
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as LabelCategory)}
                      >
                        {LABEL_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <div className="label-swatches">
                        {LABEL_COLOR_LIST.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={`label-swatch ${editColor === p.id ? 'active' : ''}`}
                            style={{ background: p.swatch }}
                            onClick={() => setEditColor(p.id)}
                            title={p.label}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="preset-row">
                      <button
                        type="button"
                        className="btn-tiny btn-fav-save"
                        onClick={() => commitEdit(lbl.id)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="label-item-top">
                      <input
                        type="checkbox"
                        checked={lbl.visible}
                        onChange={(e) => onUpdateLabel(lbl.id, { visible: e.target.checked })}
                        title={lbl.visible ? 'Hide this label on FFT' : 'Show this label on FFT'}
                        aria-label={`Show ${lbl.name} on FFT`}
                      />
                      <span
                        className="label-item-name"
                        onDoubleClick={() => startEdit(lbl)}
                        title="Double-click to edit"
                      >
                        {lbl.name}
                      </span>
                      <div className="fav-item-actions">
                        <button
                          type="button"
                          className="fav-icon-btn"
                          onClick={() => onInspectFrequency(lbl.freqHz)}
                          title="Center spectrum on this frequency without changing mode/audio settings"
                          aria-label={`View ${lbl.name} on spectrum`}
                        >
                          ◎
                        </button>
                        <button
                          type="button"
                          className="fav-icon-btn"
                          onClick={() => startEdit(lbl)}
                          title="Edit label"
                          aria-label={`Edit ${lbl.name}`}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          className="fav-icon-btn danger"
                          onClick={() => onDeleteLabel(lbl.id)}
                          title="Delete label"
                          aria-label={`Delete ${lbl.name}`}
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    <div className="label-meta-row">
                      <span className="fav-pill freq mono">
                        {formatFreqMhz(lbl.freqHz)} MHz
                      </span>
                      {lbl.bandwidthHz && lbl.bandwidthHz > 0 && (
                        <span className="fav-pill mode mono">{formatBwKhz(lbl.bandwidthHz)}</span>
                      )}
                      <span className="fav-pill">{catMeta.label}</span>
                      {inSpan && (
                        <span className="label-in-span-badge" title="Currently visible in RF span">
                          IN SPAN
                        </span>
                      )}
                    </div>

                    {lbl.notes && <div className="label-item-notes">{lbl.notes}</div>}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
