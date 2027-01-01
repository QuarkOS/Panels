import React, { useId } from 'react';

interface FieldProps {
  label: React.ReactNode;
  help?: React.ReactNode;
  value?: React.ReactNode;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  children: (id: string) => React.ReactNode;
}

export function Field({
  label,
  help,
  value,
  action,
  footer,
  className = 'field',
  style,
  children,
}: FieldProps) {
  const id = useId();

  return (
    <div className={className || undefined} style={style}>
      <div className="field-row">
        {help ? (
          <span className="field-label label-with-help">
            <label htmlFor={id}>{label}</label>
            {help}
          </span>
        ) : (
          <label htmlFor={id} className="field-label">
            {label}
          </label>
        )}
        {action ?? (value !== undefined ? <span className="field-value tabular">{value}</span> : null)}
      </div>
      {children(id)}
      {footer}
    </div>
  );
}
