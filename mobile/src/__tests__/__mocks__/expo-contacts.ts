/** Carnet d'adresses simulé : contenu et autorisation pilotés par les tests. */
export const Fields = { PhoneNumbers: 'phoneNumbers' };

let granted = true;
let contacts: Array<{ name?: string; phoneNumbers?: Array<{ number?: string }> }> = [];
export let __reads = 0;

export const requestPermissionsAsync = async () => ({ granted });
export const getPermissionsAsync = async () => ({ granted });
export const getContactsAsync = async () => { __reads++; return { data: contacts }; };

export function __set(state: { granted?: boolean; contacts?: typeof contacts }): void {
  granted = state.granted ?? granted;
  contacts = state.contacts ?? contacts;
}
