import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { makeStyles, TOUCH } from '../services/theme';

interface Props {
  author: string;
  text: string;
  onPress?: () => void;       // aller au message cité
  onLongPress?: () => void;
  onRemove?: () => void;      // au-dessus du champ de saisie : renoncer à répondre
}

/** Message auquel on répond : dans la bulle, et au-dessus du champ de saisie. */
export function QuoteView({ author, text, onPress, onLongPress, onRemove }: Props) {
  const styles = useStyles();
  return (
    <View style={[styles.row, onRemove && styles.composing]}>
      <TouchableOpacity
        style={styles.quote}
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={!onPress && !onLongPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={`En réponse à ${author} : ${text}`}
      >
        <Text style={styles.author} numberOfLines={1}>{author}</Text>
        <Text style={styles.text} numberOfLines={2}>{text}</Text>
      </TouchableOpacity>
      {onRemove && (
        <TouchableOpacity
          style={styles.remove}
          onPress={onRemove}
          accessibilityRole="button"
          accessibilityLabel="Ne plus répondre à ce message"
        >
          <Text style={styles.removeText}>✕</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const useStyles = makeStyles(t => ({
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  composing: { marginBottom: 0, paddingLeft: 12, paddingTop: 8 },
  quote: { flexGrow: 1, flexShrink: 1, borderLeftWidth: 3, borderLeftColor: t.accent, paddingLeft: 8, paddingVertical: 2 },
  author: { color: t.accent, fontSize: 13, fontWeight: '700' },
  text: { color: t.textSoft, fontSize: 14, lineHeight: 19 },
  remove: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  removeText: { color: t.textSoft, fontSize: 18 },
}));
