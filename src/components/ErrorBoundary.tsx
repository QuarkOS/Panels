import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export interface ErrorBoundaryFallbackProps {
  error: Error;
  reset: () => void;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback: (props: ErrorBoundaryFallbackProps) => React.ReactNode;
  resetKeys?: readonly unknown[];
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function haveResetKeysChanged(
  prevKeys?: readonly unknown[],
  nextKeys?: readonly unknown[]
): boolean {
  if (!prevKeys || !nextKeys) return false;
  if (prevKeys.length !== nextKeys.length) return true;
  for (let i = 0; i < prevKeys.length; i++) {
    if (!Object.is(prevKeys[i], nextKeys[i])) return true;
  }
  return false;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('PanelForge ErrorBoundary caught an error:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ error: null });
    }
  }

  private handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render(): React.ReactNode {
    if (this.state.error) {
      return this.props.fallback({
        error: this.state.error,
        reset: this.handleReset,
      });
    }
    return this.props.children;
  }
}

interface ErrorFallbackCardProps {
  title: string;
  description: string;
  primaryLabel: string;
  onPrimary: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  variant?: 'root' | 'view' | 'modal';
}

export function ErrorFallbackCard({
  title,
  description,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
  variant = 'view',
}: ErrorFallbackCardProps) {
  const card = (
    <div className={`error-boundary-card error-boundary-card-${variant}`} role="alert" aria-live="assertive">
      <div className="error-boundary-icon" aria-hidden="true">
        <AlertTriangle size={20} />
      </div>
      <div className="error-boundary-body">
        <h2 className="error-boundary-title">{title}</h2>
        <p className="error-boundary-desc">{description}</p>
        <div className="error-boundary-actions">
          <button type="button" className="btn btn-primary" onClick={onPrimary}>
            <span>{primaryLabel}</span>
          </button>
          {secondaryLabel && onSecondary && (
            <button type="button" className="btn" onClick={onSecondary}>
              <RotateCcw size={14} />
              <span>{secondaryLabel}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (variant === 'root') {
    return <div className="error-boundary-root">{card}</div>;
  }

  if (variant === 'modal') {
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={title}>
        {card}
      </div>
    );
  }

  return <div className="error-boundary-view">{card}</div>;
}
