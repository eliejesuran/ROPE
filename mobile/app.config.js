/**
 * Configuration Expo dynamique : reprend app.json tel quel, et bloque un
 * build de distribution dont l'URL d'API est absente ou pas en https.
 *
 * ROPE_RELEASE=1 et EXPO_PUBLIC_API_URL sont définis par profil dans
 * eas.json (preview, production). EAS les applique aussi quand il évalue ce
 * fichier sur votre Mac au lancement de `eas build` : l'erreur tombe avant
 * même l'envoi du build. (EAS_BUILD_PROFILE, lui, n'existe que sur les
 * serveurs d'EAS, d'où cette variable à nous.)
 *
 * En développement (`npx expo start`), ROPE_RELEASE n'est pas défini :
 * aucune vérification, l'URL vient de mobile/.env.
 */
module.exports = ({ config }) => {
  if (process.env.ROPE_RELEASE === '1') {
    const url = process.env.EXPO_PUBLIC_API_URL || '';
    if (!/^https:\/\/[^\s/]+/.test(url)) {
      throw new Error(
        `Build de distribution : EXPO_PUBLIC_API_URL doit être une URL https:// (reçu « ${url} »). ` +
        'Corrigez le profil dans mobile/eas.json.'
      );
    }
  }
  return config;
};
