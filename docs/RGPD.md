# Registre des traitements — ROPE
## Article 30 RGPD

Dernière mise à jour : 25 décembre 2026. Texte de référence, plus complet : la politique de confidentialité (https://ropeapp.eu/confidentialite.html).

---

### Responsable du traitement
Particulier résidant en Belgique, sans activité commerciale. Contact : privacy@ropeapp.eu

---

### Traitements effectués

| # | Finalité | Base légale | Données | Durée |
|---|---|---|---|---|
| 1 | Authentification | Exécution du contrat (Art. 6.1.b) | Empreinte du numéro de téléphone, 4 derniers chiffres | Durée du compte |
| 2 | Messagerie | Exécution du contrat (Art. 6.1.b) | Messages chiffrés (contenu illisible), horodatages | Jusqu'à la suppression du message ou du compte, ou l'expiration (éphémères) ; les dates d'un message effacé, 30 jours de plus |
| 2 bis | Photos et messages vocaux | Exécution du contrat (Art. 6.1.b) | Fichiers chiffrés (contenu illisible), taille | Effacés dès réception ; sinon 30 jours au plus, ou l'expiration du message. Absents des sauvegardes |
| 2 ter | Groupes | Exécution du contrat (Art. 6.1.b) | Membres, administrateurs, date d'arrivée, réglage silencieux ; messages chiffrés (contenu illisible) | Appartenance : tant qu'elle dure. Contenu des messages : effacé dès que tous l'ont reçu, 90 jours au plus ; auteur et date, 30 jours. Photos et vocaux de groupe : 14 jours au plus |
| 3 | Sécurité | Intérêt légitime (Art. 6.1.f) | Journaux techniques (UUID uniquement) | 30 jours |
| 4 | Recherche des contacts déjà sur ROPE (facultative) | Consentement (Art. 6.1.a) ; intérêt légitime pour les tiers du carnet (Art. 6.1.f) | Numéros du carnet d'adresses, sans les noms | Aucune : comparés puis oubliés |
| 5 | Signalements et blocages | Intérêt légitime (Art. 6.1.f) | Comptes ou groupe concernés, motif | 12 mois après traitement ; blocage : tant qu'il existe |

---

### Données collectées

**Ce que nous collectons :**
- Empreinte du numéro de téléphone (HMAC-SHA256 avec un secret du serveur)
- 4 derniers chiffres du numéro (affichage uniquement)
- Nom d'affichage (optionnel, choisi par l'utilisateur)
- Clé publique de l'appareil
- Messages chiffrés (ciphertext) — contenu illisible par nos soins
- Photos et messages vocaux chiffrés, le temps de leur livraison — contenu illisible par nos soins
- Membres et administrateurs des groupes, groupes mis en silencieux
- Horodatages d'envoi/réception/lecture (le nombre de messages non lus en est déduit)

**Ce que nous ne collectons PAS :**
- Numéro de téléphone en clair
- Contenu des messages, des photos et des messages vocaux (chiffré côté client)
- Nom des groupes et descriptions que leurs membres se donnent (chiffrés de bout en bout)
- Galerie de photos : l'app ne reçoit que les photos choisies ou prises dans l'app, dont le lieu, la date et l'appareil sont retirés avant l'envoi
- Appareil photo : utilisé seulement quand l'utilisateur prend une photo ; elle n'est pas ajoutée à la galerie
- Conversations marquées non lues à la main, messages cachés : connus des téléphones seulement
- Carnet d'adresses (la synchronisation facultative ne laisse rien sur le serveur)
- Surnoms donnés aux contacts et étoiles : ils restent sur le téléphone
- Localisation
- Métadonnées de navigation
- Données publicitaires

---

### Droits des personnes concernées

| Droit | Comment l'exercer | Délai de réponse |
|---|---|---|
| Accès (Art. 15) | Menu ⋯ → Exporter mes données (RGPD) | Immédiat (fichier JSON) |
| Rectification (Art. 16) | Menu ⋯ → Votre nom | Immédiat |
| Effacement (Art. 17) | Menu ⋯ → Supprimer mon compte | Immédiat ; 14 jours dans les sauvegardes chiffrées |
| Portabilité (Art. 20) | Même export | Immédiat |
| Opposition (Art. 21) | privacy@ropeapp.eu | 30 jours |

---

### Sous-traitants

| Sous-traitant | Pays | Rôle | Garanties |
|---|---|---|---|
| UpCloud Oy (Finlande) | 🇩🇪 UE (serveur à Francfort, Allemagne) | Hébergement serveur et base de données | DPA intégré aux CGU d'UpCloud, ISO 27001, sous-traitants = filiales à 100 % |
| JAAN BV, service SMSBOX (Belgique) | 🇧🇪 Belgique (centres de Diegem et Zelzate) | Envoi des SMS de code : numéro et texte du SMS, gardés 13 mois puis 30 jours dans ses sauvegardes (moins sur demande) | [DPA](https://www.smsbox.be/en/data-processing-agreement) intégré aux conditions ; SMS vers l'EEE remis par des opérateurs de l'EEE. Pas encore activé : aucun SMS envoyé à ce jour |
| Expo | 🇺🇸 États-Unis | Acheminement des notifications push (jeton d'appareil, texte générique, identifiant technique de conversation, nombre de messages non lus ; aucun contenu) | Certification Data Privacy Framework UE–États-Unis |

Messages, clés et numéros (hachés) restent dans l'UE ; les services utilisés sont choisis dans l'UE autant que possible. Transferts hors UE possibles : les notifications push (Expo, Apple et Google), comme l'indique la politique de confidentialité (`dossier-soumission/legal/`).

---

### Sécurité

- Chiffrement en transit : TLS 1.3
- Chiffrement des messages, photos et vocaux : AES-256-GCM AEAD (bout en bout, clé côté client, authentification intégrée)
- Stockage des mots de passe / codes : bcrypt (facteur 10)
- Journaux : pseudonymisés (UUID uniquement)
- Accès serveur : clé SSH uniquement, connexion root interdite, fail2ban
