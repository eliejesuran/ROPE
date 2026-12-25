import React from 'react';
import { Text } from 'react-native';
import { useTheme } from '../services/theme';

const MAX = 5;

/** Étoiles de proximité, sur 5 (services/affinity.ts). Rien tant qu'aucun message n'est échangé. */
export function Stars({ count }: { count: number }) {
  const { star, starOff } = useTheme();
  if (count <= 0) return null;
  const on = Math.min(MAX, count);
  return (
    <Text
      style={{ color: star, fontSize: 11, letterSpacing: 0.5 }}
      maxFontSizeMultiplier={1.6}
      accessibilityLabel={`${on} étoile${on > 1 ? 's' : ''} sur ${MAX}`}
    >
      {'★'.repeat(on)}
      <Text style={{ color: starOff }}>{'★'.repeat(MAX - on)}</Text>
    </Text>
  );
}
