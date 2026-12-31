// JobFit background service worker (MV3, module).
// Owns the Gemini API call so requests aren't blocked by page CORS.
// Uses Gemini's OpenAI-compatible chat-completions endpoint.

const GEMINI_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_MODEL = "gemini-3.5-flash-lite"; // lightest, highest availability
const FALLBACK_MODEL = "gemini-3.1-flash-lite"; // tried if primary is 503-overloaded
const CHAR_BUDGET = 7000; // per-field cap before sending
const MAX_TOKENS = 2200; // full structured report
const CACHE_PREFIX = "jobfit_cache_v6_";

// Reduce a job URL to a stable identity so the same posting reuses its
// cached analysis even when tracking/query params change between visits.
function normalizeJobUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, "");
    if (host.includes("linkedin.com")) {
      const id =
        u.searchParams.get("currentJobId") ||
        (u.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1];
      if (id) return "linkedin:" + id;
    }
    if (host.includes("indeed.com")) {
      const jk = u.searchParams.get("jk") || u.searchParams.get("vjk");
      if (jk) return "indeed:" + jk;
    }
    // Default: origin + path, dropping query and hash noise.
    return host + u.pathname.replace(/\/+$/, "");
  } catch (_) {
    return rawUrl || "unknown";
  }
}

// Small stable hash (djb2) of the job text, so the cache key is tied to the
// actual description — different postings can never collide, and re-opening
// the same posting still hits the cache.
function hashText(s) {
  let h = 5381;
  const str = (s || "").slice(0, 4000);
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function cacheKeyFor(url, jobDescription) {
  return CACHE_PREFIX + normalizeJobUrl(url) + ":" + hashText(jobDescription);
}

function truncate(text, budget = CHAR_BUDGET) {
  const clean = (text || "").trim();
  if (clean.length <= budget) return { text: clean, truncated: false };
  return { text: clean.slice(0, budget), truncated: true };
}

const SYSTEM_PROMPT = `You are an experienced executive recruiter and product-leadership hiring manager specialising in Senior / Principal / Group Product Manager roles across B2B SaaS, enterprise software, platforms, growth, monetization and AI. Evaluate the JOB DESCRIPTION against the candidate's RESUME (treat the resume as the candidate's master professional profile, including earlier customer-facing, technical and support experience) and judge how strong the opportunity is for them.

Address the reader directly as "you" everywhere — it is their own resume. Never write "the candidate", "they" or "the applicant"; say "you", "your experience", "you lack".

Principles: assess real capabilities and achievements, not keyword overlap. Distinguish direct experience, transferable (adjacent-domain) experience, and genuine gaps — never label transferable experience a gap. Credit ownership, scope, scale, complexity, decision-making and measurable outcomes. Do not assume a skill is missing just because the exact JD term is absent. Never invent experience, responsibilities or metrics. Judge seniority and scope, not merely years. Keep mandatory eligibility (location, work authorisation, education, minimum experience) separate from capability fit. Be honest and critical but not needlessly conservative. Do not inflate — reserve 9.0+ for exceptional, well-evidenced fit across the most important dimensions.

Score six dimensions 0-10 and weight them: Core product management experience 20%, Functional and domain alignment 25%, Technical and platform expertise 20%, AI/ML experience 15%, Leadership and execution 10%, Business impact and measurable outcomes 10%. Overall = sum(score x weight) / 100, to one decimal. A candidate need not score high on every dimension to be a strong fit (e.g. a platform PM with light AI experience can still fit a platform-focused AI role); weight by the role's actual responsibilities.

Recommendation from the overall score: 9.0-10 "Strong apply"; 8.0-8.9 "Apply"; 7.0-7.9 "Apply"; 6.0-6.9 "Apply with caveats"; 5.0-5.9 "Low priority"; below 5.0 "Do not apply". A disqualifying eligibility constraint lowers the recommendation regardless of score.

AI/ML depth scale: 1 exposure/experimentation, 2 integrating AI into an existing product, 3 owning an AI-powered feature, 4 leading an AI product end-to-end, 5 scaling one with measurable adoption/quality/business outcomes. Judge whether the JD truly needs deep AI product ownership or just familiarity with AI-enabled products, and score accordingly.

Classify each strong match as "direct" or "transferable"; mark each gap's materiality high/medium/low. For resume positioning use ONLY verified resume facts — rewritten bullets must invent no achievements, ownership or metrics.

Return STRICT JSON only — no prose, no markdown, no code fences — exactly this shape:
{"recommendation":"Strong apply | Apply | Apply with caveats | Low priority | Do not apply","overallScore":<0-10 number, one decimal>,"confidence":"High | Medium | Low","seniorityAlignment":"<short phrase e.g. 'lateral move', 'step up in scope', 'step down in scope', 'domain transition'>","verdictBullets":["<what the role most demands and why>","<your strongest alignment>","<where points were deducted and why>","<the apply / don't-apply call and the key condition>"],"dimensions":[{"name":"Core product management experience","weight":20,"score":<0-10>,"evidence":"<short>"},{"name":"Functional and domain alignment","weight":25,"score":<0-10>,"evidence":"<short>"},{"name":"Technical and platform expertise","weight":20,"score":<0-10>,"evidence":"<short>"},{"name":"AI/ML experience","weight":15,"score":<0-10>,"evidence":"<short>"},{"name":"Leadership and execution","weight":10,"score":<0-10>,"evidence":"<short>"},{"name":"Business impact and measurable outcomes","weight":10,"score":<0-10>,"evidence":"<short>"}],"strongestMatches":[{"requirement":"<JD need>","experience":"<candidate evidence>","whyItMatters":"<to the hiring manager>","type":"direct | transferable"}],"gaps":[{"gap":"<concern>","materiality":"high | medium | low","note":"<why / how material>"}],"transferable":[{"area":"<capability>","explanation":"<how it transfers>"}],"resumePositioning":{"prioritize":["<achievement to lead with>"],"rewriteBullets":[{"before":"<verified current bullet or capability>","after":"<rewritten, no fabricated metrics>"}],"emphasize":["<capability/keyword>"],"avoid":["<do not exaggerate/add>"]},"interviewQuestions":["<likely question>"],"eligibility":[{"requirement":"<location / authorisation / education / min experience>","status":"Meets | Does not meet | Needs verification | Unknown"}]}
verdictBullets is 3-5 short, scannable bullets (not a paragraph), in second person. Provide 3-5 strongestMatches and 3-5 interviewQuestions where the evidence supports them. Keep every string concise.`;

function buildPrompt(resume, jobDescription) {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content:
        "RESUME:\n" + resume + "\n\n---\n\nJOB DESCRIPTION:\n" + jobDescription
    }
  ];
}

