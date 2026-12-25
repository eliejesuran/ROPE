/** Groupes connus de ce téléphone, à jour à l'écran dès qu'ils changent. */
import { useSyncExternalStore } from 'react';
import { allGroups, subscribeGroups, type Group } from '../services/groupStore';

export const useGroups = (): Readonly<Record<string, Group>> => useSyncExternalStore(subscribeGroups, allGroups);
export const useGroup = (id: string): Group | undefined => useGroups()[id];
