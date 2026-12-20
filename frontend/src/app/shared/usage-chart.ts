import { Component, ElementRef, OnDestroy, afterNextRender, computed, input, signal, viewChild } from '@angular/core';

const H = 150;
const PAD = { top: 10, right: 8, bottom: 22 };
/** A reference line far above the data would flatten it: beyond this factor it is named, not drawn. */
const REF_MAX_FACTOR = 2;

/** Rounds a maximum up to a readable axis top (1, 2, 2.5, 5 × 10^n); with `binary`, in KiB/MiB/GiB units. */
function niceTop(v: number, binary = false): number {
  if (binary && v >= 1024) {
    const unit = 1024 ** Math.min(4, Math.floor(Math.log(v) / Math.log(1024)));
    return niceTop(v / unit) * unit;
  }
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

function clock(t: number): string {
  return new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * One measure over time as an area chart, with an optional dashed reference line (limit or request).
 * Drag or tap to read a value; arrow keys do the same; "Data" shows every point as a table.
 */
@Component({
  selector: 'app-usage-chart',
  template: `
    <div class="chart" #box>
      @if (points().length < 2) {
        <p class="muted chart-empty">No data for this period.</p>
      } @else {
        @if (offScale(); as o) {
          <p class="muted chart-note">{{ o }} (above the chart)</p>
        }
        <div class="plot">
        <svg
          [attr.width]="width()"
          [attr.height]="H"
          role="img"
          [attr.aria-label]="summary()"
          tabindex="0"
          (pointerdown)="pick($event)"
          (pointermove)="pick($event)"
          (pointerleave)="active.set(null)"
          (keydown)="key($event)"
          (blur)="active.set(null)"
        >
          @for (g of ticks(); track g.v) {
            <line class="grid" [attr.x1]="padLeft()" [attr.x2]="width() - PAD.right" [attr.y1]="g.y" [attr.y2]="g.y" />
            <text class="axis" [attr.x]="padLeft() - 6" [attr.y]="g.y + 4" text-anchor="end">{{ g.label }}</text>
          }
          @for (x of xLabels(); track x.t) {
            <text class="axis" [attr.x]="x.x" [attr.y]="H - 6" [attr.text-anchor]="x.anchor">{{ x.label }}</text>
          }
          <path class="area" [attr.d]="areaPath()" />
          @if (ref(); as r) {
            <line class="ref" [attr.x1]="padLeft()" [attr.x2]="width() - PAD.right" [attr.y1]="r.y" [attr.y2]="r.y" />
            <text class="ref-label" [attr.x]="width() - PAD.right - 2" [attr.y]="r.y - 5" text-anchor="end">{{ r.label }}</text>
          }
          <path class="line" [attr.d]="linePath()" />
          @if (activePoint(); as a) {
            <line class="cross" [attr.x1]="a.x" [attr.x2]="a.x" [attr.y1]="PAD.top" [attr.y2]="H - PAD.bottom" />
            <circle class="dot" [attr.cx]="a.x" [attr.cy]="a.y" r="4" />
          }
        </svg>
        @if (activePoint(); as a) {
          <div class="tip" [style.left.px]="tipLeft(a.x)" aria-live="polite">
            <strong>{{ format()(a.v) }}</strong><span class="muted"> · {{ clockOf(a.t) }}</span>
          </div>
        }
        </div>
        <details class="chart-data">
          <summary>Data</summary>
          <table>
            <thead><tr><th>Time</th><th>{{ label() }}</th></tr></thead>
            <tbody>
              @for (p of points(); track p[0]) {
                <tr><td>{{ clockOf(p[0]) }}</td><td>{{ format()(p[1]) }}</td></tr>
              }
            </tbody>
          </table>
          @if (ref(); as r) { <p class="muted">{{ r.label }}</p> }
        </details>
      }
    </div>
  `,
})
export class UsageChart implements OnDestroy {
  /** [unix seconds, value] */
  readonly points = input.required<[number, number][]>();
  readonly label = input.required<string>();
  readonly format = input.required<(v: number) => string>();
  /** Dashed reference line: the limit, or the request when there is no limit. */
  readonly reference = input<{ name: string; value: number } | null>(null);
  /** Values are bytes: axis steps fall on round KiB/MiB/GiB. */
  readonly binary = input(false);

  protected readonly H = H;
  protected readonly PAD = PAD;
  protected readonly width = signal(320);
  protected readonly active = signal<number | null>(null);
  private readonly box = viewChild<ElementRef<HTMLElement>>('box');
  private observer?: ResizeObserver;

  constructor() {
    afterNextRender(() => {
      const el = this.box()?.nativeElement;
      if (!el || typeof ResizeObserver === 'undefined') return;
      this.observer = new ResizeObserver(([e]) => this.width.set(Math.max(200, Math.floor(e.contentRect.width))));
      this.observer.observe(el);
    });
  }

  ngOnDestroy() {
    this.observer?.disconnect();
  }

  private readonly dataMax = computed(() => Math.max(...this.points().map((p) => p[1]), 0));
  /** The reference line, when it is close enough to the data to draw without flattening it. */
  private readonly drawnRef = computed(() => {
    const r = this.reference();
    return r && r.value <= Math.max(this.dataMax(), 1) * REF_MAX_FACTOR ? r : null;
  });
  protected readonly offScale = computed(() => {
    const r = this.reference();
    return r && !this.drawnRef() ? `${r.name} ${this.format()(r.value)}` : null;
  });
  private readonly top = computed(() => niceTop(Math.max(this.dataMax() * 1.15, this.drawnRef()?.value ?? 0), this.binary()));
  /** Room for the longest y-axis label (11px tabular text is about 6.5px a character). */
  protected readonly padLeft = computed(() => Math.ceil(Math.max(...this.ticks().map((g) => g.label.length)) * 6.5) + 10);
  private readonly t0 = computed(() => this.points()[0]?.[0] ?? 0);
  private readonly t1 = computed(() => this.points().at(-1)?.[0] ?? 1);
  private x(t: number) {
    const span = this.t1() - this.t0() || 1;
    return this.padLeft() + ((t - this.t0()) / span) * (this.width() - this.padLeft() - PAD.right);
  }
  private y(v: number) {
    return PAD.top + (1 - v / this.top()) * (H - PAD.top - PAD.bottom);
  }

  protected readonly linePath = computed(() =>
    this.points()
      .map(([t, v], i) => `${i ? 'L' : 'M'}${this.x(t).toFixed(1)},${this.y(v).toFixed(1)}`)
      .join(''),
  );
  protected readonly areaPath = computed(() => {
    const pts = this.points();
    const base = this.y(0).toFixed(1);
    return `${this.linePath()}L${this.x(pts.at(-1)![0]).toFixed(1)},${base}L${this.x(pts[0][0]).toFixed(1)},${base}Z`;
  });
  protected readonly ticks = computed(() =>
    [0, 0.5, 1].map((f) => {
      const v = this.top() * f;
      return { v, y: PAD.top + (1 - f) * (H - PAD.top - PAD.bottom), label: this.format()(v) };
    }),
  );
  protected readonly xLabels = computed(() => {
    const t0 = this.t0();
    const t1 = this.t1();
    return [
      { t: t0, x: this.x(t0), anchor: 'start', label: clock(t0) },
      { t: (t0 + t1) / 2, x: this.x((t0 + t1) / 2), anchor: 'middle', label: clock((t0 + t1) / 2) },
      { t: t1, x: this.x(t1), anchor: 'end', label: clock(t1) },
    ];
  });
  protected readonly ref = computed(() => {
    const r = this.drawnRef();
    return r ? { y: this.y(r.value), label: `${r.name} ${this.format()(r.value)}` } : null;
  });
  protected readonly activePoint = computed(() => {
    const i = this.active();
    const p = i === null ? undefined : this.points()[i];
    return p ? { t: p[0], v: p[1], x: this.x(p[0]), y: this.y(p[1]) } : null;
  });
  protected readonly summary = computed(() => {
    const vals = this.points().map((p) => p[1]);
    const f = this.format();
    const r = this.reference();
    return `${this.label()} from ${clock(this.t0())} to ${clock(this.t1())}: lowest ${f(Math.min(...vals))}, highest ${f(Math.max(...vals))}, now ${f(vals.at(-1)!)}${r ? `; ${r.name} ${f(r.value)}` : ''}.`;
  });

  protected clockOf(t: number) {
    return clock(t);
  }

  /** The crosshair snaps to the nearest point to the pointer. */
  protected pick(e: PointerEvent) {
    const svg = e.currentTarget as SVGSVGElement;
    const px = e.clientX - svg.getBoundingClientRect().left;
    const pts = this.points();
    let best = 0;
    for (let i = 1; i < pts.length; i++) {
      if (Math.abs(this.x(pts[i][0]) - px) < Math.abs(this.x(pts[best][0]) - px)) best = i;
    }
    this.active.set(best);
  }

  protected key(e: KeyboardEvent) {
    const n = this.points().length;
    const i = this.active() ?? n - 1;
    if (e.key === 'ArrowLeft') this.active.set(Math.max(0, i - 1));
    else if (e.key === 'ArrowRight') this.active.set(Math.min(n - 1, i + 1));
    else if (e.key === 'Home') this.active.set(0);
    else if (e.key === 'End') this.active.set(n - 1);
    else return;
    e.preventDefault();
  }

  protected tipLeft(x: number) {
    return Math.min(Math.max(x - 70, 0), this.width() - 140);
  }
}
