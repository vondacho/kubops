import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { Ui } from './core/ui';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('shows namespace and user from the session', async () => {
    const fixture = TestBed.createComponent(App);
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/session')
      .flush({ user: 'alice', namespace: 'shop', quickCommands: [], execRestricted: false });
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
});
