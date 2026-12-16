"use client";

import { ChevronDown, Flag, GitBranch, MessageCircle, Tag, Timer, UserRound, Zap, Layers, Gift } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { PORT_LABEL, STEP_KIND_LABEL, type Definition, type Port, type StepDef, type StepKind } from "@/domain/pipeline/types";
import styles from "./flow.module.css";

export const NODE_W = 204;
export const NODE_H = 82;

const ICON: Record<StepKind, typeof Zap> = { trigger: Zap, wait: Timer, condition: GitBranch, message: MessageCircle, task: UserRound, tag: Tag, stage: Layers, offer: Gift, end: Flag };
const TINT: Record<StepKind, string> = { trigger: "green", wait: "amber", condition: "blue", message: "green", task: "blue", tag: "gray", stage: "gray", offer: "amber", end: "gray" };

export function stepKindIcon(kind: StepKind, size = 17): ReactNode {
  const I = ICON[kind];
  return <I size={size} aria-hidden="true" />;
}

export interface Highlight {
  steps: ReadonlySet<string>;
  edges: ReadonlySet<string>;
}

export interface FlowCanvasProps {
  def: Definition;
  zoom: number;
  selected: string | null;
  readOnly?: boolean;
  highlight?: Highlight;
  /** Kunci blok yang punya masalah validasi. */
  bad?: ReadonlySet<string>;
  /** Lencana tambahan per blok (jumlah peserta pada Pantau). */
  badges?: Record<string, ReactNode>;
  /** Jumlah lintasan per garis (kunci "asal:port") untuk Pantau. */
  edgeCounts?: Record<string, number>;
  onSelect: (key: string) => void;
  onMove?: (key: string, x: number, y: number) => void;
  onDelete?: (key: string) => void;
  label: string;
}

interface Pt { x: number; y: number }

/** Titik awal/akhir garis. Blok sebaris dihubungkan samping ke samping; selainnya bawah ke atas. */
export function edgeGeometry(a: StepDef, b: StepDef): { d: string; mid: Pt } {
  const sameRow = Math.abs(a.y - b.y) < NODE_H - 14;
  if (sameRow) {
    const dir = a.x <= b.x ? 1 : -1;
    const x1 = a.x + (dir > 0 ? NODE_W : 0);
    const x2 = b.x + (dir > 0 ? 0 : NODE_W);
    const y = a.y + NODE_H / 2;
    const y2 = b.y + NODE_H / 2;
    return { d: `M${x1} ${y} C${(x1 + x2) / 2} ${y} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`, mid: { x: (x1 + x2) / 2, y: (y + y2) / 2 } };
  }
  const down = a.y < b.y;
  const x1 = a.x + NODE_W / 2;
  const y1 = a.y + (down ? NODE_H : 0);
  const x2 = b.x + NODE_W / 2;
  const y2 = b.y + (down ? 0 : NODE_H);
  const my = (y1 + y2) / 2;
  return { d: `M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2}`, mid: { x: (x1 + x2) / 2, y: my } };
}

export function canvasSize(def: Definition): { w: number; h: number } {
  return { w: Math.max(850, ...def.steps.map((s) => s.x + NODE_W + 80)), h: Math.max(490, ...def.steps.map((s) => s.y + NODE_H + 90)) };
}

