# 🎬 HIGSGEN Studio Enterprise

[日本語](README.md) · [English](README.en.md) · **Français**

Un pipeline multi-agents — Claude Code + Codex CLI + Higgsfield MCP — qui transforme une demande
en une phrase en **vidéo narrative au personnage cohérent** (animé, prise de vue réelle ou 3D).
Il est livré avec une interface de montage vidéo façon Final Cut et un panneau qui visualise
le travail de l'IA en temps réel.

```
« Fais une vidéo sur une femme d'une vingtaine d'années en voyage solo à Okinawa, avec des dialogues »
        ↓
Brief → Récit → Conception du personnage → Storyboard → Prompts → Génération → Montage
        ↓
Un court métrage de 30 secondes (même visage et même tenue dans tous les plans, dialogues parlés)
```

---

## Points forts

- **Répartition multi-agents** : Claude réalise et écrit, Codex CLI + gpt-image-2 crée localement
  les images de personnages et les storyboards, et Higgsfield génère uniquement la vidéo
- **Cohérence du personnage** : un bloc de description canonique en anglais et une feuille de
  personnage passée en référence conservent le même visage et la même tenue dans chaque plan
- **Validation humaine obligatoire** : la génération vidéo est **bloquée physiquement par un hook**
  tant que l'utilisateur n'a pas validé les personnages et le storyboard
- **Garde-fou de crédits** : chaque génération est chiffrée au préalable ; tout dépassement du
  plafond du projet exige une confirmation explicite
- **Traçabilité complète** : identifiant de tâche, modèle, **prompt intégral** et crédits consommés
  sont consignés pour chaque génération
- **Animé comme prise de vue réelle** : le brief permet de choisir animé / photoréaliste / 3D stylisé

---

## Répartition des rôles

| Rôle | Responsable | Missions |
|------|-------------|----------|
| Réalisation, scénario, direction d'animation | **Claude Code** | Brief, récit, prompts de génération, orchestration et vérification |
| Character designer, storyboardeur | **Codex CLI + gpt-image-2** | Documents, feuilles de personnage et storyboards raster générés localement |
| Moteur de génération vidéo | **Higgsfield MCP** | Clips vidéo utilisant les images de référence téléversées uniquement |

Le flux s'inspire de la production multi-agents du service d'animation par IA **OiiOii**.
OiiOii se limite à l'animé ; HIGSGEN couvre aussi la prise de vue réelle et la 3D.

| Agent OiiOii | Responsable HIGSGEN |
|--------------|---------------------|
| 🎨 Directeur artistique | Claude (phase 0 — brief et style) |
| 📝 Scénariste | Claude (phase 1 — récit) |
| 🧑‍🎨 Character designer | Conception Codex → feuille locale gpt-image-2 (phase 2) |
| 🎬 Constructeur de scènes (storyboard) | Codex + gpt-image-2 local (phase 3) |
| 🎥 Animateur | Prompts Claude → génération Higgsfield (phases 4-5) |
| 🎵 Ingénieur du son | Audio fourni/local + ffmpeg (phases 5-6) |
| ✂️ Monteur | Claude + ffmpeg / interface timeline (phase 6) |
| Gestion des ressources du personnage | Bloc de description canonique + référence à la feuille de personnage |

---

## Moteurs vidéo

La vidéo est produite en **une seule génération couvrant toute la durée** (approche mono-génération).
Le moteur fixe la durée ; l'IA répartit librement les secondes entre les plans.

| Moteur | Modèle Higgsfield | Durée | Résolution | Audio | Coût approx. |
|--------|-------------------|-------|------------|-------|--------------|
| **Seedance 2.0** | `seedance_2_0` | 15 s | jusqu'à 4K | Génération native | ~67,5 cr |
| **Seedance 2.5** | `seedance_2_5` | 30 s | jusqu'à 720p | Génération native | ~195 cr |
| **MiniMax H3** | `minimax_h3` | 15 s | 2K | Enregistré séparément | ~60 cr |
| **Automatique** | résolution auto | 15 s | — | Avec dialogues → Seedance 2.0 / sans → MiniMax H3 | 60–67,5 cr |

Le **mode automatique** choisit le moteur selon la présence de dialogues : avec dialogues il retient
Seedance 2.0 (audio natif), sans dialogues MiniMax H3 (2K, le moins cher). Si le récit fait
finalement apparaître des dialogues, Claude réapplique la même règle.

---

## L'interface — HIGSGEN Studio

```bash
node ui/server.mjs   # → http://localhost:4649
```

Une disposition de montage non linéaire façon Final Cut.

