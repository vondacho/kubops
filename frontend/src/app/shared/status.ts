import { Component, computed, input } from '@angular/core';

const GOOD = ['Running', 'Succeeded', 'Completed', 'Normal', 'ok'];
const BAD = ['CrashLoopBackOff', 'Error', 'Failed', 'ImagePullBackOff', 'ErrImagePull', 'OOMKilled', 'Warning', 'error', 'denied', 'Evicted'];

/** Coloured pill for a status word. */
@Component({
  selector: 'app-status',
  host: { class: 'pill', '[class.good]': 'tone() === "good"', '[class.bad]': 'tone() === "bad"', '[class.warn]': 'tone() === "warn"' },
  template: `{{ value() }}`,
})
export class StatusPill {
  readonly value = input.required<string>();
  protected readonly tone = computed(() => {
    const v = this.value();
    if (GOOD.includes(v)) return 'good';
    if (BAD.includes(v)) return 'bad';
    return 'warn';
  });
}
