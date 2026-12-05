// Assistant vocal couplé à Claude.
// Le navigateur fait la reconnaissance vocale (voix -> texte) et la synthèse
// (texte -> voix) ; ce serveur relaie la conversation à Claude et renvoie la
// réponse en flux (Server-Sent Events) pour qu'elle soit lue au fil de l'eau.

const express = require('express');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk').default;

const PORT = process.env.PORT || 3001;
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const MAX_HISTORY = 40; // nombre max de messages renvoyés à Claude

const SYSTEM_PROMPT = `Tu es un assistant vocal francophone. Tes réponses sont lues à voix haute par une synthèse vocale.
- Réponds en français, de façon naturelle et concise (2 à 4 phrases en général), sauf si on te demande plus de détails.
- N'utilise jamais de Markdown, de listes à puces, de tableaux, d'emojis ni de blocs de code : uniquement des phrases parlées.
- Écris les nombres, unités et abréviations comme on les prononcerait quand c'est ambigu.
- Si la demande est floue (la transcription vocale peut contenir des erreurs), devine l'intention la plus probable ou pose une courte question.`;

// Le client lit ANTHROPIC_API_KEY (ou un profil `ant auth login`).
const client = new Anthropic();

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function cleanHistory(raw) {
  if (!Array.isArray(raw)) return null;
  const msgs = raw
    .filter(m => m && (m.role === 'user' || m.role === 'assistant')
      && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }))
    .slice(-MAX_HISTORY);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
  return msgs;
}

app.post('/api/chat', async (req, res) => {
  const messages = cleanHistory(req.body && req.body.messages);
  if (!messages) return res.status(400).json({ error: 'Historique invalide' });

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    output_config: { effort: 'low' }, // conversation : latence faible
    // Si Claude décline une demande, l'API la rejoue sur le modèle de secours recommandé.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages,
  });

  res.on('close', () => { if (!res.writableFinished) stream.abort(); });

  try {
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        send('delta', { text: event.delta.text });
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') {
      send('error', { message: "Désolé, je ne peux pas répondre à cette demande." });
    }
    send('done', { stop_reason: final.stop_reason });
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError) return;
    let message = 'Erreur inattendue.';
    if (err instanceof Anthropic.AuthenticationError) message = 'Clé API Anthropic invalide ou absente.';
    else if (err instanceof Anthropic.RateLimitError) message = 'Trop de requêtes, réessayez dans un instant.';
    else if (err instanceof Anthropic.APIError) message = `Erreur API (${err.status}) : ${err.message}`;
    else if (err && err.message) message = err.message;
    console.error(err);
    send('error', { message });
  } finally {
    res.end();
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Assistant vocal démarré sur http://localhost:${PORT}  (modèle : ${MODEL})`);
});
