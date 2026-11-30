/** Metrics tab: local CPU/RAM/network history via `query_metrics` with interactive hover SVG charts. */
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Activity, Loader2, RotateCcw, Cpu, MemoryStick, Wifi } from 'lucide-react';
import { describeError } from '../utils/errors';

interface MetricPoint {
  ts: number;
  cpuPercent: number;
  memoryMb: number;
  netRxBytes: number;
  netTxBytes: number;
}

const RANGES: Array<{ label: string; ms: number }> = [
  { label: '1h', ms: 3600_000 },
  { label: '6h', ms: 6 * 3600_000 },
  { label: '24h', ms: 24 * 3600_000 },
  { label: '7d', ms: 7 * 24 * 3600_000 },
];

function fmtBytesRate(bps: number): string {
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / 1024 / 1024).toFixed(2)} MB/s`;
}

function fmtAxisTime(ts: number, spanMs: number): string {
  const d = new Date(ts);
  if (spanMs > 36 * 3600_000) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

interface Series {
  label: string;
  values: number[];
  color: string;
  format: (v: number) => string;
}

/** Interactive SVG area+line chart with Y/X axes, optional reference line, and hover tooltip. */
function Chart({
  points,
  series,
  height = 130,
  yFormat,
  referenceLine,
}: {
  points: number[];
  series: Series[];
  height?: number;
  yFormat: (v: number) => string;
  referenceLine?: { value: number; label: string; color?: string };
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (points.length < 2) {
    return (
      <div className="text-xs text-zinc-500 py-8 text-center">
        Not enough data yet — samples every minute.
      </div>
    );
  }

  const W = 620;
  const H = height;
  const padL = 52;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xMin = points[0]!;
  const xMax = points[points.length - 1]!;
  const xSpan = Math.max(1, xMax - xMin);

  let yMax = referenceLine?.value ?? 0;
  for (const s of series) {
    for (const v of s.values) if (v > yMax) yMax = v;
  }
  yMax = yMax <= 0 ? 1 : yMax * 1.12;

  const xOf = (t: number) => padL + ((t - xMin) / xSpan) * plotW;
  const yOf = (v: number) => padT + plotH - (v / yMax) * plotH;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(padL, Math.min(padL + plotW, relX));
    const targetTs = xMin + ((clamped - padL) / plotW) * xSpan;
    // Binary search nearest timestamp.
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid]! < targetTs) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(points[lo - 1]! - targetTs) < Math.abs(points[lo]! - targetTs)) {
      lo -= 1;
    }
    setHoverIdx(lo);
  };

  const activeTs = hoverIdx != null ? points[hoverIdx] : null;
  const activeX = activeTs != null ? xOf(activeTs) : null;
  const midTs = xMin + xSpan / 2;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        className="overflow-visible cursor-crosshair"
      >
        {/* Horizontal gridlines + Y ticks */}
        {[0, 0.5, 1].map((frac) => {
          const val = yMax * frac;
          const yPos = yOf(val);
          return (
            <g key={frac}>
              <line
                x1={padL}
                x2={W - padR}
                y1={yPos}
                y2={yPos}
                stroke="rgba(148,163,184,0.12)"
                strokeWidth={1}
              />
              <text
                x={padL - 6}
                y={yPos + 3}
                textAnchor="end"
                fill="#71717a"
                fontSize={10}
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {yFormat(val)}
              </text>
            </g>
          );
        })}

        {/* Optional dashed reference limit line (e.g. RAM limit) */}
        {referenceLine && referenceLine.value > 0 && (
          <g>
            <line
              x1={padL}
              x2={W - padR}
              y1={yOf(referenceLine.value)}
              y2={yOf(referenceLine.value)}
              stroke={referenceLine.color ?? '#f59e0b'}
              strokeDasharray="4 4"
              strokeWidth={1}
              opacity={0.75}
            />
            <text
              x={W - padR - 4}
              y={yOf(referenceLine.value) - 4}
              textAnchor="end"
              fill={referenceLine.color ?? '#fbbf24'}
              fontSize={9.5}
            >
              {referenceLine.label}
            </text>
          </g>
        )}

        {/* Series areas and lines */}
        {series.map((s, si) => {
          const line = s.values
            .map((v, i) => `${i === 0 ? 'M' : 'L'} ${xOf(points[i]!).toFixed(1)} ${yOf(v).toFixed(1)}`)
            .join(' ');
          const area = `${line} L ${xOf(xMax).toFixed(1)} ${padT + plotH} L ${xOf(xMin).toFixed(1)} ${padT + plotH} Z`;
          return (
            <g key={si}>
              <path d={area} fill={s.color} opacity={0.12} />
              <path d={line} fill="none" stroke={s.color} strokeWidth={1.75} />
            </g>
          );
        })}

        {/* Hover crosshair & dots */}
        {hoverIdx != null && activeX != null && (
          <g>
            <line
              x1={activeX}
              x2={activeX}
              y1={padT}
              y2={padT + plotH}
              stroke="rgba(226,232,240,0.45)"
              strokeDasharray="2 2"
              strokeWidth={1}
            />
            {series.map((s, si) => {
              const v = s.values[hoverIdx];
              if (v == null) return null;
              return (
                <circle
                  key={si}
                  cx={activeX}
                  cy={yOf(v)}
                  r={3.5}
                  fill={s.color}
                  stroke="#090d16"
                  strokeWidth={1.5}
                />
              );
            })}
          </g>
        )}

        {/* X axis labels */}
        <text x={padL} y={H - 4} textAnchor="start" fill="#71717a" fontSize={10}>
          {fmtAxisTime(xMin, xSpan)}
        </text>
        <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" fill="#71717a" fontSize={10}>
          {fmtAxisTime(midTs, xSpan)}
        </text>
        <text x={W - padR} y={H - 4} textAnchor="end" fill="#71717a" fontSize={10}>
          {fmtAxisTime(xMax, xSpan)}
        </text>
      </svg>

      {/* Hover tooltip */}
      {hoverIdx != null && activeTs != null && activeX != null && (
        <div
          className="pointer-events-none absolute top-1 z-10 rounded-lg border border-slate-700 bg-slate-950/95 px-2.5 py-1.5 text-[11px] shadow-xl"
          style={{
            left: activeX > W * 0.65 ? undefined : `${Math.min(72, (activeX / W) * 100 + 2)}%`,
            right: activeX > W * 0.65 ? `${Math.min(72, ((W - activeX) / W) * 100 + 2)}%` : undefined,
          }}
        >
          <div className="text-slate-400 mb-0.5 font-mono">
            {new Date(activeTs).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
          {series.map((s) => (
            <div key={s.label} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5 text-slate-300">
                <span className="inline-block w-2 h-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="font-mono font-medium text-white">
                {s.format(s.values[hoverIdx] ?? 0)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MetricsPanel({
  serverId,
  nodeId,
  memoryLimitMb,
}: {
  serverId: string;
  nodeId: string;
  memoryLimitMb?: number;
}) {
  const [range, setRange] = useState(RANGES[2]!); // 24h
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const triggerRefresh = useCallback(() => {
    setLoading(true);
    setErr(null);
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const since = Date.now() - range.ms;
    invoke<MetricPoint[]>('query_metrics', { serverId, sinceMs: since, nodeId })
      .then((res) => {
        if (!cancelled) {
          setPoints(res);
          setErr(null);
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(describeError(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, nodeId, range, refreshTick]);

  const xs = points.map((p) => p.ts);
  const cpu = points.map((p) => p.cpuPercent);
  const mem = points.map((p) => p.memoryMb);

  const rxRate: number[] = [];
  const txRate: number[] = [];
  const netXs: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const dt = (points[i]!.ts - points[i - 1]!.ts) / 1000;
    if (dt <= 0) continue;
    rxRate.push(Math.max(0, (points[i]!.netRxBytes - points[i - 1]!.netRxBytes) / dt));
    txRate.push(Math.max(0, (points[i]!.netTxBytes - points[i - 1]!.netTxBytes) / dt));
    netXs.push(points[i]!.ts);
  }

  const last = points[points.length - 1];

  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 font-medium text-zinc-200">
            <Activity size={16} className="text-emerald-400" /> Metrics history
          </div>
          <div className="flex items-center gap-1">
            {RANGES.map((r) => (
              <button
                key={r.label}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors ${
                  range.label === r.label
                    ? 'bg-orange-500/20 text-orange-200 border border-orange-500/40'
                    : 'bg-zinc-800/60 text-zinc-400 hover:text-white border border-transparent'
                }`}
                onClick={() => {
                  setLoading(true);
                  setRange(r);
                }}
              >
                {r.label}
              </button>
            ))}
            <button
              className="icon-btn text-zinc-400 hover:text-white ml-1"
              title="Refresh"
              onClick={triggerRefresh}
              disabled={loading}
            >
              <RotateCcw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
        <p className="text-xs text-zinc-500 mt-1">
          Sampled every minute on the host (kept ~14 days). Hover over any chart to inspect exact readings.
        </p>
      </div>

      {err && <div className="text-sm text-red-300 px-1 break-all">{err}</div>}

      {loading && points.length === 0 ? (
        <div className="card flex items-center gap-2 text-zinc-400 py-8 justify-center">
          <Loader2 size={16} className="animate-spin" /> Loading…
        </div>
      ) : (
        <>
          <div className="card">
            <div className="flex items-center justify-between mb-2">
              <span className="flex items-center gap-2 text-sm text-zinc-300">
                <Cpu size={14} className="text-sky-400" /> CPU
              </span>
              <span className="font-mono text-sm text-zinc-200">
                {last ? `${last.cpuPercent.toFixed(1)}%` : '—'}
              </span>
            </div>
            <Chart
              points={xs}
              yFormat={(v) => `${v.toFixed(0)}%`}
              series={[{ label: 'CPU', values: cpu, color: '#38bdf8', format: (v) => `${v.toFixed(1)}%` }]}
            />
          </div>

          <div className="card">
            <div className="flex items-center justify-between mb-2">
              <span className="flex items-center gap-2 text-sm text-zinc-300">
                <MemoryStick size={14} className="text-sky-400" /> Memory
              </span>
              <span className="font-mono text-sm text-zinc-200">
                {last
                  ? memoryLimitMb
                    ? `${last.memoryMb.toFixed(0)} / ${memoryLimitMb} MB`
                    : `${last.memoryMb.toFixed(0)} MB`
                  : '—'}
              </span>
            </div>
            <Chart
              points={xs}
              yFormat={(v) => (v >= 1024 ? `${(v / 1024).toFixed(1)}G` : `${Math.round(v)}M`)}
              referenceLine={
                memoryLimitMb && memoryLimitMb > 0
                  ? { value: memoryLimitMb, label: `Limit ${memoryLimitMb} MB`, color: '#f59e0b' }
                  : undefined
              }
              series={[
                { label: 'RAM', values: mem, color: '#7dd3fc', format: (v) => `${v.toFixed(0)} MB` },
              ]}
            />
          </div>

          <div className="card">
            <div className="flex items-center justify-between mb-2">
              <span className="flex items-center gap-2 text-sm text-zinc-300">
                <Wifi size={14} className="text-emerald-400" /> Network
              </span>
              <span className="font-mono text-xs text-zinc-400">
                {rxRate.length
                  ? `↓ ${fmtBytesRate(rxRate[rxRate.length - 1]!)}  ↑ ${fmtBytesRate(txRate[txRate.length - 1]!)}`
                  : '—'}
              </span>
            </div>
            <Chart
              points={netXs}
              yFormat={fmtBytesRate}
              series={[
                { label: 'Download', values: rxRate, color: '#34d399', format: fmtBytesRate },
                { label: 'Upload', values: txRate, color: '#f59e0b', format: fmtBytesRate },
              ]}
            />
            <div className="flex gap-4 mt-1 text-[11px] text-zinc-500">
              <span className="flex items-center gap-1">
                <span className="inline-block w-2 h-2 rounded-sm" style={{ background: '#34d399' }} /> Download
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block w-2 h-2 rounded-sm" style={{ background: '#f59e0b' }} /> Upload
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
