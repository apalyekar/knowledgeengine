import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

/**
 * False during the server render and hydration, true once the component runs in the browser. Used for a
 * `data-ready` attribute, so automated checks wait until a control actually responds to input.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
