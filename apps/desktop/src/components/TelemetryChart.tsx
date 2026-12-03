import { useEffect, useRef, useState } from "react";

export interface ChartSeries<T> {
  label: string;
  color: string;
  extract: (point: T) => number | null | undefined;
}

interface TelemetryChartProps<T extends { bucketAt: string; isOfflineGap: boolean }> {
  points: T[];
  series: Array<ChartSeries<T>>;
}

export function TelemetryChart<T extends { bucketAt: string; isOfflineGap: boolean }>({
  points,
  series
}: TelemetryChartProps<T>) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverText, setHoverText] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width || 880));
    const h = 220;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#0B0C10";
    ctx.fillRect(0, 0, w, h);

    const padL = 42;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    ctx.strokeStyle = "#1D2028";
    ctx.lineWidth = 1;
    ctx.font = "11px Inter, Segoe UI, sans-serif";
    ctx.fillStyle = "#7D8596";

    for (let pct = 0; pct <= 100; pct += 25) {
      const y = padT + plotH - (pct / 100) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(`${pct}%`, 6, y + 4);
    }

    if (points.length === 0) {
      ctx.fillStyle = "#9CA3AF";
      ctx.fillText("No telemetry buckets collected for this range yet.", padL + 10, padT + plotH / 2);
      return;
    }

    const count = points.length;
    const xFor = (idx: number) => padL + (count === 1 ? plotW / 2 : (idx / (count - 1)) * plotW);

    ctx.fillStyle = "rgba(107, 114, 128, 0.14)";
    for (let i = 0; i < count; i++) {
      if (points[i].isOfflineGap) {
        const gx = xFor(i);
        const stepW = count > 1 ? plotW / (count - 1) : plotW;
        ctx.fillRect(gx - stepW / 2, padT, Math.max(2, stepW), plotH);
      }
    }

    for (const s of series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let drawing = false;
      for (let i = 0; i < count; i++) {
        const pt = points[i];
        const raw = pt.isOfflineGap ? null : s.extract(pt);
        if (raw === null || raw === undefined || Number.isNaN(raw)) {
          drawing = false;
          continue;
        }
        const clamped = Math.max(0, Math.min(100, raw));
        const x = xFor(i);
        const y = padT + plotH - (clamped / 100) * plotH;
        if (!drawing) {
          ctx.moveTo(x, y);
          drawing = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    ctx.fillStyle = "#7D8596";
    const first = new Date(points[0].bucketAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const last = new Date(points[count - 1].bucketAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    ctx.fillText(first, padL, h - 6);
    const lastW = ctx.measureText(last).width;
    ctx.fillText(last, w - padR - lastW, h - 6);
  }, [points, series]);

  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (points.length === 0 || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const padL = 42;
    const padR = 14;
    const plotW = Math.max(1, rect.width - padL - padR);
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / plotW));
    const idx = Math.round(ratio * (points.length - 1));
    const pt = points[idx];
    if (!pt) return;
    if (pt.isOfflineGap) {
      setHoverText(`${new Date(pt.bucketAt).toLocaleTimeString()} | Offline gap`);
      return;
    }
    const vals = series
      .map((s) => {
        const v = s.extract(pt);
        return v === null || v === undefined ? `${s.label}: -` : `${s.label}: ${v.toFixed(1)}%`;
      })
      .join(" | ");
    setHoverText(`${new Date(pt.bucketAt).toLocaleTimeString()} | ${vals}`);
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        className="chart-canvas"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverText(null)}
      />
      <p className="subtle tabular" style={{ minHeight: "18px", marginTop: "6px" }}>
        {hoverText ?? "Hover over chart buckets for exact timestamps and gap markers."}
      </p>
    </div>
  );
}
