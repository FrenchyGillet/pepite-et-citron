# Demande d'accès à la production : brouillon des réponses

Play Console → Tableau de bord → « Demander l'accès à la production ». Les questions exactes peuvent changer : adapte les réponses, en restant factuel. Remplace les [crochets] par tes chiffres réels.

## Partie 1 : à propos du test fermé

**Comment avez-vous recruté les testeurs ?**
> Des joueurs, coachs et parents de mon club de hockey [nom du club], qui utilisent déjà Pépite & Citron sur le web après chaque match. Je les ai invités par le groupe WhatsApp de l'équipe.

**Dans quelle mesure les testeurs ont-ils utilisé l'application ?**
> Les testeurs ont utilisé l'app dans les conditions réelles : après [N] matchs pendant la période de test, ils ont voté depuis l'app (choix de la pépite et du citron, commentaires), consulté les résultats et le podium, et reçu la notification d'ouverture du vote. Les admins ont lancé et clôturé les matchs depuis l'app.

**Résumez les retours reçus et comment vous les avez recueillis.**
> Retours recueillis par WhatsApp et en direct au club. Exemples : [ex. « le bouton retour fermait l'app au lieu de revenir à l'écran précédent », corrigé en version 1.0.1 ; « notification reçue en retard », réglage de la priorité FCM ; demande de partage du podium en image].

## Partie 2 : à propos de l'application

**Public visé ?**
> Les équipes de sport collectif (joueurs de 13 ans et plus, coachs, dirigeants) qui veulent désigner après chaque match le meilleur joueur (la « pépite ») et le moins bon (le « citron »), de façon anonyme et ludique.

**Comment l'application apporte-t-elle de la valeur ?**
> Elle remplace un vote à main levée ou sur papier par un vote anonyme en quelques secondes, avec les résultats en direct et l'historique de la saison. Les joueurs votent sans créer de compte. L'app ajoute au site les notifications, l'ouverture directe des liens de vote et le vote hors connexion.

**Nombre d'installations attendues la première année ?**
> [ex. 500 à 2 000 : X équipes actives aujourd'hui sur le web, environ 15 joueurs par équipe.]

## Partie 3 : préparation à la production

**Qu'avez-vous changé suite au test ?**
> [Liste des versions publiées en test fermé et de leurs corrections.]

**Comment savez-vous que l'application est prête ?**
> Elle tourne en production sur le web depuis [mois/année] pour [N] équipes. Le code est couvert par plus de 1 000 tests automatisés. Le test fermé n'a révélé aucun plantage bloquant (suivi par Sentry), et les fonctions clés (vote, résultats, notifications, suppression de compte) ont été validées par les testeurs.
