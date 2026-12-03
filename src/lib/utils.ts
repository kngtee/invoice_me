import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Conditional class names, with conflicts resolved.
 *
 * `twMerge` is the reason this exists: `cn('p-2', props.className)` has to let a
 * caller's `p-4` win, and plain concatenation would leave both in the string with
 * the loser decided by CSS order.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
