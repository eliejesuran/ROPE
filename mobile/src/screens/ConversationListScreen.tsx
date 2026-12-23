import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity,
  StyleSheet, RefreshControl, TextInput, Alert, AppState,
} from 'react-native';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { wipeAllCryptoState } from '../services/crypto';
import { wipeMessageStore, getHistory } from '../services/messageStore';
import { onNewMessage, offNewMessage, onReconnect, offReconnect } from '../services/socket';
import { createCatchUp, type CatchUp } from '../services/catchUp';
import { shareExport } from '../services/dataExport';
import { contactLabel } from '../services/contact';
import { openLegalPage, PRIVACY_URL, TERMS_URL } from '../services/legal';

interface Conversation {
  conversation_id: string;
  contact_id: string;
  display_name: string | null;
  phone_last4: string;
  public_key: string;
  last_ciphertext: string | null;
  last_message_at: string | null;
  contact_deleted?: boolean;
}

// Compte supprimé : la conversation ne vaut que par ce qui reste sur ce
// téléphone. Sans historique local (jamais lu ici, ou supprimé), on la masque.
async function withoutEmptyDeleted(list: Conversation[]): Promise<Conversation[]> {
  const kept = await Promise.all(list.map(async c =>
    !c.contact_deleted || (await getHistory(c.conversation_id)).length > 0));
  return list.filter((_, i) => kept[i]);
}

interface Props {
  onOpenConversation: (conv: Conversation) => void;
}

