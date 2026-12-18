# Accès pour les reviewers (Google Play et App Store)

Les reviewers doivent pouvoir tout voir sans toi. Play Console → Contenu de l'application → **Accès à l'application** → « Tout ou partie des fonctionnalités sont soumises à des restrictions ».

**Les identifiants ne vont jamais dans le dépôt.** Tu les colles directement dans la console, et tu en gardes une copie dans ton gestionnaire de mots de passe.

## Créer le compte démo (à faire par toi)

1. Sur https://pepite-citron.com/login, crée un compte avec une adresse dédiée, par exemple un alias `review@…` de ton domaine, et un mot de passe généré par ton gestionnaire.
2. Crée l'équipe **« HC Démo U16 »** et ajoute 12 prénoms inventés (Lina, Noah, Zoé, Malo, Inès, Hugo, Jade, Tom, Léa, Sami, Nora, Eliott).
3. Lance 3 matchs fictifs (« vs Démo HC », etc.), vote avec plusieurs prénoms via le lien d'équipe, puis clôture. L'historique et le podium ont ainsi du contenu.
4. Si l'équipe doit montrer la Saison (Pro) : passe-la en Pro à la main dans Supabase (`organizations.plan = 'pro'`), sans paiement.
5. Garde un match **ouvert** pour que le reviewer puisse voter lui-même.

## Texte à coller dans « Instructions »

> Connexion : onglet « Se connecter », e-mail et mot de passe ci-dessus. Le compte est administrateur de l'équipe « HC Démo U16 ».
> Voter : onglet Vote. Un match est ouvert : choisissez un prénom, puis une pépite et un citron.
> Résultats : onglet Résultats. Administration : onglet Admin (lancer ou clôturer un match, lien d'équipe).
> Les joueurs peuvent aussi voter sans compte, via le lien d'équipe (Admin → Paramètres → Lien de vote).
> L'application ne propose aucun achat.
> Suppression du compte : Profil → Supprimer mon compte. Merci de ne pas supprimer ce compte de démonstration.

## Après la review

Ne supprime pas le compte : Google et Apple le réutilisent à chaque mise à jour. Change le mot de passe seulement si tu le mets à jour dans la console.
