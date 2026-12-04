import type { ReactNode } from 'react';

export interface SectionProps {
  title?: ReactNode;
  children: ReactNode;
}

export function Section({ title, children }: SectionProps) {
  return (
    <section className="mb-4">
      {title ? (
        <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      ) : null}
      {children}
    </section>
  );
}
