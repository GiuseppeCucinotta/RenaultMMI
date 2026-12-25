import type { ReactNode } from "react";

export interface EmptyStateProps {
  title: string;
  body: string;
  /** Something to look at next to the words. */
  artwork?: ReactNode;
}

/** A section that has nothing in it yet, saying so. */
export function EmptyState({ title, body, artwork }: EmptyStateProps) {
  return (
    <div className="flex h-full items-center gap-10">
      {artwork}
      <div className="flex max-w-md flex-col gap-3">
        <h2 className="text-3xl tracking-wide text-warm-50">{title}</h2>
        <p className="text-xl text-warm-100/50">{body}</p>
      </div>
    </div>
  );
}
