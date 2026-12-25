/**
 * Recherche de messages, par-dessus l'écran : dans une conversation, ou dans
 * toutes (SearchEverywhere). Toucher un résultat ramène au message.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  BackHandler, FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { shortDate } from '../services/dates';
import { excerpt, searchMessages } from '../services/search';
import { makeStyles, useTheme, TOUCH, INPUT_RESET } from '../services/theme';

interface Found {
  id: string;
  sender_id: string;
  sent_at: string;
  plaintext?: string;
  error?: boolean;
}

interface Props<T extends Found> {
  messages: T[];
  /** Messages pas encore lus sur le téléphone : ne pas dire « aucun ». */
  loading?: boolean;
  label?: string;
  /** Recherche à reprendre, au retour d'un résultat. */
  initialQuery?: string;
  authorOf: (message: T) => string;
  onPick: (message: T, query: string) => void;
  onClose: () => void;
}

export function MessageSearch<T extends Found>({
  messages, loading, label = 'Rechercher un message', initialQuery = '', authorOf, onPick, onClose,
}: Props<T>) {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState(initialQuery);
  const results = useMemo(() => searchMessages(messages, query), [messages, query]);

  // Bouton retour d'Android : fermer la recherche, pas la conversation
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => sub.remove();
  }, [onClose]);

  return (
    <View style={styles.container} accessibilityViewIsModal>
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder={label}
          placeholderTextColor={theme.textFaint}
          autoFocus={!initialQuery}            // au retour, les résultats plutôt que le clavier
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel={label}
        />
        <TouchableOpacity style={styles.close} onPress={onClose} accessibilityRole="button">
          <Text style={styles.closeText}>Fermer</Text>
        </TouchableOpacity>
      </View>
      <FlatList
        data={results}
        extraData={query}
        keyExtractor={m => m.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        renderItem={({ item }) => (
          <TouchableOpacity style={styles.item} onPress={() => onPick(item, query)} accessibilityRole="button">
            <View style={styles.itemHead}>
              <Text style={styles.author} numberOfLines={1}>{authorOf(item)}</Text>
              <Text style={styles.date}>{shortDate(item.sent_at)}</Text>
            </View>
            <Text style={styles.text} numberOfLines={2}>{excerpt(item.plaintext ?? '', query)}</Text>
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          <Text style={styles.hint}>
            {query.trim()
              ? (loading ? 'Recherche…' : 'Aucun message trouvé.')
              : 'La recherche se fait sur ce téléphone : ce que vous cherchez n\'est jamais envoyé.'}
          </Text>
        }
      />
    </View>
  );
}

const useStyles = makeStyles(t => ({
  container: { ...StyleSheet.absoluteFillObject, backgroundColor: t.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingLeft: 16, paddingRight: 8, paddingBottom: 8,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  input: {
    flex: 1, minHeight: TOUCH, backgroundColor: t.surface, borderRadius: 12,
    borderWidth: 1, borderColor: t.border, paddingHorizontal: 14, paddingVertical: 8,
    color: t.text, fontSize: 16, ...INPUT_RESET,
  },
  close: { minWidth: TOUCH, minHeight: TOUCH, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: t.accent, fontSize: 16, fontWeight: '600' },
  item: {
    minHeight: 64, justifyContent: 'center', gap: 3, paddingHorizontal: 16, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  itemHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  author: { flexShrink: 1, color: t.textSoft, fontSize: 14, fontWeight: '600' },
  date: { color: t.textFaint, fontSize: 13 },
  text: { color: t.text, fontSize: 16, lineHeight: 22 },
  hint: { color: t.textSoft, fontSize: 15, lineHeight: 21, textAlign: 'center', padding: 32 },
}));
