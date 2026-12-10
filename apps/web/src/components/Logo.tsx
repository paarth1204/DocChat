export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect x="4" y="3" width="19" height="25" rx="3" className="fill-primary" />
      <path d="M9 10h9M9 14h9M9 18h5" className="stroke-primary-foreground" strokeWidth="2" strokeLinecap="round" />
      <circle cx="23" cy="22" r="6.5" className="fill-amber-400 stroke-background" strokeWidth="2" />
      <path d="M20.5 22.2l1.8 1.8 3.2-3.6" stroke="white" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
