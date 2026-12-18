# Publier l'app Android (et plus tard iOS)

Ce document est écrit pour toi dans six mois. Il dit comment l'app des stores est construite, signée, publiée et mise à jour.

## En bref

- **Même code que le site.** L'app des stores est la SPA React (`src/`), emballée par **Capacitor 9** (`capacitor.config.ts`, dossier `android/`).
- **Copie embarquée.** L'app contient sa propre copie du site (`npm run build:native` → `dist-native/`). Ce n'est pas une fenêtre ouverte sur pepite-citron.com. Une modification du code n'arrive donc dans l'app **qu'après une nouvelle version sur le store**.
- **Identifiant définitif : `com.pepitecitron.app`.** Ne jamais le changer : Play le refuserait comme une autre app.
- **Pas d'Expo ni d'EAS.** On construit avec Gradle sur le Mac, puis on envoie le fichier `.aab` dans la Play Console.

## 1. Installer les outils (une fois)

1. **Android Studio** : https://developer.android.com/studio. Au premier lancement, laisse-le installer le SDK.
2. **JDK 21** : il est fourni avec Android Studio. Dans un terminal :
   ```bash
   export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
   ```
   (à ajouter dans `~/.zshrc`).
3. Ouvre le projet une fois pour que Gradle se synchronise :
   ```bash
   npm run android:open
   ```

## 2. Firebase, pour les notifications (une fois)

1. Va sur https://console.firebase.google.com, puis **Ajouter un projet** (« Pépite & Citron »). Google Analytics n'est pas nécessaire.
2. Ajoute une **app Android** avec le package `com.pepitecitron.app`, puis télécharge **`google-services.json`**.
3. Place ce fichier dans `android/app/google-services.json`. Il est ignoré par git : **ne jamais le committer**.
4. Dans Paramètres du projet → **Comptes de service**, clique sur **Générer une nouvelle clé privée**. Tu obtiens un fichier JSON :
   - colle son contenu dans Vercel → Settings → Environment Variables, sous **`FIREBASE_SERVICE_ACCOUNT_JSON`** (Production) ;
   - range une copie dans ton gestionnaire de mots de passe, puis **supprime le fichier** du disque.
5. Applique la migration `supabase/migrations/20260032_push_fcm.sql` dans le SQL Editor (`begin; … commit;`) **avant** de déployer le code qui envoie en FCM.

Sans Firebase, l'app fonctionne, mais sans notifications.

## 3. Clé d'upload (une fois, à garder précieusement)

Google signe l'app que les gens installent (**Play App Signing**). Toi, tu signes seulement le fichier que tu envoies, avec la **clé d'upload**.

1. Crée la clé, **hors du dépôt** :
   ```bash
   mkdir -p ~/.pepite-keys && keytool -genkeypair -v -keystore ~/.pepite-keys/upload-keystore.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000
   ```
   Choisis un mot de passe fort et note-le dans ton gestionnaire de mots de passe.
2. Copie `android/keystore.properties.example` vers `android/keystore.properties` (ignoré par git) et remplis-le.
3. **Sauvegarde** `upload-keystore.jks` et ses mots de passe dans ton gestionnaire de mots de passe, ou sur un support chiffré hors du Mac.

### Clé d'upload perdue ?

Ce n'est pas grave grâce à Play App Signing : la clé de signature de l'app reste chez Google.

1. Crée une nouvelle clé (commande ci-dessus, autre nom de fichier).
2. Exporte son certificat :
   ```bash
   keytool -export -rfc -keystore ~/.pepite-keys/NOUVELLE.jks -alias upload -file upload_certificate.pem
   ```
3. Dans la Play Console → Test et publication → Configuration → **Signature de l'application**, choisis **Demander une réinitialisation de la clé d'importation** et envoie le `.pem`.
4. Google confirme en quelques jours. En attendant, tu ne peux pas publier.

## 4. Construire une version

1. **Monte la version** dans `package.json` (`"version": "1.0.1"`). Le `versionCode` Android en est déduit (1.0.1 → 10001). Play refuse un code déjà envoyé.
2. Vérifie que tout est vert :
   ```bash
   npm run typecheck && npm run lint && npm test
   ```
3. Construis le bundle signé :
   ```bash
   npm run android:bundle
   ```
4. Le fichier est `android/app/build/outputs/bundle/release/app-release.aab`.

Avant le premier envoi, vérifie la cible et les permissions. Dans Android Studio, ouvre Build → Analyze APK…, choisis le `.aab`, puis ouvre `base/manifest/AndroidManifest.xml`. Attendu :

- `targetSdkVersion` 36 ou plus (Capacitor 9 vise 37) ;
- seulement les permissions `INTERNET` et `POST_NOTIFICATIONS`, plus celles que la bibliothèque Firebase ajoute d'elle-même (`WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `com.google.android.c2dm.permission.RECEIVE`).

Voir `docs/STORE_COMPLIANCE.md`.

