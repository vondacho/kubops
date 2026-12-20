import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'apps' },
  { path: 'apps', title: 'Apps', loadComponent: () => import('./pages/workloads').then((m) => m.WorkloadsPage) },
  { path: 'apps/:kind/:name', title: 'App', loadComponent: () => import('./pages/workload-detail').then((m) => m.WorkloadDetailPage) },
  { path: 'pods', title: 'Pods', loadComponent: () => import('./pages/pods').then((m) => m.PodsPage) },
  { path: 'pods/:name', title: 'Pod', loadComponent: () => import('./pages/pod-detail').then((m) => m.PodDetailPage) },
  { path: 'events', title: 'Events', loadComponent: () => import('./pages/events').then((m) => m.EventsPage) },
  { path: 'shell', title: 'Shell', loadComponent: () => import('./pages/shell').then((m) => m.ShellPage) },
  { path: 'journal', title: 'Journal', loadComponent: () => import('./pages/journal').then((m) => m.JournalPage) },
  { path: 'login', title: 'Sign in', loadComponent: () => import('./pages/login').then((m) => m.LoginPage) },
  { path: '**', redirectTo: 'apps' },
];
