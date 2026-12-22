import { useEffect, useState } from 'react';

/** `value`, staying true for `ms` after it turns false. */
export function useLinger(value: boolean, ms: number): boolean {
  const [held, setHeld] = useState(value);
  if (value && !held) setHeld(true);
  useEffect(() => {
    if (value || !held) return;
    const id = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(id);
  }, [value, held, ms]);
  return value || held;
}
