/** Texte d'un message, ses adresses web soulignées et ouvertes au toucher. */
import React from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { openLink, splitLinks } from '../services/links';
import { makeStyles } from '../services/theme';

interface Props {
  text: string;
  style?: StyleProp<TextStyle>;
  onLongPress?: () => void;     // un lien garde les touchers pour lui : l'appui long de la bulle aussi
}

export function LinkedText({ text, style, onLongPress }: Props) {
  const styles = useStyles();
  return (
    <Text style={style}>
      {splitLinks(text).map((part, i) => {
        const { url } = part;
        if (!url) return part.text;
        return (
          <Text
            key={i}
            style={styles.link}
            onPress={() => openLink(url)}
            onLongPress={onLongPress}
            accessibilityRole="link"
          >
            {part.text}
          </Text>
        );
      })}
    </Text>
  );
}

const useStyles = makeStyles(t => ({
  link: { color: t.accent, textDecorationLine: 'underline' },
}));
