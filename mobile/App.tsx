import React, { useEffect, useState } from 'react';
import { BackHandler, StatusBar } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import { AuthProvider, useAuth } from './src/services/authContext';
import { getPrefs, setPrefs } from './src/services/prefs';
import { useTheme } from './src/services/theme';
import { getContactBook, type ContactBook } from './src/services/contactBook';
import { findConversation } from './src/services/conversationCache';
import { sweepClearFiles } from './src/services/mediaFiles';
import AuthScreen from './src/screens/AuthScreen';
import ConversationListScreen from './src/screens/ConversationListScreen';
import ChatScreen from './src/screens/ChatScreen';
import GroupScreen from './src/screens/GroupScreen';
import NewGroupScreen from './src/screens/NewGroupScreen';
import ProfileScreen, { NameStep } from './src/screens/ProfileScreen';

/** Message choisi dans la recherche générale, et ce qui était cherché : « Retour » y ramène. */
interface Picked { id: string; query: string }

type Screen =
  | { name: 'conversations'; query?: string }
  | { name: 'profile' }
  | { name: 'newGroup'; book: ContactBook | null }
  | { name: 'group'; id: string; book: ContactBook | null; picked?: Picked }
  | { name: 'chat'; conversation: any; book: ContactBook | null; picked?: Picked };

const HOME: Screen = { name: 'conversations' };
const screenOf = (conversation: any, book: ContactBook | null, picked?: Picked): Screen => (conversation.group
  ? { name: 'group', id: conversation.conversation_id, book, picked } : { name: 'chat', conversation, book, picked });

function AppNavigator() {
  const { user, isLoading } = useAuth();
  const [screen, setScreen] = useState<Screen>(HOME);
  const [askName, setAskName] = useState<boolean | null>(null);   // null : pas encore su
  const goHome = () => setScreen(HOME);
  const goBack = () => setScreen(prev =>
    ('picked' in prev && prev.picked ? { name: 'conversations', query: prev.picked.query } : HOME));

  // Un nouveau compte se voit proposer un nom, une seule fois
  const userId = user?.id;
  const hasName = !!user?.displayName;
  useEffect(() => {
    setScreen(HOME);
    setAskName(userId && !hasName ? null : false);
    if (userId && !hasName) getPrefs().then(p => setAskName(!p.nameAsked));
  }, [userId]);

  // Notification touchée : ouvrir sa conversation, app déjà ouverte ou non.
  // Session fermée ou autre compte : elle attend, ou ne mène nulle part.
  const tapped = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!userId || !tapped) return;
    Notifications.clearLastNotificationResponse();     // une seule fois
    const id = tapped.notification.request.content.data?.conversationId;
    if (typeof id !== 'string') return;
    Promise.all([findConversation<any>(userId, id), getContactBook()])
      .then(([conversation, book]) => {
        if (conversation) setScreen(screenOf(conversation, book));
      })
      .catch((err: any) => console.warn('[Push] Conversation non ouverte :', err.message));
  }, [tapped, userId]);

  // Bouton retour d'Android : revenir à la liste, au lieu de quitter l'app
  const atHome = screen.name === 'conversations';
  useEffect(() => {
    if (atHome) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { goBack(); return true; });
    return () => sub.remove();
  }, [atHome]);

  if (isLoading) return null;
  if (!user) return <AuthScreen onSuccess={goHome} />;
  if (askName === null) return null;
  if (askName) {
    return <NameStep onDone={() => { setAskName(false); setPrefs({ nameAsked: true }); }} />;
  }
  if (screen.name === 'profile') return <ProfileScreen onBack={goHome} />;
  if (screen.name === 'newGroup') {
    return (
      <NewGroupScreen
        book={screen.book}
        onCreated={id => setScreen({ name: 'group', id, book: screen.book })}
        onBack={goHome}
      />
    );
  }
  if (screen.name === 'group') {
    return (
      <GroupScreen
        key={screen.id}
        groupId={screen.id}
        initialBook={screen.book}
        openAt={screen.picked?.id}
        onBack={goBack}
      />
    );
  }
  if (screen.name === 'chat') {
    // `key` : passer d'une conversation à une autre (notification) repart de zéro
    return (
      <ChatScreen
        key={screen.conversation.conversation_id}
        conversation={screen.conversation}
        initialBook={screen.book}
        openAt={screen.picked?.id}
        onBack={goBack}
      />
    );
  }
  return (
    <ConversationListScreen
      initialQuery={screen.query}
      onOpenConversation={(conversation, book, picked) => setScreen(screenOf(conversation, book, picked))}
      onNewGroup={book => setScreen({ name: 'newGroup', book })}
      onOpenProfile={() => setScreen({ name: 'profile' })}
    />
  );
}

function ThemedStatusBar() {
  const { dark, bg } = useTheme();
  return <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} backgroundColor={bg} />;
}

// Copies lisibles laissées par une fermeture au milieu d'un envoi ou d'une écoute
sweepClearFiles();

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <ThemedStatusBar />
          <AppNavigator />
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
