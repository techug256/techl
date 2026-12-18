// Daily lead collector. Searches the web, reads each new page, asks an AI model to
// extract the request details, and writes docs/leads.json for the site.
import fs from "node:fs";
import crypto from "node:crypto";

const cfg = JSON.parse(fs.readFileSync("config.json", "utf8"));
const OUT = "docs/leads.json";
const SEEN = "data/seen.json";
const TAVILY = process.env.TAVILY_API_KEY;
const GEMINI = process.env.GEMINI_API_KEY;
if (!TAVILY || !GEMINI) {
  console.error("Set TAVILY_API_KEY and GEMINI_API_KEY.");
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const db = read(OUT, { updated: null, leads: [] });
const seen = read(SEEN, {});
const SOCIAL = /(^|\.)(linkedin|facebook|x|twitter|instagram)\.com$/;

async function search(q) {
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${TAVILY}`, "content-type": "application/json" },
    body: JSON.stringify({ query: q, max_results: cfg.resultsPerSearch, search_depth: "basic", time_range: cfg.timeRange }),
  });
  if (!r.ok) throw new Error(`search ${r.status}`);
  const j = await r.json();
  return (j.results || []).map((x) => ({ url: x.url, title: x.title || "", snippet: x.content || "" }));
}

function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim().slice(0, 14000);
}

async function load(hit) {
  const host = new URL(hit.url).hostname;
  if (SOCIAL.test(host)) return { kind: "text", text: `${hit.title}\n${hit.snippet}` };
  const r = await fetch(hit.url, { signal: AbortSignal.timeout(20000), headers: { "User-Agent": "Mozilla/5.0 LeadHunter" } });
  if (!r.ok) throw new Error(`page ${r.status}`);
  const type = r.headers.get("content-type") || "";
  if (type.includes("pdf") || hit.url.toLowerCase().endsWith(".pdf")) {
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 4_000_000) return { kind: "text", text: `${hit.title}\n${hit.snippet}` };
    return { kind: "pdf", b64: buf.toString("base64") };
  }
  return { kind: "text", text: htmlToText(await r.text()) };
}

const PROMPT = `Today is ${today}. Decide whether this page is a CURRENT request by an organisation or business for someone to build, redesign or maintain a website (RFP, tender, consultancy, job post or public request).
Answer with JSON only, no other text:
{"is_open_request": boolean, "title": string, "organisation": string, "country": string, "posted_date": "YYYY-MM-DD or empty", "deadline": "YYYY-MM-DD or empty", "scope": "one or two sentences", "budget": string, "restrictions": string, "how_to_apply": string, "contact_emails": [string], "contact_phones": [string]}
Rules: is_open_request is false for agency directories, ads from developers, news, or requests whose deadline is before today. Only include emails and phone numbers the page publishes for applications or enquiries by an organisation. Leave private individuals' personal contacts out. Use empty strings when unknown.`;

async function extract(content) {
  const parts = content.kind === "pdf"
    ? [{ inline_data: { mime_type: "application/pdf", data: content.b64 } }]
    : [{ text: "PAGE TEXT:\n" + content.text }];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "x-goog-api-key": GEMINI, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [...parts, { text: PROMPT }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: 900 },
    }),
  });
  if (!r.ok) throw new Error(`gemini ${r.status} ${await r.text()}`);
  const t = (await r.json()).candidates?.[0]?.content?.parts?.[0]?.text || "";
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  return JSON.parse(t.slice(a, b + 1));
}

// 1. Search
const hits = new Map();
const dayNo = Math.floor(Date.now() / 86400000);
const todays = Array.from({ length: Math.min(cfg.countriesPerRun, cfg.countries.length) }, (_, i) => cfg.countries[(dayNo * cfg.countriesPerRun + i) % cfg.countries.length]);
console.log("Countries today:", todays.join(", "));
for (const country of todays) {
  for (const tpl of cfg.queries) {
    try {
      for (const h of await search(tpl.replace("{country}", country))) if (!hits.has(h.url)) hits.set(h.url, { ...h, searchCountry: country });
    } catch (e) { console.warn("search failed:", e.message); }
    await new Promise((r) => setTimeout(r, 1100));
  }
}
const fresh = [...hits.values()].filter((h) => !seen[h.url]).slice(0, cfg.maxNewPagesPerRun);
console.log(`${hits.size} results, ${fresh.length} new to read`);

// 2. Read and extract
let added = 0;
for (const h of fresh) {
  seen[h.url] = today;
  try {
    await new Promise((r) => setTimeout(r, 6000)); // Gemini free tier allows only a few requests a minute
    const x = await extract(await load(h));
    if (!x.is_open_request) continue;
    db.leads.push({
      id: crypto.createHash("sha1").update(h.url).digest("hex").slice(0, 10),
      url: h.url, found: today,
      title: x.title, organisation: x.organisation, country: x.country || h.searchCountry,
      posted: x.posted_date, deadline: x.deadline, scope: x.scope, budget: x.budget,
      restrictions: x.restrictions, how_to_apply: x.how_to_apply,
      emails: x.contact_emails || [], phones: x.contact_phones || [],
    });
    added++;
  } catch (e) { console.warn("skip", h.url, e.message); }
}

// 3. Update statuses and prune old closed leads
const dayMs = 86400000;
db.leads = db.leads
  .map((l) => ({ ...l, status: l.deadline && l.deadline < today ? "Closed" : "Open" }))
  .filter((l) => {
    const ref = l.deadline || l.found;
    return l.status === "Open" || (Date.parse(today) - Date.parse(ref)) / dayMs <= cfg.keepClosedDays;
  })
  .sort((a, b) => (a.status === b.status ? (b.found || "").localeCompare(a.found || "") : a.status === "Open" ? -1 : 1));
db.updated = new Date().toISOString();

fs.writeFileSync(OUT, JSON.stringify(db, null, 2));
fs.writeFileSync(SEEN, JSON.stringify(seen, null, 2));
console.log(`added ${added}, total ${db.leads.length}`);