```
┌──────────────┬─────────────────────┬──────────────────┐
│ Bibliothèque │ Prévisualisation    │ Activité de l'IA │
│              │                     │                  │
│ Vidéos       │  ▶ élément, document│ · état courant   │
│ Clips        │    ou entrée        │ · graphe du flux │
│ Feuilles     │    d'historique     │   (animé)        │
│ Images/audio │    sélectionné      │ · validations    │
│ Documents    │                     │ · lancer le flux │
│              │                     │ · historique IA  │
├──────────────┴─────────────────────┴──────────────────┤
│ Timeline (construite depuis le storyboard)             │
│ [Cut 1·4s][Cut 2·5s][Cut 3·5s][Cut 4·5s][Cut 5·6s]... │
│ V1 vidéo / A1 dialogues / lit sonore                   │
└────────────────────────────────────────────────────────┘
```

### Espace Réalisateur
Un parcours centré sur la validation : brief, récit, personnages, storyboard, génération et livraison.
Les personnages et le storyboard sont comparés et validés dans leur contexte.

### Espace Montage
- **Gauche** : médias, scènes, personnages et historique avec prompts complets
- **Centre** : moniteur, zones de sécurité, grille, transport et timecode
- **Droite** : `Inspector / AI Director / Review`
- **Bas** : Magnetic Timeline native aux scènes (V1 / A1 / A2) et barre de commande IA

Le storyboard devient un `timeline.json v2` non destructif ; l'ancien `edits.json` est importé au premier chargement.

| Fonction | Description |
|----------|-------------|
| **Durée de scène** | Poignées ou valeur, ripple/roll, verrouillage de la durée totale, stratégie interpolation/extension IA/régénération |
| **Outils** | Select, Ripple, Roll, Blade, Slip, magnétisme, marqueurs et Undo/Redo |
| **Transform** | Position, échelle, rotation, opacité et recadrage sur quatre côtés |
| **Audio** | Forme d'onde, volume, panoramique, fondus, sourdine, séparation et demande de stems IA |
| **Montage IA** | Extension/régénération de scène, contrôle de continuité, reframe et régénération des dialogues |
| **Export** | Transform, recadrage, retiming et audio appliqués par ffmpeg vers `out/<slug>_edit.mp4` |

Les demandes IA sont enregistrées dans `_ui/ai-requests.json` et exécutées par un agent HIGSGEN connecté au MCP,
sous contrôle des validations et des crédits.

---

## Pipeline

```
Demande de l'utilisateur
   │
Phase 0  Brief (Claude / UI)          → brief.md       moteur (= durée), style, format d'image
Phase 1  Récit (Claude)               → story.md       pitch, synopsis, liste des scènes
Phase 2  Personnages (Codex/Image2)   → characters.md  fiche + feuille locale ⟹ 【VALIDATION】
Phase 3  Storyboard (Codex/Image2)    → storyboard.md + feuille PNG locale ⟹ 【VALIDATION】
Phase 4  Prompts de plans (Claude)    → shotlist.md    un prompt maître multi-plans
Phase 5  Génération (Higgsfield MCP)  → assets/clips/  génération unique avec la feuille en référence
Phase 6  Montage (timeline / ffmpeg)  → out/           mixage audio, ajustements, contrôle qualité
```

### Dispositifs de sécurité

