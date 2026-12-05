/** Marque WebAI : un « W » blanc sur carré vert. Dessin vectoriel propre au projet. */
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="WebAI" className="shrink-0">
      <rect width="32" height="32" rx="8" fill="#16a05d" />
      <path d="M6.5 10.5 11 22l5-8.2 5 8.2 4.5-11.5" fill="none" stroke="#fff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Brand({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <BrandMark />
      <span className="text-lg font-bold tracking-tight">WebAI</span>
    </span>
  );
}
