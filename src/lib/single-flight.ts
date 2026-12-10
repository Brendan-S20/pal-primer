import { useCallback, useRef } from "react";

/**
 * Fires a mutation at most once at a time. `isPending` only reaches a button
 * a render after `mutate()`, so a double Enter or double tap that lands inside
 * that gap would start the same create twice. The ref flips synchronously, in
 * the same event, and is released when the call settles.
 */
export function useSingleFlight<V>(mutate: (vars: V, opts: { onSettled: () => void }) => void) {
  const inFlight = useRef(false);
  return useCallback(
    (vars: V) => {
      if (inFlight.current) return;
      inFlight.current = true;
      mutate(vars, {
        onSettled: () => {
          inFlight.current = false;
        },
      });
    },
    [mutate],
  );
}
