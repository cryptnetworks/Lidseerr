// Presentation adapted from Seerr Common. See docs/frontend-reuse.md.
import { createContext, useContext } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
export function LoadingSpinner({ label }: { label: string }) {
  return (
    <span className="loading" role="status">
      <svg
        aria-hidden="true"
        viewBox="0 0 38 38"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <circle strokeOpacity=".35" cx="19" cy="19" r="18" />
        <path d="M37 19c0-9.94-8.06-18-18-18" />
      </svg>
      {label}
    </span>
  );
}
export function Button({
  busy,
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={busy || disabled}
      aria-busy={busy || undefined}
    >
      {busy ? <LoadingSpinner label="Checking…" /> : children}
    </button>
  );
}
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div className="notice" role="alert">
      <ExclamationTriangleIcon aria-hidden="true" />
      {children}
    </div>
  );
}

export const Translate = createContext((key: string) => key);
export const FormatDate = createContext((value: Date) =>
  value.toLocaleString(),
);
export function Timestamp({ value }: { value: number }) {
  const dateText = useContext(FormatDate);
  const date = new Date(value);
  return <time dateTime={date.toISOString()}>{dateText(date)}</time>;
}

export function ImportStatus({
  state,
}: {
  state: 'hold' | 'review' | 'imported';
}) {
  const labels = {
    hold: 'Import under review',
    review: 'Ready for review',
    imported: 'Verified import',
  };
  const translate = useContext(Translate);
  return (
    <strong className={'import-status ' + state}>
      {translate(labels[state])}
    </strong>
  );
}
