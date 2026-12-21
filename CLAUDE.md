# Pépite & Citron — Guide Claude Code

## Vue d'ensemble du projet

**Pépite & Citron** est une application de vote permettant aux membres d'une équipe de sport collectif de désigner le meilleur joueur (⭐ Pépite) et le moins bon joueur (🍋 Citron) à l'issue d'un match. L'app est utilisée en temps réel, typiquement dans un vestiaire ou autour d'un terrain.

- **Backend** : Supabase (PostgreSQL, Realtime, Auth, RLS, fonctions `SECURITY DEFINER`)
- **Serverless** : fonctions Vercel dans `api/` (emails, push, Stripe, suppression de compte)
- **Frontend** : React 18 + Vite (SPA unique, PWA avec service worker `src/sw.ts`)
- **État serveur** : TanStack Query v5 (cache persisté en localStorage)
- **État client** : Zustand v5
- **Monitoring** : Sentry (optionnel, via `VITE_SENTRY_DSN`)

### Décisions produit à respecter
- **Aucun joueur n'est obligé de créer un compte** : on vote via le lien d'équipe (`/vote?org=slug`, choix de son prénom) ou un lien invité à usage unique (`?guest=token`).
- **Les votes sont anonymes pour l'équipe** : seuls les admins voient qui a voté quoi (`get_match_votes` masque l'identité pour les autres).
- **Effectif et matchs réservés aux membres** (20260033) : un votant par lien (non membre) lit l'écran de vote via la RPC `get_vote_screen` (jamais `user_id`), et la scrute à intervalle (`useVoteLink`, `utils/voteScreen.ts`) car Realtime respecte la RLS.

---

## Structure du projet

```
pepite-citron/
├── CLAUDE.md / CLAUDE.architecture.md / CLAUDE.tests.md
├── app.html                   ← entrée de la SPA ("/" sert public/landing.html)
├── vercel.json                ← rewrites (/ → landing, /* → app.html), en-têtes de sécurité
├── api/                       ← fonctions serverless Vercel (+ tests *.test.ts)
│   ├── _lib/                  ← auth (requireOrgAdmin), validation zod, email, unsubscribe…
│   ├── send-match-notification.ts, send-push-notification.ts, send-welcome-email.ts, unsubscribe.ts
│   ├── cron/scheduled-matches.ts ← appelé par pg_cron (CRON_SECRET) : ouvre les matchs programmés, relance, relit les calendriers iCal
│   ├── ical-feeds.ts          ← calendriers de la fédération (iCal) : suivre, relire, ne plus suivre (lecture côté serveur)
│   ├── create-checkout-session.ts, create-portal-session.ts, stripe-webhook.ts
│   └── delete-account.ts
├── supabase/
│   ├── migrations/            ← migrations SQL numérotées (YYYYMMNN_nom.sql)
│   ├── tests/                 ← contrôles SQL à coller dans le SQL Editor (rls_isolation.sql)
│   └── schema.sql             ← ancien schéma, NON à jour : la vérité est dans migrations/
├── public/                    ← landing.html, privacy.html, terms.html, icônes,
│                                guides/ (pages SEO « homme du match », style guide.css)
└── src/
    ├── main.tsx               ← point d'entrée (Sentry, QueryClient persisté, BrowserRouter)
    ├── App.tsx                ← auth, org, routes React Router, écrans chargés à la demande (lazy)
    ├── types.ts               ← types métier + interface API
    ├── config.ts              ← variables d'environnement
    ├── api.ts                 ← couche API : demoAPI (mémoire) + realAPI (supabase-js), withRetry
    ├── schemas.ts             ← schémas zod des formulaires
    ├── GlobalStyle.tsx        ← styles globaux et tokens de couleur (thèmes clair/sombre)
    ├── sw.ts                  ← service worker (précache, notifications push)
    ├── lib/                   ← supabase.ts (client + timeouts fetch), refresh.ts
    ├── components/            ← vues et composants
    │   ├── VoteTab.tsx, VoteView.tsx, ResultsView.tsx, StatsView.tsx, ProfileView.tsx…
    │   ├── AdminView.tsx      ← mise en page de l'onglet Admin
    │   └── admin/             ← sections de l'Admin (match actif, lancement, effectif, paramètres…)
    ├── hooks/                 ← queries.ts, mutations.ts, useAuth, useGuest, useRealtime,
    │                            useOfflineSync, useConfirm, useNow…
    ├── store/appStore.ts      ← store Zustand (session, org courante, thème…)
    ├── i18n/                  ← traductions : index.ts (t, useT, langue), fr.ts (source), en.ts, nl.ts
    ├── utils/                 ← logique métier pure et testée (scoring, season, vote, player,
    │                            deadline, reminder, errors, localData…)
    └── test/                  ← setup, MSW, renderApp + tests de composants et d'API
```

---

## Navigation

L'app utilise **React Router v7** avec `BrowserRouter` (dans `main.tsx`) :

