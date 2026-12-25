# Clim

App web pour iPhone qui pilote une clim Atlantic (Murao, Takao…) reliée au hub Cozytouch, avec le compte Cozytouch habituel.

- Pages statiques, sans serveur ni installation : il suffit de les servir en HTTPS.
- La page parle directement aux serveurs Atlantic. Le mot de passe n'est pas enregistré ; seul le jeton de session reste sur le téléphone.
- L'API d'Atlantic n'est pas documentée officiellement et peut changer.
- L'ancien « Bridge Cozytouch » (API Overkiz) n'est pas géré.

La signification des réglages d'Atlantic vient du projet MIT [cozytouch-hacs](https://github.com/mathieuletyrant/cozytouch-hacs).

## Notifications

`service/` est un petit programme Cloudflare Workers (offre gratuite) qui lit l'état de la clim toutes les cinq minutes et envoie une notification si elle ne s'est pas rallumée à l'heure prévue ou si le hub est déconnecté. Il ne contient aucune commande vers la clim.

Dans Cloudflare : Workers & Pages, Create application, GitHub, ce dépôt, puis Save and Deploy. Ajouter ensuite les secrets `COZYTOUCH_EMAIL` et `COZYTOUCH_PASSWORD` dans Settings, Variables and Secrets. Ne jamais les écrire dans ce dépôt, qui est public. L'adresse du service affiche s'il fonctionne.
