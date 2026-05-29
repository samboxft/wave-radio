'use strict';

const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const LYRIA_KEY = process.env.LYRIA_API_KEY || process.env.GOOGLE_API_KEY;
const GEMINI_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const YOUTUBE_KEY = process.env.YOUTUBE_API_KEY || process.env.GOOGLE_API_KEY;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function requireKey(res, key, name) {
  if (!key) {
    res.status(503).json({ error: `${name} is not configured on the server.` });
    return false;
  }
  return true;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    lyria: Boolean(LYRIA_KEY),
    gemini: Boolean(GEMINI_KEY),
    youtube: Boolean(YOUTUBE_KEY) || true,
  });
});

app.post('/api/lyria', async (req, res) => {
  if (!requireKey(res, LYRIA_KEY, 'LYRIA_API_KEY')) return;
  const { prompt } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    res.status(400).json({ error: 'prompt required' });
    return;
  }
  try {
    const upstream = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/interactions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Api-Revision': '2026-05-20',
          'x-goog-api-key': LYRIA_KEY,
        },
        body: JSON.stringify({
          model: 'lyria-3-clip-preview',
          input: prompt,
        }),
      }
    );
    const data = await upstream.json();
    if (!upstream.ok) {
      res.status(upstream.status).json(data);
      return;
    }
    let b64 = null;
    for (const step of data.steps || []) {
      if (step.type !== 'model_output') continue;
      for (const block of step.content || []) {
        if (block.type === 'audio' && block.data) b64 = block.data;
      }
    }
    if (!b64) {
      res.status(502).json({ error: 'No audio in Lyria response' });
      return;
    }
    res.json({ audioBase64: b64 });
  } catch (err) {
    console.error('Lyria proxy error:', err);
    res.status(500).json({ error: 'Lyria request failed' });
  }
});

app.post('/api/gemini', async (req, res) => {
  if (!requireKey(res, GEMINI_KEY, 'GEMINI_API_KEY')) return;
  const { prompt, maxOutputTokens = 250 } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    res.status(400).json({ error: 'prompt required' });
    return;
  }
  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=${GEMINI_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            maxOutputTokens,
            temperature: 0.85,
          },
        }),
      }
    );
    const data = await upstream.json();
    if (!upstream.ok) {
      res.status(upstream.status).json(data);
      return;
    }
    const text =
      data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    res.json({ text });
  } catch (err) {
    console.error('Gemini proxy error:', err);
    res.status(500).json({ error: 'Gemini request failed' });
  }
});

const INVIDIOUS_HOSTS = [
  'https://yewtu.be',
  'https://invidious.nerdvpn.de',
  'https://inv.nadeko.net',
];

async function searchYouTubeViaGoogle(q, excludeIds) {
  const url = new URL('https://www.googleapis.com/youtube/v3/search');
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('q', q);
  url.searchParams.set('type', 'video');
  url.searchParams.set('videoDuration', 'medium');
  url.searchParams.set('maxResults', '20');
  url.searchParams.set('videoCategoryId', '10');
  url.searchParams.set('key', YOUTUBE_KEY);

  const upstream = await fetch(url);
  const data = await upstream.json();
  if (!upstream.ok) {
    return { ok: false, status: upstream.status, data };
  }
  const items = (data.items || [])
    .filter((i) => i.id?.videoId && !excludeIds.has(i.id.videoId))
    .map((i) => ({
      id: i.id.videoId,
      title: i.snippet.title,
      ch: i.snippet.channelTitle,
      thumb:
        i.snippet.thumbnails?.medium?.url ||
        i.snippet.thumbnails?.default?.url,
    }));
  return { ok: true, items };
}

async function searchYouTubeViaInvidious(q, excludeIds) {
  for (const host of INVIDIOUS_HOSTS) {
    try {
      const url = new URL(`${host}/api/v1/search`);
      url.searchParams.set('q', q);
      url.searchParams.set('type', 'video');
      url.searchParams.set('page', '1');

      const upstream = await fetch(url, {
        headers: { Accept: 'application/json' },
      });
      if (!upstream.ok) continue;

      const data = await upstream.json();
      const items = (Array.isArray(data) ? data : [])
        .filter((i) => i.type === 'video' && i.videoId && !excludeIds.has(i.videoId))
        .slice(0, 20)
        .map((i) => ({
          id: i.videoId,
          title: i.title,
          ch: i.author,
          thumb:
            i.videoThumbnails?.find((t) => t.quality === 'medium')?.url ||
            i.videoThumbnails?.[0]?.url ||
            `https://i.ytimg.com/vi/${i.videoId}/mqdefault.jpg`,
        }));
      if (items.length) return { ok: true, items, source: 'invidious' };
    } catch (err) {
      console.warn(`Invidious search failed (${host}):`, err.message);
    }
  }
  return { ok: false };
}

app.get('/api/youtube/search', async (req, res) => {
  const q = req.query.q;
  const exclude = req.query.exclude || '';
  if (!q) {
    res.status(400).json({ error: 'q required' });
    return;
  }
  const excludeIds = new Set(
    exclude
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  try {
    if (YOUTUBE_KEY) {
      const google = await searchYouTubeViaGoogle(q, excludeIds);
      if (google.ok && google.items.length) {
        res.json({ items: google.items, source: 'youtube' });
        return;
      }
      if (google.ok && !google.items.length) {
        res.json({ items: [], source: 'youtube' });
        return;
      }
      console.warn(
        'YouTube Data API unavailable, using Invidious fallback:',
        google.data?.error?.message || google.status
      );
    }

    const fallback = await searchYouTubeViaInvidious(q, excludeIds);
    if (fallback.ok) {
      res.json({ items: fallback.items, source: fallback.source });
      return;
    }

    res.status(503).json({
      error: 'YouTube search unavailable (API blocked and fallback failed).',
    });
  } catch (err) {
    console.error('YouTube proxy error:', err);
    res.status(500).json({ error: 'YouTube search failed' });
  }
});

app.get('/api/news', async (_req, res) => {
  const feeds = [
    'https://feeds.bbci.co.uk/news/world/rss.xml',
    'https://rss.nytimes.com/services/xml/rss/nyt/World.xml',
  ];
  for (const feed of feeds) {
    try {
      const url =
        'https://api.rss2json.com/v1/api.json?rss_url=' +
        encodeURIComponent(feed) +
        '&count=6';
      const r = await fetch(url);
      const d = await r.json();
      const items = (d.items || [])
        .slice(0, 5)
        .map((i) => i.title)
        .filter(Boolean);
      if (items.length) {
        res.json({ items });
        return;
      }
    } catch {
      /* try next feed */
    }
  }
  res.json({
    items: [
      'World news loading…',
      'International headlines',
      'Global developments',
    ],
  });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Wave Radio listening on http://localhost:${PORT}`);
});
