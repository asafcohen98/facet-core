import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

// The whole product: a sidebar, several pages. Cordon lifts only the alerts table.
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  template: `
    <div class="shell">
      <nav><a routerLink="/teams/northwind/alerts">Alerts</a> <a routerLink="/settings">Settings</a></nav>
      <main><router-outlet /></main>
    </div>
  `,
})
export class App {}
