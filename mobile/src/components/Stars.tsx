import React from 'react';
import { Text } from 'react-native';
import { useTheme } from '../services/theme';

const MAX = 5;

/** Étoiles de proximité, 5 au plus (services/affinity.ts) : seules celles obtenues sont montrées. */
export function Stars({ count }: { count: number }) {
  const { star } = useTheme();
  if (count <= 0) return null;
  const on = Math.min(MAX, count);
  return (
    <Text
      style={{ color: star, fontSize: 11, letterSpacing: 0.5 }}
      maxFontSizeMultiplier={1.6}
      accessibilityLabel={`${on} étoile${on > 1 ? 's' : ''} sur ${MAX}`}
    >
      {'★'.repeat(on)}
    </Text>
  );
}
