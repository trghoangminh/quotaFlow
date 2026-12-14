export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="100 100 824 824" aria-hidden>
      <defs>
        <linearGradient id="lg-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#232A52" />
          <stop offset="0.55" stopColor="#121530" />
          <stop offset="1" stopColor="#090A16" />
        </linearGradient>
        <linearGradient id="lg-warm" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#FFB27A" />
          <stop offset="1" stopColor="#F0645A" />
        </linearGradient>
        <linearGradient id="lg-cool" x1="1" y1="0" x2="0" y2="0">
          <stop offset="0" stopColor="#5EEAD4" />
          <stop offset="1" stopColor="#3B82F6" />
        </linearGradient>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#lg-bg)" />
      <rect x="101.5" y="101.5" width="821" height="821" rx="184.5" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="3" />
      <path d="M 292.8 449.2 A 228 228 0 0 1 701.0 384.5" fill="none" stroke="url(#lg-warm)" strokeWidth="64" strokeLinecap="round" />
      <path d="M 742.5 445.9 L 749.5 351.8 L 652.5 417.2 Z" fill="#F0645A" stroke="#F0645A" strokeWidth="10" strokeLinejoin="round" />
      <path d="M 731.2 574.8 A 228 228 0 0 1 323.0 639.5" fill="none" stroke="url(#lg-cool)" strokeWidth="64" strokeLinecap="round" />
      <path d="M 281.5 578.1 L 274.5 672.2 L 371.5 606.8 Z" fill="#3B82F6" stroke="#3B82F6" strokeWidth="10" strokeLinejoin="round" />
      <circle cx="512" cy="512" r="96" fill="#EEF0FF" />
      <path d="M 466 514 L 500 548 L 562 480" fill="none" stroke="#2B2F6B" strokeWidth="30" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
