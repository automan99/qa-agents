import type { ReactNode } from 'react';

export interface SectionProps {
  title?: ReactNode;
  children: ReactNode;
}

export function Section({ title, children }: SectionProps) {
  return (
    <section className="mb-5">
      {title ? (
        <h3 className="mb-2.5 text-[13.5px] font-semibold tracking-[-0.01em]">
          {title}
        </h3>
      ) : null}
      {children}
    </section>
  );
}
