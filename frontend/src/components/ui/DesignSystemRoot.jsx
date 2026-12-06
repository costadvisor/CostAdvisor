import { useEffect } from 'react';
import { useVariant } from '../../journeys/variants';
import { DESIGNS, applyDesign } from '../../utils/theme';

/* Mounted once in App (consolidation M2). Puts the type-and-colour version on
 * <html data-design="b|a">, where styles.css picks it up for the light themes.
 * The version is one area of the design-version dock, B first (recommended):
 *   B  sans body, figures in mono, StaminaChem palette
 *   A  today's fonts on Paper
 * theme.js applies the stored pick before the first paint; this keeps it in
 * step when someone switches in the dock. Renders nothing. */
export const DESIGN_LABELS = {
  title: 'Type and colour (light theme)',
  b: 'Version B: sans body, numbers in mono, StaminaChem palette',
  a: 'Version A: today’s fonts, Paper',
};

export default function DesignSystemRoot() {
  const design = useVariant('design', DESIGNS, DESIGN_LABELS);
  useEffect(() => { applyDesign(design); }, [design]);
  return null;
}
