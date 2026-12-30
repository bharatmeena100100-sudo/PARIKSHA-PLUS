# Pariksha AI

Offline-first, bilingual (Hindi / English) PDF-to-Mock-Test web and Android platform built for Indian competitive exam aspirants—starting in Jaipur, Rajasthan (RRB JE CBT-2, RSSB JE, SSC JE, and GATE).

## Highlights

- **Multi-PDF Smart Merge (v1):** Combine up to 3 active PDFs with page-range controls, deduplication metrics, and side-by-side conflict resolution (`PDF A` vs `PDF B`), plus clean PDF export.
- **2-Pass AI MCQ Pipeline:** Generates exam-style questions with source grounding (`page_no` + snippet), followed by a QA verification pass and strict JSON schema validation.
- **Testbook-Style Mock Player:** Supports **Exam Mode** and **Practice Mode**, overall & per-question timers (90s+ flag), negative marking (`+1 / -0.25` configurable), Question Palette, and `View Source Snippet`.
- **Student History & Offline-First Storage:** Works out of the box in guest mode (`local_guest`) with optional Firebase Auth (`user_id`), storing full attempt snapshots (`test_id`, `attempt_id`, answers, timings, and topic breakdowns) locally in IndexedDB with JSON/CSV backup/import.
- **Mistake Notebook & Progress Analytics:** Auto-collects incorrect, skipped, and bookmarked questions for targeted re-tests, alongside 7-day KPIs, score charts, and a `Practise [Weakest Topic]` CTA.
- **BYOK & Safe Routing:** Supports client-side Bring-Your-Own-Key storage (masked in UI, never logged) and OpenRouter model fallback via a backend proxy.
- **Planned v2:** Book/handwritten notes photo upload with OCR fallback.

## Tech Stack

- **Frontend / Core:** Modular JavaScript (`app.js`, `router.js`, `cache.js`, `aiClient.js`, `pdfEngine.js`, `testEngine.js`, `ui.js`), Light (Sky-Teal/Blue) & Dark themes, `en`/`hi` i18n dictionary.
- **Web / Hosting:** Next.js / static web build suitable for GitHub Pages and local preview.
- **Backend / AI:** Node.js / Next.js proxy with OpenRouter fallback routing.
- **Mobile Packaging:** Android Studio (WebView / hybrid wrapper targeting `assets/www/` after web stabilization).
- **Optional Cloud:** Firebase Authentication & Firestore sync.

## Project Structure

```text
pariksha-ai/
├── README.md
├── docs/
│   └── testai_master_prd.txt
├── src/
│   ├── app.js
│   ├── router.js
│   ├── cache.js
│   ├── aiClient.js
│   ├── pdfEngine.js
│   ├── testEngine.js
│   └── ui.js
└── android/                  # Added after web build stabilizes
