import { Component, computed, input } from '@angular/core';
import { UsageFigures } from '../core/models';
import { formatBytes, formatCpu, percentOf, usageTone } from './format';

interface Row {
  label: string;
  used: string | null;
  of: string | null;
  ofName: string;
  pct: number | null;
  tone: string;
}

/** CPU and memory of an app or pod: usage of its limit (or request), with a meter. */
@Component({
  selector: 'app-usage-bars',
  template: `
    @for (r of rows(); track r.label) {
      <div class="usage">
        <div class="row usage-head">
          <span class="usage-label">{{ r.label }}</span>
          <span class="grow usage-value">
            @if (r.used !== null) {
              <strong>{{ r.used }}</strong>
              @if (r.of) { <span class="muted"> of {{ r.of }} {{ r.ofName }}</span> }
            } @else if (r.of) {
              <span class="muted">{{ r.ofName }} {{ r.of }}</span>
            } @else {
              <span class="muted">no request or limit</span>
            }
          </span>
          @if (r.pct !== null && r.used !== null) {
            <span class="usage-pct" [class]="r.tone">{{ r.pct }}%</span>
          }
        </div>
        @if (r.pct !== null && r.used !== null) {
          <div class="meter thin" role="presentation"><span [class]="r.tone" [style.width.%]="r.pct > 100 ? 100 : r.pct"></span></div>
        }
      </div>
    }
  `,
})
export class UsageBars {
  readonly figures = input.required<UsageFigures>();

  protected readonly rows = computed<Row[]>(() => {
    const f = this.figures();
    const row = (label: string, used: number | null, req: number | null, lim: number | null, fmt: (v: number | null) => string): Row => {
      const of = lim ?? req;
      const pct = percentOf(used, of);
      return {
        label,
        used: used === null ? null : fmt(used),
        of: of === null ? null : fmt(of),
        ofName: lim !== null ? 'limit' : 'request',
        pct,
        tone: usageTone(pct),
      };
    };
    return [row('CPU', f.cpu, f.cpuRequest, f.cpuLimit, formatCpu), row('Memory', f.memory, f.memoryRequest, f.memoryLimit, formatBytes)];
  });
}
