import { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth/auth.guards';
import { ApiKeys } from './features/api-keys/api-keys';
import { Home } from './features/home/home';
import { JiraSettings } from './features/jira-settings/jira-settings';
import { Login } from './features/login/login';

export const routes: Routes = [
  { path: 'login', component: Login, canActivate: [guestGuard], title: 'Sign in · IdentityHub' },
  { path: '', component: Home, canActivate: [authGuard], title: 'IdentityHub' },
  {
    path: 'settings/jira',
    component: JiraSettings,
    canActivate: [authGuard],
    title: 'Jira connection · IdentityHub',
  },
  {
    path: 'settings/api-keys',
    component: ApiKeys,
    canActivate: [authGuard],
    title: 'API keys · IdentityHub',
  },
  { path: '**', redirectTo: '' },
];