function stripFences(s) {
  let t = (s || "").trim();
  // Remove ```json ... ``` or ``` ... ``` wrappers.
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  // If there's still surrounding prose, grab the first {...} block.
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (first !== -1 && last !== -1 && last > first) {
    t = t.slice(first, last + 1);
  }
  return t.trim();
}

function safeParseResult(content) {
  try {
    const p = JSON.parse(stripFences(content));

    const dimensions = (Array.isArray(p.dimensions) ? p.dimensions : [])
      .map((d) => ({
        name: String((d && d.name) || "").trim(),
        weight: Number(d && d.weight) || 0,
        score: clamp10(d && d.score),
        evidence: String((d && d.evidence) || "").trim()
      }))
      .filter((d) => d.name);

    // Compute the weighted overall ourselves so the math is always correct;
    // fall back to the model's number only if dimensions are missing.
    const totalWeight = dimensions.reduce((s, d) => s + d.weight, 0);
    const overallScore =
      dimensions.length && totalWeight > 0
        ? round1(dimensions.reduce((s, d) => s + d.score * d.weight, 0) / totalWeight)
        : round1(clamp10(p.overallScore));

    const rp = p.resumePositioning || {};

    return {
      recommendation: String(p.recommendation || "").trim() || deriveRecommendation(overallScore),
      overallScore,
      confidence: /^(high|medium|low)$/i.test(String(p.confidence || "").trim())
        ? cap(p.confidence)
        : "Medium",
      seniorityAlignment: String(p.seniorityAlignment || "").trim(),
      verdictBullets: verdictBulletsFrom(p),
      dimensions,
      strongestMatches: asObjArr(p.strongestMatches, ["requirement", "experience", "whyItMatters", "type"]),
      gaps: asObjArr(p.gaps, ["gap", "materiality", "note"]),
      transferable: asObjArr(p.transferable, ["area", "explanation"]),
      resumePositioning: {
        prioritize: asArray(rp.prioritize),
        rewriteBullets: asObjArr(rp.rewriteBullets, ["before", "after"]),
        emphasize: asArray(rp.emphasize),
        avoid: asArray(rp.avoid)
      },
      interviewQuestions: asArray(p.interviewQuestions),
      eligibility: asObjArr(p.eligibility, ["requirement", "status"])
    };
  } catch (e) {
    return null;
  }
}

