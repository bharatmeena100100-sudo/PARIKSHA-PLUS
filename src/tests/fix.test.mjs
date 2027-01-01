import test from "node:test";
import assert from "node:assert/strict";
import { detectTocRangeChapters } from "../src/pdfEngine.js";
import { generateMockQuestions } from "../src/aiClient.js";

test("TOC page ranges give one chapter per row", () => {
  const pages = [{ page: 2, lines: ["अनुक्रमणिका", "1. राजस्थान की स्थिति 1-18", "2. भौतिक प्रदेश 19-40", "3. जलवायु 41-60"] }];
  assert.deepEqual(detectTocRangeChapters(pages, 70).map(c => c.startPage), [3, 21, 43]);
});

const pdfs = [{ id: "p1", extractedPages: [{ page: 1, text: "अरावली पर्वतमाला राजस्थान की प्रमुख पर्वत श्रेणी है और गुरु शिखर इसकी सबसे ऊँची चोटी है।" }] }];
const run = body => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: body }] } }] }) });
  return generateMockQuestions({ pdfs, count: 1, apiKey: "x".repeat(30), examLang: "hi" });
};

test("failed batch reports its number and reason", async () => {
  const res = await run("not json");
  assert.equal(res.ok, false);
  assert.equal(res.failures[0].code, "json");
  assert.match(res.message, /Batch 1\/1/);
});

test("truncated JSON keeps complete source-grounded questions", async () => {
  const q = { question: "अरावली की सबसे ऊँची चोटी कौन सी है?", options: ["गुरु शिखर", "सेर", "देलवाड़ा", "जरगा"], answer: "A", explanation: "गुरु शिखर सबसे ऊँची चोटी है।", sourcePage: "1", snippet: "गुरु शिखर इसकी सबसे ऊँची चोटी है", section: "भूगोल", topic: "अरावली" };
  const res = await run("[" + JSON.stringify(q) + ',{"question":"अधूरा');
  assert.equal(res.questions.length, 1);
});

test("429 stops the run: one request per model, no retry loop", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: false, status: 429, text: async () => "quota" }; };
  const many = [{ id: "p1", extractedPages: Array.from({ length: 300 }, (_, i) => ({ page: i + 1, text: pdfs[0].extractedPages[0].text })) }];
  const res = await generateMockQuestions({ pdfs: many, count: 15, apiKey: "x".repeat(30), examLang: "bi" });
  assert.equal(calls, 2);
  assert.equal(res.failures[0].code, "quota");
  assert.equal(res.failures.filter(f => f.code === "not_run").length, res.failures.length - 1);
});

test("bad content is capped at one split retry", async () => {
  const res = await run("not json");
  assert.ok(res.requests <= 2);
});

test("missing model is reported as 404", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => "not found" });
  const res = await generateMockQuestions({ pdfs, count: 1, apiKey: "x".repeat(30), examLang: "hi" });
  assert.equal(res.failures[0].code, "model");
  assert.match(res.message, /404/);
});

test("2.5-flash is filtered, 404 is skipped, 503 is retried once, key migrates", async () => {
  const store = new Map([["pariksha_gemini_models_v1", "gemini-2.5-flash,gemini-2.5-flash-lite"], ["pariksha_byok_key_v1", "k".repeat(30)]]);
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const seen = [];
  globalThis.fetch = async url => {
    const model = url.match(/models\/([^:]+)/)[1];
    seen.push(model);
    return { ok: false, status: model.endsWith("lite") ? 404 : 503, text: async () => "x" };
  };
  await generateMockQuestions({ pdfs, count: 1, apiKey: "x".repeat(30), examLang: "hi" });
  assert.deepEqual(seen, ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.5-flash"]);
  assert.equal(store.has("pariksha_gemini_models_v1"), false);
  const { cache } = await import("../src/cache.js");
  assert.equal(cache.getByokKey(), "k".repeat(30));
  assert.equal(store.get("pariksha_gemini_api_key_v1"), "k".repeat(30));
  delete globalThis.localStorage;
});