| Route | Vue |
|---|---|
| `/vote` | Onglet vote (défaut) |
| `/results` | Résultats du dernier match |
| `/stats` | Statistiques de la saison (Pro) |
| `/admin` | Administration (admins uniquement) |
| `/profile` | Profil, préférences email, suppression de compte |
| `*` | Redirige vers `/vote` |

- `useNavigate()` pour changer d'écran ; `useSearchParams()` lit `?guest=` et `?org=`
- Admin, Saison, Profil et les modales sont chargés à la demande (`React.lazy` + `Suspense`)
- En tests : `renderApp({ initialPath })` monte un `MemoryRouter`

---

## Conventions générales

### Langue
- **Code** : anglais (variables, fonctions, composants, commentaires)
- **UI / Contenu** : français (source), anglais et néerlandais (Belgique), via `src/i18n/` : jamais de texte en dur dans un composant
  - Nouveau texte : une clé dans `fr.ts`, `en.ts` **et** `nl.ts` (TypeScript refuse une clé manquante), puis `t('ns.cle', { var })`
  - Pluriels `{ one, other }` choisis par `count` ; variables `{nom}` identiques dans toutes les langues (`i18n.test.ts`)
  - Néerlandais : tutoiement (« je »), « ploeg » pour l'équipe, « kern » pour l'effectif ; à faire relire par un Flamand
  - La marque reste française partout : « Pépite & Citron », une pépite, un citron
  - Langue : choix enregistré sur l'appareil (Profil, écran de vote, /login, /start), sinon celle du navigateur, sinon anglais
  - Seul le français est dans le bundle principal : l'anglais et le néerlandais (`en.ts`, `nl.ts`, `mascots.en.ts`, `mascots.nl.ts`) sont chargés à la demande par `loadLanguage` (avant le premier rendu dans `main.tsx`, ou par `setLang`)
  - Les messages d'erreur de la base restent en français : `humanizeError` les traduit (`errors.server`) ; un message déjà écrit pour l'utilisateur côté app est une `UserError`
  - Pas encore traduits : emails et notifications envoyés par `api/`
  - Pages statiques de `public/` (accueil, guides, confidentialité, CGU) : le français à la racine, `public/en/` sous `/en/…`, `public/nl/` sous `/nl/…` (slugs traduits). Chaque page liste ses 3 versions (`hreflang`, `x-default` = français) et porte le menu de langue (`lang-switch.css/.js`, qui transmet la langue choisie à l'app via `pepite_lang`). Les URL des pages légales pour l'app : `common.privacyUrl` / `common.termsUrl`
- **Commits** : anglais, format Conventional Commits (`feat:`, `fix:`, `chore:`, etc.)

### TypeScript strict
- `strict: true` partout, pas de `any` implicite
- Toujours typer les props, les retours de fonctions, les payloads Supabase
- Types métier centralisés dans `src/types.ts`

### Nommage
| Élément | Convention | Exemple |
|---|---|---|
| Composants React | PascalCase | `VoteCard`, `MatchHeader` |
| Hooks | camelCase préfixé `use` | `useActiveMatch`, `useVote` |
| Fonctions utilitaires | camelCase | `formatMatchLabel` |
| Constantes | SCREAMING_SNAKE_CASE | `MAX_PLAYERS_PER_TEAM` |
| Fichiers composants | PascalCase | `VoteCard.tsx` |
| Fichiers hooks/utils | camelCase | `useActiveMatch.ts` |
| Types/Interfaces | PascalCase | `Match`, `PlayerStat` |

### Imports
- Toujours utiliser l'alias `@/` qui pointe sur `src/` — jamais de chemins relatifs `../`
- Exception : imports dans le même dossier (`'./server'`, `'./shared'`) restent en `'./'`
- Grouper : librairies externes → imports `@/` locaux

---

## Design System

Couleurs définies comme **tokens CSS** dans `src/GlobalStyle.tsx`, avec un thème sombre (défaut) et un thème clair (`[data-theme=light]`). Utiliser les variables, jamais de couleurs en dur :

- Fonds : `--bg`, `--bg2`, `--bg3` · Textes : `--label`, `--label2`, `--label3`, `--label4`
- Marque : `--gold` (Pépite, texte), `--gold-fill` (fond des boutons principaux, texte noir), `--lemon` (Citron)
- Système : `--red`, `--green`, `--separator`

Les contrastes texte/fond sont vérifiés (WCAG AA) par `src/utils/contrast.test.ts` : un nouveau token de texte doit y être ajouté.

**Police** : `system-ui` — jamais Inter ou Roboto.

---

## Règles d'architecture

1. **Toute logique métier pure** va dans `src/utils/` — jamais dans les composants
2. **Toute interaction Supabase** passe par `src/api.ts` (via `demoAPI` / `realAPI`)
   - Chaque appel lié à une équipe reçoit son `orgId` en paramètre (la queryFn passe celui de sa clé) : jamais d'« équipe courante » globale, sinon une requête lancée pour une équipe peut charger l'autre (joueur dans deux équipes, lien ouvert pendant un chargement)
3. **Aucun `fetch` direct** dans les composants — utiliser les hooks de `src/hooks/`
4. **Données serveur** : TanStack Query (`src/hooks/queries.ts`, `src/hooks/mutations.ts`)
5. **État global client** : Zustand (`src/store/appStore.ts`) — ne pas y dupliquer des données serveur
6. **Mode démo** : `DEMO_MODE = true` quand `VITE_SUPABASE_URL` contient `"VOTRE_PROJET"` — utiliser `demoAPI` en-mémoire, qui doit reproduire les règles du serveur (ex. heure limite de vote)
7. **`withRetry` = lectures et UPDATE idempotents uniquement** — jamais sur un INSERT (un retry après timeout crée un doublon : match ouvert deux fois, joueur en double)
8. **Les votes passent par la RPC `submit_vote`** (validation, unicité, heure limite côté serveur) — jamais d'INSERT direct dans `votes`

---

## Base de données (Supabase)

- Les migrations sont appliquées **à la main** dans le SQL Editor de Supabase, entourées de `begin; … commit;`. L'éditeur n'affiche que le résultat de la dernière instruction : fournir des requêtes de vérification en une seule instruction.
- Avant d'écrire une migration : `git fetch` et prendre le numéro suivant libre dans `supabase/migrations/` sur `origin/main` (d'autres sessions en écrivent aussi).
- Chaque migration (depuis 20260027) se termine par `insert into schema_migrations (version) values ('YYYYMMNN') on conflict (version) do nothing;` (vérifié par `src/test/migrations.test.ts`). `npm run db:missing` affiche une requête à coller dans le SQL Editor : elle liste les migrations du dépôt absentes de la base.
- Fonctions `SECURITY DEFINER` : vérifier l'appelant (`is_org_admin` / `is_org_member` / `auth.uid()`), `set search_path = public, pg_temp`, `revoke … from public, anon`.
- Si une migration retire un accès dont le front déployé dépend : déployer d'abord un front compatible, puis la migration.

