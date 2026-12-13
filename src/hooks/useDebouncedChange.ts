import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A value that moves at once on screen and is handed on when it settles, for a
 * control that reports every step on the way to where the user stops.
 */
export function useDebouncedChange<T>(
  value: T,
  onChange: (value: T) => void,
  delayMs: number,
): [T, (value: T) => void] {
  const [shown, setShown] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  const commit = useRef(onChange);
  commit.current = onChange;

  useEffect(() => setShown(value), [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const change = useCallback(
    (next: T) => {
      setShown(next);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => commit.current(next), delayMs);
    },
    [delayMs],
  );

  return [shown, change];
}
