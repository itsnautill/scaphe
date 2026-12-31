import { SUBJECT_COLORS } from './sample';

/**
 * Map a stored subject color to its display token.
 * Stored hex values never change. The token provides the stripe/dot color
 * for the current theme, so unknown imported colors still get a stable hue.
 */
export function subjectColor(hex: string | null | undefined): string {
  const key = (hex ?? '').toLowerCase();
  const idx = SUBJECT_COLORS.findIndex((c) => c.hex.toLowerCase() === key);
  if (idx >= 0) return `var(--subject-${idx + 1})`;
  if (/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(key)) return key;
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return `var(--subject-${(hash % SUBJECT_COLORS.length) + 1})`;
}
