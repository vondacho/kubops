import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { Ui } from './core/ui';
import { ClusterApi } from './core/cluster-api';

describe('App', () => {
  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'login', children: [] }, { path: '**', children: [] }]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('shows namespace and user from the session', async () => {
    const fixture = TestBed.createComponent(App);
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/session')
      .flush({ user: 'alice', namespace: 'shop', namespaces: ['shop'], quickCommands: [], execRestricted: false });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.ns')?.textContent).toContain('shop');
    expect(el.querySelector('.user')?.textContent).toContain('alice');
    expect(el.querySelectorAll('.tabbar a').length).toBe(5);
  });

  it('confirmation sheet resolves with the user choice', async () => {
    const fixture = TestBed.createComponent(App);
    const ui = TestBed.inject(Ui);
    const answer = ui.confirm({ title: 'Delete pod?', message: 'x', confirmLabel: 'Delete', danger: true });
    TestBed.tick();
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.sheet button');
    buttons[1].click();
    expect(await answer).toBe(true);
    TestBed.tick();
    expect((fixture.nativeElement as HTMLElement).querySelector('.sheet')).toBeNull();
  });

  it('offers a namespace picker and sends cluster calls to the picked namespace', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const cluster = TestBed.inject(ClusterApi);
    TestBed.tick();
    http
      .expectOne('/api/session')
      .flush({ user: 'alice', namespace: 'shop', namespaces: ['shop', 'payments'], quickCommands: [], execRestricted: false });
    await fixture.whenStable();
    const select = (fixture.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('.ns select')!;
    expect([...select.options].map((o) => o.value)).toEqual(['shop', 'payments']);
    expect(cluster.ns()).toBe('shop');

    select.value = 'payments';
    select.dispatchEvent(new Event('change'));
    TestBed.tick();
    expect(cluster.ns()).toBe('payments');
    expect(localStorage.getItem('kubops.namespace')).toBe('payments');

    const done = cluster.deletePod('web-1');
    http.expectOne({ method: 'DELETE', url: '/api/ns/payments/pods/web-1' }).flush({ ok: true });
    await done;
  });

  it('hides the namespace on the sign-in screen', async () => {
    const fixture = TestBed.createComponent(App);
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/session')
      .flush({ user: 'alice', namespace: 'shop', namespaces: ['shop', 'payments'], quickCommands: [], execRestricted: false });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.ns select')).not.toBeNull();

    await TestBed.inject(Router).navigateByUrl('/login');
    TestBed.tick();
    expect(el.querySelector('.ns')).toBeNull();

    await TestBed.inject(Router).navigateByUrl('/apps');
    TestBed.tick();
    expect(el.querySelector('.ns select')).not.toBeNull();
  });
});
