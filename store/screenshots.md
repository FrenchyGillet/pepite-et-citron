# Captures d'écran

Google demande au moins 2 captures de téléphone (format 16:9 ou 9:16, côté le plus court ≥ 320 px, le plus long ≤ 3840 px). Pour être mis en avant, prévois 4 à 8 captures d'au moins 1080 px de large.

**Uniquement des données de démo**, jamais de vrais joueurs ni de vraies équipes.

## Préparer les données

1. Lance l'app en **mode démo** : sans Supabase, avec ses données fictives (Antoine, Baptiste, Clément…) :
   ```bash
   VITE_SUPABASE_URL=https://VOTRE_PROJET.supabase.co npm run dev -- --port 5175
   ```
   Ou utilise la configuration `pepite-citron-demo` de `.claude/launch.json`.
2. Ou, pour les vraies captures Android : un compte démo (voir `review-access.md`) avec l'équipe « HC Démo U16 » et des prénoms inventés.
3. Mets le téléphone (ou l'émulateur Pixel 8, 1080×2400) en français, thème sombre, batterie pleine, sans notification dans la barre.

## Ordre et message de chaque capture

| # | Écran | Texte en surimpression (facultatif) |
|---|---|---|
| 1 | Vote : choix de la pépite (étoiles sur les prénoms) | « Ta pépite et ton citron en 10 secondes » |
| 2 | Résultats en direct : podium avec révélation | « Les résultats en direct, dans le vestiaire » |
| 3 | Podium partagé (image story) | « Un podium à partager » |
| 4 | Admin : lancement du match et lien de vote | « Un lien, toute l'équipe vote, sans compte » |
| 5 | Saison (Pro) : classement cumulé | « Le classement de la saison » |
| 6 | Programmer : calendrier de fédération | « Le vote s'ouvre tout seul après le match » |
| 7 | Thème clair, écran de vote | (pas de texte) |

**À éviter** : les écrans de paiement (il n'y en a pas dans l'app), toute mention de prix, et des visuels enfantins (public déclaré : 13 ans et plus).

Version néerlandaise : mêmes écrans, app en néerlandais.
