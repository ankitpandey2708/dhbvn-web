'use client';

import { useState, type SetStateAction } from 'react';

/**
 * `useState` that resets to `initial` whenever `key` changes — in the SAME render.
 *
 * Use this for UI state that belongs to one district/resource (a filter, an open
 * panel). It replaces the `useEffect(() => setX(initial), [key])` pattern, which
 * renders one frame of the old key's state against the new key's data.
 */
export function useKeyedState<T>(key: string, initial: T) {
  const [state, setState] = useState<{ key: string; value: T }>({ key, value: initial });
  // Record the key change now ("adjust state during render"). Without this the
  // stored pair still names the old key, so returning to it (A → B → A before
  // anything is set on B) would bring A's value back.
  if (state.key !== key) setState({ key, value: initial });
  const value = state.key === key ? state.value : initial;

  const set = (next: SetStateAction<T>) =>
    setState(s => {
      const current = s.key === key ? s.value : initial;
      const value = typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
      return { key, value };
    });

  return [value, set] as const;
}
