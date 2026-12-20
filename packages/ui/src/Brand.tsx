// The Cordon mark and wordmark. `currentColor`, so it works on dark and light.
export function CordonMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Cordon" role="img" className={className}>
      <path d="M49 20 L41 12 L23 12 L11 24 L11 40 L23 52 L41 52 L49 44" stroke="currentColor" strokeWidth="9.5" strokeLinecap="butt" strokeLinejoin="miter" />
      <path d="M47 27 L56 25.5 L56 38.5 L47 37 Z" fill="currentColor" />
    </svg>
  );
}

export function CordonWordmark({ size = 26 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <CordonMark size={size} />
      <span className="text-lg font-medium" style={{ letterSpacing: '-0.025em' }}>Cordon</span>
    </span>
  );
}
