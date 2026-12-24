import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { isOffline, onConnectionChange } from '../services/connection';
import { makeStyles } from '../services/theme';

// Une coupure d'un instant (retour au premier plan, changement d'antenne) ne
// mérite pas un bandeau qui clignote
const SHOW_AFTER_MS = 2500;

export function OfflineBanner({ text }: { text: string }) {
  const styles = useStyles();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (offline: boolean) => {
      clearTimeout(timer);
      if (offline) timer = setTimeout(() => setVisible(true), SHOW_AFTER_MS);
      else setVisible(false);
    };
    update(isOffline());
    const unsubscribe = onConnectionChange(update);
    return () => { clearTimeout(timer); unsubscribe(); };
  }, []);

  if (!visible) return null;
  return (
    <View style={styles.banner} accessibilityLiveRegion="polite">
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles(t => ({
  banner: { backgroundColor: t.warnBg, borderBottomWidth: 1, borderBottomColor: t.line, padding: 10 },
  text: { color: t.textSoft, fontSize: 13, textAlign: 'center', lineHeight: 18 },
}));
