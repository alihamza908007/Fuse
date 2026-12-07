export interface StatusPillProps {
  status: "ok" | "degraded" | "offline";
  className?: string;
}

export function StatusPill({ status, className }: StatusPillProps) {
  const statusClasses = {
    ok: "inline-flex items-center rounded-full px-3 py-1 text-xs font-medium bg-success text-success-foreground",
    degraded: "inline-flex items-center rounded-full px-3 py-1 text-xs font-medium bg-warning text-foreground",
    offline: "inline-flex items-center rounded-full px-3 py-1 text-xs font-medium bg-error text-error-foreground",
  };

  const baseClass = statusClasses[status];
  const extraClass = className || "";

  return (
    <span className={baseClass + " " + extraClass}>
      {status}
    </span>
  );
}