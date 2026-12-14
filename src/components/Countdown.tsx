import { useEffect, useState } from "react";

interface CountdownProps {
  resetsAt: number | null;
}

function formatRemaining(targetSec: number): string {
  const diff = Math.max(0, targetSec - Math.floor(Date.now() / 1000));
  if (diff === 0) return "Sắp làm mới";

  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const minutes = Math.floor((diff % 3600) / 60);

  if (days > 0) return `Làm mới sau ${days}n ${hours}g`;
  if (hours > 0) return `Làm mới sau ${hours}g ${minutes}p`;
  return `Làm mới sau ${minutes}p`;
}

export function Countdown({ resetsAt }: CountdownProps) {
  const [label, setLabel] = useState(() =>
    resetsAt ? formatRemaining(resetsAt) : ""
  );

  useEffect(() => {
    if (!resetsAt) {
      setLabel("");
      return;
    }
    setLabel(formatRemaining(resetsAt));
    const id = setInterval(() => setLabel(formatRemaining(resetsAt)), 30_000);
    return () => clearInterval(id);
  }, [resetsAt]);

  if (!label) return null;

  return (
    <span className="text-[11px] tabular-nums text-zinc-500">{label}</span>
  );
}