export function FlowCanvas({ def, zoom, selected, readOnly = false, highlight, bad, badges, edgeCounts, onSelect, onMove, onDelete, label }: FlowCanvasProps) {
  const { w, h } = canvasSize(def);
  const byKey = new Map(def.steps.map((s) => [s.step_key, s]));
  const [drag, setDrag] = useState<{ key: string; x: number; y: number } | null>(null);
  const start = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean } | null>(null);
  const suppress = useRef(false);

  const pos = (s: StepDef): Pt => (drag && drag.key === s.step_key ? { x: drag.x, y: drag.y } : { x: s.x, y: s.y });
  const live = (s: StepDef): StepDef => ({ ...s, ...pos(s) });

  function down(e: PointerEvent<HTMLButtonElement>, s: StepDef) {
    if (readOnly || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { px: e.clientX, py: e.clientY, ox: s.x, oy: s.y, moved: false };
  }
  function move(e: PointerEvent<HTMLButtonElement>, s: StepDef) {
    const st = start.current;
    if (!st) return;
    const dx = (e.clientX - st.px) / zoom;
    const dy = (e.clientY - st.py) / zoom;
    if (!st.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    st.moved = true;
    setDrag({ key: s.step_key, x: Math.max(0, Math.round(st.ox + dx)), y: Math.max(0, Math.round(st.oy + dy)) });
  }
  function up(s: StepDef) {
    const st = start.current;
    start.current = null;
    if (st?.moved && drag && drag.key === s.step_key) {
      suppress.current = true;
      onMove?.(s.step_key, drag.x, drag.y);
    }
    setDrag(null);
  }
  function key(e: KeyboardEvent<HTMLButtonElement>, s: StepDef) {
    if (readOnly) return;
    const step = e.shiftKey ? 40 : 10;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = d[e.key];
    if (m) {
      e.preventDefault();
      onMove?.(s.step_key, Math.max(0, s.x + m[0]), Math.max(0, s.y + m[1]));
    } else if ((e.key === "Delete" || e.key === "Backspace") && onDelete) {
      e.preventDefault();
      onDelete(s.step_key);
    }
  }

  return (
    <div className={styles.view} tabIndex={-1} role="group" aria-label={label}>
      <div className={styles.surface} style={{ width: w * zoom, height: h * zoom }}>
        <div className={styles.canvas} style={{ width: w, height: h, transform: `scale(${zoom})` }}>
          <svg width={w} height={h} aria-hidden="true" className={styles.lines}>
            <defs>
              <marker id="flow-arr" orient="auto" markerWidth="7" markerHeight="7" refX="6" refY="3">
                <path d="M0 0L6 3L0 6Z" fill="#729b8d" />
              </marker>
              <marker id="flow-arr-on" orient="auto" markerWidth="7" markerHeight="7" refX="6" refY="3">
                <path d="M0 0L6 3L0 6Z" fill="#058a65" />
              </marker>
            </defs>
            {def.edges.map((e) => {
              const a = byKey.get(e.from);
              const b = byKey.get(e.to);
              if (!a || !b) return null;
              const g = edgeGeometry(live(a), live(b));
              const on = highlight?.edges.has(`${e.from}:${e.port}`) ?? false;
              const cnt = edgeCounts?.[`${e.from}:${e.port}`];
              const base = e.port === "next" ? "" : PORT_LABEL[e.port as Port];
              const text = cnt === undefined ? base : base ? `${base} · ${cnt}` : String(cnt);
              return (
                <g key={`${e.from}:${e.port}`}>
                  <path d={g.d} stroke={on ? "#058a65" : "#92aca3"} strokeWidth={on ? 3 : 1.8} fill="none" markerEnd={on ? "url(#flow-arr-on)" : "url(#flow-arr)"} />
                  {text ? (
                    <>
                      <rect x={g.mid.x - 4 - text.length * 3.4} y={g.mid.y - 11} width={text.length * 6.8 + 8} height={22} rx={7} fill="#fff" stroke="#d4e1da" />
                      <text textAnchor="middle" x={g.mid.x} y={g.mid.y + 4} fill="#396558" fontSize="12">
                        {text}
                      </text>
                    </>
                  ) : null}
                </g>
              );
            })}
          </svg>
          {def.steps.map((s) => {
            const p = pos(s);
            const I = ICON[s.kind];
            const on = highlight?.steps.has(s.step_key) ?? false;
            const dim = highlight && highlight.steps.size > 0 && !on;
            return (
              <button
                key={s.step_key}
                type="button"
                data-step={s.step_key}
                className={[styles.node, selected === s.step_key ? styles.selected : "", on ? styles.on : "", dim ? styles.dim : "", bad?.has(s.step_key) ? styles.bad : "", readOnly ? styles.ro : ""].filter(Boolean).join(" ")}
                style={{ left: p.x, top: p.y }}
                aria-pressed={selected === s.step_key}
                aria-label={`${STEP_KIND_LABEL[s.kind]}: ${s.label}`}
                onClick={() => {
                  if (suppress.current) {
                    suppress.current = false;
                    return;
                  }
                  onSelect(s.step_key);
                }}
                onPointerDown={(e) => down(e, s)}
                onPointerMove={(e) => move(e, s)}
                onPointerUp={() => up(s)}
                onPointerCancel={() => {
                  start.current = null;
                  setDrag(null);
                }}
                onKeyDown={(e) => key(e, s)}
              >
                <span className={`${styles.tint} ${styles[TINT[s.kind]]}`}>
                  <I size={17} aria-hidden="true" />
                </span>
                <span className={styles.txt}>
                  <small>{STEP_KIND_LABEL[s.kind]}</small>
                  <b>{s.label}</b>
                </span>
                {badges?.[s.step_key] ? <span className={styles.badge}>{badges[s.step_key]}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export { ChevronDown };
