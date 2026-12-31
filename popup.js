// JobFit popup controller — renders the full role-fit report.

const $ = (id) => document.getElementById(id);
const els = {
  status: $("status"),
  result: $("result"),
  error: $("error"),
  recommend: $("recommend"),
  recommendTitle: $("recommendTitle"),
  recommendSub: $("recommendSub"),
  scoreBadge: $("scoreBadge"),
  scoreNum: $("scoreNum"),
  verdict: $("verdict"),
  dimensions: $("dimensions"),
  dimensionsBlock: $("dimensionsBlock"),
  matches: $("matches"),
  matchesBlock: $("matchesBlock"),
  gaps: $("gaps"),
  gapsBlock: $("gapsBlock"),
  transfer: $("transfer"),
  transferBlock: $("transferBlock"),
  positioning: $("positioning"),
  positioningBlock: $("positioningBlock"),
  interview: $("interview"),
  interviewBlock: $("interviewBlock"),
  eligibility: $("eligibility"),
  eligBlock: $("eligBlock"),
  notes: $("notes"),
  quota: $("quota"),
  analyzeBtn: $("analyzeBtn"),
  reanalyzeBtn: $("reanalyzeBtn"),
  settingsBtn: $("settingsBtn")
};

let scraped = null;
let busy = false;
const SUPPORTED = ["linkedin.com", "indeed.com", "wellfound.com"];

function show(el) { el.classList.remove("hidden"); }
function hide(el) { el.classList.add("hidden"); }
function setStatus(t) { els.status.textContent = t; show(els.status); }
function showError(m) { els.error.textContent = m; show(els.error); hide(els.status); }

// --- small DOM helpers (textContent only — no HTML injection) ---
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

function scoreColor(s) {
  if (s >= 8) return "green";
  if (s >= 6) return "amber";
  return "red";
}
function recColor(rec, score) {
  const r = (rec || "").toLowerCase();
  if (r.includes("strong") || r === "apply") return "green";
  if (r.includes("caveat")) return "amber";
  if (r.includes("low") || r.includes("do not")) return "red";
  return scoreColor(score);
}

function badge(text, cls) {
  const b = el("span", "badge " + cls, text);
  return b;
}
function statusBadgeClass(s) {
  const t = (s || "").toLowerCase();
  if (t.startsWith("meets")) return "meets";
  if (t.includes("does not")) return "fail";
  if (t.includes("verif")) return "verify";
  return "unknown";
}

function renderDimensions(dims) {
  clear(els.dimensions);
  if (!dims.length) { hide(els.dimensionsBlock); return; }
  show(els.dimensionsBlock);
  dims.forEach((d) => {
    const wrap = el("div", "dim");
    const row = el("div", "dim-row");
    row.appendChild(el("span", "dim-name", d.name));
    const sc = el("span", "dim-score", d.score + "/10");
    sc.appendChild(el("span", "dim-weight", "  ·  " + d.weight + "%"));
    row.appendChild(sc);
    wrap.appendChild(row);

    const bar = el("div", "bar");
    const fill = el("span", scoreColor(d.score));
    fill.style.width = Math.max(0, Math.min(100, d.score * 10)) + "%";
    bar.appendChild(fill);
    wrap.appendChild(bar);

    if (d.evidence) wrap.appendChild(el("div", "dim-evidence", d.evidence));
    els.dimensions.appendChild(wrap);
  });
}

function renderMatches(items) {
  clear(els.matches);
  if (!items.length) { hide(els.matchesBlock); return; }
  show(els.matchesBlock);
  items.forEach((m) => {
    const c = el("div", "card");
    const lead = el("div", "lead");
    lead.appendChild(document.createTextNode(m.requirement + " "));
    if (m.type) lead.appendChild(badge(m.type, /trans/i.test(m.type) ? "transferable" : "direct"));
    c.appendChild(lead);
    if (m.experience) c.appendChild(el("div", "sub", "You: " + m.experience));
    if (m.whyItMatters) c.appendChild(el("div", "sub", "Why it matters: " + m.whyItMatters));
    els.matches.appendChild(c);
  });
}

