/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/** Screens as wide as a phone held upright; the stylesheets use the same width. */
export const NARROW_SCREEN = "(max-width: 639.98px)";
/** Screens pointed at with a finger. */
export const COARSE_POINTER = "(pointer: coarse)";

/** Whether the screen matches a media query now. */
export const matchesMedia = (query: string): boolean => window.matchMedia(query).matches;

/** Calls `onChange` whenever the screen starts or stops matching `query`; returns the way out. */
export function watchMedia(query: string, onChange: (matches: boolean) => void): () => void {
  const media = window.matchMedia(query);
  const listener = (event: MediaQueryListEvent): void => onChange(event.matches);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
