import React from 'react';

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  onLabel?: string;
  offLabel?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  variant?: 'accent' | 'green' | 'warn';
  className?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  label,
  onLabel,
  offLabel,
  disabled = false,
  title,
  ariaLabel,
  variant = 'green',
  className = '',
}) => {
  const displayLabel = checked ? (onLabel ?? label) : (offLabel ?? label);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? displayLabel ?? 'Toggle'}
      disabled={disabled}
      title={title}
      className={`ui-toggle-switch variant-${variant} ${checked ? 'is-on' : ''} ${className}`.trim()}
      onClick={() => onChange(!checked)}
    >
      {displayLabel && <span className="ui-toggle-label">{displayLabel}</span>}
      <span className="ui-toggle-track" aria-hidden="true">
        <span className="ui-toggle-thumb" />
      </span>
    </button>
  );
};
