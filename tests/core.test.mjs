import test from "node:test";
import assert from "node:assert/strict";
import { parsePageRange, cleanPages } from "../src/pdfEngine.js";
import { validateMcqPayload } from "../src/aiClient.js";

test("page ranges accept Hindi numerals", () => {
  assert.deepEqual(parsePageRange("पेज ३–१२", 100), { start: 3, end: 12 });
});

test("page ranges normalize reversed values and clamp to document", () => {
  assert.deepEqual(parsePageRange("25-8", 20), { start: 8, end: 20 });
});

test("empty and all-page ranges select the full document", () => {
  assert.deepEqual(parsePageRange("", 42), { start: 1, end: 42 });
  assert.deepEqual(parsePageRange("सभी पेज", 42), { start: 1, end: 42 });
});

test("invalid page ranges safely fall back to the full document", () => {
  assert.deepEqual(parsePageRange("chapter one", 18), { start: 1, end: 18 });
});

test("page cleaning preserves meaningful Hindi and Unicode text", () => {
  const pages = cleanPages([
    { page: 1, lines: ["राजस्थान की जलवायु और वर्षा का विस्तृत अध्ययन", "यहाँ महत्वपूर्ण भौगोलिक तथ्य दिए गए हैं।"] }
  ]);
  assert.equal(pages.length, 1);
  assert.match(pages[0].text, /राजस्थान की जलवायु/);
});

test("MCQ validation removes duplicate questions and duplicate options", () => {
  const valid = {
    question: "राजस्थान की राजधानी कौन सी है?",
    options: ["जयपुर", "जोधपुर", "उदयपुर", "कोटा"],
    answer: "A",
    sourcePage: "12",
    snippet: "राजस्थान की राजधानी जयपुर है।"
  };
  const duplicate = { ...valid, question: "राजस्थान की राजधानी कौन-सी है?" };
  const ambiguous = { ...valid, question: "दूसरा प्रश्न", options: ["एक", "एक!", "दो", "तीन"] };
  const result = validateMcqPayload([valid, duplicate, ambiguous]);
  assert.equal(result.length, 1);
  assert.equal(result[0].answer, "A");
});
