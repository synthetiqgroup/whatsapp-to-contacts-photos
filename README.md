# whatsapp-to-contacts-photos

Met la photo de profil WhatsApp de mes contacts dans Google Contacts, quand ils en ont une
et que je ne leur ai pas assigné de photo. Tourne sur mon téléphone (Termux) et mon compte
Google (Apps Script), sans service tiers.

- Conception et décisions : [docs/DESIGN.md](docs/DESIGN.md)
- Installation : [docs/INSTALL.md](docs/INSTALL.md)

## État

- Apps Script : logique People API validée sur le compte ; web app signée déployée.
- Termux : session WhatsApp appairée et chiffrée, lecture des photos validée, client de la web app écrit.
- Reste : l'exécution complète (comparaison, envoi des photos, journal), la planification et le menu.
