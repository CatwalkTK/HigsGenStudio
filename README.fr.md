# 🎬 HIGSGEN Studio

[日本語](README.md) · [English](README.en.md) · **Français**

Un studio marketing IA local qui transforme des images produit ou des notes créatives en
**publicités verticales, vidéos narratives et clips musicaux chantés**, de la conception et du
storyboard jusqu'à la génération, au montage et à l'export. Claude Code dirige la production,
Codex CLI + gpt-image-2 crée les images fixes, Higgsfield génère la vidéo et ffmpeg finalise le montage.

> [!IMPORTANT]
> **Pour toute nouvelle inscription ou souscription à Higgsfield, utilisez obligatoirement
> [ce lien dédié](https://higgsfield.ai?fpr=takafumi44).**

> [!NOTE]
> Ce dépôt contient **HIGSGEN Studio Standard**. Pour l'édition **Enterprise** — déploiement à
> l'échelle d'une organisation, environnement dédié, développement spécifique et support
> opérationnel — contactez [BranBit System LLC](https://dowgaa.com/).

## À propos du système

HIGSGEN n'est pas un simple écran de prompt. Il conserve les étapes de production, validations,
ressources et états d'exécution. Produit, interprètes, récit et storyboard restent liés au même
projet. Pendant le travail de l'IA, l'interface affiche l'activité et le temps écoulé ; en cas
d'échec, la raison et le point de reprise sont conservés.

| Espace | Usage |
|--------|-------|
| **Marketing** | Créer des concepts publicitaires et des productions depuis une image produit, une promesse, un canal, une durée et un avatar enregistré |
| **Growth** | Analyser des CSV TikTok / YouTube Shorts et proposer les formats gagnants, les améliorations et les sept prochaines vidéos |
| **Montage** | Gérer les validations, la génération Higgsfield, la timeline, les montages IA et l'export |

```text
Enregistrer produit et casting → Choisir un concept → Brief → Récit → Personnages → Storyboard
                                               → Préparation → Vidéo Higgsfield → Montage et export
```

---

## Points forts

- **Marketing Studio** : répartir plusieurs plans sur une durée configurable de 4 à 30 secondes et générer une seule vidéo
- **Cohérence du produit** : envoyer la première image individuelle du storyboard comme `start_image` et l'original du produit séparément dans `image_references`
- **Avatars enregistrés** : réutiliser un Cast ou enregistrer un portrait, puis produire une feuille de personnage cohérente en trois panneaux
- **Flux de validation** : valider brief, récit, personnages et storyboard dans l'ordre ; toute génération non validée est bloquée
- **État d'exécution visible** : afficher activité IA, heure de départ, temps écoulé et identifiant de tâche avec actualisation automatique
- **Exécution durable et protection des crédits** : conserver tâches, estimations réelles, limites, reprises, annulations et registre
- **Analyse Growth** : convertir les performances TikTok / YouTube Shorts en sept briefs, hooks, durées et plans de test
- **Clips musicaux chantés** : synchroniser les lèvres sur des segments continus de 30 secondes maximum et multiplexer le master audio une seule fois

---

## Répartition des rôles

| Rôle | Responsable | Missions |
|------|-------------|----------|
| Réalisation, scénario, prompts | **Claude Code** | Brief, récit, décisions de production, revue et contrôle du flux |
| Personnages et storyboards | **Codex CLI + gpt-image-2** | Images raster locales donnant priorité à la source enregistrée |
| Prévisualisation 3D | **Higgsfield Bridge + Blender** | Décors modifiables, blocking spatial, transformations caméra et images clés |
| Génération vidéo | **Higgsfield MCP** | Vidéo uniquement, avec références de départ, produit, Cast, Location et audio |
| Montage et audio | **ffmpeg / workers locaux** | Assemblage, remplacement audio, transformations et export |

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

## Conception visuelle Higgsfield for Blender

Au 02-09-2026, le nom officiel est **[Higgsfield for Blender](https://higgsfield.ai/plugins/blender)**.
La connexion agent passe par **Higgsfield Bridge** (`https://bridge.higgsfield.ai/mcp`), séparément du MCP
Higgsfield standard utilisé pour la génération vidéo payante. Consultez le
[guide officiel](https://higgsfield.ai/blog/higgsfield-blender-plugin) pour l'installation et les versions prises en charge.

Les nouvelles productions proposent **Auto / Storyboard / Higgsfield for Blender**. Auto choisit Blender lorsque
l'espace 3D modifiable, l'échelle du décor, le blocking ou les trajectoires caméra facilitent la validation. Il revient
au Storyboard pour les clips chantés, l'image initiale obligatoire en Marketing, les créations 2D/typographiques et
la validation détaillée du visage ou du lip-sync. Les anciens projets sans mode restent en Storyboard.

Le parcours Blender conserve un `.blend`, des vues viewport ou playblasts par scène et `blender-plan.json`.
La validation vérifie ces fichiers, la durée, le décor et le blocking. Position, rotation, cible, focale et images clés
de caméra sont converties en directives de génération. Les décisions, changements, aperçus et validations sont consignés
dans `_ui/audit.jsonl`.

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

### Marketing

Saisissez une image produit, un nom, une promesse, un canal, un format publicitaire, une durée et
un interprète pour créer plusieurs concepts. Un avatar enregistré conserve le même Cast dans la
production. « Nouveau » efface le formulaire et les médias courants sans supprimer les campagnes
enregistrées ; chaque campagne inutile peut être supprimée depuis sa carte.

Une production Marketing conserve tous les plans dans la durée choisie au lieu de générer une
vidéo distincte toutes les quatre secondes. `assets/frames/cut-01.png` sert d'image de départ et
l'original du produit reste une référence séparée. Si l'un manque, le traitement s'arrête avant
l'estimation réelle ou toute génération payante.

### Growth

Importez un CSV TikTok ou YouTube Shorts pour normaliser vues, taux de complétion, engagement,
croissance des abonnés et durée efficace. L'analyse produit les sept prochains concepts et leurs indicateurs de test.

### Espace Réalisateur

Validez dans l'ordre le brief, le récit, les personnages et le storyboard. Chaque validation crée
uniquement le livrable suivant, puis s'arrête pour revue. Jusqu'à huit personnages peuvent être
configurés ; chacun doit être validé avant le storyboard ou la vidéo.

Pour un storyboard illustré, Codex enregistre chaque plan dans `assets/frames/cut-NN.png` et crée
aussi `storyboard-sheet.png`. En Marketing, la validation reste bloquée tant que les images
individuelles, notamment `cut-01.png` utilisée pour la vidéo, ne sont pas présentes.

Pendant l'exécution d'un worker IA, l'en-tête et l'étape active affichent « IA active », l'heure de
départ, le temps écoulé et l'identifiant de tâche. L'état est actualisé toutes les 3,5 secondes.

### Clips musicaux chantés

Enregistrez le master audio, l'image du chanteur, la tenue, le lieu et la direction visuelle. Les
morceaux longs sont divisés en segments continus de 30 secondes maximum pour la synchronisation
labiale sur la piste vocale. L'audio des segments est supprimé, puis le master inchangé est multiplexé
une seule fois depuis zéro.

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
| **Bibliothèque de ressources** | Affecter arrière-plans, accessoires et vidéos existantes à chaque scène |
| **Montage IA** | Tâches durables d'extension/régénération, continuité, séparation de stems, reframe et dialogues |
| **Contrôle Cinema** | Jusqu'à 60 secondes / 4K, rythme de montage, caméra, objectifs, verrous de continuité, Cast/Location partagés et modèles par plan |
| **Console de génération** | Validations, estimations réelles, progression, prompts, historique, autorisation de dépassement et annulation |
| **Export** | Transform, recadrage, retiming et audio appliqués par ffmpeg vers `out/<slug>_edit.mp4` |

Les demandes IA sont enregistrées dans `_ui/ai-requests.json` et le Production Graph. Des workers
durables les exécutent sous contrôle des validations et des crédits, puis n'appliquent que les
résultats disposant d'un fichier et d'une preuve de registre vérifiés.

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
| **Porte de validation** | Tant que les personnages et le storyboard ne sont pas validés, un hook PreToolUse bloque `generate_video` avec le code de sortie 2 ; les estimations restent autorisées |
| **Garde des images fixes** | `generate_image` de Higgsfield est toujours bloqué ; Codex CLI + `gpt-image-2` crée les images localement |
| **Garde-fou de crédits** | Chaque génération reçoit une estimation réelle avant soumission ; tout dépassement exige une autorisation explicite |
| **Registre de génération** | Chaque tâche est consignée dans `ledger.md` (lisible) et `ledger.json` (pour l'interface, prompts intégraux) |
| **Cohérence du personnage** | Le bloc de description canonique est réutilisé mot pour mot et la feuille est passée via `image_references` |
| **Cohérence du produit** | La première image validée du storyboard est fixée comme image de départ et l'original du produit comme référence séparée |
| **Vérification préalable** | Les résultats sont contrôlés (URL ou fichier ouvert) avant toute annonce d'achèvement |
| **Exécution durable** | Les tâches survivent au redémarrage ; la fin est refusée sans identifiant, preuve de registre et vidéo locale |

---

## Installation

### Prérequis

- **Node.js 18+** — serveur UI et client officiel Higgsfield CLI/MCP
- **Claude Code** — orchestration de la production
- **Compte Higgsfield** — connexion OAuth depuis Studio ; des crédits sont nécessaires
- **Codex CLI** (`codex`) — requis pour générer les images de personnages et de storyboard
- **ffmpeg / ffprobe** — montage timeline, export et traitement audio

### Démarrage

```bash
git clone https://github.com/CatwalkTK/HigsGenSutudio.git
cd HigsGenSutudio
npm install
npm start                 # → http://localhost:4649
```

Sous macOS, double-cliquez sur [start-higsgen.command](start-higsgen.command) pour démarrer et sur
[stop-higsgen.command](stop-higsgen.command) pour arrêter proprement. Au premier lancement,
utilisez « Connexion à Higgsfield » dans la console de génération pour terminer OAuth.

### Plan de contrôle de production et déploiement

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

1. Lancez `npm start`, ouvrez http://localhost:4649 et connectez-vous à Higgsfield
2. Dans Marketing, choisissez « Nouveau », configurez produit, promesse, durée et interprète, puis convertissez un concept en production
3. Dans l'espace Réalisateur, validez dans l'ordre brief, récit, personnages et storyboard
4. Dans la console, vérifiez l'estimation réelle et le plafond de crédits, puis lancez Higgsfield
5. Montez sur la timeline et exportez la vidéo finale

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
HigsGenSutudio/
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
│   ├── create-mv-plan.mjs           # segments continus pour clip chanté
│   └── gate-phase5.sh               # vérification des validations → délivrance du laissez-passer
├── platform/                       # persistance, workers, Higgsfield, Marketing/Growth/MV
├── ui/
│   ├── server.mjs                   # serveur UI / API (Node 18+)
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
