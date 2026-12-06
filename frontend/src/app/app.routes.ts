import { Routes } from '@angular/router';
import { confirmLeaveUnsavedKey } from './core/api-keys/unsaved-key';
import { authGuard, guestGuard } from './core/auth/auth.guards';
import { ApiKeys } from './features/api-keys/api-keys';
import { Home } from './features/home/home';
import { JiraSettings } from './features/jira-settings/jira-settings';
import { Login } from './features/login/login';
import { AppShell } from './layout/app-shell';

export const routes: Routes = [
  { path: 'login', component: Login, canActivate: [guestGuard], title: 'Sign in · IdentityHub' },
  {
    // Every signed-in page shares the shell. The guard runs for each child,
    // as it did when each route had its own.
    path: '',
    component: AppShell,
    canActivateChild: [authGuard],
    children: [
      { path: '', pathMatch: 'full', component: Home, title: 'Findings · IdentityHub' },
      {
        path: 'settings/jira',
        component: JiraSettings,
        title: 'Jira connection · IdentityHub',
      },
      {
        path: 'settings/api-keys',
        component: ApiKeys,
        // Asks before leaving while a new key's secret awaits "I've saved this key".
        canDeactivate: [confirmLeaveUnsavedKey],
        title: 'API keys · IdentityHub',
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
