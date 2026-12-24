import { defineStore } from 'pinia';

// A client-side store, as many apps keep one: which severities the person wants to see.
export const useFilters = defineStore('filters', {
  state: () => ({ highOnly: false }),
  actions: {
    toggleHighOnly() {
      this.highOnly = !this.highOnly;
    },
  },
});