export default function ConversationListScreen({ onOpenConversation }: Props) {
  const { user, logout } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [searchPhone, setSearchPhone] = useState('');
  const [searching, setSearching] = useState(false);
  const [offline, setOffline] = useState(false);
  const catchUpRef = useRef<CatchUp | null>(null);

  const loadConversations = useCallback(async () => {
    try {
      const { conversations } = await api.contacts.conversations();
      setConversations(await withoutEmptyDeleted(conversations));
      setOffline(false);
    } catch (err: any) {
      console.warn('Failed to load conversations', err.message);
      setOffline(isTransient(err));
      throw err;
    }
  }, []);

  useEffect(() => {
    const catchUp = createCatchUp(loadConversations, isTransient);
    catchUpRef.current = catchUp;
    catchUp.request();
    // Refresh the list on a new message, and whenever the socket or the app
    // comes back: what arrived meanwhile was never delivered live
    onNewMessage(() => { catchUp.request(); });
    onReconnect(() => { catchUp.request(); });
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') catchUp.request();
    });
    return () => {
      catchUp.stop();
      offNewMessage();
      offReconnect();
      appStateSub.remove();
    };
  }, [loadConversations]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await catchUpRef.current?.request();
    setRefreshing(false);
  };

  const handleSearch = async () => {
    if (!searchPhone.trim()) return;
    setSearching(true);
    try {
      const result = await api.contacts.find(searchPhone.trim());
      // Add or update conversation
      setConversations(prev => {
        const exists = prev.find(c => c.conversation_id === result.conversationId);
        if (exists) return prev;
        return [{
          conversation_id: result.conversationId,
          contact_id: result.user.id,
          display_name: result.user.displayName,
          phone_last4: result.user.phoneLast4,
          public_key: result.user.publicKey,
          last_ciphertext: null,
          last_message_at: null,
        }, ...prev];
      });
      setSearchPhone('');
    } catch (err: any) {
      Alert.alert('Introuvable', err.message);
    } finally {
      setSearching(false);
    }
  };

  const renderItem = ({ item }: { item: Conversation }) => (
    <TouchableOpacity style={styles.item} onPress={() => onOpenConversation(item)}>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>
          {item.contact_deleted ? '–' : (item.display_name || `···${item.phone_last4}`)[0].toUpperCase()}
        </Text>
      </View>
      <View style={styles.itemContent}>
        <Text style={styles.itemName}>
          {contactLabel(item)}
        </Text>
        <Text style={styles.itemPreview} numberOfLines={1}>
          {item.contact_deleted ? 'Historique conservé sur ce téléphone'
            : item.last_ciphertext ? '🔒 Message chiffré' : 'Démarrer la conversation'}
        </Text>
      </View>
      {item.last_message_at && (
        <Text style={styles.itemTime}>
          {new Date(item.last_message_at).toLocaleTimeString('fr-BE', {
            hour: '2-digit', minute: '2-digit',
          })}
        </Text>
      )}
    </TouchableOpacity>
  );

  const handleExport = async () => {
    try {
      await shareExport(await api.account.export());
    } catch (err: any) {
      Alert.alert('Erreur', err.message);
    }
  };

  const handleMenu = () => {
    Alert.alert(
      'Menu',
      undefined,
      [
        { text: 'Se déconnecter', onPress: logout },
        { text: 'Exporter mes données (RGPD)', onPress: handleExport },
        {
          text: 'Supprimer mon compte',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Supprimer le compte ?',
              'Toutes vos données seront effacées définitivement (RGPD). Les messages déjà reçus par vos contacts restent sur leurs téléphones. Cette action est irréversible.',
              [
                { text: 'Annuler', style: 'cancel' },
                {
                  text: 'Supprimer',
                  style: 'destructive',
                  onPress: async () => {
                    try {
                      await api.account.delete();
                      // GDPR: wipe ALL local crypto state + decrypted history.
                      // A re-registration must start from a clean slate — stale
                      // identity keys / ratchet states would desync new sessions.
                      await wipeAllCryptoState();
                      await wipeMessageStore();
                      await logout();
                    } catch (err: any) {
                      Alert.alert('Erreur', err.message);
                    }
                  },
                },
              ]
            );
          },
        },
        { text: 'Annuler', style: 'cancel' },
      ]
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>ROPE</Text>
        <TouchableOpacity onPress={handleMenu}>
          <Text style={styles.logoutBtn}>⋯</Text>
        </TouchableOpacity>
      </View>

      {/* Add contact by phone */}
      <View style={styles.searchBar}>
        <TextInput
          style={styles.searchInput}
          placeholder="Ajouter par numéro (+32…)"
          placeholderTextColor="#555"
          keyboardType="phone-pad"
          value={searchPhone}
          onChangeText={setSearchPhone}
          onSubmitEditing={handleSearch}
        />
        <TouchableOpacity
          style={[styles.searchBtn, searching && styles.disabled]}
          onPress={handleSearch}
          disabled={searching}
        >
          <Text style={styles.searchBtnText}>+</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={conversations}
        keyExtractor={(item) => item.conversation_id}
        renderItem={renderItem}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#4f9eff" />
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {offline ? 'Pas de connexion.' : 'Aucune conversation.'}
            </Text>
            <Text style={styles.emptyHint}>
              {offline
                ? 'Vos conversations s\'afficheront au retour du réseau.'
                : 'Ajoutez un contact en entrant son numéro ci-dessus.'}
            </Text>
          </View>
        }
      />

      <View style={styles.footer}>
        <Text style={styles.footerText}>
          🔒 End-to-end encrypted · EU-hosted · GDPR
        </Text>
        {/* Liens légaux toujours visibles (Apple 5.1.1, Google Play) */}
        <View style={styles.footerLinks}>
          <TouchableOpacity onPress={() => openLegalPage(PRIVACY_URL)} accessibilityRole="link">
            <Text style={styles.footerLink}>Confidentialité</Text>
          </TouchableOpacity>
          <Text style={styles.footerSep}>·</Text>
          <TouchableOpacity onPress={() => openLegalPage(TERMS_URL)} accessibilityRole="link">
            <Text style={styles.footerLink}>Conditions d'utilisation</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0f' },
  header: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', paddingHorizontal: 20,
    paddingTop: 60, paddingBottom: 16,
    borderBottomWidth: 1, borderBottomColor: '#1a1a2e',
  },
  headerTitle: { fontSize: 24, fontWeight: '800', color: '#4f9eff' },
  logoutBtn: { color: '#555', fontSize: 14 },
  searchBar: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: '#1a1a2e',
  },
  searchInput: {
    flex: 1, backgroundColor: '#161622',
    borderRadius: 10, paddingHorizontal: 14,
    paddingVertical: 10, color: '#fff', fontSize: 15,
    borderWidth: 1, borderColor: '#2a2a40',
  },
  searchBtn: {
    backgroundColor: '#4f9eff', borderRadius: 10,
    width: 44, alignItems: 'center', justifyContent: 'center',
  },
  searchBtnText: { color: '#fff', fontSize: 22, fontWeight: '300' },
  disabled: { opacity: 0.4 },
  item: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: '#111120',
  },
  avatar: {
    width: 46, height: 46, borderRadius: 23,
    backgroundColor: '#1a2a4a',
    alignItems: 'center', justifyContent: 'center',
    marginRight: 12,
  },
  avatarText: { color: '#4f9eff', fontSize: 18, fontWeight: '700' },
  itemContent: { flex: 1 },
  itemName: { color: '#fff', fontSize: 16, fontWeight: '600', marginBottom: 3 },
  itemPreview: { color: '#555', fontSize: 13 },
  itemTime: { color: '#444', fontSize: 12 },
  empty: { alignItems: 'center', paddingTop: 80 },
  emptyText: { color: '#666', fontSize: 16, marginBottom: 8 },
  emptyHint: { color: '#444', fontSize: 13, textAlign: 'center', paddingHorizontal: 32 },
  footer: {
    paddingTop: 12, paddingBottom: 4, alignItems: 'center',
    borderTopWidth: 1, borderTopColor: '#111120',
  },
  footerText: { color: '#333', fontSize: 11 },
  footerLinks: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footerLink: { color: '#4f9eff', fontSize: 12, paddingVertical: 10, paddingHorizontal: 4 },
  footerSep: { color: '#333', fontSize: 12 },
});