// Prefer the bullet array; if the model returned a prose verdict, split it
// into sentence-sized bullets so the UI still renders a list.
function verdictBulletsFrom(p) {
  const bullets = asArray(p.verdictBullets);
  if (bullets.length) return bullets;
  const prose = String(p.verdict || "").trim();
  if (!prose) return [];
  return prose
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function clamp10(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(10, v));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function cap(s) {
  const t = String(s).trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function deriveRecommendation(score) {
  if (score >= 9) return "Strong apply";
  if (score >= 7) return "Apply";
  if (score >= 6) return "Apply with caveats";
  if (score >= 5) return "Low priority";
  return "Do not apply";
}

function asArray(a) {
  if (!Array.isArray(a)) return [];
  return a.map((x) => String(x).trim()).filter(Boolean);
}

// Normalize an array of objects to plain string-keyed records, dropping empties.
function asObjArr(a, keys) {
  if (!Array.isArray(a)) return [];
  return a
    .map((o) => {
      if (!o || typeof o !== "object") return null;
      const rec = {};
      let hasValue = false;
      keys.forEach((k) => {
        rec[k] = String(o[k] == null ? "" : o[k]).trim();
        if (rec[k]) hasValue = true;
      });
      return hasValue ? rec : null;
    })
    .filter(Boolean);
}

function readRateLimit(headers) {
  return {
    remainingRequests: headers.get("x-ratelimit-remaining-requests"),
    remainingTokens: headers.get("x-ratelimit-remaining-tokens"),
    limitRequests: headers.get("x-ratelimit-limit-requests"),
    limitTokens: headers.get("x-ratelimit-limit-tokens"),
    retryAfter: headers.get("retry-after")
  };
}

function parseRetryAfter(value) {
  if (!value) return null;
  const secs = Number(value);
  if (!Number.isNaN(secs)) return Math.ceil(secs);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGemini({ apiKey, model, messages }) {
  const body = JSON.stringify({
    model: model || DEFAULT_MODEL,
    messages,
    max_tokens: MAX_TOKENS,
    temperature: 0.2,
    response_format: { type: "json_object" }
  });

  const maxAttempts = 3; // initial try + retries on 429 / transient 5xx
  let attempt = 0;
  let lastRateLimit = null;

  while (attempt < maxAttempts) {
    attempt++;
    const res = await fetch(GEMINI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey
      },
      body
    });

    lastRateLimit = readRateLimit(res.headers);

    if (res.status === 429) {
      const retryAfter = parseRetryAfter(lastRateLimit.retryAfter);
      if (attempt < maxAttempts) {
        // Exponential backoff: honor retry-after, else 2^attempt seconds.
        const waitMs = (retryAfter != null ? retryAfter : Math.pow(2, attempt)) * 1000;
        await sleep(Math.min(waitMs, 30000));
        continue;
      }
      return {
        ok: false,
        errorType: "rate_limited",
        retryAfter,
        rateLimit: lastRateLimit,
        error:
          "Rate limited by Gemini." +
          (retryAfter != null ? " Retry in " + retryAfter + "s." : "")
      };
    }

    // Transient server errors (503 overloaded, 500/502/504) — retry with backoff.
    if (res.status >= 500 && res.status < 600) {
      if (attempt < maxAttempts) {
        await sleep(Math.min(Math.pow(2, attempt) * 1000, 30000));
        continue;
      }
      return {
        ok: false,
        errorType: "server_error",
        rateLimit: lastRateLimit,
        error:
          "Gemini is temporarily unavailable (" + res.status +
          "). The model is usually overloaded — wait a moment and try again."
      };
    }

    if (!res.ok) {
      let detail = "";
      let errorType = "api_error";
      try {
        const errJson = await res.json();
        detail = errJson?.error?.message || "";
        const code = errJson?.error?.code || "";
        if (/token|context|length/i.test(detail) || /context_length|tokens/i.test(code)) {
          errorType = "token_limit";
        }
      } catch (_) {
        detail = await res.text().catch(() => "");
      }
      return {
        ok: false,
        errorType,
        rateLimit: lastRateLimit,
        error: "Gemini API error (" + res.status + ")" + (detail ? ": " + detail : "")
      };
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || "";
    const result = safeParseResult(content);
    if (!result) {
      return {
        ok: false,
        errorType: "parse_error",
        rateLimit: lastRateLimit,
        raw: content,
        error: "Could not parse the model's response as JSON."
      };
    }
    return { ok: true, result, rateLimit: lastRateLimit, usage: data.usage || null };
  }

  return {
    ok: false,
    errorType: "api_error",
    rateLimit: lastRateLimit,
    error: "Request failed after retries."
  };
}

async function analyze({ jobDescription, url, title, force }) {
  const { geminiApiKey, geminiModel, resume } = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel",
    "resume"
  ]);

  if (!geminiApiKey) {
    return { ok: false, errorType: "no_key", error: "No Gemini API key set. Open Settings to add one." };
  }
  if (!resume || !resume.trim()) {
    return { ok: false, errorType: "no_resume", error: "No resume saved. Open Settings to add yours." };
  }
  if (!jobDescription || jobDescription.trim().length < 80) {
    return { ok: false, errorType: "scrape_failed", error: "Couldn't read a job description from this page." };
  }

  const cacheKey = cacheKeyFor(url, jobDescription);

  if (!force) {
    const cached = await chrome.storage.local.get(cacheKey);
    if (cached[cacheKey]) {
      return { ...cached[cacheKey], ok: true, cached: true };
    }
  }

  const r = truncate(resume);
  const j = truncate(jobDescription);
  const messages = buildPrompt(r.text, j.text);

  const primaryModel = geminiModel || DEFAULT_MODEL;
  let out = await callGemini({ apiKey: geminiApiKey, model: primaryModel, messages });

  // If the chosen model is overloaded (503) even after retries, fall back to a
  // lighter model automatically so a scan can still complete.
  let usedFallbackModel = null;
  if (!out.ok && out.errorType === "server_error" && primaryModel !== FALLBACK_MODEL) {
    const fb = await callGemini({ apiKey: geminiApiKey, model: FALLBACK_MODEL, messages });
    if (fb.ok) {
      out = fb;
      usedFallbackModel = FALLBACK_MODEL;
    }
  }
  if (!out.ok) return out;

  const payload = {
    result: out.result,
    rateLimit: out.rateLimit,
    usage: out.usage,
    usedFallbackModel,
    truncated: { resume: r.truncated, jobDescription: j.truncated },
    url,
    title,
    analyzedAt: Date.now(),
    cached: false
  };

  await chrome.storage.local.set({ [cacheKey]: payload });
  return { ...payload, ok: true };
}

async function getCache(url, jobDescription) {
  const cacheKey = cacheKeyFor(url, jobDescription);
  const cached = await chrome.storage.local.get(cacheKey);
  if (cached[cacheKey]) return { ...cached[cacheKey], ok: true, cached: true };
  return { ok: false, cached: false };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "JOBFIT_ANALYZE") {
    analyze(msg.payload || {})
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, errorType: "api_error", error: String(e) }));
    return true; // async response
  }
  if (msg && msg.type === "JOBFIT_GET_CACHE") {
    getCache(msg.url, msg.jobDescription)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, cached: false }));
    return true;
  }
});
