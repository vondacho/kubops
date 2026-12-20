import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { WorkloadsPage } from './pages/workloads';
import { formatBytes, formatCpu, percentOf, usageTone } from './shared/format';
import { UsageChart } from './shared/usage-chart';

describe('usage formatting', () => {
  it('formats CPU in millicores and cores', () => {
    expect(formatCpu(45)).toBe('45m');
    expect(formatCpu(999.6)).toBe('1000m');
    expect(formatCpu(1000)).toBe('1 core');
    expect(formatCpu(1200)).toBe('1.2 cores');
    expect(formatCpu(12000)).toBe('12 cores');
    expect(formatCpu(null)).toBe('–');
  });

  it('formats bytes in binary units', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(210 * 1024 ** 2)).toBe('210 MiB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GiB');
    expect(formatBytes(undefined)).toBe('–');
  });

  it('computes shares and tones', () => {
    expect(percentOf(120, 500)).toBe(24);
    expect(percentOf(120, null)).toBeNull();
    expect(percentOf(null, 500)).toBeNull();
    expect(usageTone(79)).toBe('good');
    expect(usageTone(80)).toBe('warn');
    expect(usageTone(96)).toBe('bad');
    expect(usageTone(null)).toBe('');
  });
});

@Component({
  imports: [UsageChart],
  template: `<app-usage-chart [points]="points()" label="Memory" [format]="fmt" [reference]="ref()" [binary]="true" />`,
})
class ChartHost {
  readonly points = signal<[number, number][]>([
    [1000, 300 * 1024 ** 2],
    [1060, 320 * 1024 ** 2],
    [1120, 310 * 1024 ** 2],
  ]);
  readonly ref = signal<{ name: string; value: number } | null>({ name: 'limit', value: 512 * 1024 ** 2 });
  readonly fmt = formatBytes;
}

describe('UsageChart', () => {
  it('draws the series, the limit line and a data table', async () => {
    const fixture = TestBed.createComponent(ChartHost);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const line = el.querySelector('path.line')!.getAttribute('d')!;
    expect(line.startsWith('M')).toBe(true);
    expect(line.match(/L/g)?.length).toBe(2);
    expect(el.querySelector('line.ref')).not.toBeNull();
    expect(el.querySelector('.ref-label')?.textContent).toContain('limit 512 MiB');
    expect(el.querySelector('svg')?.getAttribute('aria-label')).toContain('Memory');
    expect(el.querySelectorAll('.chart-data tbody tr').length).toBe(3);
    // binary axis: round MiB steps
    expect([...el.querySelectorAll('text.axis')].map((t) => t.textContent?.trim())).toContain('500 MiB');
  });

  it('names a limit far above the data instead of flattening the line', async () => {
    const fixture = TestBed.createComponent(ChartHost);
    fixture.componentInstance.ref.set({ name: 'limit', value: 8 * 1024 ** 3 });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('line.ref')).toBeNull();
    expect(el.querySelector('.chart-note')?.textContent).toContain('limit 8 GiB (above the chart)');
  });

  it('says so when there is no data', async () => {
    const fixture = TestBed.createComponent(ChartHost);
    fixture.componentInstance.points.set([]);
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('.chart-empty')?.textContent).toContain('No data');
  });
});

describe('Apps page usage', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
  });

  async function open() {
    const fixture = TestBed.createComponent(WorkloadsPage);
    const http = TestBed.inject(HttpTestingController);
    TestBed.tick();
    http.expectOne('/api/session').flush({ user: 'alice', namespace: 'shop', namespaces: ['shop'], quickCommands: [], execRestricted: false });
    // let the session resource settle, then the list resources start
    await new Promise((r) => setTimeout(r));
    TestBed.tick();
    http.expectOne('/api/ns/shop/workloads').flush([
      { kind: 'Deployment', name: 'web', replicas: 2, ready: 2, available: 2, images: ['web:1'], selector: { app: 'web' } },
    ]);
    return { fixture, http };
  }

  it('shows CPU and memory of each app against its limit', async () => {
    const { fixture, http } = await open();
    http.expectOne('/api/ns/shop/usage').flush({
      metrics: true,
      pods: [],
      workloads: [
        { kind: 'Deployment', name: 'web', pods: 2, cpu: 120, memory: 470 * 1024 ** 2, cpuRequest: 200, cpuLimit: 500, memoryRequest: null, memoryLimit: 512 * 1024 ** 2 },
      ],
    });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const text = el.querySelector('app-usage-bars')?.textContent?.replace(/\s+/g, ' ');
    expect(text).toContain('120m of 500m limit');
    expect(text).toContain('470 MiB of 512 MiB limit');
    expect(el.querySelector('.usage-pct.warn')?.textContent).toContain('92%');
    expect(el.querySelector('a.plain')?.getAttribute('href')).toBe('/apps/Deployment/web');
  });

  it('explains when live usage is unavailable', async () => {
    const { fixture, http } = await open();
    http.expectOne('/api/ns/shop/usage').flush({ metrics: false, reason: 'no metrics API (is metrics-server installed?)', pods: [], workloads: [] });
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('.muted-banner')?.textContent).toContain('metrics-server');
  });
});
