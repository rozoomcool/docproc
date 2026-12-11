import { useCallback, useLayoutEffect, useRef } from 'react';

// Stable subscription / event handler with access to the latest committed view.
export function useHandler(fn) {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args) => ref.current(...args), []);
}

export function peerStream() {
  const watchers = new Set();
  let snapshot = [];
  return {
    subscribe(cb) {
      watchers.add(cb);
      return () => watchers.delete(cb);
    },
    read: () => snapshot,
    publish(value) {
      snapshot = value;
      for (const cb of watchers) cb();
    },
  };
}
