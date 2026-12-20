// Angular wrapper: a standalone component with a host <div>; the element core renders into its
// shadow root. The decorator is applied as a function so the package needs no decorator compiler
// settings; Angular compiles it like any standalone component.
import { Component, EventEmitter, Input, Output, ViewChild, type AfterViewInit, type ElementRef, type OnChanges, type OnDestroy, type Type } from '@angular/core';
import { mount, type ElementEvent, type ElementHandle } from '@facet/runtime/element';
import { mountOptions, type ElementPreset, type Kits } from './preset';

export interface AngularElementInstance extends AfterViewInit, OnChanges, OnDestroy {
  sessionUrl: string;
  sessionBody: Record<string, unknown> | undefined;
  version: string | undefined;
  now: number | undefined;
  refreshKey: string | number | undefined;
  readonly event: EventEmitter<ElementEvent>;
  host: ElementRef<HTMLDivElement> | undefined;
}

export function defineAngularElement(selector: string, preset: ElementPreset, kits: Kits): Type<AngularElementInstance> {
  class FacetAngularElement implements AngularElementInstance {
    sessionUrl = '';
    sessionBody: Record<string, unknown> | undefined;
    version: string | undefined;
    now: number | undefined;
    refreshKey: string | number | undefined;
    readonly event = new EventEmitter<ElementEvent>();
    host: ElementRef<HTMLDivElement> | undefined;
    #handle: ElementHandle | undefined;
    #started = false;
    #lastRefresh: string | number | undefined;

    ngAfterViewInit(): void {
      this.#started = true;
      this.#start();
    }

    ngOnChanges(changes: Record<string, unknown>): void {
      if (!this.#started) return;
      const only = Object.keys(changes);
      if (only.length === 1 && only[0] === 'refreshKey') {
        if (this.refreshKey !== this.#lastRefresh) this.#handle?.reload();
        this.#lastRefresh = this.refreshKey;
        return;
      }
      this.#start();
    }

    ngOnDestroy(): void {
      this.#handle?.destroy();
      this.#handle = undefined;
    }

    #start(): void {
      this.#handle?.destroy();
      const el = this.host?.nativeElement;
      if (el === undefined || this.sessionUrl === '') return;
      this.#handle = mount(
        el,
        mountOptions(preset, kits, {
          sessionUrl: this.sessionUrl,
          ...(this.sessionBody === undefined ? {} : { sessionBody: this.sessionBody }),
          ...(this.version === undefined ? {} : { version: this.version }),
          ...(this.now === undefined ? {} : { now: this.now }),
          onEvent: (e) => this.event.emit(e),
        }),
      );
    }
  }
  for (const name of ['sessionUrl', 'sessionBody', 'version', 'now', 'refreshKey']) Input()(FacetAngularElement.prototype, name);
  Output()(FacetAngularElement.prototype, 'event');
  ViewChild('host', { static: true })(FacetAngularElement.prototype, 'host');
  Component({ selector, standalone: true, template: `<div #host data-facet-element-name="${preset.element}"></div>` })(FacetAngularElement);
  return FacetAngularElement;
}
