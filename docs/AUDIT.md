# Audit avant publication sur les stores (phase 0)

Date : 18 décembre 2026. Branche : `feature/store-release`. Audit en lecture seule du dépôt, de l'historique git et des règles des stores.

## 1. Stack

| Élément | Constat |
|---|---|
| Type d'app | **PWA React 18 + Vite 5**, pas React Native ni Expo. SPA unique (`app.html`), service worker `src/sw.ts` (vite-plugin-pwa), notifications Web Push (VAPID). |
| Hébergement | Vercel : fichiers statiques, rewrites, fonctions serverless `api/`, proxy `/sb-api` vers Supabase (contournement de Safari ITP). |
| Backend | Supabase : PostgreSQL, Auth, Realtime, RLS, fonctions `SECURITY DEFINER`. `@supabase/supabase-js` ^2.104. |
| Version web | `vite build` produit `dist/`, servi par Vercel. |
| Mobile | **Aucun projet natif.** Décision : emballer la même SPA avec **Capacitor 9** (Android maintenant, iOS plus tard), un seul code. |

### Faisabilité Android : ce qui casse dans une WebView Capacitor

- **Web Push** : indisponible dans la WebView Android. Il faut des notifications natives FCM (`@capacitor/push-notifications`) et un envoi FCM côté `api/`.
- **Proxy Supabase** : en production, `src/lib/supabase.ts` utilise le chemin relatif `/sb-api`. Sous Capacitor, l'origine est `https://localhost` : il faut une URL absolue.
- **Fonctions `api/`** : elles sont appelées en relatif (`fetch('/api/…')` dans `api.ts`, `mutations.ts`, `UpgradeModal`, `ManageSubscriptionButton`). Même correction.
- **Liens partagés** (lien d'équipe, lien invité, réinitialisation du mot de passe) : ils sont construits avec `window.location.origin`, ce qui donnerait `https://localhost`. Il faut une origine publique fixe.
- **Service worker** : inutile et gênant dans l'app native. On le désactive dans le build natif.
- Aucune dépendance n'est purement « web-only » au sens bloquant : React, TanStack Query, Zustand et Sentry React fonctionnent dans la WebView.

## 2. Authentification

- **Email et mot de passe** Supabase uniquement (`signUp`, `signInWithPassword`, `resetPasswordForEmail`). Pas d'OAuth ni de connexion sociale.
- Conséquence côté iOS : la guideline 4.8 (Sign in with Apple) **ne s'applique pas**.
- La plupart des joueurs n'ont **pas de compte** : ils votent par le lien d'équipe (`/vote?org=slug`) ou par un lien invité à usage unique (`?guest=token`).
- La session est stockée par supabase-js dans le `localStorage` (par défaut).
- Le mail de réinitialisation renvoie vers `${origin}/login`. Sur mobile, ce lien doit ouvrir l'app grâce à une App Link vérifiée (`assetlinks.json`).

## 3. Sécurité

### Secrets

- **Aucun secret réel dans l'historique git.** Les 284 commits de toutes les branches ont été scannés à la recherche de JWT (`eyJ…`), clés Stripe (`sk_`, `whsec_`), Resend (`re_`), Brevo (`xkeysib-`) et clés PEM. Seules des valeurs factices apparaissent dans `.env.example`.
- `.env` et `.env.local` n'ont jamais été commités.
- **Risque corrigé** : `recovery-codes.txt` (à la racine) n'était pas ignoré par git, pas plus qu'une vidéo `.mkv` ni les futurs fichiers de signature. `.gitignore` couvre désormais `.env.*`, `*.jks`, `*.keystore`, `*.p12`, `*.pem`, `keystore.properties`, `google-services.json`, `GoogleService-Info.plist`, `*service-account*.json` et `recovery-codes.txt`.
- La clé `service_role` n'est utilisée que dans `api/` (côté serveur). Le client ne reçoit que l'URL et la clé anon, qui sont publiques par nature.

### Supabase

| Point | Constat |
|---|---|
| RLS | Activé sur les 12 tables : `organizations`, `org_members`, `teams`, `players`, `matches`, `votes`, `guest_tokens`, `season_names`, `push_subscriptions`, `match_schedules`, `ical_feeds`, `schema_migrations`. |
| Storage | Aucun bucket utilisé. |
| Écritures | Les votes passent par la RPC `submit_vote` (phase, présence, unicité par joueur, heure limite). Les écritures sur les matchs et les joueurs sont réservées aux admins et capitaines (20260011, 20260019). |
| RPC `SECURITY DEFINER` | Elles vérifient l'appelant (`is_org_member`, `is_org_admin`, jeton invité) avec `search_path` fixé : `get_all_votes`, `get_match_votes`, `delete_vote`, `validate_guest_token`, etc. |
| Fonctions `api/` | Le JWT est vérifié (`api/_lib/auth.ts` : `requireOrgMember`, `requireOrgAdmin`). Le cron est protégé par `CRON_SECRET`. Le webhook Stripe est signé. |
| **Lecture publique** | **`players_select` et `matches_select` sont `using (true)`** (choix conservé dans 20260014 pour l'écran de vote anonyme). Avec la clé anon, publique dans le bundle, n'importe qui peut lister les prénoms, surnoms, avatars et `user_id` **de toutes les équipes**, ainsi que tous les matchs. Écart RGPD important, aggravé par la présence de mineurs. Correction proposée : une migration à relire (étape 5). |
| Vote sans compte | Un votant peut choisir le prénom d'un autre. C'est un choix produit, atténué par un vote par joueur et par match, `delete_vote` (admin) et `report_vote_dispute` (« ce n'était pas moi »). |

### Dépendances

`npm audit --omit=dev` : 8 vulnérabilités (4 modérées, 4 élevées), dont zod < 4.6.6. Correctifs disponibles sans changement majeur.

Après `npm audit fix` (sans `--force`), il restait `satori` et `sharp`, tirés par `@vercel/og` 0.x. Mise à jour du 21/12/2026 : `@vercel/og` passe en 1.4 (satori 0.67, sharp 0.35.6). En 1.x, la fonction Edge `api/og` dépasse la limite de 1 Mo du plan, ce qui avait cassé les déploiements : la route tourne désormais sur le runtime Node.js (`export function GET`). Avec satori récent, `api/og.tsx` a besoin de `boxSizing: 'border-box'` pour rester centré. `@vercel/node`, utilisé seulement pour ses types, passe en 42.x avec des `overrides` sur undici, path-to-regexp, ajv et tar. Restent 4 failles modérées via `vite-plugin-pwa` (workbox-build), sans correctif en amont.

## 4. Données personnelles

Cet inventaire sert de base au formulaire Data safety et aux étiquettes Apple (voir `docs/DATA_SAFETY.md`).

| Donnée | Qui | Où | Finalité | Partagée avec |
|---|---|---|---|---|
| Email, mot de passe (haché) | Admins et joueurs avec compte | Supabase Auth | Compte, connexion | Resend (email de connexion), Brevo (secours) |
| Prénom, surnom, avatar emoji, lien vers un compte | Tous les joueurs de l'effectif, **y compris des mineurs**, saisis par l'admin | Supabase `players` | Fonctionnement du vote | Aucun tiers |
| Votes (choix, commentaires, nom affiché du votant) | Votants | Supabase `votes` | Résultats, saison | Aucun tiers. Anonymes pour l'équipe, visibles des admins |
| Préférences email | Comptes | Supabase | Notifications | — |
| Abonnement push (endpoint web, **jeton FCM** sur mobile) | Appareils qui l'acceptent | Supabase `push_subscriptions` | Alerte « vote ouvert » | Navigateur push, **Firebase Cloud Messaging (Google)** |
| Calendrier de la fédération (URL iCal, matchs) | Équipes qui le suivent | Supabase `ical_feeds` | Programmation | Lu côté serveur chez la fédération |
| Client et abonnement Stripe | Admins Pro (web) | Stripe, Supabase (`stripe_customer_id`) | Paiement | Stripe |
| Rapports de crash, traces (10 %) | Tous | Sentry | Stabilité | Sentry |
| Pages vues, événements anonymes | Tous | Umami Cloud | Mesure d'audience, sans cookie ni donnée personnelle | Umami |
| Logs techniques | Tous | Vercel, Supabase | Exploitation | Vercel, Supabase |

L'app ne fait ni publicité, ni tracking entre apps, ni revente.

## 5. Mineurs

- Des enfants de moins de 13 ans **peuvent apparaître** dans l'app (prénom saisi par un admin de l'équipe de jeunes) et **peuvent voter** sans compte via le lien d'équipe.
- **Positionnement retenu** : public cible déclaré sur Play **13-15, 16-17 et 18+**.
  - La politique Families ne s'applique que si les enfants font partie du public déclaré (support.google.com/googleplay/android-developer/answer/9893335). Google peut toutefois contester la déclaration au vu de la fiche : la fiche ne doit donc pas viser les enfants (visuels et vocabulaire).
  - Les CGU préciseront qu'une équipe de moins de 13 ans est gérée par un adulte responsable (coach ou parent), et recommanderont un prénom ou un surnom, jamais de nom de famille.
  - La création d'un compte reste réservée aux personnes ayant l'âge du consentement numérique en Belgique (13 ans).
- **Apple** : pas de catégorie Kids, ni de « For Kids » ou « For Children » dans les métadonnées (guideline 2.3.8). Sentry et Umami restent compatibles hors catégorie Kids.
- La correction de la lecture publique de `players` (§3) est d'autant plus importante.

## 6. Suppression de compte

- **Dans l'app** : oui (Profil, puis « Supprimer mon compte », via `api/delete-account.ts`). La suppression :
  - anonymise les bulletins (« Ancien joueur ») ;
  - supprime les équipes sans autre membre (en cascade) ;
  - annule l'abonnement Stripe ;
  - refuse si l'utilisateur est le seul admin d'une équipe encore utilisée par d'autres.
- **Page web publique** : **manquante**. Google exige une URL où demander la suppression (answer/13327111).

## 7. Règles vérifiées sur les sources officielles (décembre 2026)

| Règle | Source |
|---|---|
| Nouvelles apps et mises à jour : **cible API 36** (Android 16) depuis le 31/08/2026 | developer.android.com/google/play/requirements/target-sdk ; support.google.com/googleplay/android-developer/answer/11926878 |
| Compte personnel créé après le 13/11/2023 : **test fermé avec 12 testeurs pendant 14 jours d'affilée** avant la production | support.google.com/googleplay/android-developer/answer/14151465 |
| Création de compte possible : suppression **dans l'app et via une URL web** | support.google.com/googleplay/android-developer/answer/13327111 |
| Abonnement qui débloque des fonctions : **Play Billing obligatoire**, sauf programmes EEE ou US. Une app de consommation seule est autorisée : elle peut dire « va sur notre site » sans lien | support.google.com/googleplay/android-developer/answer/9858738 ; answer/10281818 |
| Fiche : titre 30, description courte 80, description longue 4000 caractères | support.google.com/googleplay/android-developer/answer/9859152 |
| Interdit : une app dont le but premier est d'afficher un site en WebView ; une app au contenu trop limité | support.google.com/googleplay/android-developer/answer/9899034 ; answer/9898783 |
| Apple 4.2 : doit aller « au-delà d'un site web reconditionné » | developer.apple.com/app-store/review/guidelines/ |
| Apple 4.8 : Sign in with Apple seulement en cas de connexion tierce ou sociale | idem |
| Apple 5.1.1(v) : suppression du compte dans l'app | idem |
| Apple 3.1.1 et 3.1.3(b) : un abonnement acheté ailleurs n'est utilisable dans l'app que s'il est aussi vendu en IAP, sauf sur le storefront US, où les liens d'achat externes sont permis | idem ; developer.apple.com/support/dma-and-apps-in-the-eu/ |

À revérifier avant le travail iOS : le contenu exact attendu dans le privacy manifest (`PrivacyInfo.xcprivacy`) et la définition du tracking pour l'ATT. Les pages Apple correspondantes n'ont pas pu être lues automatiquement.

## 8. Écarts

### Bloquants
1. Pas de projet Android natif (Capacitor à ajouter).
2. URLs relatives (`/sb-api`, `/api/…`) et `window.location.origin` cassés dans la WebView.
3. Paiement Stripe, gestion de l'abonnement et lien de pourboire visibles dans l'app : à masquer dans le build natif (décision : achat uniquement sur le web).
4. Pas de page web publique de suppression de compte.
5. Pas de notifications natives : Web Push ne fonctionne pas, il faut FCM.
6. Politique de confidentialité à aligner : app mobile, FCM, mineurs, durées de conservation.

### Importants
- Lecture publique de `players` et `matches` (migration proposée, à relire).
- Session stockée hors du `localStorage` en natif.
- Expérience native : bouton retour Android, écran hors ligne, écran de démarrage, icône adaptative, ouverture des liens.
- `allowBackup=false`, pas de trafic en clair, débogage WebView seulement en build debug.
- Vulnérabilités npm.

### Confort
- Build Android en CI sur tag.
- Envoi automatique vers Play.

## 9. Décisions prises

| Sujet | Décision |
|---|---|
| Emballage | Capacitor 9, bundle local (pas de `server.url` vers le site) |
| Identifiant | `com.pepitecitron.app` (Android et iOS) |
| Paiement | Aucun achat ni lien de paiement dans les apps des stores. Les équipes Pro gardent leurs fonctions |
| Public cible Play | 13 ans et plus |
| OTA | Aucune : chaque mise à jour passe par le store |
