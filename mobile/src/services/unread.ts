/**
 * Messages non lus : pastille sur l'icône de l'app, et textes de la liste.
 * App fermée, c'est la notification qui met la pastille à jour (backend,
 * services/unread.js) ; app ouverte, c'est conversationCache.ts.
 */
import * as Notifications from 'expo-notifications';

/** 0 retire la pastille. Sans l'autorisation des notifications, iOS n'affiche rien. */
export async function setBadge(count: number): Promise<void> {
  try {
    await Notifications.setBadgeCountAsync(count);
  } catch (err: any) {
    console.warn('[Badge]', err.message);
  }
}

export function unreadLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}

/** Ce que lit VoiceOver : un nombre seul ne dit pas ce qu'il compte. */
export function unreadSpoken(count: number): string {
  return count === 1 ? '1 message non lu' : `${count} messages non lus`;
}
