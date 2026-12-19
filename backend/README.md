# Million Star Mountain Weddings — Backend (Cloud Run · Node.js)

Zero-dependency Node.js 22 ESM backend for **V1** of the Million Star Mountain Weddings assistant:
- **Backend-only knowledge store** (`knowledge/venue-knowledge.json` or private GCS bucket)
- **Knowledge selection** (`src/knowledge/selector.js`)
- **Primary + backup Gemini model router** (`config/models.json` + `src/llm/modelRouter.js`)
- **Response validation** (`src/llm/validator.js`)
- **Guest, conversation & token/reply logging** (`src/storage/database.js` → Firestore or local `.data/`)
- **Gmail OAuth draft creation** (`src/gmail/draftService.js` → `users.drafts.create`)

---

## 1. Updating or Replacing Models (Zero Code Changes)

All models are configured in [`config/models.json`](./config/models.json) and can also be overridden at runtime via Cloud Run environment variables:

- **Option A — Runtime env override (no redeploy of code needed):**
  ```bash
  MODEL_PRIMARY=gemini-3.5-flash
  MODEL_FALLBACKS=gemini-4-hydrogen,gemini-2.5-flash-lite
  ```
- **Option B — Edit `config/models.json`:**
  Update `"primary"`, `"backups"`, or add a model entry under `"models"` with its `timeoutMs`, `temperature`, `maxOutputTokens`, and `pricingPer1M` rates for accurate cost logging.

When the primary model returns a retryable error (`408`, `429`, `500`, `502`, `503`, `504`), times out, or produces invalid JSON, `modelRouter.js` automatically falls back through `backups` in order and logs every attempt in `chat_logs`.

---

## 2. Local Development

```bash
cd backend
cp .env.example .env
# Add your GEMINI_API_KEY in backend/.env
npm start
```

- Website UI: `GET http://localhost:8080/`
- Health check: `GET http://localhost:8080/healthz`
- Public FAQ: `GET http://localhost:8080/api/faq`
- Guest chat: `POST http://localhost:8080/api/chat`
- Inquiry + draft: `POST http://localhost:8080/api/inquiries`
- Local logs & conversation records are written to `backend/.data/` (gitignored).

---

## 3. Deploying Website + Backend Together to Google Cloud Run (Private Repo)

1. **Store secrets in Google Secret Manager:**
   - `GEMINI_API_KEY`
   - `GMAIL_OAUTH_CLIENT_ID`, `GMAIL_OAUTH_CLIENT_SECRET`, `GMAIL_OAUTH_REFRESH_TOKEN` (`https://www.googleapis.com/auth/gmail.compose` scope)
2. **Create Firestore (Native mode)** in your GCP project and optionally a **private Cloud Storage bucket** containing `venue-knowledge.json`.
3. **Deploy from the repository root** (uses root `Dockerfile` so Cloud Run serves `index.html`, `assets/`, and `/api/*` together):
   ```bash
   gcloud run deploy million-star-retreat \
     --source . \
     --region us-west1 \
     --allow-unauthenticated \
     --set-env-vars="LOG_STORAGE_MODE=firestore,GCP_PROJECT_ID=YOUR_PROJECT_ID,ALLOWED_ORIGINS=https://millionstarretreats.com" \
     --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest,GMAIL_OAUTH_CLIENT_ID=GMAIL_OAUTH_CLIENT_ID:latest,GMAIL_OAUTH_CLIENT_SECRET=GMAIL_OAUTH_CLIENT_SECRET:latest,GMAIL_OAUTH_REFRESH_TOKEN=GMAIL_OAUTH_REFRESH_TOKEN:latest"
   ```
4. **Map custom domain (`millionstarretreats.com`):**
   - In **Cloud Run → Domain Mappings**, map `millionstarretreats.com` (and optionally `www.millionstarretreats.com`) to `million-star-retreat`.
   - Replace the GitHub Pages `A` records (`185.199.108-111.153`) at your DNS registrar with the records shown by Cloud Run.
