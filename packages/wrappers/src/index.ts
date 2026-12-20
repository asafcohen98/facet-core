/** Framework wrappers over the element core (M5). Generated per vendor by `scripts/generate.ts`. */
export { mountOptions, type ElementPreset, type ElementProps, type Kits } from './preset';
export { defineReactElement, type ReactElementProps, type FacetReactElement } from './react';
export { defineVueElement } from './vue';
export { defineAngularElement, type AngularElementInstance } from './angular';
export { defineGlobal, type GlobalApi } from './global';
export { embedFrame, type FrameEmbedOptions, type FrameHandle } from './frame/parent';
export { startFrame, type FrameOptions } from './frame/child';
export { asFrameMessage, asParentMessage, type FrameToParent, type ParentToFrame } from './frame/protocol';
export type { ElementEvent, ElementHandle } from '@facet/runtime/element';
