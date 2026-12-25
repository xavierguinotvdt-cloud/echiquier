# Échiquier — logiciel d'échecs personnel (version bêta 0.1)

Jouer contre Stockfish, analyser ses parties, s'entraîner. Fonctionne entièrement sans Internet.

## Installer sur Windows

1. Décompresser `Echiquier-0.1.0-Windows.zip` dans un dossier, par exemple `Documents\Échiquier`.
2. Double-cliquer sur `Echiquier.exe`.
3. Au premier lancement, Windows peut afficher « Windows a protégé votre ordinateur » (le logiciel n'est pas signé) : cliquer sur **Informations complémentaires**, puis **Exécuter quand même**.
4. Pour un raccourci : clic droit sur `Echiquier.exe` › **Épingler à la barre des tâches** (ou **Envoyer vers › Bureau**).

Vos parties, réglages et progrès d'entraînement sont enregistrés dans `%APPDATA%\Echiquier (sur Mac : ~/Library/Application Support/Echiquier)` : ils sont conservés lors des mises à jour.

## Installer sur Mac (et obtenir un vrai installeur Windows)

Le Mac ne peut pas être construit depuis l'environnement de Claude. Le dépôt contient un fichier `.github/workflows/build.yml` qui fabrique automatiquement, sur les serveurs de GitHub :
- `Echiquier-0.1.0.dmg` (Mac Intel et Apple Silicon) ;
- `Echiquier-Setup-0.1.0.exe` (installeur Windows classique).

Une fois le code sur GitHub : onglet **Actions** › **Construire les installeurs** › **Run workflow**. Les fichiers sont à télécharger en bas de la page du traitement, rubrique **Artifacts**.

Sur Mac, l'application n'est pas signée par Apple : au premier lancement, faire **clic droit › Ouvrir**, puis confirmer **Ouvrir**.

## Développement

```
npm install
npm start          # lance l'application
npm run dist:win   # installeur Windows (sur Windows)
npm run dist:mac   # image disque Mac (sur Mac)
```

## Licences

- Moteur Stockfish 16 (GPL v3) via stockfish.js (WebAssembly)
- Échiquier interactif chessground (GPL v3, lichess.org), règles chess.js (BSD)
- Noms d'ouvertures : lichess chess-openings (CC0)
- Problèmes tactiques générés et vérifiés avec Stockfish
- Ce logiciel : GPL v3 ou ultérieure
