import React, { useEffect, useState } from 'react';

interface ErrorStripProps {
  message: string | null | undefined;
  onDismiss?: () => void;
  className?: string;
}

/**
 * Dismissible alert banner for device, stream, decoder, and sample-rate errors.
 * Automatically re-appears if a new/different error message arrives.
 */
export const ErrorStrip: React.FC<ErrorStripProps> = ({
  message,
  onDismiss,
  className,
}) => {
  const [dismissedMsg, setDismissedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!message) {
      setDismissedMsg(null);
    }
  }, [message]);

  if (!message || dismissedMsg === message) {
    return null;
  }

  const handleDismiss = () => {
    if (onDismiss) {
      onDismiss();
    } else {
      setDismissedMsg(message);
    }
  };

  return (
    <div className={className ? `error-strip ${className}` : 'error-strip'} role="alert">
      <span className="error-strip-text">{message}</span>
      <button
        type="button"
        className="error-strip-close"
        onClick={handleDismiss}
        title="Dismiss error message"
        aria-label="Dismiss error message"
      >
        ✕
      </button>
    </div>
  );
};
