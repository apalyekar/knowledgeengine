/** Simple geometric "K" mark in brand 500. Decorative: always paired with the product name. */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="shrink-0">
      <rect width="24" height="24" rx="6" fill="var(--brand-500)" />
      <path d="M8 6.5v11" fill="none" stroke="#ffffff" strokeWidth="2.25" strokeLinecap="round" />
      <path d="M16.5 6.5 8.5 12.5M11.25 10.5l5.25 7" fill="none" stroke="#ffffff" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
