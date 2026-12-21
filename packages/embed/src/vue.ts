// Vue: a Cordon view as a composable, for the company's own Vue components. Call it in setup(); the view
// stops following changes when the component's scope ends. `state` is a shallow ref of CordonViewState.
//
//   const { state, act } = useCordonView(cordon, 'alerts', { severity: 'critical' });
//   <tr v-for="row in state.status === 'ready' ? state.rows : []" :key="row.id"> ...
//     <button v-if="row.actions.some(a => a.id === 'resolve')" @click="act(row.id, 'resolve')">Resolve</button>
import { getCurrentScope, onScopeDispose, shallowRef, type ShallowRef } from 'vue';
import type { CordonClient } from './client';
import { createCordonView, type CordonView, type CordonViewOptions, type CordonViewState } from './view';

export interface UseCordonView {
  readonly state: ShallowRef<CordonViewState>;
  readonly act: CordonView['act'];
  readonly has: CordonView['has'];
  readonly refresh: CordonView['refresh'];
  readonly view: CordonView;
}

export function useCordonView(client: CordonClient, widget: string, params: Record<string, string> = {}, opts: CordonViewOptions = {}): UseCordonView {
  const view = createCordonView(client, widget, params, opts);
  const state = shallowRef<CordonViewState>(view.get());
  const stop = view.subscribe((s) => { state.value = s; });
  if (getCurrentScope() !== undefined) onScopeDispose(stop);
  return { state, act: view.act, has: view.has, refresh: view.refresh, view };
}

export * from './view';
