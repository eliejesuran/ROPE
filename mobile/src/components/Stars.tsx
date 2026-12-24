import React from 'react';
import { Text } from 'react-native';
import { useTheme } from '../services/theme';

/** Toutes petites étoiles de proximité (services/affinity.ts). Rien à 0. */
export function Stars({ count }: { count: number }) {
  const { star } = useTheme();
  if (count <= 0) return null;
  return (
    <Text
      style={{ color: star, fontSize: 9, letterSpacing: 0.5 }}
      maxFontSizeMultiplier={1.6}
      accessibilityLabel={`${count} étoile${count > 1 ? 's' : ''} sur 5`}
    >
      {'★'.repeat(count)}
    </Text>
  );
}
