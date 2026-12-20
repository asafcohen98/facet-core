// Vue wrapper: a host <div>; the element core renders into its shadow root (React runs inside the
// element only, so the Vue app needs no React of its own).
import { defineComponent, h, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue';
import { mount, type ElementEvent, type ElementHandle } from '@facet/runtime/element';
import { mountOptions, type ElementPreset, type Kits } from './preset';

export function defineVueElement(name: string, preset: ElementPreset, kits: Kits) {
  return defineComponent({
    name,
    props: {
      sessionUrl: { type: String, required: true },
      sessionBody: { type: Object as PropType<Record<string, unknown>>, required: false },
      version: { type: String, required: false },
      now: { type: Number, required: false },
      refreshKey: { type: [String, Number], required: false },
    },
    emits: { event: (_e: ElementEvent) => true },
    setup(props, { emit }) {
      const host = ref<HTMLDivElement | null>(null);
      let handle: ElementHandle | undefined;
      const start = () => {
        handle?.destroy();
        if (host.value === null) return;
        handle = mount(
          host.value,
          mountOptions(preset, kits, {
            sessionUrl: props.sessionUrl,
            ...(props.sessionBody === undefined ? {} : { sessionBody: props.sessionBody }),
            ...(props.version === undefined ? {} : { version: props.version }),
            ...(props.now === undefined ? {} : { now: props.now }),
            onEvent: (e) => emit('event', e),
          }),
        );
      };
      onMounted(start);
      watch(() => [props.sessionUrl, JSON.stringify(props.sessionBody ?? {}), props.version, props.now], start);
      watch(() => props.refreshKey, () => handle?.reload());
      onBeforeUnmount(() => handle?.destroy());
      return () => h('div', { ref: host, 'data-facet-element-name': preset.element });
    },
  });
}
