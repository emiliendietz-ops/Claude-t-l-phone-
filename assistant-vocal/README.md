# Assistant vocal couplé à Claude

Un assistant qu'on utilise à la voix, depuis un navigateur (PC ou téléphone) :

1. on touche le micro et on parle ;
2. le navigateur transcrit la parole en texte (reconnaissance vocale intégrée) ;
3. le serveur envoie la conversation à Claude (API Anthropic) ;
4. la réponse arrive en flux et est lue à voix haute phrase par phrase.

Fonctions : conversation continue (le micro se rouvre après chaque réponse),
interruption en touchant le micro pendant que l'assistant parle, choix de la voix
et de la vitesse, saisie au clavier possible, historique gardé dans le navigateur.

## Installation

Prérequis : [Node.js](https://nodejs.org/) 18 ou plus récent.

```bash
cd assistant-vocal
npm install
```

## Identifiants Anthropic

Le plus simple : se connecter avec la CLI Anthropic (`ant auth login`), qui ouvre
le navigateur sur un compte Claude Console ; le serveur récupère ensuite la
connexion automatiquement. Sinon, créer une clé API sur https://platform.claude.com
et l'exporter :

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

(Sous Windows PowerShell : `$env:ANTHROPIC_API_KEY="sk-ant-..."`.)

L'API est facturée à l'usage, séparément d'un abonnement claude.ai.

## Démarrage

```bash
npm start
```

Puis ouvrir http://localhost:3001 dans Chrome, Edge ou Safari.

Variables facultatives : `PORT` (défaut 3001) et `CLAUDE_MODEL`
(défaut `claude-opus-5-5`).

## Utilisation depuis un téléphone

Les navigateurs n'autorisent le micro que sur `localhost` ou en **HTTPS**.
Depuis un téléphone, `http://192.168.x.x:3001` ne suffira donc pas : il faut
exposer le serveur en HTTPS, par exemple avec un tunnel :

```bash
npx cloudflared tunnel --url http://localhost:3001
```

puis ouvrir l'adresse `https://….trycloudflare.com` affichée. Attention : toute
personne qui a cette adresse peut utiliser l'assistant (et donc votre crédit API).

Sur le téléphone, « Ajouter à l'écran d'accueil » donne un raccourci comme une appli.

## Fonctionnement technique

- `public/app.js` : Web Speech API (`SpeechRecognition` en `fr-FR` et
  `speechSynthesis`), lecture des événements SSE, découpage en phrases.
- `server.js` : Express + SDK `@anthropic-ai/sdk`, `POST /api/chat` renvoie la
  réponse de Claude en Server-Sent Events. Effort `low` pour une latence
  faible ; le prompt système demande des réponses courtes, sans Markdown, faites
  pour être lues à voix haute. Si le modèle décline une demande, l'API la rejoue
  automatiquement sur un modèle de secours (`fallbacks: "default"`).
