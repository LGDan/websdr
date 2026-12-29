import React, { useEffect, useState } from 'react';
import {
  formatBuildCopyString,
  getInitialBuildInfo,
  type BuildInfo,
} from '../../utils/buildStamp';

interface BuildStampBadgeProps {
  compact?: boolean;
}

export function useBuildInfo(): BuildInfo {
  const [info, setInfo] = useState<BuildInfo>(() => getInitialBuildInfo());

  useEffect(() => {
    const hot = import.meta.hot;
    if (!hot) return;
    const onUpdate = (next: BuildInfo) => {
      if (next && typeof next.moniker === 'string') {
        setInfo(next);
      }
    };
    hot.on('websdr:build-info', onUpdate);
    return () => {
      hot.off('websdr:build-info', onUpdate);
    };
  }, []);

  return info;
}

export const BuildStampBadge: React.FC<BuildStampBadgeProps> = ({ compact = false }) => {
  const info = useBuildInfo();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const builtStamp = info.builtAtIso
    ? info.builtAtIso.replace('T', ' ').slice(0, 16) + ' UTC'
    : 'dev';

  const tooltip = [
    `Build: ${info.moniker}`,
    `Source SHA-256: ${info.shortHash} (${info.fileCount} files)`,
    `App: v${info.appVersion} · ${info.mode}`,
    `Built: ${builtStamp}`,
    'Click to copy version stamp',
  ].join('\n');

  const handleCopy = () => {
    const text = formatBuildCopyString(info);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => setCopied(true),
        () => setCopied(false),
      );
    }
  };

  return (
    <button
      type="button"
      className={`build-stamp-badge ${compact ? 'is-compact' : ''} ${copied ? 'is-copied' : ''}`}
      onClick={handleCopy}
      title={tooltip}
      aria-label={`Build version ${info.moniker}, hash ${info.shortHash}. Click to copy.`}
      style={
        {
          '--stamp-hue': `${info.accentHue}`,
        } as React.CSSProperties
      }
    >
      <span className="build-stamp-dot" aria-hidden="true" />
      <span className="build-stamp-moniker">{copied ? 'copied' : info.moniker}</span>
      {!compact && <span className="build-stamp-hash">{info.shortHash}</span>}
    </button>
  );
};
