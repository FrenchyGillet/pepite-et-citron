# Conformité Google Play et App Store

Statuts :
- ✅ **fait** (dans le dépôt, branche `feature/store-release`) ;
- 👤 **à faire par toi** (console, compte, décision) ;
- 🤖 **à faire par moi** (prochaine session de code) ;
- ⏳ **plus tard** (iOS).

Sources vérifiées le 18/12/2026 : voir `docs/AUDIT.md` §7.

## Google Play

### Technique

| # | Exigence | Statut | Où |
|---|---|---|---|
| 1 | Cibler l'API 36 ou plus (obligatoire depuis le 31/08/2026) | ✅ `targetSdk` 37 (défaut Capacitor 9) | `android/variables.gradle` |
| 2 | Format Android App Bundle (.aab) | ✅ `npm run android:bundle` | `docs/RELEASE.md` §4 |
| 3 | Play App Signing et clé d'upload hors du dépôt | ✅ config ; 👤 générer la clé | `android/app/build.gradle`, `keystore.properties.example` |
| 4 | `versionCode` croissant | ✅ déduit de `package.json` | `android/app/build.gradle` |
| 5 | Permissions minimales et justifiées | ✅ voir le tableau ci-dessous | test `src/test/storeRelease.test.ts` |
| 6 | Pas de trafic en clair | ✅ `usesCleartextTraffic=false`, `allowMixedContent=false` | manifest, `capacitor.config.ts` |
| 7 | Tokens hors des sauvegardes | ✅ `allowBackup=false` et `data_extraction_rules.xml` | manifest |
| 8 | Pas de debug en production | ✅ `debuggable false` en release, débogage de la WebView seulement en debug | `build.gradle`, Capacitor |
| 9 | Build Android vérifié sur un appareil | 👤 installer Android Studio (aucun JDK ni SDK sur le Mac pendant l'audit) puis suivre `docs/RELEASE.md` §5 ; 🤖 corriger ce qui casse | — |
| 10 | App Links vérifiés | ✅ intent-filter `autoVerify` et `assetlinks.json` ; 👤 coller l'empreinte SHA-256 de Play | `public/.well-known/assetlinks.json` |

**Permissions demandées**

| Permission | Origine | Justification |
|---|---|---|
| `INTERNET` | Capacitor | Tout le service est en ligne (Supabase, API) |
| `POST_NOTIFICATIONS` | `@capacitor/push-notifications` | Alerte « vote ouvert ». Demandée seulement quand l'utilisateur active les notifications (Android 13 et plus) |
| `WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `c2dm.RECEIVE` | Firebase Messaging (ajoutées automatiquement) | Réception des notifications FCM. Permissions normales, sans dialogue |

Aucune permission de localisation, caméra, micro, contacts ou stockage.

### Politiques

| # | Exigence | Statut | Où |
|---|---|---|---|
| 11 | Suppression du compte dans l'app | ✅ existait déjà | Profil → Supprimer mon compte, `api/delete-account.ts` |
| 12 | URL web de suppression | ✅ | https://pepite-citron.com/supprimer-mon-compte (+ `/en/delete-account`, `/nl/account-verwijderen`) |
| 13 | Politique de confidentialité à jour (app, FCM, mineurs) | ✅ brouillon ; 👤 relire et valider | `public/privacy.html`, `public/en/privacy.html`, `public/nl/privacy.html` |
| 14 | Formulaire Data safety | 👤 remplir | `docs/DATA_SAFETY.md` |
| 15 | Paiements : aucun achat ni lien d'achat (Play Billing sinon) | ✅ achat, portail Stripe, pourboire et prix masqués en natif | test `src/test/storePayments.test.tsx` |
| 16 | Public cible et contenu | 👤 déclarer 13-15, 16-17, 18+ | voir ci-dessous |
| 17 | Classification du contenu (IARC) | 👤 répondre | voir ci-dessous |
| 18 | Pas un simple WebView d'un site (spam, fonctionnalité minimale) | ✅ bundle local, retour Android, App Links, notifications natives, partage natif, écran de démarrage, icône adaptative | `src/native/` |
| 19 | Annonces | 👤 déclarer « Non, mon application ne contient pas d'annonces » | — |
| 20 | Accès pour les reviewers (compte démo) | 👤 créer le compte ; procédure dans `store/review-access.md` | — |
| 21 | Application gouvernementale, financière, santé, VPN… | 👤 déclarer « non » partout | — |
| 22 | Test fermé : 12 testeurs pendant 14 jours | 👤 | `store/testers.md` |
| 23 | Demande d'accès à la production | 👤 | `store/production-access.md` |
| 24 | Vérification d'identité du compte développeur | 👤 | Play Console |

### Public cible et contenu (déclaration)

- **Tranches d'âge cibles** : 13-15, 16-17, 18 et plus. Ne pas cocher les moins de 13 ans : la politique Families ne s'applique alors pas.
- « L'application pourrait-elle attirer involontairement des enfants ? » : **Non**. Fiche sobre, sans visuel enfantin, sans le mot « enfants ». Dans le texte d'appui, explique que l'app sert aux équipes de sport (adultes et jeunes de 13 ans et plus), que les équipes de moins de 13 ans sont gérées par un adulte responsable, et qu'il n'y a ni publicité ni achat.
- Google peut contester cette déclaration au vu de la fiche. Si Google impose Families, il faudra des SDK certifiés et revoir Sentry.

### Classification IARC (questionnaire)

| Question | Réponse |
|---|---|
| Catégorie | Utilitaire, productivité, communication ou autre (pas un jeu) |
| Violence, peur, sexualité, langage grossier, drogues, alcool, tabac, jeux d'argent | Non |
| Les utilisateurs peuvent-ils interagir ou échanger du contenu ? | **Oui** : commentaires de vote visibles par l'équipe, modérés par les admins (suppression d'un vote) |
| Partage de la localisation | Non |
| Achats numériques | Non (aucun achat dans l'app) |
| Contenu généré par les utilisateurs non modéré, publié publiquement | Non : visible seulement par l'équipe |

Classification attendue : PEGI 3 ou 7, avec la mention « Interaction entre utilisateurs ».

## App Store (préparation, aucun build)

| # | Exigence | Statut | Note |
|---|---|---|---|
| A1 | Compte Apple Developer | 👤 | 99 $/an |
| A2 | Projet iOS Capacitor | ⏳ 🤖 | `docs/RELEASE.md` §10 |
| A3 | 4.2 : aller au-delà d'un site reconditionné | ✅ socle natif partagé (notifications, partage, liens, hors ligne) | à défendre dans les notes de review |
| A4 | 4.8 : Sign in with Apple | ✅ non requis : connexion e-mail et mot de passe propre à l'app, sans connexion tierce | si tu ajoutes Google ou Facebook, il faudra aussi Sign in with Apple |
| A5 | 5.1.1(v) : suppression du compte dans l'app | ✅ | même parcours qu'Android |
| A6 | 3.1.1 / 3.1.3(b) : abonnement acheté ailleurs | 👤 décision | Hors des États-Unis, le contenu acheté sur le web n'est accessible que s'il est aussi vendu en IAP. Options : (a) vendre Pro en IAP (RevenueCat) ; (b) app iOS sans aucune mention de Pro (les équipes Pro gardent leurs fonctions, mais sans aucun texte « va sur le site », interdit hors US). À trancher avant iOS |
| A7 | ATT (App Tracking Transparency) | ✅ non requis : aucun tracking, Umami absent de l'app, Sentry sans ID utilisateur | — |
| A8 | Privacy manifest | ⏳ | `docs/DATA_SAFETY.md` |
| A9 | Étiquettes App Privacy | ⏳ | `docs/DATA_SAFETY.md` |
| A10 | Catégorie Kids | ✅ non : ne pas utiliser « For Kids » dans les métadonnées | — |
| A11 | Associated Domains | ⏳ modèle prêt | `docs/ios/apple-app-site-association` |

## Sécurité (au-delà des stores)

| # | Point | Statut |
|---|---|---|
| S1 | Aucun secret dans l'historique git (284 commits scannés) | ✅ |
| S2 | `.gitignore` : clés, keystores, google-services, comptes de service, `.env.*` | ✅ test garde-fou |
| S3 | Session Supabase hors du localStorage dans l'app | ✅ Preferences (stockage privé, exclu des sauvegardes) |
| S4 | CSP dans l'app | ✅ meta CSP du build natif |
| S5 | CORS de `/api` limité aux origines de l'app | ✅ `api/_lib/cors.ts` |
| S6 | Anti-abus des votes | ✅ existait déjà : `submit_vote`, unicité par joueur et par match, heure limite, `delete_vote`, contestation, rate limit `/api` |
| S7 | **Lecture publique de `players` et `matches`** (tous les prénoms de toutes les équipes, lisibles avec la clé anon) | 🤖 migration à concevoir et tester (voir « Suite ») ; 👤 relire puis appliquer |
| S8 | `npm audit` | ✅ correctifs non cassants appliqués. `@vercel/og` passé en 1.4 ; restent 4 failles modérées via `vite-plugin-pwa` (voir l'audit) |

## Suite proposée

- **S7** : remplacer `using (true)` par une lecture réservée aux membres, plus une RPC pour l'écran de vote anonyme. Le Realtime des votants anonymes en dépend : le travail doit être conçu et testé à part, avec une base de test, puis livré dans l'ordre front puis migration.
- **CI** (optionnel) : job GitHub Actions sur tag `v*` qui lance les tests et `bundleRelease` avec la clé décodée depuis les secrets GitHub.
