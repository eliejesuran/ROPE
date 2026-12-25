import React from 'react';
import { View } from 'react-native';
import { LEVEL_MAX } from '../services/content';
import { useTheme } from '../services/theme';

/** Forme d'onde d'un message vocal ; `progress` (0 à 1) est déjà écouté. */
export function Waveform({ levels, progress = 0 }: { levels: number[]; progress?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{ flex: 1, height: 28, flexDirection: 'row', alignItems: 'center', gap: 2 }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {levels.map((level, i) => (
        <View
          key={i}
          style={{
            flex: 1, maxWidth: 3, borderRadius: 2,
            height: 3 + (25 * level) / LEVEL_MAX,
            backgroundColor: (i + 1) / levels.length <= progress ? theme.accent : theme.textFaint,
          }}
        />
      ))}
    </View>
  );
}
