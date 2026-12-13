interface ProgressBarProps {
  usedPercent: number;
  height?: "sm" | "md";
}

export function ProgressBar({ usedPercent, height = "md" }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, usedPercent));

  const barTone =
    clamped >= 85
      ? "bg-gradient-to-r from-rose-500 to-red-400"
      : clamped >= 60
        ? "bg-gradient-to-r from-amber-400 to-orange-400"
        : "bg-gradient-to-r from-emerald-400 to-cyan-400";

  const heightCls = height === "sm" ? "h-1.5" : "h-2";

  return (
    <div
      className={`relative ${heightCls} w-full overflow-hidden rounded-full bg-white/[0.07]`}
    >
      <div
        className={`relative h-full overflow-hidden rounded-full transition-all duration-700 ease-out ${barTone}`}
        style={{ width: `${clamped}%` }}
      >
        {clamped > 6 && (
          <div className="animate-shimmer absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/25 to-transparent" />
        )}
      </div>
    </div>
  );
}
