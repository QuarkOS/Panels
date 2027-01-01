import type React from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { StatusNotice } from '../types';

interface StatusAlertProps {
  status: StatusNotice | null;
  onDismiss?: () => void;
  style?: React.CSSProperties;
}

export function StatusAlert({ status, onDismiss, style }: StatusAlertProps) {
  if (!status) return null;

  const isError = status.severity === 'error';
  const role = isError ? 'alert' : 'status';
  const ariaLive = isError ? 'assertive' : 'polite';

  if (isError) {
    return (
      <div
        className="status-notice status-error"
        role={role}
        aria-live={ariaLive}
        style={style}
      >
        <div className="status-error-header">
          <span className="status-message">{status.message}</span>
          {onDismiss && (
            <button
              type="button"
              className="status-dismiss-btn"
              onClick={onDismiss}
              aria-label="Dismiss alert"
              title="Dismiss"
            >
              <X size={13} />
            </button>
          )}
        </div>
        {status.onRetry && (
          <div className="status-actions">
            <button
              type="button"
              className="btn status-retry-btn"
              onClick={status.onRetry}
            >
              <RotateCcw size={12} />
              <span>{status.retryLabel ?? 'Retry'}</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={status.severity === 'info' ? 'status-info' : 'status-ok'}
      role={role}
      aria-live={ariaLive}
      style={style}
    >
      {status.message}
    </div>
  );
}
