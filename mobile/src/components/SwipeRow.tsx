/**
 * Ligne que l'on glisse, vers la gauche ou la droite : un seul geste, une seule
 * action. Elle revient ensuite à sa place. Le geste n'est jamais le seul moyen :
 * chaque écran propose aussi l'action à VoiceOver.
 */
import React, { useMemo, useRef, useState } from 'react';
import { Animated, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { makeStyles } from '../services/theme';

const TRIGGER = 56;      // au-delà, relâcher déclenche l'action
const REACH = 84;        // la ligne ne va pas plus loin

interface Props {
  hint: string;          // découvert sous la ligne : « ↩ », « Non lue »
  onSwipe: () => void;
  enabled?: boolean;
  children: React.ReactNode;
}

export function SwipeRow({ hint, onSwipe, enabled = true, children }: Props) {
  const styles = useStyles();
  const x = useRef(new Animated.Value(0)).current;
  // L'indication n'existe que pendant le geste : une longue conversation compte
  // des centaines de lignes, qui la prépareraient toutes pour rien
  const [sliding, setSliding] = useState(false);
  const action = useRef(onSwipe);
  action.current = onSwipe;

  const pan = useMemo(() => Gesture.Pan()
    .runOnJS(true)
    .enabled(enabled)
    // Franchement de côté : un défilement un peu penché reste un défilement
    .activeOffsetX([-18, 18])
    .failOffsetY([-12, 12])
    .onStart(() => setSliding(true))
    .onUpdate(e => x.setValue(Math.max(-REACH, Math.min(REACH, e.translationX))))
    .onEnd((e, completed) => {
      if (completed && Math.abs(e.translationX) >= TRIGGER) action.current();
    })
    .onFinalize(() => {
      Animated.spring(x, { toValue: 0, bounciness: 0, speed: 20, useNativeDriver: true })
        .start(({ finished }) => { if (finished) setSliding(false); });
    }), [enabled, x]);

  const shown = (side: 1 | -1) => ({
    opacity: x.interpolate({
      inputRange: side === 1 ? [0, TRIGGER] : [-TRIGGER, 0],
      outputRange: side === 1 ? [0, 1] : [1, 0],
      extrapolate: 'clamp',
    }),
  });

  const hintStyle = [styles.hint, hint.length <= 2 && styles.symbol];

  return (
    <GestureDetector gesture={pan}>
      <View>
        {sliding && (
          <View style={styles.under} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Animated.View style={shown(1)}><Text style={hintStyle}>{hint}</Text></Animated.View>
            <Animated.View style={shown(-1)}><Text style={hintStyle}>{hint}</Text></Animated.View>
          </View>
        )}
        <Animated.View style={{ transform: [{ translateX: x }] }}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const useStyles = makeStyles(t => ({
  under: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16,
  },
  hint: { color: t.accent, fontSize: 15, fontWeight: '700' },
  symbol: { fontSize: 26 },
}));
