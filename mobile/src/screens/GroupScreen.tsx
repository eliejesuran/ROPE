/**
 * Conversation de groupe. Tout ce qui s'affiche vient de ce téléphone : une passe
 * range d'abord ce qui attend sur le serveur (groups.ts), puis l'historique est relu.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, BackHandler, Keyboard, View } from 'react-native';
import { Conversation, StatusBanner, useMessages, type Message } from '../components/Conversation';
import { OfflineBanner } from '../components/OfflineBanner';
import { useGroup } from '../components/useGroups';
import { isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { createCatchUp } from '../services/catchUp';
import { getContactBook, type ContactBook } from '../services/contactBook';
import { refreshConversations } from '../services/conversationCache';
import { allGroups, groupLabel, memberLabel, subscribeGroups } from '../services/groupStore';
import { receiveGroup } from '../services/groups';
import { fetchAllMedia } from '../services/media';
import { sameList } from '../services/messageList';
import { getHistory } from '../services/messageStore';
import { outbox } from '../services/outbox';
import {
  getSocket, offGroupEvent, offNewMessage, offReconnect, onGroupEvent, onNewMessage, onReconnect,
} from '../services/socket';
import { useTheme } from '../services/theme';
import GroupInfoScreen, { AddMembersScreen } from './GroupInfoScreen';

interface Props {
  groupId: string;
  initialBook?: ContactBook | null;
  openAt?: string;                         // message trouvé par la recherche générale
  onBack: () => void;
}

export default function GroupScreen({ groupId, initialBook, openAt, onBack }: Props) {
  const { user } = useAuth();
  const selfId = user!.id;
  const theme = useTheme();
  const group = useGroup(groupId);
  const [book, setBook] = useState<ContactBook | null>(initialBook ?? null);
  const { messages, setMessages, pending } = useMessages(groupId);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [view, setView] = useState<'chat' | 'info' | 'add'>('chat');   // par-dessus la conversation, qui garde son brouillon

  const showHistory = useCallback(async () => {
    const history = await getHistory(groupId);
    setMessages(prev => {
      // Un message envoyé d'ici garde sa place à l'écran (useMessages)
      const sent = new Map(prev.map(m => [m.id, m.client_id]));
      const next: Message[] = history.map(m => ({ ...m, client_id: sent.get(m.id) }));
      return sameList(next, prev) ? prev : next;
    });
  }, [groupId, setMessages]);

  useEffect(() => {
    if (!initialBook) getContactBook().then(setBook);
    let listStale = true;                    // membres, réglages et pastille à redemander
    const catchUp = createCatchUp(async () => {
      try {
        if (listStale) {
          await refreshConversations(selfId, groupId);
          listStale = false;
        }
        await receiveGroup(groupId, selfId, true);
      } finally {
        await showHistory();
        setLoading(false);
      }
      const { autoPhotos } = allGroups()[groupId] ?? {};
      getHistory(groupId).then(all => fetchAllMedia(groupId, all, autoPhotos)).catch(() => {});
    }, isTransient);
    // En arrière-plan (Android), rien n'est lu : la reprise s'en charge
    const request = () => { if (AppState.currentState === 'active') catchUp.request(); };
    const resume = () => { listStale = true; request(); };

    showHistory().then(resume);
    // Un changement du groupe peut ajouter une ligne à la conversation
    const offStore = subscribeGroups(() => { showHistory(); });
    onGroupEvent((id, changed) => {
      if (id === groupId && !changed) request();
      else resume();
    });
    onNewMessage(resume);                    // ailleurs : la pastille suit
    onReconnect(resume);
    const appState = AppState.addEventListener('change', s => { if (s === 'active') resume(); });
    const pollId = setInterval(() => { if (!getSocket()?.connected) request(); }, 8000);
    return () => {
      catchUp.stop();
      offStore();
      offGroupEvent();
      offNewMessage();
      offReconnect();
      appState.remove();
      clearInterval(pollId);
    };
  }, [groupId]);

  // Retour d'Android : referme d'abord ce qui est par-dessus
  useEffect(() => {
    if (view === 'chat') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView(view === 'add' ? 'info' : 'chat');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  // Seuls les noms, les couleurs et les descriptions redessinent les bulles
  const nameOf = useCallback((id: string) =>
    (id === selfId ? 'Vous' : group ? memberLabel(group, id, book) : ''), [selfId, book, group?.members, group?.former]);
  const author = useCallback((id: string) => ({
    name: nameOf(id), color: theme.people[group?.colors[id] ?? 0], tag: group?.tags[id]?.text,
  }), [nameOf, theme, group?.colors, group?.tags]);
  const closeSearch = useCallback(() => setSearching(false), []);
  const openInfo = () => { Keyboard.dismiss(); setView('info'); };

  if (!group) return null;                   // effacé de ce téléphone
  const count = group.members.length;
  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={view !== 'chat'}
        importantForAccessibility={view === 'chat' ? 'auto' : 'no-hide-descendants'}
      >
        <Conversation
          convId={groupId}
          selfId={selfId}
          title={groupLabel(group, selfId, book)}
          subtitle={group.left ? 'Historique conservé sur ce téléphone'
            : `${group.muted ? '🔕 ' : ''}🔒 ${count} membre${count > 1 ? 's' : ''}, chiffré de bout en bout`}
          onTitle={openInfo}
          menuLabel="Infos du groupe"
          onMenu={openInfo}
          onBack={onBack}
          messages={messages}
          pending={pending}
          loading={loading}
          nameOf={nameOf}
          author={author}
          autoPhotos={group.autoPhotos}
          readOnly={group.left}
          canWrite={count > 1}
          placeholder={count > 1 ? 'Message…' : 'Ajoutez d\'abord quelqu\'un'}
          hiddenHelp="Un message caché ne s'affiche que si on le touche. La liste des conversations n'en montre rien."
          send={message => outbox.add({ convId: groupId, contactId: '', group: true, ...message })}
          searching={searching}
          onSearchEnd={closeSearch}
          openAt={openAt}
          banners={group.left
            ? <StatusBanner kind="warn">Vous ne faites plus partie de ce groupe. Vous pouvez relire ses messages.</StatusBanner>
            : <OfflineBanner text="Pas de connexion. Vos messages partiront dès son retour." />}
        />
      </View>
      {view !== 'chat' && (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
          {view === 'info'
            ? <GroupInfoScreen
                group={group}
                selfId={selfId}
                book={book}
                onSearch={() => { setView('chat'); setSearching(true); }}
                onAdd={() => setView('add')}
                onDeleted={onBack}
                onBack={() => setView('chat')}
              />
            : <AddMembersScreen group={group} selfId={selfId} book={book} onDone={() => setView('info')} />}
        </View>
      )}
    </View>
  );
}
