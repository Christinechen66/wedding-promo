# Million Star Mountain Weddings

A wedding venue website and AI guest-service backend for Million Star Lodge in Golden, British Columbia. The project introduces wedding experiences, answers guest questions using venue knowledge, collects enquiries, and supports Gmail draft creation.

## Project structure

| Path | Purpose |
| --- | --- |
| `index.html` | Public website, wedding information, enquiry form, and assistant UI |
| `assets/` | Local image assets |
| `backend/` | Lightweight Node.js API designed for Google Cloud Run |
| `backend/knowledge/venue-knowledge.json` | Curated venue facts, FAQs, and human handoff rules |
| `backend/config/models.json` | Gemini model selection and fallback configuration |
| `.github/workflows/deploy-pages.yml` | Publishes the frontend to GitHub Pages from `main` |

## How it works

The frontend presents the venue and guest enquiry experience. The backend selects relevant knowledge, requests a Gemini response, validates the result, and records conversations using local storage or Firestore. Gmail draft creation requires separate Google OAuth configuration.

When an answer is uncertain or requires confirmation, the assistant refers guests to **million.starlodge@gmail.com**. This referral does not automatically send an email or confirm a booking.

## Local development

Preview `index.html` with VS Code Live Server or a local static HTTP server.

To start the backend with Node.js 22:

```bash
cd backend
cp .env.example .env
# Set GEMINI_API_KEY and the required configuration in .env.
npm start
```

Check backend health at `http://localhost:8080/healthz`. Frontend hosting and backend deployment are separate; configure the frontend API connection for the intended environment.

## Knowledge and deployment

Edit `backend/knowledge/venue-knowledge.json` to maintain approved business information. Keep personal guest details and secrets out of tracked files. Entries marked `assistant_only` can still inform guest-facing answers and are not confidential staff records.

The frontend deploys through GitHub Pages. Deploy the backend separately to Cloud Run and configure its secrets, storage, allowed origins, and Gmail authorization as needed. Code in this repository does not by itself confirm that these services are deployed or connected.

See [backend/README.md](backend/README.md) for API endpoints, model configuration, and deployment instructions.
