# Wave Radio

AI-powered web radio: 8 genres, Lyria AI music, Gemini host, hourly world news.

## Run locally

```bash
npm install
cp .env.example .env
# Add Google API keys (Lyria, Gemini, YouTube Data API)
npm start
```

Open http://localhost:3000

## Deploy

Designed for [Railway](https://railway.app) or any Node host. Set:

- `LYRIA_API_KEY` — Google AI (Lyria)
- `GEMINI_API_KEY` — Google AI (Gemini)
- `YOUTUBE_API_KEY` — YouTube Data API v3

Enable **Lyria**, **Generative Language API**, and **YouTube Data API** in Google Cloud for the same or separate keys.