| Dispositif | Description |
|------------|-------------|
| **Porte de validation** | Tant que les personnages et le storyboard ne sont pas validés, un hook PreToolUse bloque `generate_video` avec le code de sortie 2 (seules les estimations `get_cost` passent) |
| **Garde-fou de crédits** | Chaque génération est chiffrée via `get_cost` ; tout dépassement du plafond exige une confirmation |
| **Registre de génération** | Chaque tâche est consignée dans `ledger.md` (lisible) et `ledger.json` (pour l'interface, prompts intégraux) |
| **Cohérence du personnage** | Le bloc de description canonique est réutilisé mot pour mot et la feuille est passée via `image_references` |
| **Vérification préalable** | Les résultats sont contrôlés (URL ou fichier ouvert) avant toute annonce d'achèvement |

---

## Installation

### Prérequis

- **Node.js 18+** — serveur de l'interface (aucune dépendance externe)
- **Claude Code** — exécute le pipeline
- **Higgsfield MCP** — connecté à Claude Code (crédits nécessaires)
- **Codex CLI** (`codex`) — facultatif ; Claude prend le relais s'il est indisponible
- **ffmpeg / ffprobe** — montage timeline, export et séparation audio

### Démarrage

```bash
git clone https://github.com/CatwalkTK/HigsGenSutudio.git
cd HigsGenSutudio
node ui/server.mjs        # → http://localhost:4649
```

### Plan de contrôle Enterprise et déploiement

Le plan de contrôle conserve Organization → Workspace → Production → Sequence → Scene → Shot → Take,
ainsi que les assets, validations et tâches durables. Le développement local utilise un état JSON atomique.
Définissez `DATABASE_URL` pour PostgreSQL et les projections analytiques normalisées `higsgen_analytics_*`.

Le développement utilise `HIGSGEN_AUTH_MODE=local` par défaut. En production, OIDC est le mode par défaut et
le serveur refuse de démarrer si la configuration est incomplète.

| Mode | Configuration requise |
|------|------------------------|
| `oidc` | `HIGSGEN_OIDC_ISSUER`, `HIGSGEN_OIDC_AUDIENCE` ; URI JWKS et claim utilisateur facultatifs |
| `trusted-proxy` | `HIGSGEN_PROXY_SHARED_SECRET` ; le proxy doit supprimer les en-têtes `x-higsgen-*` entrants avant d'ajouter l'identité vérifiée. Les écritures exigent aussi `X-HIGSGEN-CSRF: 1` |
| worker | `HIGSGEN_SERVICE_TOKEN` ; l'utilisateur de service doit disposer des droits RBAC nécessaires |

Les uploads signés compatibles S3 utilisent `HIGSGEN_S3_ENDPOINT`, `HIGSGEN_S3_REGION`,
`HIGSGEN_S3_BUCKET`, `HIGSGEN_S3_ACCESS_KEY_ID` et `HIGSGEN_S3_SECRET_ACCESS_KEY`.
Un objet n'est disponible qu'après vérification de son existence et de sa taille déclarée.

Les contrôles locaux sont `npm run check`, `npm test` et `npm run test:e2e`. La CI teste également PostgreSQL,
FFmpeg et Chromium. Les statistiques par organisation sont exposées par
`GET /api/platform/organizations/:id/analytics`.

---

## Utilisation

### Option 1 — depuis l'interface (recommandé)

1. Lancez `node ui/server.mjs` et ouvrez http://localhost:4649
2. Cliquez sur « ＋Nouveau » et renseignez la demande, le moteur, le style et la présence de dialogues
3. Copiez la consigne affichée dans Claude Code — le pipeline démarre à la phase 1
4. Lorsque les personnages et le storyboard apparaissent, **validez-les** dans l'interface
   (ou renvoyez-les avec vos remarques)
5. Une fois tout validé : génération de la vidéo, montage sur la timeline, export

### Option 2 — demander directement à Claude Code

Lancez Claude Code dans ce dossier et décrivez la vidéo :

```
Fais un animé avec Seedance 2.5 sur un chat astronaute qui ouvre un restaurant de ramen sur la Lune
```

La compétence `/higsgen` prend le relais : brief → récit → personnages → storyboard → génération → montage.

Pour créer uniquement la structure d'un projet :

```bash
scripts/new-project.sh <slug>
```

---

## Structure du dépôt

```
HigsGenStudioEnterprise/
├── README.md / README.en.md / README.fr.md
├── CLAUDE.md                        # règles du projet pour Claude Code
├── AGENTS.md                        # règles du projet pour Codex CLI
├── .claude/
│   ├── skills/higsgen/              # le pipeline lui-même (une compétence)
│   │   ├── SKILL.md                 # phases et règles impératives
│   │   ├── references/              # détail des phases, délégation Codex, passation MCP
│   │   └── templates/               # modèles de livrables, prompts Codex
│   ├── hooks/gate-video.sh          # porte de validation (blocage de la génération vidéo)
│   ├── settings.json                # configuration des hooks
│   └── launch.json                  # configuration de lancement de l'interface
├── .agents/ .codex/                 # miroir de la compétence et des hooks pour Codex CLI
├── scripts/
│   ├── new-project.sh               # création de la structure d'un projet
│   └── gate-phase5.sh               # vérification des validations → délivrance du laissez-passer
├── ui/
│   ├── server.mjs                   # serveur de l'interface (sans dépendance, Node 18+)
│   └── public/                      # SPA (bibliothèque / prévisualisation / panneau IA / timeline)
└── projects/<slug>/                 # un dossier par vidéo (non suivi par git)
    ├── brief.md story.md characters.md storyboard.md shotlist.md
    ├── ledger.md / ledger.json      # registre de génération (identifiants, crédits, prompts)
    ├── approvals.json               # état des validations (personnages, storyboard)
    ├── timeline.json                # timeline de scènes non destructive Studio 2
    ├── edits.json                   # ancienne EDL, migrée au premier chargement
    ├── meta.json                    # métadonnées pour l'interface
    ├── assets/{characters,frames,clips,audio}/
    └── out/                         # vidéos terminées
```

---

## Licence

MIT
