interface FallbackCoverProps {
  title: string;
}

const PALETTES = [
  { bg: '#111827', accent: '#f59e0b', secondary: '#38bdf8' },
  { bg: '#0f172a', accent: '#34d399', secondary: '#2dd4bf' },
  { bg: '#161324', accent: '#fb7185', secondary: '#f59e0b' },
  { bg: '#101926', accent: '#60a5fa', secondary: '#818cf8' },
  { bg: '#17141d', accent: '#f97316', secondary: '#facc15' },
];

function hashTitle(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function FallbackCover({ title }: FallbackCoverProps) {
  const hash = hashTitle(title || 'Arcade');
  const palette = PALETTES[hash % PALETTES.length];
  const initials = (title || 'MA')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');

  return (
    <div
      className="relative w-full h-full flex items-center justify-center overflow-hidden select-none"
      style={{ backgroundColor: palette.bg }}
      aria-hidden="true"
    >
      <svg
        className="absolute inset-0 w-full h-full opacity-30"
        viewBox="0 0 400 300"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <pattern id={`grid-${hash}`} width="32" height="32" patternUnits="userSpaceOnUse">
            <path
              d="M 32 0 L 0 0 0 32"
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect width="400" height="300" fill={`url(#grid-${hash})`} />
        <circle cx="320" cy="60" r="90" fill={palette.accent} opacity="0.18" />
        <circle cx="75" cy="240" r="105" fill={palette.secondary} opacity="0.14" />
        <polygon
          points="200,45 278,150 200,255 122,150"
          fill="none"
          stroke={palette.accent}
          strokeWidth="1.5"
          opacity="0.4"
        />
      </svg>

      <div className="relative z-10 flex flex-col items-center gap-2">
        <div
          className="w-16 h-16 rounded-xl flex items-center justify-center border border-white/15 bg-black/35 shadow-lg"
          style={{ color: palette.accent }}
        >
          <span className="font-display text-2xl font-bold tracking-tight">{initials || 'MA'}</span>
        </div>
      </div>
    </div>
  );
}