## 5. Tester sur un téléphone ou un émulateur

```bash
npm run build:native && npx cap run android
```

À vérifier à chaque version :

- connexion, déconnexion ;
- vote par un lien `https://pepite-citron.com/vote?org=…` ouvert depuis WhatsApp (l'app doit s'ouvrir directement, une fois `assetlinks.json` en ligne) ;
- bouton retour Android (il ferme une fenêtre, revient en arrière, puis quitte depuis Vote) ;
- mode avion (vote mis en attente, puis envoyé) ;
- e-mail de réinitialisation du mot de passe ;
- notification « vote ouvert », et le toucher sur la notification ;
- partage du podium ;
- **aucun bouton d'achat**, aucun prix ;
- thème clair et thème sombre, barre d'état ;
- encoche et bords de l'écran (Android 15 et suivants affichent l'app bord à bord).

## 6. App Links (une fois, après le premier envoi)

1. Play Console → Test et publication → Configuration → **Signature de l'application** : copie l'empreinte **SHA-256 du certificat de la clé de signature de l'application** (pas celle de la clé d'upload).
2. Remplace `REPLACE_WITH_PLAY_APP_SIGNING_SHA256` dans `public/.well-known/assetlinks.json`. Pour tester en local avec une version debug, tu peux ajouter aussi l'empreinte debug :
   ```bash
   keytool -list -v -keystore ~/.android/debug.keystore -storepass android | grep SHA256
   ```
3. Déploie sur Vercel, puis vérifie :
   ```bash
   curl -s https://pepite-citron.com/.well-known/assetlinks.json
   ```
   et l'outil https://developers.google.com/digital-asset-links/tools/generator.
4. Dans Supabase → Authentication → URL Configuration → **Redirect URLs**, vérifie que `https://pepite-citron.com/login` y est.

## 7. Publier sur Google Play

Ordre imposé pour un compte personnel créé après le 13/11/2023 : interne, puis test fermé (12 testeurs pendant 14 jours), puis production.

1. **Test interne** : Test et publication → Tests → Test interne → Créer une release → importer l'`.aab`. Ajoute-toi comme testeur. Disponible en quelques minutes.
2. **Test fermé** : même procédure dans « Test fermé ». Invite au moins 12 testeurs (voir `store/testers.md`). Ils doivent **rester inscrits 14 jours d'affilée**.
3. **Demande d'accès à la production** : Tableau de bord → « Demander l'accès à la production » (brouillon des réponses dans `store/production-access.md`).
4. **Production** : déploiement progressif recommandé (20 %, puis 100 %).

## 8. Mettre à jour l'app

1. Modifie le code, puis fais passer les tests.
2. Monte `version` dans `package.json`.
3. Lance `npm run android:bundle`, envoie l'`.aab` en test interne, vérifie, puis promeus la release en production.
4. Ce qui ne passe **pas** par le store : les fonctions `api/`, la base Supabase et le site. Garde-les **compatibles avec les anciennes versions de l'app**, que des joueurs garderont des semaines. Si tu retires un accès dont l'app dépend, publie d'abord une version de l'app qui s'en passe, puis attends que la plupart l'aient installée.

## 9. Ce qui reste hors du dépôt (à sauvegarder)

| Élément | Où |
|---|---|
| `upload-keystore.jks` et ses mots de passe | `~/.pepite-keys/` et gestionnaire de mots de passe |
| `android/keystore.properties` | Mac uniquement (ignoré par git) |
| `android/app/google-services.json` | Mac uniquement, retéléchargeable depuis Firebase |
| Clé JSON du compte de service Firebase | Vercel (`FIREBASE_SERVICE_ACCOUNT_JSON`) et gestionnaire de mots de passe |
| Clé JSON du compte de service Play (si envoi automatique) | Secrets GitHub uniquement |
| Identifiants du compte démo des reviewers | Gestionnaire de mots de passe |

## 10. iOS (quand tu auras un compte Apple Developer)

1. Lance `npm install @capacitor/ios@^9`, puis `npx cap add ios` (Xcode requis).
2. Ajoute dans Xcode les capacités Push Notifications et Associated Domains (`applinks:pepite-citron.com`). Publie `docs/ios/apple-app-site-association` sur `https://pepite-citron.com/.well-known/apple-app-site-association`, en remplaçant `TEAMID`.
3. FCM sur iOS : envoie la clé APNs dans Firebase et ajoute `GoogleService-Info.plist` (ignoré par git).
4. Ajoute le privacy manifest : voir `docs/DATA_SAFETY.md`.
5. **Paiement** (à décider) : hors des États-Unis, Apple n'autorise un abonnement acheté ailleurs que s'il est aussi vendu en achat intégré (guideline 3.1.3(b)). Il faudra soit vendre Pro en IAP, soit retirer de l'app iOS toute mention de Pro hors des équipes déjà Pro (voir `docs/STORE_COMPLIANCE.md`).
