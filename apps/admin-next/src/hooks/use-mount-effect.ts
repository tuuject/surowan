import { useEffect } from 'react';

/** Runs once when the component mounts; the cleanup it returns runs on unmount. */
export function useMountEffect(effect: () => undefined | (() => void)): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a mount effect reads the first render's values on purpose
  useEffect(effect, []);
}
