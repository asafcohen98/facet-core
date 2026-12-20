// React wrapper: a host <div>; the element core renders into its shadow root.
import { createElement, useEffect, useRef, type ReactNode } from 'react';
import { mount, type ElementHandle } from '@facet/runtime/element';
import { mountOptions, type ElementPreset, type ElementProps, type Kits } from './preset';

export interface ReactElementProps extends ElementProps {
  readonly className?: string;
  /** Changes to this value refetch the element (e.g. after an action elsewhere on the page). */
  readonly refreshKey?: string | number;
}

export type FacetReactElement = ((props: ReactElementProps) => ReactNode) & { readonly displayName: string; readonly preset: ElementPreset };

export function defineReactElement(name: string, preset: ElementPreset, kits: Kits): FacetReactElement {
  function FacetElement(props: ReactElementProps): ReactNode {
    const ref = useRef<HTMLDivElement>(null);
    const handle = useRef<ElementHandle | undefined>(undefined);
    const events = useRef(props.onEvent);
    events.current = props.onEvent;
    const bodyKey = JSON.stringify(props.sessionBody ?? {});

    useEffect(() => {
      const host = ref.current;
      if (host === null) return undefined;
      const { onEvent: _ignored, ...rest } = props;
      const h = mount(host, mountOptions(preset, kits, { ...rest, onEvent: (e) => events.current?.(e) }));
      handle.current = h;
      return () => {
        h.destroy();
        handle.current = undefined;
      };
      // Remount only when what the element is changes; callbacks are read through a ref.
    }, [props.sessionUrl, bodyKey, props.version, props.now]);

    useEffect(() => {
      if (props.refreshKey !== undefined) handle.current?.reload();
    }, [props.refreshKey]);

    return createElement('div', { ref, className: props.className, 'data-facet-element-name': preset.element });
  }
  return Object.assign(FacetElement, { displayName: name, preset });
}
