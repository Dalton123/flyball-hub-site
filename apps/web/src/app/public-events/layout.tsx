import type { ReactNode } from "react";

export default function PublicEventsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <main id="main-content" tabIndex={-1} className="bg-background">
      {children}
    </main>
  );
}
