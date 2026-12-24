import { writable } from 'svelte/store';

// A client-side store, as many apps keep one: which severities the person wants to see.
export const highOnly = writable(false);
export const toggleHighOnly = () => highOnly.update((v) => !v);
