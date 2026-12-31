# Changelog

## Analysis engine

### Role-fit assessment framework + full report popup
Replaced the compact 1–5 scorer with an executive-recruiter / hiring-manager
framework for Senior/Principal/Group PM roles. It scores six weighted
dimensions (Core PM 20%, Functional & domain 25%, Technical & platform 20%,
AI/ML 15%, Leadership & execution 10%, Business impact 10%) to an overall
**/10**, distinguishes direct vs. transferable experience from genuine gaps,
grades AI depth on a 1–5 ladder, and keeps eligibility separate from
capability. The overall score is recomputed client-side (sum of score×weight)
so it always matches the dimension table.

The popup is now a scrollable report: recommendation + confidence + seniority
alignment, verdict, dimension breakdown with bars, strongest matches, gaps &
risks, transferable experience, resume positioning (with rewritten bullets),
likely interview questions, and eligibility. Rewritten bullets are instructed
to invent no achievements or metrics.

Token budgets raised for the larger output (input 7k chars/field, max_tokens
2200); cache prefix bumped to `v5`.

The report speaks to the reader directly in second person ("you", "your
experience") instead of "the candidate", and the verdict is now 3-5 scannable
bullets (role demands → your alignment → where points were deducted → the
apply call) rather than a paragraph. Cache prefix bumped to `v6`.

## Scraping & results accuracy

### Fixed: every job showed the same result / a fake "perfect match"
**Cause:** on supported sites, when the job-specific CSS selectors missed, the
scraper fell back to the largest text block on the page — which on LinkedIn's
split-view is the job *list*, identical for every posting. Combined with the
per-URL cache, the first result stuck to every job.

**Fixes:**
- On supported sites the scraper uses only job-specific extraction; if it can't
  find the real description it returns a clear error instead of scraping the
  wrong content.
- Added a robust **"About the job" heading anchor**: locate the section heading
  (also "Job description" / "About the role") and climb to the container that
  holds the body text, then slice from the heading onward. This survives
  LinkedIn's frequent CSS class-name changes.
- Cache key now includes a hash of the job text, so two different postings can
  never share a cached result; cache prefix bumped to `v4`.

## Model changes

### `gemini-3.5-flash-lite` (current default)
**Changed because** heavier flash-tier models (e.g. `gemini-3.7-flash`) get
overloaded on the Gemini free tier and returned persistent **HTTP 503
("model overloaded")** on nearly every scan — this is Google's capacity
throttling on free-tier traffic, not a rate limit (429) or a bug.

Google recommends the **flash-lite** models for new projects precisely because
they have far more capacity headroom. So the default was switched to
`gemini-3.5-flash-lite` (lightest, highest availability, cheapest), which is
also a good fit here since the task only produces a small JSON result.

To make scans resilient even when the chosen model is busy, the extension now
**auto-falls back to `gemini-3.1-flash-lite`** if the configured model still
returns 503 after its retries. The popup notes when a fallback model was used.

### `gemini-3.7-flash` (previous)
Superseded — overloaded too often on the free tier (503s).

### `gemini-2.5-flash` (earlier)
Superseded by newer Gemini releases; returned **404** as it aged out.

### `openai/gpt-oss-120b` (Groq era)
Used briefly after Groq deprecated `llama-3.3-70b-versatile` on 2026-06-17.
The extension later moved off Groq entirely to the Gemini API.

### `llama-3.3-70b-versatile` (original, Groq)
The initial model. Deprecated by Groq on 2026-06-17.

## Notes
- The model is configurable in the extension's Settings page.
- If a model 404s or 503s, list what your key can access:
  `curl -s https://generativelanguage.googleapis.com/v1beta/openai/models -H "Authorization: Bearer YOUR_GEMINI_KEY" | grep '"id"'`
- A billing-enabled Gemini key largely removes the free-tier 503 overloads.
