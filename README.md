# Clim

App web pour iPhone qui pilote une clim Atlantic (Murao, Takao…) reliée au hub Cozytouch, avec le compte Cozytouch habituel.

- Pages statiques, sans serveur ni installation : il suffit de les servir en HTTPS.
- La page parle directement aux serveurs Atlantic. Le mot de passe n'est pas enregistré ; seul le jeton de session reste sur le téléphone.
- L'API d'Atlantic n'est pas documentée officiellement et peut changer.
- L'ancien « Bridge Cozytouch » (API Overkiz) n'est pas géré.

La signification des réglages d'Atlantic vient du projet MIT [cozytouch-hacs](https://github.com/mathieuletyrant/cozytouch-hacs).
