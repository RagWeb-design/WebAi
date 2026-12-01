# AI Web Agency Agent (WebAi)

Huit agents spécialisés qui recherchent des entreprises, auditent leur présence en ligne, créent des
démonstrations de sites, préparent des propositions et accompagnent les prospects jusqu'à la livraison.

## Règle fondamentale

**Aucune infrastructure individuelle payante avant la confirmation de l'acompte du client.**
Le pipeline de prospection ne possède jamais les clés capables de créer des projets Vercel ou Supabase
individuels. Les infrastructures de production appartiennent aux clients. Voir
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Démarrage rapide

Prérequis : Node.js 22+, npm, Git. Voir [docs/SETUP.md](docs/SETUP.md) pour Windows 11.

```bash
npm install
npm run check     # typecheck + tests
npm run dev       # tableau de bord sur http://localhost:3000
```

Aucune clé n'est nécessaire pour développer : la base est un Postgres local isolé (PGlite) et le
Prospector utilise des données de test tant qu'aucune clé Google Places n'est configurée.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) : agents, zones d'autorisation, flux.
- [docs/DECISIONS.md](docs/DECISIONS.md) : décisions techniques et leurs raisons.
- [docs/SETUP.md](docs/SETUP.md) : installation, variables d'environnement, création du projet Supabase dédié.
- [docs/AUDITOR.md](docs/AUDITOR.md) : Website Auditor (notation, sécurité, limites).
- [docs/RESEARCH.md](docs/RESEARCH.md) : Business Research (fiabilité, sources, sécurité, limites).
- [docs/RESEARCH-DOSSIER.md](docs/RESEARCH-DOSSIER.md) : format versionné du dossier et sortie du Website Builder.
- [docs/BUILDER.md](docs/BUILDER.md) : Website Builder (génération, fiabilité, validation, sécurité, limites).
- [docs/EGRESS-PROXY.md](docs/EGRESS-PROXY.md) : sortie par proxy de l'Auditor (optionnelle, verrouillée).
- [docs/STATUS.md](docs/STATUS.md) : ce qui est construit, testé, et ce qui reste.
