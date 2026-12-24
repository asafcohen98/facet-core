import { Injectable, signal } from '@angular/core';

// A client-side store, as many apps keep one: which severities the person wants to see.
@Injectable({ providedIn: 'root' })
export class Filters {
  readonly highOnly = signal(false);
  toggleHighOnly(): void {
    this.highOnly.update((v) => !v);
  }
}
