export interface StudioSection {
  id: string;
  title: string;
  summary: string;
}

/** The Studio screens planned in PLAN.md (M7b), in plain business language. */
export const studioSections: readonly StudioSection[] = [
  { id: 'connect', title: 'Connect', summary: 'Point Facet at your API and component library, once.' },
  { id: 'capabilities', title: 'Capabilities', summary: 'What your product can do, in plain English.' },
  { id: 'exposure', title: 'Exposure map', summary: 'Who can see and do what, per tier, role and account.' },
  { id: 'preview', title: 'Customer-eyes preview', summary: 'See exactly what a customer gets.' },
  { id: 'mapping', title: 'Mapping review', summary: 'Confirm the few bindings Facet is unsure about.' },
  { id: 'audit', title: 'Audit', summary: 'Every decision and action, tamper-evident.' },
];
