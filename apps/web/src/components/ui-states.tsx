import type React from "react";

export function LoadingBlock({ label }: { label: string }) {
  return (
    <p role="status" className="ui-loading">
      {label}
    </p>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="ui-empty">
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
    </div>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="ui-error">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="subtle-button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function PartialNotice({ message }: { message: string }) {
  return (
    <p role="status" className="ui-partial">
      {message}
    </p>
  );
}

export function Badge({
  tone,
  children
}: {
  tone: "neutral" | "success" | "warning" | "danger" | "info";
  children: React.ReactNode;
}) {
  return <span className={`ui-badge ui-badge-${tone}`}>{children}</span>;
}
