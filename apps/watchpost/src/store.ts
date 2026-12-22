import { create } from 'zustand';

// A client-side store, as many apps keep one: which severities the person wants to see.
interface Filters {
  highOnly: boolean;
  toggleHighOnly: () => void;
}

export const useFilters = create<Filters>((set) => ({
  highOnly: false,
  toggleHighOnly: () => set((s) => ({ highOnly: !s.highOnly })),
}));