function renderGaps(items) {
  clear(els.gaps);
  if (!items.length) { hide(els.gapsBlock); return; }
  show(els.gapsBlock);
  items.forEach((g) => {
    const c = el("div", "card");
    const lead = el("div", "lead");
    lead.appendChild(document.createTextNode(g.gap + " "));
    if (g.materiality) lead.appendChild(badge(g.materiality, g.materiality.toLowerCase()));
    c.appendChild(lead);
    if (g.note) c.appendChild(el("div", "sub", g.note));
    els.gaps.appendChild(c);
  });
}

function renderTransfer(items) {
  clear(els.transfer);
  if (!items.length) { hide(els.transferBlock); return; }
  show(els.transferBlock);
  items.forEach((t) => {
    const c = el("div", "card");
    c.appendChild(el("div", "lead", t.area));
    if (t.explanation) c.appendChild(el("div", "sub", t.explanation));
    els.transfer.appendChild(c);
  });
}

function chipList(values) {
  const ul = el("ul", "chips");
  values.forEach((v) => ul.appendChild(el("li", null, v)));
  return ul;
}

function renderPositioning(p) {
  clear(els.positioning);
  const has =
    p.prioritize.length || p.rewriteBullets.length || p.emphasize.length || p.avoid.length;
  if (!has) { hide(els.positioningBlock); return; }
  show(els.positioningBlock);

  if (p.prioritize.length) {
    els.positioning.appendChild(el("div", "sublabel", "Lead with"));
    els.positioning.appendChild(chipList(p.prioritize));
  }
  if (p.rewriteBullets.length) {
    els.positioning.appendChild(el("div", "sublabel", "Rewrite bullets"));
    p.rewriteBullets.forEach((b) => {
      const w = el("div", "rewrite");
      if (b.before) w.appendChild(el("div", "before", b.before));
      if (b.after) w.appendChild(el("div", "after", "→ " + b.after));
      els.positioning.appendChild(w);
    });
  }
  if (p.emphasize.length) {
    els.positioning.appendChild(el("div", "sublabel", "Emphasize"));
    els.positioning.appendChild(chipList(p.emphasize));
  }
  if (p.avoid.length) {
    els.positioning.appendChild(el("div", "sublabel", "Don't exaggerate / add"));
    els.positioning.appendChild(chipList(p.avoid));
  }
}

function renderInterview(items) {
  clear(els.interview);
  if (!items.length) { hide(els.interviewBlock); return; }
  show(els.interviewBlock);
  items.forEach((q) => els.interview.appendChild(el("li", null, q)));
}

function renderEligibility(items) {
  clear(els.eligibility);
  if (!items.length) { hide(els.eligBlock); return; }
  show(els.eligBlock);
  items.forEach((e) => {
    const row = el("div", "elig-row");
    row.appendChild(el("span", null, e.requirement));
    if (e.status) row.appendChild(badge(e.status, statusBadgeClass(e.status)));
    els.eligibility.appendChild(row);
  });
}

function renderQuota(rateLimit) {
  if (!rateLimit) { els.quota.textContent = ""; return; }
  const parts = [];
  if (rateLimit.remainingRequests != null) parts.push(rateLimit.remainingRequests + " req left");
  if (rateLimit.remainingTokens != null) parts.push(rateLimit.remainingTokens + " tok left");
  els.quota.textContent = parts.length ? "Gemini: " + parts.join(" · ") : "";
}

