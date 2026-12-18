# Data safety (Google Play) et étiquettes de confidentialité (Apple)

Brouillon à recopier dans la Play Console (Contenu de l'application → Sécurité des données) et, plus tard, dans App Store Connect (App Privacy). Il décrit **l'application Android** : le site web ajoute Umami et Stripe, qui ne sont pas dans l'app.

Base : l'inventaire de `docs/AUDIT.md` §4 et la politique `public/privacy.html`. Si l'un des trois change, mets à jour les deux autres.

> Rappel Google : un **sous-traitant** qui traite les données pour ton compte (Supabase, Vercel, Sentry, Firebase, Resend, Brevo) n'est pas un « partage ». Tu déclares donc « aucune donnée partagée ».
> Source : aide Play « Sécurité des données », support.google.com/googleplay/android-developer/answer/10787469 (non relue pendant l’audit : vérifie la définition du partage avant de remplir).

---

## Google Play : Sécurité des données

### Collecte et sécurité des données (première page)

| Question | Réponse |
|---|---|
| Votre application collecte-t-elle ou partage-t-elle certains des types de données utilisateur requis ? | **Oui** |
| Toutes les données utilisateur collectées par votre application sont-elles chiffrées en transit ? | **Oui** (HTTPS uniquement, `usesCleartextTraffic=false`) |
| Proposez-vous un moyen permettant aux utilisateurs de demander la suppression de leurs données ? | **Oui** : dans l'app (Profil → Supprimer mon compte) et sur https://pepite-citron.com/supprimer-mon-compte |
| URL de suppression du compte (fiche « Suppression des données ») | https://pepite-citron.com/supprimer-mon-compte |

### Types de données

Pour chaque type : **Collecté** oui ou non, **Partagé** (toujours non, voir le rappel), **Traité de façon éphémère** (non), **Obligatoire ou facultatif**, **Finalités**.

| Catégorie → type | Collecté | Facultatif ? | Finalités | Pourquoi |
|---|---|---|---|---|
| Informations personnelles → **Nom** | Oui | Facultatif | Fonctionnement de l'appli | Prénom ou surnom du joueur dans l'effectif et sur le vote |
| Informations personnelles → **Adresse e-mail** | Oui | Facultatif (on vote sans compte) | Gestion du compte ; Fonctionnement de l'appli (e-mails « vote ouvert ») | Compte Supabase |
| Informations personnelles → **ID utilisateur** | Oui | Facultatif | Gestion du compte ; Fonctionnement de l'appli | Identifiant Supabase du compte |
| Activité dans les applis → **Autre contenu généré par l'utilisateur** | Oui | Facultatif | Fonctionnement de l'appli | Votes et commentaires |
| Infos et performances de l'appli → **Journaux de plantage** | Oui | Obligatoire | Analyse ; Fonctionnement de l'appli | Sentry |
| Infos et performances de l'appli → **Diagnostics** | Oui | Obligatoire | Analyse | Sentry, traces de performance (10 %) |
| Identifiants de l'appareil ou autres → **ID d'appareil ou autre** | Oui | Facultatif | Fonctionnement de l'appli | Jeton FCM, si les notifications sont activées |

Tous les autres types sont à déclarer **non collectés** : localisation, informations financières (aucun achat dans l'app), santé et remise en forme, messages, photos et vidéos, fichiers audio, fichiers et documents, agenda (le flux iCal est lu côté serveur et ne concerne pas l'utilisateur), contacts, historique de navigation, applications installées, recherches dans l'appli, et « autres actions ».

> « Agenda » : Google vise les événements de l'agenda **de l'utilisateur** sur l'appareil. L'app n'y accède pas : non collecté.

### Pratiques de sécurité (badges)
- Données chiffrées en transit : oui.
- Possibilité de demander la suppression : oui.
- Évaluation de sécurité indépendante (MASA) : non. C'est facultatif.

---

## Apple : App Privacy (à remplir le jour de la publication iOS)

**Data Used to Track You** : aucune. Pas de tracking, donc pas de demande App Tracking Transparency (ATT).

**Data Linked to You**

| Type Apple | Détail | Finalités Apple |
|---|---|---|
| Contact Info → Email Address | Compte | App Functionality |
| Contact Info → Name | Prénom ou surnom dans l'effectif | App Functionality |
| Identifiers → User ID | ID Supabase | App Functionality |
| Identifiers → Device ID | Jeton APNs/FCM, si les notifications sont activées | App Functionality |
| User Content → Other User Content | Votes, commentaires | App Functionality |

**Data Not Linked to You**

| Type Apple | Détail | Finalités Apple |
|---|---|---|
| Diagnostics → Crash Data | Sentry (aucun ID utilisateur envoyé) | App Functionality, Analytics |
| Diagnostics → Performance Data | Sentry, traces (10 %) | Analytics |

Non collectés : Health & Fitness, Financial Info (pas d'IAP), Location, Sensitive Info, Contacts, Browsing History, Search History, Purchases, Usage Data (pas d'analytics dans l'app), Other Data.

---

## Privacy manifest iOS (`PrivacyInfo.xcprivacy`), à préparer le jour du build iOS

À revérifier sur developer.apple.com/documentation/bundleresources/privacy-manifest-files : la page n'a pas pu être lue lors de l'audit.

- `NSPrivacyTracking` : false. `NSPrivacyTrackingDomains` : vide.
- `NSPrivacyCollectedDataTypes` : les mêmes types que le tableau Apple ci-dessus.
- `NSPrivacyAccessedAPITypes` (API à justification requise) :
  - `NSPrivacyAccessedAPICategoryUserDefaults`, raison `CA92.1`. `@capacitor/preferences` stocke la session dans UserDefaults.
  - `NSPrivacyAccessedAPICategoryFileTimestamp`, raison `C617.1`, si un plugin (par exemple `@capacitor/filesystem`) lit des dates de fichiers.
  - Les plugins Capacitor livrent en principe leur propre manifest : vérifier dans Xcode (Product → Generate Privacy Report) que le rapport est complet.