---

## Gestion des erreurs

- Toujours gérer les erreurs Supabase explicitement (ne jamais ignorer `.error`)
- Afficher les erreurs avec `humanizeError(err)` (`src/utils/errors.ts`) : messages courts en français, le détail technique reste dans la console
- `ErrorBoundary` par écran (`components/ErrorBoundary.tsx`) + `Sentry.ErrorBoundary` global (`main.tsx`)
- Actions irréversibles : confirmation via `useConfirm()` (jamais `window.confirm`, peu fiable en PWA iOS)

---

## Analytics (Umami)

- Script Umami dans `app.html` et les pages statiques de `public/` ; pages vues de la SPA suivies automatiquement.
- Events : `track(EVENTS.X, data)` depuis `src/utils/analytics.ts` — ajouter tout nouvel event au catalogue `EVENTS` (nom `snake_case`). Sur la landing : attributs `data-umami-event` / `landing.js`.
- **Jamais de donnée personnelle** : ni noms, emails, ids, libellés de match ou jetons — seulement des compteurs, booléens et petites énumérations.
- Pages SEO statiques (`public/guides/*.html`, `public/en/`, `public/nl/`) : servies par des rewrites exactes dans `vercel.json` (reprises en dev par `vite.config.ts`). Une nouvelle page = ses 3 langues, chacune avec rewrite avant le catch-all + entrée `sitemap.xml` + `Allow` dans `robots.txt` + `hreflang` et menu de langue identiques ; la FAQ JSON-LD doit reprendre mot pour mot les `<summary>` visibles. `src/test/seoPages.test.ts` vérifie tout ça.
- `app.html` exclut query string et hash des pages vues (`?guest=` à usage unique, `#access_token` de récupération) : ne pas retirer ces attributs. `data-domains` : rien n'est envoyé depuis localhost ni les previews Vercel.

---

## Variables d'environnement

Voir `.env.example` pour la liste complète et commentée. Côté client (préfixe `VITE_`) : `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SENTRY_DSN`, `VITE_APP_URL`. Côté serveur (`api/`) uniquement : `SUPABASE_SERVICE_ROLE_KEY`, Stripe, VAPID (push), `RESEND_API_KEY` / `BREVO_API_KEY`, `EMAIL_FROM`…

- Ne jamais committer de clés secrètes ; `.env.local` pour le développement local (ignoré par git)
- Documenter toute nouvelle variable dans `.env.example`
- Sans `VITE_SUPABASE_URL` valide → `DEMO_MODE = true` (données en-mémoire)

---

## Commandes utiles

```bash
npm run dev        # serveur de développement Vite
npm run build      # build de production
npm run typecheck  # TypeScript (app + api)
npm run lint       # ESLint
npm test           # tous les tests (vitest run)
npm run test:watch # tests en mode watch
```