function renderResult(payload) {
  const r = payload.result;
  const color = recColor(r.recommendation, r.overallScore);

  els.recommend.className = "recommend " + color;
  els.recommendTitle.textContent = r.recommendation || "—";
  const subBits = [];
  if (r.confidence) subBits.push("Confidence: " + r.confidence);
  if (r.seniorityAlignment) subBits.push(r.seniorityAlignment);
  if (payload.cached) subBits.push("cached");
  els.recommendSub.textContent = subBits.join("  ·  ");

  els.scoreBadge.className = "score-badge " + scoreColor(r.overallScore);
  els.scoreNum.textContent = Number.isInteger(r.overallScore) ? r.overallScore : r.overallScore.toFixed(1);

  clear(els.verdict);
  const bullets = r.verdictBullets || [];
  bullets.forEach((b) => els.verdict.appendChild(el("li", null, b)));
  els.verdict.style.display = bullets.length ? "" : "none";

  renderDimensions(r.dimensions);
  renderMatches(r.strongestMatches);
  renderGaps(r.gaps);
  renderTransfer(r.transferable);
  renderPositioning(r.resumePositioning);
  renderInterview(r.interviewQuestions);
  renderEligibility(r.eligibility);

  const notes = [];
  if (payload.truncated?.resume) notes.push("Resume was truncated to fit limits.");
  if (payload.truncated?.jobDescription) notes.push("Job description was truncated to fit limits.");
  if (payload.usedFallbackModel) notes.push("Primary model was overloaded; analyzed with " + payload.usedFallbackModel + ".");
  els.notes.textContent = notes.join(" ");

  renderQuota(payload.rateLimit);

  hide(els.status);
  hide(els.error);
  show(els.result);
  hide(els.analyzeBtn);
  show(els.reanalyzeBtn);
  window.scrollTo(0, 0);
}

function friendlyError(resp) {
  switch (resp.errorType) {
    case "no_key": return "No Gemini API key set. Click Settings to add one.";
    case "no_resume": return "No resume saved. Click Settings to paste or upload yours.";
    case "scrape_failed": return "Couldn't read a job description from this page. Open a job posting and try again.";
    case "rate_limited": return resp.error || "Rate limited by Gemini. Wait a moment and retry.";
    case "token_limit": return "Token limit exceeded. Your resume or the job post may be too long.";
    case "server_error": return resp.error || "Gemini is temporarily overloaded. Wait a moment and click Re-analyze.";
    case "parse_error": return "The model returned an unreadable response. Try Re-analyze.";
    default: return resp.error || "Something went wrong. Try again.";
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function scrapeActivePage() {
  const tab = await getActiveTab();
  if (!tab || !tab.id) throw new Error("No active tab.");
  const host = (() => { try { return new URL(tab.url).hostname; } catch { return ""; } })();
  if (!SUPPORTED.some((s) => host.includes(s))) {
    throw new Error("This page isn't a supported job site (LinkedIn, Indeed, Wellfound).");
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  const resp = await chrome.tabs.sendMessage(tab.id, { type: "JOBFIT_SCRAPE" });
  if (!resp || !resp.ok) {
    throw new Error((resp && resp.reason) || "Couldn't read a job description from this page.");
  }
  return resp;
}

async function runAnalyze(force) {
  if (busy) return;
  busy = true;
  els.analyzeBtn.disabled = true;
  els.reanalyzeBtn.disabled = true;
  setStatus(force ? "Analyzing with Gemini…" : "Analyzing…");
  hide(els.error);

  try {
    const resp = await chrome.runtime.sendMessage({
      type: "JOBFIT_ANALYZE",
      payload: { jobDescription: scraped.text, url: scraped.url, title: scraped.title, force }
    });
    if (resp.ok) {
      renderResult(resp);
    } else {
      showError(friendlyError(resp));
      show(els.analyzeBtn);
      if (scraped) els.analyzeBtn.disabled = false;
    }
  } catch (e) {
    showError("Unexpected error: " + String(e.message || e));
  } finally {
    busy = false;
    els.analyzeBtn.disabled = !scraped;
    els.reanalyzeBtn.disabled = false;
  }
}

async function init() {
  els.settingsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());
  els.analyzeBtn.addEventListener("click", () => runAnalyze(true));
  els.reanalyzeBtn.addEventListener("click", () => runAnalyze(true));

  try {
    scraped = await scrapeActivePage();
    if (scraped.pageTheme === "light" || scraped.pageTheme === "dark") {
      document.documentElement.setAttribute("data-theme", scraped.pageTheme);
    }
  } catch (e) {
    showError(String(e.message || e));
    return;
  }

  els.analyzeBtn.disabled = false;

  const cached = await chrome.runtime.sendMessage({
    type: "JOBFIT_GET_CACHE",
    url: scraped.url,
    jobDescription: scraped.text
  });
  if (cached && cached.ok) {
    renderResult(cached);
  } else {
    setStatus("Ready. Click Analyze to score this job against your resume.");
  }
}

init();
