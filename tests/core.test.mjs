import test from "node:test";
import assert from "node:assert/strict";
import { parsePageRange, cleanPages, getExcludedFrontMatterPageNumbers, detectHeadingChapters, detectTocChapters, detectOutlineChapters, finalizeChapters, limitChaptersToRange, calculatePageQuality, isLegacyHindiFont, orderPdfTextItems, reconcilePageQuality } from "../src/pdfEngine.js";
import { validateMcqPayload, validateReviewedPayload, preservesAnswerMapping, retainOriginalReviewedQuestions, buildCoverageBatches, questionPrompt, questionReviewPrompt, normalizeExamLanguage, getQuestionLanguagePolicy, getAllPages, parseSourcePageNumber } from "../src/aiClient.js";
import { registerBlueprint, getBlueprint, buildBlueprintPromptContext } from "../src/examBlueprint.js";
import { createTestSession, selectOption, buildAttemptAnalytics, tickSession, goToQuestion, formatSlowThreshold } from "../src/testEngine.js";
import { normalizeAttemptRecord, isValid, filterValidRecords, isRecordAlive, importBackup, getAttemptsHistory } from "../src/storage.js";
import { mergeExtractedPages } from "../src/mergeEngine.js";





test("merge keeps separate source chunks split by PDF line boundaries", () => {
  const result = mergeExtractedPages([{
    id: "pdf_lines",
    name: "lines.pdf",
    extractedPages: [{
      page: 3,
      text: "राजस्थान की राजधानी जयपुर है और यह राज्य का प्रशासनिक केंद्र है\nअरावली पर्वतमाला राजस्थान की प्रमुख पर्वतमाला है और इसका विस्तार उत्तर से दक्षिण तक है"
    }]
  }]);
  assert.equal(result.merged.length, 2);
  assert.match(result.merged[0].text, /राजस्थान की राजधानी/);
  assert.match(result.merged[1].text, /अरावली पर्वतमाला/);
});

test("same-source duplicate chunks are still removed", () => {
  const text = "राजस्थान की राजधानी जयपुर है और यह राज्य का प्रमुख प्रशासनिक केंद्र है।";
  const result = mergeExtractedPages([{
    id: "pdf_same",
    extractedPages: [
      { page: 1, text },
      { page: 2, text }
    ]
  }]);
  assert.equal(result.merged.length, 1);
  assert.equal(result.duplicatesRemoved, 1);
});

test("PDFs without IDs but with the same filename retain separate provenance", () => {
  const text = "राजस्थान की राजधानी जयपुर है और यह राज्य का प्रमुख प्रशासनिक केंद्र है।";
  const result = mergeExtractedPages([
    { name: "notes.pdf", extractedPages: [{ page: 1, text }] },
    { name: "notes.pdf", extractedPages: [{ page: 8, text }] }
  ]);
  assert.equal(result.merged.length, 2);
  assert.deepEqual(result.merged.map(item => item.page), [1, 8]);
});

test("identical chunks in separate PDFs retain both source references", () => {
  const text = "राजस्थान की राजधानी जयपुर है और यह राज्य का प्रमुख प्रशासनिक केंद्र है।";
  const result = mergeExtractedPages([
    { id: "pdf_a", name: "first.pdf", extractedPages: [{ page: 4, text }] },
    { id: "pdf_b", name: "second.pdf", extractedPages: [{ page: 9, text }] }
  ]);
  assert.equal(result.merged.length, 2);
  assert.deepEqual(result.merged.map(item => [item.fileName, item.page]), [
    ["first.pdf", 4],
    ["second.pdf", 9]
  ]);
});

test("note merging preserves distinct chunks written in non-Devanagari scripts", () => {
  const result = mergeExtractedPages([{
    id: "pdf_a",
    name: "multilingual.pdf",
    extractedPages: [{
      page: 1,
      text: "ગુજરાતની રાજધાની ગાંધીનગર છે અને આ પ્રથમ મહત્વપૂર્ણ માહિતી છે.\nবাংলাদেশের রাজধানী ঢাকা এবং এটি দ্বিতীয় গুরুত্বপূর্ণ তথ্য।"
    }]
  }]);
  assert.equal(result.merged.length, 2);
  assert.equal(result.duplicatesRemoved, 0);
});

test("note deduplication compares full long text instead of only the first 160 characters", () => {
  const prefix = "राजस्थान की भौगोलिक संरचना और जलवायु के बारे में विस्तृत जानकारी ".repeat(4);
  const result = mergeExtractedPages([{
    id: "pdf_a",
    extractedPages: [
      { page: 1, text: prefix + "अंतिम तथ्य पहला है और इसमें अलग निष्कर्ष दिया गया है।" },
      { page: 2, text: prefix + "अंतिम तथ्य दूसरा है और इसमें बिल्कुल अलग निष्कर्ष दिया गया है।" }
    ]
  }]);
  assert.equal(result.merged.length, 2);
});

test("source citation page parser accepts one physical page and rejects ambiguous ranges", () => {
  assert.equal(parseSourcePageNumber("12"), 12);
  assert.equal(parseSourcePageNumber("PDF page 12"), 12);
  assert.equal(parseSourcePageNumber("पृष्ठ १२"), 12);
  assert.equal(parseSourcePageNumber("pages 12-13"), null);
  assert.equal(parseSourcePageNumber("12, 13"), null);
  assert.equal(parseSourcePageNumber("page zero"), null);
  assert.equal(parseSourcePageNumber("0"), null);
});

test("reviewed source validation rejects ambiguous page ranges instead of citing the last number", () => {
  const sourcePages = [
    { pdfId: "pdf_a", page: 12, text: "राजस्थान की राजधानी जयपुर है और यह अरावली क्षेत्र से संबंधित है।" },
    { pdfId: "pdf_a", page: 13, text: "राजस्थान की राजधानी जयपुर है और यह अरावली क्षेत्र से संबंधित है।" }
  ];
  const reviewed = validateReviewedPayload([{
    question: "राजस्थान की राजधानी कौन सी है?",
    options: ["जयपुर", "जोधपुर", "उदयपुर", "कोटा"],
    answer: "A",
    sourcePage: "pages 12-13",
    snippet: "राजस्थान की राजधानी जयपुर है और यह अरावली क्षेत्र से संबंधित है।"
  }], sourcePages, "RAS");
  assert.equal(reviewed.length, 0);
});

test("reviewed source matching normalizes Unicode composition in Hindi evidence", () => {
  const decomposed = "क\u093fसी";
  const composed = "किसी";
  const reviewed = [{
    question: "राजस्थान का प्रश्न क्या है?",
    options: ["पहला", "दूसरा", "तीसरा", "चौथा"],
    answer: "A",
    sourcePage: "पृष्ठ 7",
    snippet: "राजस्थान की " + decomposed + " नदी का उद्गम यहाँ बताया गया है।"
  }];
  const sources = [{
    pdfId: "pdf_unicode",
    page: 7,
    text: "राजस्थान की " + composed + " नदी का उद्गम यहाँ बताया गया है।"
  }];
  const result = validateReviewedPayload(reviewed, sources, "RAS");
  assert.equal(result.length, 1);
  assert.equal(result[0].note_ref.pdf_id, "pdf_unicode");
});

test("reviewed source matching collapses repeated whitespace in PDF evidence", () => {
  const reviewed = [{
    question: "राजस्थान की प्रमुख नदी कौन-सी है?",
    options: ["चंबल", "बनास", "लूणी", "माही"],
    answer: "A",
    sourcePage: "7",
    snippet: "राजस्थान की प्रमुख नदी चंबल है और इसका प्रवाह दक्षिण-पूर्व दिशा में है।"
  }];
  const sources = [{
    pdfId: "pdf_spacing",
    page: 7,
    text: "राजस्थान   की प्रमुख नदी चंबल है और इसका प्रवाह दक्षिण-पूर्व दिशा में है।"
  }];
  const result = validateReviewedPayload(reviewed, sources, "RAS");
  assert.equal(result.length, 1);
  assert.equal(result[0].note_ref.pdf_id, "pdf_spacing");
});

test("reviewed source matching rejects duplicate records even with the same PDF ID", () => {
  const evidence = "राजस्थान की प्रमुख नदी चंबल है और इसका प्रवाह दक्षिण-पूर्व दिशा में है।";
  const reviewed = [{
    question: "राजस्थान की प्रमुख नदी कौन-सी है?",
    options: ["चंबल", "बनास", "लूणी", "माही"],
    answer: "A",
    sourcePage: "7",
    snippet: evidence
  }];
  const sources = [1, 2].map(() => ({ pdfId: "pdf_a", page: 7, text: evidence }));
  assert.equal(validateReviewedPayload(reviewed, sources, "RAS").length, 0);
});

test("Hindi contents headings are recognized as front matter", () => {
  const pages = [
    { page: 1, lines: ["विषय सूची", "अध्याय 1 राजस्थान का परिचय ........ 4", "अध्याय 2 राजस्थान की जलवायु ........ 9"] },
    { page: 2, lines: ["राजस्थान की भौतिक संरचना का विस्तृत अध्ययन और महत्वपूर्ण तथ्य"] }
  ];
  assert.deepEqual([...getExcludedFrontMatterPageNumbers(pages)], [1]);
});

test("Hindi words that merely begin with a contents keyword are not front matter", () => {
  const pages = [
    { page: 1, lines: ["पाठ्यक्रमिक गतिविधियों का विस्तृत परिचय", "राजस्थान की भौतिक संरचना का विस्तृत अध्ययन और महत्वपूर्ण तथ्य"] },
    { page: 2, lines: ["राजस्थान की जलवायु और वर्षा का विस्तृत अध्ययन तथा महत्वपूर्ण तथ्य"] }
  ];
  assert.deepEqual([...getExcludedFrontMatterPageNumbers(pages)], []);
});

test("early numbered factual pages are not discarded as front matter", () => {
  const pages = [
    {
      page: 1,
      lines: [
        "राजस्थान का क्षेत्रफल 342239",
        "अरावली की लंबाई लगभग 692",
        "राज्य में जिलों की संख्या 33",
        "औसत वर्षा का आँकड़ा 575",
        "मरुस्थलीय क्षेत्र का विस्तार 175000",
        "राज्य की सीमा की लंबाई लगभग 1070",
        "राजस्थान का अक्षांशीय विस्तार 23 से 30",
        "राज्य का देशांतर विस्तार 69 से 78"
      ]
    },
    {
      page: 2,
      lines: ["राजस्थान की भौतिक संरचना का विस्तृत अध्ययन और महत्वपूर्ण तथ्य"]
    }
  ];
  assert.deepEqual([...getExcludedFrontMatterPageNumbers(pages)], []);
});

test("front matter pages are excluded from OCR only when body pages exist", () => {
  const pages = [
    { page: 1, lines: ["Contents", "Chapter One ........ 4", "Chapter Two ........ 8"] },
    { page: 2, lines: ["अध्याय 1 राजस्थान का परिचय", "राजस्थान का विस्तृत भूगोल और इतिहास तथा महत्वपूर्ण तथ्य"] },
    { page: 3, lines: ["अध्याय 2 राजस्थान की जलवायु", "राजस्थान की जलवायु का विस्तृत वर्णन और महत्वपूर्ण तथ्य"] }
  ];
  assert.deepEqual([...getExcludedFrontMatterPageNumbers(pages)], [1]);
  assert.deepEqual([...getExcludedFrontMatterPageNumbers([pages[0]])], []);
});

test("page ranges accept Hindi numerals", () => {
  assert.deepEqual(parsePageRange("पेज ३–१२", 100), { start: 3, end: 12, valid: true });
});

test("page ranges normalize reversed values and clamp to document", () => {
  assert.deepEqual(parsePageRange("25-8", 20), { start: 8, end: 20, valid: true });
});

test("empty and all-page ranges select the full document", () => {
  assert.deepEqual(parsePageRange("", 42), { start: 1, end: 42, valid: true });
  assert.deepEqual(parsePageRange("All pages", 42), { start: 1, end: 42, valid: true });
  assert.deepEqual(parsePageRange("सभी पेज", 42), { start: 1, end: 42, valid: true });
  assert.deepEqual(parsePageRange("Pages 1-20", 42), { start: 1, end: 20, valid: true });
  assert.deepEqual(parsePageRange("12", 42), { start: 12, end: 12, valid: true });
});

test("invalid or ambiguous page ranges are rejected instead of silently selecting the full document", () => {
  for (const value of ["chapter one", "2 abc 9", "1,3,5", "0", "-4", "pages 2 to 8"]) {
    assert.equal(parsePageRange(value, 18).valid, false, value);
  }
});

test("chapter boundaries are clipped to the selected physical PDF page range", () => {
  const chapters = limitChaptersToRange([
    { id: "old_1", title: "Chapter 1", startPage: 1, endPage: 10 },
    { id: "old_2", title: "Chapter 2", startPage: 11, endPage: 25 },
    { id: "old_3", title: "Chapter 3", startPage: 26, endPage: 40 }
  ], 8, 30);
  assert.deepEqual(chapters.map(item => [item.startPage, item.endPage]), [
    [8, 10], [11, 25], [26, 30]
  ]);
  assert.deepEqual(chapters.map(item => item.id), ["chapter_1", "chapter_2", "chapter_3"]);
});

test("chapter range falls back to selected pages when no detected chapter overlaps", () => {
  assert.deepEqual(limitChaptersToRange([
    { id: "chapter_1", title: "Outside", startPage: 1, endPage: 5 }
  ], 12, 16), [{
    id: "chapter_1", title: "Selected Pages", startPage: 12, endPage: 16
  }]);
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


test("chapter detection accepts explicit Hindi headings but ignores TOC dotted leaders", () => {
  const chapters = detectHeadingChapters([
    { page: 1, lines: ["अध्याय 1 : राजस्थान का परिचय", "प्रारंभिक विवरण"] },
    { page: 2, lines: ["अध्याय 2 ........ 14", "यह विषय-सूची की पंक्ति है"] },
    { page: 14, lines: ["अध्याय 2 : राजस्थान की भौतिक संरचना", "विस्तृत अध्ययन"] },
    { page: 27, lines: ["अध्याय 3 : राजस्थान की जलवायु", "विस्तृत अध्ययन"] }
  ]);
  assert.deepEqual(chapters.map(item => item.startPage), [1, 14, 27]);
});

test("one explicit chapter heading does not promote a numbered list item to a chapter", () => {
  const chapters = detectHeadingChapters([
    { page: 1, lines: ["अध्याय 1 : राजस्थान का परिचय"] },
    { page: 2, lines: ["1. महत्वपूर्ण तथ्य और सामान्य सूची बिंदु"] }
  ]);
  assert.deepEqual(chapters.map(item => item.startPage), [1]);
});

test("chapter detection requires evidence for ordinary numbered headings", () => {
  assert.deepEqual(detectHeadingChapters([
    { page: 1, lines: ["1. एक सामान्य सूची बिंदु"] }
  ]), []);
});

test("bookmark extraction stops promptly when PDF processing is cancelled", async () => {
  const controller = new AbortController();
  const doc = {
    numPages: 10,
    async getOutline() {
      controller.abort();
      return [{ title: "अध्याय 1", dest: "chapter-one" }];
    },
    async getDestination() {
      throw new Error("Should not resolve destinations after cancellation");
    },
    async getPageIndex() {
      return 0;
    }
  };
  await assert.rejects(
    detectOutlineChapters(doc, controller.signal),
    /PDF extraction cancelled/
  );
});

test("bookmark extraction ignores invalid destinations but retains valid top-level chapters", async () => {
  const doc = {
    numPages: 20,
    async getOutline() {
      return [
        { title: "अध्याय 1", dest: "one" },
        { title: "टूटा bookmark", dest: "broken" },
        { title: "अध्याय 2", dest: "two" }
      ];
    },
    async getDestination(name) {
      if (name === "broken") throw new Error("Invalid destination");
      return [{ name }];
    },
    async getPageIndex(reference) {
      return reference.name === "one" ? 2 : 8;
    }
  };
  const chapters = await detectOutlineChapters(doc);
  assert.deepEqual(chapters.map(item => [item.title, item.startPage]), [
    ["अध्याय 1", 3],
    ["अध्याय 2", 9]
  ]);
});

test("chapter finalization rejects invalid physical pages and prevents zero-page duplicates", () => {
  const chapters = finalizeChapters([
    { title: "अमान्य शून्य", startPage: 0 },
    { title: "अमान्य दशमलव", startPage: 2.5 },
    { title: "दस्तावेज़ से बाहर", startPage: 99 },
    { title: "पहला अध्याय", startPage: 3 },
    { title: "उसी पृष्ठ का दूसरा bookmark", startPage: 3 },
    { title: "दूसरा अध्याय", startPage: 7 },
    { title: "अमान्य Infinity", startPage: Infinity }
  ], 10);
  assert.deepEqual(chapters.map(item => [item.title, item.startPage, item.endPage]), [
    ["पहला अध्याय", 3, 6],
    ["दूसरा अध्याय", 7, 10]
  ]);
});

test("chapter titles collapse repeated whitespace during finalization", () => {
  const chapters = finalizeChapters([
    { title: "  अध्याय   1   :   राजस्थान   ", startPage: 2 }
  ], 5);
  assert.equal(chapters[0].title, "अध्याय 1 : राजस्थान");
});

test("chapter ranges are clamped to selected PDF pages", () => {
  const chapters = limitChaptersToRange([
    { id: "a", title: "पहला अध्याय", startPage: 1, endPage: 10 },
    { id: "b", title: "दूसरा अध्याय", startPage: 11, endPage: 20 }
  ], 6, 15);
  assert.deepEqual(chapters.map(item => [item.startPage, item.endPage]), [[6, 10], [11, 15]]);
});


test("coverage batching never creates empty batches for short PDFs", () => {
  const pages = [{ pdfId: "a", label: "Short PDF", page: 1, text: "x".repeat(500) }];
  const batches = buildCoverageBatches(pages, 120);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].pages.length, 1);
  assert.equal(batches[0].count, 120);
});

test("coverage batching preserves every source page exactly once", () => {
  const pages = Array.from({ length: 97 }, (_, index) => ({
    pdfId: "a", label: "Long PDF", page: index + 1,
    text: ("Page " + (index + 1) + " content ").repeat(index % 7 + 1)
  }));
  const batches = buildCoverageBatches(pages, 40);
  const covered = batches.flatMap(batch => batch.pages.map(page => page.page));
  assert.equal(covered.length, pages.length);
  assert.deepEqual(covered, pages.map(page => page.page));
  assert.ok(batches.every(batch => batch.pages.length > 0 && batch.count > 0));
  assert.equal(batches.reduce((sum, batch) => sum + batch.count, 0), 40);
});

test("coverage batching handles empty input safely", () => {
  assert.deepEqual(buildCoverageBatches([], 20), []);
});

test("one-question batches keep very large PDF context within the hard prompt budget", () => {
  const pages = Array.from({ length: 700 }, (_, index) => ({
    pdfId: "large", label: "Large PDF", page: index + 1,
    text: ("यह पृष्ठ " + (index + 1) + " राजस्थान के महत्वपूर्ण तथ्यों का विस्तृत विवरण है। ").repeat(20)
  }));
  const batches = buildCoverageBatches(pages, 1);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].count, 1);
  assert.equal(batches[0].pages.length, pages.length);
  assert.ok(batches[0].context.length <= 56000);
  assert.match(batches[0].context, /PDF page 1/);
  assert.match(batches[0].context, /PDF page 700/);
});


test("exam language preference accepts only English Hindi or bilingual modes", () => {
  assert.equal(normalizeExamLanguage("en"), "en");
  assert.equal(normalizeExamLanguage("hi"), "hi");
  assert.equal(normalizeExamLanguage("bi"), "bi");
  assert.equal(normalizeExamLanguage(" HI "), "hi");
  assert.equal(normalizeExamLanguage("gu"), "en");
  assert.equal(normalizeExamLanguage(""), "en");
  assert.equal(normalizeExamLanguage(null), "en");
});

test("QA review prompts enforce the same Hindi English script policy", () => {
  const questions = [{ question: "sample" }];
  assert.match(questionReviewPrompt("en", questions), /English only in Latin script/);
  assert.match(questionReviewPrompt("hi", questions), /Hindi only in Unicode Devanagari/);
  assert.match(questionReviewPrompt("bi", questions), /Every question and explanation must include both languages/);
  assert.match(questionReviewPrompt("bi", questions), /language-neutral numbers, mathematical expressions and symbols may remain unchanged/);
  assert.match(questionReviewPrompt("bi", questions), /Do not use any other language or script/);
});

test("MCQ validation rejects scripts outside Latin and Devanagari when a language is selected", () => {
  const base = {
    question: "भारत की राजधानी कौन सी है?",
    options: [
      { key: "A", text: "जयपुर" },
      { key: "B", text: "दिल्ली" },
      { key: "C", text: "भोपाल" },
      { key: "D", text: "लखनऊ" }
    ],
    answer: "B",
    explanation: "नई दिल्ली भारत की राजधानी है।"
  };
  assert.equal(validateMcqPayload([base], { examLang: "hi" }).length, 1);
  assert.equal(validateMcqPayload([{ ...base, question: "ગુજરાતની રાજધાની કઈ છે?" }], { examLang: "hi" }).length, 0);
  assert.equal(validateMcqPayload([{ ...base, options: base.options.map((item, i) => i === 0 ? { ...item, text: "বাংলা" } : item) }], { examLang: "bi" }).length, 0);
  assert.equal(validateMcqPayload([{ ...base, explanation: "Столица Индии — Нью-Дели." }], { examLang: "en" }).length, 0);
});

test("MCQ validation enforces the selected language in every question option and explanation", () => {
  const english = {
    question: "What is the capital of India?",
    options: ["Jaipur", "New Delhi", "Bhopal", "Lucknow"],
    answer: "B",
    explanation: "New Delhi is the capital of India."
  };
  const hindi = {
    question: "भारत की राजधानी कौन सी है?",
    options: ["जयपुर", "नई दिल्ली", "भोपाल", "लखनऊ"],
    answer: "B",
    explanation: "नई दिल्ली भारत की राजधानी है।"
  };
  const bilingual = {
    question: "भारत की राजधानी क्या है? What is the capital of India?",
    options: ["जयपुर Jaipur", "नई दिल्ली New Delhi", "भोपाल Bhopal", "लखनऊ Lucknow"],
    answer: "B",
    explanation: "नई दिल्ली भारत की राजधानी है। New Delhi is the capital of India."
  };
  assert.equal(validateMcqPayload([english], { examLang: "en" }).length, 1);
  assert.equal(validateMcqPayload([hindi], { examLang: "en" }).length, 0);
  assert.equal(validateMcqPayload([hindi], { examLang: "hi" }).length, 1);
  assert.equal(validateMcqPayload([{ ...hindi, explanation: "New Delhi is the capital." }], { examLang: "hi" }).length, 0);
  assert.equal(validateMcqPayload([bilingual], { examLang: "bi" }).length, 1);
  assert.equal(validateMcqPayload([{ ...english, explanation: "" }], { examLang: "en" })[0].explanation, "Explanation based on the supplied study material.");
  assert.equal(validateMcqPayload([{ ...hindi, explanation: "" }], { examLang: "hi" })[0].explanation, "दिए गए अध्ययन स्रोत के आधार पर स्पष्टीकरण।");
  assert.match(validateMcqPayload([{ ...bilingual, explanation: "" }], { examLang: "bi" })[0].explanation, /स्पष्टीकरण.*Explanation/);
  // Source evidence can be single-language even when the requested explanation is bilingual.
  // Do not reuse that snippet as visible explanation text.
  const bilingualWithoutExplanation = {
    ...bilingual,
    explanation: "",
    snippet: "The capital of India is New Delhi."
  };
  const generatedFallback = validateMcqPayload([bilingualWithoutExplanation], { examLang: "bi" })[0];
  assert.match(generatedFallback.explanation, /स्पष्टीकरण.*Explanation/);
  assert.equal(generatedFallback.snippet, "The capital of India is New Delhi.");
  assert.equal(validateMcqPayload([{ ...bilingual, options: bilingual.options.map((value, i) => i === 0 ? "जयपुर" : value) }], { examLang: "bi" }).length, 0);
  const numericOptions = { ...bilingual, options: ["10", "20", "30", "40"], answer: "B" };
  assert.equal(validateMcqPayload([numericOptions], { examLang: "bi" }).length, 1);
  const formulaOptions = { ...bilingual, options: ["A²", "B²", "C²", "D²"], answer: "A" };
  assert.equal(validateMcqPayload([formulaOptions], { examLang: "bi" }).length, 1);
});

test("QA review retains original explanation and full question content", () => {
  const original = {
    question: "भारत की राजधानी क्या है? What is the capital of India?",
    options: [
      { key: "A", text: "जयपुर Jaipur" },
      { key: "B", text: "नई दिल्ली New Delhi" },
      { key: "C", text: "भोपाल Bhopal" },
      { key: "D", text: "लखनऊ Lucknow" }
    ],
    answer: "B",
    explanation: "मूल explanation। Original explanation.",
    sourcePage: "7",
    snippet: "भारत की राजधानी नई दिल्ली है।"
  };
  const alteredByQa = {
    ...original,
    explanation: "गलत बदला हुआ explanation।",
    sourcePage: "8",
    snippet: "A different source statement."
  };
  const retained = retainOriginalReviewedQuestions([original], [alteredByQa]);
  assert.deepEqual(retained, [original]);
  assert.equal(retained[0].explanation, original.explanation);
  assert.equal(retained[0].sourcePage, original.sourcePage);
});

test("QA review cannot change option-to-answer mapping", () => {
  const original = {
    question: "भारत की राजधानी क्या है? What is the capital of India?",
    options: [
      { key: "A", text: "जयपुर Jaipur" },
      { key: "B", text: "नई दिल्ली New Delhi" },
      { key: "C", text: "भोपाल Bhopal" },
      { key: "D", text: "लखनऊ Lucknow" }
    ],
    answer: "B"
  };
  assert.equal(preservesAnswerMapping(original, { ...original, explanation: "Revised explanation" }), true);
  assert.equal(preservesAnswerMapping(original, { ...original, answer: "A" }), false);
  assert.equal(preservesAnswerMapping(original, {
    ...original,
    options: original.options.map((option, index) => index === 0 ? { ...option, text: "नई दिल्ली New Delhi" } : index === 1 ? { ...option, text: "जयपुर Jaipur" } : option)
  }), false);
  assert.equal(preservesAnswerMapping(original, { ...original, question: "राजधानी कौन सी है? Which city is the capital?" }), false);
});

test("question prompts enforce English Hindi and bilingual output modes", () => {
  const common = { examName: "RAS Pre", mode: "strict", count: 5, context: "[PDF page 1] Source text" };
  assert.match(questionPrompt({ ...common, examLang: "en" }), /Write in English\./);
  assert.match(questionPrompt({ ...common, examLang: "hi" }), /Write in Hindi in Unicode Devanagari\./);
  assert.match(questionPrompt({ ...common, examLang: "bi" }), /Write in both Hindi and English for every question, option and explanation\./);
  assert.match(questionPrompt({ ...common, examLang: "en" }), /English only in Latin script/);
  assert.match(questionPrompt({ ...common, examLang: "hi" }), /Hindi only in Unicode Devanagari/);
  assert.match(questionPrompt({ ...common, examLang: "bi" }), /Do not use any other language or script/);
  assert.match(questionPrompt({ ...common, examLang: "bi" }), /language-neutral numbers, mathematical expressions and symbols may remain unchanged/);
  assert.match(getQuestionLanguagePolicy("hi"), /Do not use English or any other Indian language or script/);
  assert.match(getQuestionLanguagePolicy("bi"), /Every question and explanation must include both languages/);
});

test("strict and PYQ-pattern modes receive distinct grounded instructions", () => {
  const common = { examName: "RAS Pre", examLang: "hi", count: 5, context: "[PDF page 1] राजस्थान का भूगोल" };
  const strict = questionPrompt({ ...common, mode: "strict" });
  const pyq = questionPrompt({ ...common, mode: "pyq" });
  assert.match(strict, /Strict PDF-based practice/);
  assert.match(strict, /directly testing the concepts/);
  assert.match(pyq, /PYQ-pattern \/ exam-standard practice/);
  assert.match(pyq, /NOT actual previous-year questions/);
  assert.match(pyq, /exam-like formats/);
  assert.match(pyq, /Do not introduce outside facts/);
  assert.match(strict, /single-answer MCQs only/);
  assert.match(strict, /Do not output MSQ, NAT/);
  assert.match(strict, /Never guess or invent marks/);
});


test("chapter selection filters only the selected PDF and preserves other uploaded PDFs", () => {
  const pdfs = [
    {
      id: "pdf_a", name: "A", chapters: [
        { id: "chapter_1", startPage: 1, endPage: 2 },
        { id: "chapter_2", startPage: 3, endPage: 4 }
      ],
      extractedPages: [1, 2, 3, 4].map(page => ({ page, text: "PDF A page " + page + " has enough useful source text for questions." }))
    },
    {
      id: "pdf_b", name: "B", chapters: [],
      extractedPages: [1, 2].map(page => ({ page, text: "PDF B page " + page + " has enough useful source text for questions." }))
    }
  ];
  const pages = getAllPages(pdfs, ["pdf_a:chapter_2"]);
  assert.deepEqual(pages.map(page => page.pdfId + ":" + page.page), ["pdf_a:3", "pdf_a:4", "pdf_b:1", "pdf_b:2"]);
});

test("stale chapter selections safely fall back to all pages in that PDF", () => {
  const pdfs = [{
    id: "pdf_a",
    chapters: [{ id: "chapter_1", startPage: 1, endPage: 2 }],
    extractedPages: [1, 2].map(page => ({ page, text: "Page " + page + " has enough useful source text for generating a question." }))
  }];
  assert.equal(getAllPages(pdfs, ["pdf_a:deleted-chapter"]).length, 2);
});


test("TOC parser accepts aligned space-separated page numbers", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय          1",
      "राजस्थान की भौतिक संरचना    12",
      "राजस्थान की जलवायु          24"
    ] },
    { page: 3, lines: ["राजस्थान का परिचय", "स्थिति और विस्तार"] },
    { page: 12, lines: ["राजस्थान की भौतिक संरचना", "अरावली पर्वतमाला"] },
    { page: 24, lines: ["राजस्थान की जलवायु", "वर्षा और तापमान"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 30).map(item => item.startPage), [3, 12, 24]);
});

test("TOC parser accepts reconstructed aligned-cell separators after whitespace collapse", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय | 1",
      "राजस्थान की भौतिक संरचना | 12",
      "राजस्थान की जलवायु | 24"
    ] },
    { page: 3, lines: ["राजस्थान का परिचय", "स्थिति और विस्तार"] },
    { page: 12, lines: ["राजस्थान की भौतिक संरचना", "अरावली पर्वतमाला"] },
    { page: 24, lines: ["राजस्थान की जलवायु", "वर्षा और तापमान"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 30).map(item => item.startPage), [3, 12, 24]);
});

test("pipe-aligned contents pages are excluded from cleaned study text", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय | 1",
      "राजस्थान की भौतिक संरचना | 12",
      "राजस्थान की जलवायु | 24"
    ] },
    { page: 3, lines: ["राजस्थान का परिचय", "राजस्थान का वास्तविक अध्ययन पाठ यहाँ उपलब्ध है।"] }
  ];
  const cleaned = cleanPages(pages);
  assert.deepEqual(cleaned.map(page => page.page), [3]);
  assert.match(cleaned[0].text, /वास्तविक अध्ययन पाठ/);
});

test("ordinary single-space sentence ending in a year is not a TOC entry", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय प्रकाशित 2020",
      "राजस्थान की भौतिक संरचना प्रकाशित 2021",
      "राजस्थान की जलवायु प्रकाशित 2022"
    ] },
    { page: 2, lines: ["भूमिका", "सामान्य विवरण"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 30), []);
});

test("TOC entries are matched to chapter pages, never to the contents page itself", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय ................ 1",
      "राजस्थान की भौतिक संरचना .......... 12",
      "राजस्थान की जलवायु ................. 24"
    ] },
    { page: 2, lines: [
      "नदियाँ और अपवाह तंत्र ............... 36",
      "झीलें और जल संसाधन ................. 48"
    ] },
    { page: 3, lines: ["राजस्थान का परिचय", "राजस्थान की स्थिति और विस्तार"] },
    { page: 12, lines: ["राजस्थान की भौतिक संरचना", "अरावली पर्वतमाला"] },
    { page: 24, lines: ["राजस्थान की जलवायु", "वर्षा और तापमान"] },
    { page: 36, lines: ["नदियाँ और अपवाह तंत्र", "लूनी और चंबल"] },
    { page: 48, lines: ["झीलें और जल संसाधन", "सांभर झील"] }
  ];
  const chapters = detectTocChapters(pages, 60);
  assert.deepEqual(chapters.map(item => item.startPage), [3, 12, 24, 36, 48]);
});

test("TOC matching skips out-of-order mentions and finds the later chapter heading", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय ............... 20",
      "राजस्थान की भौतिक संरचना ........ 22",
      "राजस्थान की जलवायु .............. 30"
    ] },
    { page: 15, lines: ["राजस्थान की भौतिक संरचना", "पिछले अध्याय का संदर्भ"] },
    { page: 20, lines: ["राजस्थान का परिचय", "स्थिति और विस्तार"] },
    { page: 22, lines: ["राजस्थान की भौतिक संरचना", "अरावली पर्वतमाला"] },
    { page: 30, lines: ["राजस्थान की जलवायु", "वर्षा और तापमान"] }
  ];
  const chapters = detectTocChapters(pages, 40);
  assert.deepEqual(chapters.map(item => item.startPage), [20, 22, 30]);
});

test("TOC titles match explicit chapter-prefixed heading lines", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय ............... 3",
      "राजस्थान की भौतिक संरचना ........ 5",
      "राजस्थान की जलवायु .............. 7"
    ] },
    { page: 3, lines: ["अध्याय 1 : राजस्थान का परिचय", "स्थिति और विस्तार"] },
    { page: 5, lines: ["अध्याय 2 : राजस्थान की भौतिक संरचना", "अरावली पर्वतमाला"] },
    { page: 7, lines: ["अध्याय 3 : राजस्थान की जलवायु", "वर्षा और तापमान"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 10).map(item => item.startPage), [3, 5, 7]);
});

test("TOC titles mentioned inside body paragraphs are not chapter boundaries", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय ............... 3",
      "राजस्थान की भौतिक संरचना ........ 5",
      "राजस्थान की जलवायु .............. 7"
    ] },
    { page: 3, lines: ["राजस्थान का परिचय", "स्थिति और विस्तार"] },
    { page: 5, lines: [
      "इस अध्याय में राजस्थान की भौतिक संरचना, पर्वतमालाओं और मैदानों का विस्तृत वर्णन दिया गया है।"
    ] },
    { page: 7, lines: ["राजस्थान की जलवायु", "वर्षा और तापमान"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 10), []);
});

test("TOC-only pages do not produce false chapter matches", () => {
  const pages = [
    { page: 1, lines: [
      "विषय सूची",
      "राजस्थान का परिचय ............... 1",
      "राजस्थान की भौतिक संरचना ........ 12",
      "राजस्थान की जलवायु .............. 24"
    ] },
    { page: 2, lines: ["भूमिका", "इस पुस्तक का परिचय"] }
  ];
  assert.deepEqual(detectTocChapters(pages, 30), []);
});


test("reviewed MCQs recover an unambiguous PDF reference when QA omits note_ref", () => {
  const reviewed = [{
    question: "राजस्थान की प्रमुख पर्वतमाला कौन-सी है?",
    options: ["अरावली", "हिमालय", "सतपुड़ा", "विंध्य"],
    answer: "A",
    sourcePage: "PDF page 7",
    snippet: "राजस्थान में अरावली पर्वतमाला प्रमुख भौतिक संरचना है।"
  }];
  const sources = [{
    pdfId: "pdf_b", page: 7,
    text: "राजस्थान में अरावली पर्वतमाला प्रमुख भौतिक संरचना है। इसका विस्तार उत्तर से दक्षिण तक है।"
  }];
  const result = validateReviewedPayload(reviewed, sources, "RAS Pre");
  assert.equal(result.length, 1);
  assert.equal(result[0].note_ref.pdf_id, "pdf_b");
  assert.equal(result[0].note_ref.page_no, "PDF page 7");
});

test("reviewed MCQs reject ambiguous identical evidence across uploaded PDFs", () => {
  const reviewed = [{
    question: "राजस्थान की प्रमुख पर्वतमाला कौन-सी है?",
    options: ["अरावली", "हिमालय", "सतपुड़ा", "विंध्य"],
    answer: "A",
    sourcePage: "7",
    snippet: "राजस्थान में अरावली पर्वतमाला प्रमुख भौतिक संरचना है।"
  }];
  const sources = ["pdf_a", "pdf_b"].map(pdfId => ({
    pdfId, page: 7,
    text: "राजस्थान में अरावली पर्वतमाला प्रमुख भौतिक संरचना है।"
  }));
  assert.equal(validateReviewedPayload(reviewed, sources, "RAS Pre").length, 0);
});

test("MCQ answer indexes cannot point beyond the available options", () => {
  const base = {
    question: "चार विकल्पों में सही उत्तर कौन-सा है?",
    options: ["पहला", "दूसरा", "तीसरा", "चौथा"],
    explanation: "उदाहरण स्पष्टीकरण।"
  };
  assert.equal(validateMcqPayload([{ ...base, answer: 3 }]).length, 1);
  assert.equal(validateMcqPayload([{ ...base, answer: 4 }]).length, 0);
});

test("MCQ validation preserves explicit option keys instead of remapping shuffled choices", () => {
  const item = {
    question: "कुंजी वाले विकल्पों में सही उत्तर कौन-सा है?",
    options: [
      { key: "C", text: "तीसरा" },
      { key: "A", text: "पहला" },
      { key: "D", text: "चौथा" },
      { key: "B", text: "दूसरा" }
    ],
    answer: "A",
    explanation: "उदाहरण स्पष्टीकरण।"
  };
  const result = validateMcqPayload([item]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].options.map(option => option.key), ["C", "A", "D", "B"]);
  assert.equal(result[0].answer, "A");
});

test("numeric option text is not confused with a zero-based answer index", () => {
  const base = {
    question: "Which numeral is the first option?",
    options: ["1", "2", "3", "4"],
    explanation: "The first option is the numeral one."
  };
  const textAnswer = validateMcqPayload([{ ...base, answer: "1" }]);
  assert.equal(textAnswer.length, 1);
  assert.equal(textAnswer[0].answer, "A");
  const indexAnswer = validateMcqPayload([{ ...base, answer_index: 1 }]);
  assert.equal(indexAnswer.length, 1);
  assert.equal(indexAnswer[0].answer, "B");
  assert.equal(validateMcqPayload([{ ...base, answer_index: null }]).length, 0);
  assert.equal(validateMcqPayload([{ ...base, answer_index: "" }]).length, 0);
  assert.equal(validateMcqPayload([{ ...base, answer: "4" }])[0].answer, "D");
});

test("answer text matching is Unicode-normalized and rejects ambiguous matches", () => {
  const base = {
    question: "Which option is correct?",
    options: ["Café", "Tea", "Water", "Juice"],
    answer: "Cafe\u0301"
  };
  assert.equal(validateMcqPayload([base]).length, 1);
  assert.equal(validateMcqPayload([{
    ...base, options: ["Same", "Same", "Other", "Last"], answer: "Same"
  }]).length, 0);
});

test("numeric answer indexes follow shuffled option positions and preserve their keys", () => {
  const result = validateMcqPayload([{
    question: "क्रम बदले हुए विकल्पों में सही उत्तर कौन-सा है?",
    options: [
      { key: "C", text: "तीसरा" },
      { key: "A", text: "पहला" },
      { key: "D", text: "चौथा" },
      { key: "B", text: "दूसरा" }
    ],
    answer_index: 0
  }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].answer, "C");
});

test("MCQ validation rejects partially keyed or duplicate option keys", () => {
  const base = {
    question: "अमान्य कुंजी वाला प्रश्न कौन-सा है?",
    options: [
      { key: "A", text: "पहला" },
      { key: "A", text: "दूसरा" },
      { key: "C", text: "तीसरा" },
      { key: "D", text: "चौथा" }
    ],
    answer: "A"
  };
  assert.equal(validateMcqPayload([base]).length, 0);
  assert.equal(validateMcqPayload([{
    ...base,
    options: [{ key: "A", text: "पहला" }, "दूसरा", "तीसरा", "चौथा"]
  }]).length, 0);
});

test("five-option MCQs accept the fifth option index", () => {
  const item = {
    question: "पाँच विकल्पों में सही उत्तर कौन-सा है?",
    options: ["पहला", "दूसरा", "तीसरा", "चौथा", "पाँचवाँ"],
    answer: 4,
    explanation: "उदाहरण स्पष्टीकरण।"
  };
  const result = validateMcqPayload([item]);
  assert.equal(result.length, 1);
  assert.equal(result[0].answer, "E");
});


test("exam blueprints replace invalid marks and clamp penalties and timing", () => {
  const bp = registerBlueprint("Custom scoring validation", {
    durationSec: Infinity,
    slowThresholdSec: NaN,
    marking: { correct: -2, wrong: 0.5 },
    unattemptedPenalty: 2,
    skipPenalty: NaN,
    difficultyMix: { easy: 140, moderate: -5, tricky: NaN }
  });
  assert.equal(bp.durationSec, 7200);
  assert.equal(bp.slowThresholdSec, 90);
  assert.equal(bp.marking.correct, 1);
  assert.equal(bp.marking.wrong, -1 / 3);
  assert.equal(bp.unattemptedPenalty, 0);
  assert.equal(bp.skipPenalty, 0);
  assert.deepEqual(bp.difficultyMix, { easy: 100, moderate: 0, tricky: 25 });
  assert.equal(getBlueprint("Custom scoring validation").verified, false);
});

test("GATE blueprint does not claim full marking rules are verified", () => {
  assert.equal(getBlueprint("GATE").verified, false);
  assert.match(buildBlueprintPromptContext("GATE"), /provisional default/);
});

test("session scoring safely handles invalid marks and skipped answers", () => {
  const questions = [
    { id: "q1", topic: "A", answer: "A", options: [{ key: "A" }, { key: "B" }] },
    { id: "q2", topic: "A", answer: "A", options: [{ key: "A" }, { key: "B" }] },
    { id: "q3", topic: "B", answer: "A", options: [{ key: "A" }, { key: "E" }] }
  ];
  const session = createTestSession(questions, {
    correct: Infinity, wrong: NaN, unattempted: 4, skipped: -0.25
  }, { durationSec: Infinity, slowThresholdSec: NaN, skipKey: "E" });
  assert.equal(session.durationSec, 900);
  assert.deepEqual(session.marking, { correct: 1, wrong: -1 / 3, unattempted: 0, skipped: -0.25 });
  const answered = selectOption(session, "q1", "A");
  const wrong = selectOption(answered, "q2", "B");
  const skipped = selectOption(wrong, "q3", "E");
  const result = buildAttemptAnalytics(skipped);
  assert.equal(result.correct, 1);
  assert.equal(result.wrong, 1);
  assert.equal(result.unattempted, 1);
  assert.equal(result.score, 0.42);
  assert.equal(result.penaltyApplied, 0.58);
});

test("validated question-specific marks override global scoring without changing answer keys", () => {
  const validated = validateMcqPayload([
    {
      question: "दो अंक वाले प्रश्न का सही उत्तर कौन-सा है?",
      options: ["पहला", "दूसरा", "तीसरा", "चौथा"],
      answer: "A",
      marking: { correct: 2, wrong: -2 / 3 }
    },
    {
      question: "एक अंक वाले प्रश्न का सही उत्तर कौन-सा है?",
      options: ["पहला", "दूसरा", "तीसरा", "चौथा"],
      answer: "A",
      marking: { correct: 1, wrong: -1 / 3 }
    },
    {
      question: "अमान्य per-question marks वाला प्रश्न कौन-सा है?",
      options: ["पहला", "दूसरा", "तीसरा", "चौथा"],
      answer: "A",
      marking: { correct: -2, wrong: 1 }
    }
  ]);
  assert.equal(validated.length, 3);
  assert.deepEqual(validated[0].marking, { correct: 2, wrong: -2 / 3 });
  assert.deepEqual(validated[1].marking, { correct: 1, wrong: -1 / 3 });
  assert.equal("marking" in validated[2], false);
  const base = createTestSession(validated, { correct: 1, wrong: -0.25 });
  // Normalized questions receive IDs in the app; assign deterministic IDs for this engine-level test.
  const withIds = {
    ...base,
    questions: validated.map((question, index) => ({ ...question, id: "per-q-" + index }))
  };
  const session = selectOption(
    selectOption(selectOption(withIds, "per-q-0", "A"), "per-q-1", "B"),
    "per-q-2", "B"
  );
  const result = buildAttemptAnalytics(session);
  assert.equal(result.score, 1.42);
  assert.equal(result.maxScore, 4);
  assert.equal(result.correct, 1);
  assert.equal(result.wrong, 2);
});

test("attempt analytics revalidates tampered positive penalties", () => {
  const questions = [
    { id: "q1", topic: "A", answer: "A", options: [{ key: "A" }, { key: "B" }] },
    { id: "q2", topic: "A", answer: "A", options: [{ key: "A" }, { key: "B" }] },
    { id: "q3", topic: "B", answer: "A", options: [{ key: "A" }, { key: "E" }] }
  ];
  const base = createTestSession(questions, {}, { skipKey: "E" });
  const answered = selectOption(selectOption(selectOption(base, "q1", "A"), "q2", "B"), "q3", "E");
  const result = buildAttemptAnalytics({
    ...answered,
    marking: { correct: 1, wrong: 0.5, unattempted: 2, skipped: 0.25 }
  });
  assert.equal(result.score, 0.67);
  assert.equal(result.penaltyApplied, 0.33);
});

test("backup record filtering rejects malformed records before merging into memory", () => {
  const attempts = [
    { id: "valid", score: 2 },
    { id: "bad-score", score: "2" },
    { id: "missing-score" },
    null,
    "not-a-record"
  ];
  assert.deepEqual(filterValidRecords("attempts", attempts), [{ id: "valid", score: 2 }]);
  assert.deepEqual(filterValidRecords("unknown-store", attempts), []);
  assert.deepEqual(filterValidRecords("attempts", null), []);
  assert.equal(isValid("tests", { id: "test-1" }), true);
  assert.equal(isValid("mistakes", { id: "mistake-1", question: "Q" }), true);
});

test("backup tombstones prevent deleted blueprint records from being restored", () => {
  const deletedAt = "2027-01-01T00:00:00.000Z";
  assert.equal(isRecordAlive(
    { id: "deleted-blueprint", durationSec: 3600, updatedAt: "2026-12-31T23:59:00.000Z" },
    { ids: { "deleted-blueprint": deletedAt }, clearedAt: "" }
  ), false);
  assert.equal(isRecordAlive(
    { id: "new-blueprint", durationSec: 3600, updatedAt: "2027-01-01T00:01:00.000Z" },
    { ids: { "new-blueprint": deletedAt }, clearedAt: "" }
  ), true);
  assert.equal(isRecordAlive(
    { id: "before-clear", durationSec: 3600, updatedAt: "2026-12-31T23:59:00.000Z" },
    { ids: {}, clearedAt: deletedAt }
  ), false);
});

test("backup import does not expose malformed attempt records in live history", () => {
  importBackup({
    attempts: [
      { id: "backup-valid", score: 3 },
      { id: "backup-invalid", score: "3" },
      { id: "backup-missing-score" },
      null
    ]
  });
  assert.deepEqual(getAttemptsHistory().map((record) => record.id), ["backup-valid"]);
});

test("saved attempt normalization retains max score and rejects non-finite analytics", () => {
  const record = normalizeAttemptRecord({
    totalQuestions: 3,
    maxScore: 4,
    score: 1.42,
    accuracy: 66.7,
    correct: 1,
    wrong: 2,
    unattempted: 0,
    penaltyApplied: Infinity,
    slowFlagCount: NaN
  });
  assert.equal(record.totalQuestions, 3);
  assert.equal(record.maxScore, 4);
  assert.equal(record.score, 1.42);
  assert.equal(record.accuracy, 66.7);
  assert.equal(record.penaltyApplied, 0);
  assert.equal(record.slowFlagCount, 0);
  const legacy = normalizeAttemptRecord({ totalQuestions: 15 });
  assert.equal(legacy.maxScore, 15);
});

test("CBT timing ignores invalid or negative stored time values", () => {
  const base = createTestSession([
    { id: "q1", answer: "A", options: [{ key: "A" }, { key: "B" }] },
    { id: "q2", answer: "B", options: [{ key: "A" }, { key: "B" }] }
  ]);
  const corrupted = {
    ...base,
    questionSec: Infinity,
    questionTimes: { q1: NaN, q2: -50 }
  };
  const ticked = tickSession(corrupted, 2);
  assert.equal(ticked.questionSec, 2);
  assert.equal(ticked.questionTimes.q1, 2);
  assert.equal(ticked.questionTimes.q2, 0);
  const moved = goToQuestion(ticked, 1);
  assert.equal(moved.questionSec, 0);
  const result = buildAttemptAnalytics({
    ...moved,
    questionSec: NaN,
    questionTimes: { q1: Infinity, q2: -10 }
  });
  assert.equal(result.flaggedQuestions.length, 0);
  assert.equal(result.topicBreakdown[0].timeSec, 0);
});

test("answer selection ignores keys not present in the question", () => {
  const session = createTestSession([{
    id: "q1", answer: "A", options: [{ key: "A" }, { key: "B" }]
  }]);
  const unchanged = selectOption(session, "q1", "Z");
  assert.equal(unchanged, session);
  assert.deepEqual(session.answers, {});
});

test("page quality recognizes readable Unicode scripts without forcing OCR", () => {
  const gujarati = "ગુજરાત રાજ્યનું ભૂગોળ, તેની મુખ્ય નદીઓ, પર્વતો, જમીન, હવામાન અને કૃષિ વિશે વિસ્તૃત માહિતી આ પાઠમાં આપવામાં આવી છે.";
  const quality = calculatePageQuality(gujarati);
  assert.equal(quality.usable, true);
  assert.equal(quality.legacyHindi, false);
  assert.ok(quality.readableChars >= 40);
});

test("page quality flags legacy-font Hindi text for OCR review", () => {
  const quality = calculatePageQuality("ikB~;Øe izeq[k Hkw&foHkkx jktLFkku tyok;q");
  assert.equal(quality.legacyHindi, true);
  assert.equal(quality.usable, false);
});

test("two-column PDF text is read down the left column before the right", () => {
  const items = [];
  let streamOrder = 0;
  for (const [column, x] of [["L", 50], ["R", 350]]) {
    for (let row = 0; row < 6; row += 1) {
      items.push({ text: column + (row + 1), x, y: 700 - row * 24, height: 10, streamOrder: streamOrder++ });
    }
  }
  const result = orderPdfTextItems(items, 600);
  assert.ok(result.columnSplit > 50 && result.columnSplit < 350);
  assert.deepEqual(result.lines, ["L1", "L2", "L3", "L4", "L5", "L6", "R1", "R2", "R3", "R4", "R5", "R6"]);
});

test("two-column reading order is independent of PDF.js item stream order", () => {
  const items = [];
  let streamOrder = 0;
  for (let row = 0; row < 6; row += 1) {
    // Simulate PDF.js emitting fragments in alternating visual-column order.
    items.push({ text: "R" + (row + 1), x: 350, y: 700 - row * 24, width: 80, height: 10, streamOrder: streamOrder++ });
    items.push({ text: "L" + (row + 1), x: 50, y: 700 - row * 24, width: 80, height: 10, streamOrder: streamOrder++ });
  }
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["L1", "L2", "L3", "L4", "L5", "L6", "R1", "R2", "R3", "R4", "R5", "R6"]);
});

test("full-width headings remain between two-column text blocks", () => {
  const items = [];
  let streamOrder = 0;
  for (const [column, x] of [["L", 50], ["R", 350]]) {
    for (let row = 0; row < 6; row += 1) {
      items.push({ text: column + (row + 1), x, y: 700 - row * 24, width: 90, height: 10, streamOrder: streamOrder++ });
    }
  }
  items.push({ text: "FULL WIDTH SECTION HEADING", x: 50, y: 640, width: 500, height: 12, streamOrder: streamOrder++ });
  const result = orderPdfTextItems(items, 600);
  const headingIndex = result.lines.indexOf("FULL WIDTH SECTION HEADING");
  assert.ok(headingIndex > result.lines.indexOf("L3"));
  assert.ok(headingIndex < result.lines.indexOf("L4"));
  assert.ok(headingIndex < result.lines.indexOf("R4"));
});

test("multiple full-width headings divide two-column reading into ordered sections", () => {
  const items = [];
  let streamOrder = 0;
  for (const [column, x] of [["L", 40], ["R", 350]]) {
    for (let row = 0; row < 4; row += 1) {
      items.push({
        text: column + (row + 1),
        x,
        y: 760 - row * 24,
        width: 90,
        height: 10,
        streamOrder: streamOrder++
      });
    }
  }
  items.push(
    { text: "SECTION ONE", x: 40, y: 700, width: 500, height: 12, streamOrder: streamOrder++ },
    { text: "SECTION TWO", x: 40, y: 640, width: 500, height: 12, streamOrder: streamOrder++ }
  );
  for (const [column, x] of [["L", 40], ["R", 350]]) {
    for (let row = 0; row < 3; row += 1) {
      items.push({
        text: column + "B" + (row + 1),
        x,
        y: 620 - row * 24,
        width: 90,
        height: 10,
        streamOrder: streamOrder++
      });
    }
  }
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, [
    "L1", "L2", "L3", "R1", "R2", "R3",
    "SECTION ONE", "L4", "R4", "SECTION TWO",
    "LB1", "LB2", "LB3", "RB1", "RB2", "RB3"
  ]);
});

test("mixed Hindi-English PDF text keeps both scripts in reconstructed lines", () => {
  const items = [
    { text: "राजस्थान", x: 40, y: 700, width: 55, height: 10, streamOrder: 0 },
    { text: "Geography", x: 102, y: 700, width: 65, height: 10, streamOrder: 1 },
    { text: "RAS Pre", x: 174, y: 700, width: 48, height: 10, streamOrder: 2 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["राजस्थान Geography RAS Pre"]);
});

test("clear multi-cell PDF table rows preserve cell boundaries", () => {
  const items = [
    { text: "जिला", x: 40, y: 700, width: 45, height: 10, streamOrder: 0 },
    { text: "क्षेत्रफल", x: 180, y: 700, width: 60, height: 10, streamOrder: 1 },
    { text: "जनसंख्या", x: 360, y: 700, width: 65, height: 10, streamOrder: 2 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["जिला | क्षेत्रफल | जनसंख्या"]);
});

test("aligned two-column PDF table rows preserve cell boundaries", () => {
  const items = [
    { text: "राजस्थान", x: 40, y: 700, width: 55, height: 10, streamOrder: 0 },
    { text: "जयपुर", x: 260, y: 700, width: 40, height: 10, streamOrder: 1 },
    { text: "मध्यप्रदेश", x: 40, y: 680, width: 65, height: 10, streamOrder: 2 },
    { text: "भोपाल", x: 260, y: 680, width: 38, height: 10, streamOrder: 3 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["राजस्थान | जयपुर", "मध्यप्रदेश | भोपाल"]);
});

test("repeated three-column PDF tables retain row-major order", () => {
  const rows = [
    ["राज्य", "राजधानी", "भाषा"],
    ["Rajasthan", "Jaipur", "Hindi"],
    ["Gujarat", "Gandhinagar", "Gujarati"],
    ["Punjab", "Chandigarh", "Punjabi"]
  ];
  const items = rows.flatMap((row, index) => [
    { text: row[0], x: 40, y: 720 - index * 24, width: 70, height: 10, streamOrder: index * 3 },
    { text: row[1], x: 220, y: 720 - index * 24, width: 80, height: 10, streamOrder: index * 3 + 1 },
    { text: row[2], x: 410, y: 720 - index * 24, width: 65, height: 10, streamOrder: index * 3 + 2 }
  ]);
  const result = orderPdfTextItems(items, 600);
  assert.equal(result.columnSplit, null);
  assert.deepEqual(result.lines, rows.map(row => row.join(" | ")));
});

test("three-column table detection does not trigger on two-column article prose", () => {
  const items = [];
  let streamOrder = 0;
  for (const [column, x] of [["L", 40], ["R", 350]]) {
    for (let row = 0; row < 6; row += 1) {
      items.push({ text: column + (row + 1), x, y: 700 - row * 24, width: 80, height: 10, streamOrder: streamOrder++ });
    }
  }
  const result = orderPdfTextItems(items, 600);
  assert.ok(result.columnSplit > 50 && result.columnSplit < 350);
  assert.deepEqual(result.lines, ["L1", "L2", "L3", "L4", "L5", "L6", "R1", "R2", "R3", "R4", "R5", "R6"]);
});

test("dense two-column tables retain row-major order instead of column-major order", () => {
  const rows = [
    ["जिला 1", "जयपुर"],
    ["जिला 2", "जोधपुर"],
    ["जिला 3", "उदयपुर"],
    ["जिला 4", "कोटा"],
    ["जिला 5", "अजमेर"],
    ["जिला 6", "बीकानेर"]
  ];
  const items = rows.flatMap((row, index) => [
    { text: row[0], x: 40, y: 720 - index * 24, width: 60, height: 10, streamOrder: index * 2 },
    { text: row[1], x: 260, y: 720 - index * 24, width: 55, height: 10, streamOrder: index * 2 + 1 }
  ]);
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, rows.map(row => row.join(" | ")));
  assert.equal(result.columnSplit, null);
});

test("a single two-fragment prose line is not mistaken for a table row", () => {
  const items = [
    { text: "राजस्थान की राजधानी", x: 40, y: 700, width: 120, height: 10, streamOrder: 0 },
    { text: "जयपुर है", x: 260, y: 700, width: 55, height: 10, streamOrder: 1 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["राजस्थान की राजधानी जयपुर है"]);
});

test("normal PDF sentence fragments are not mistaken for table cells", () => {
  const items = [
    { text: "राजस्थान", x: 40, y: 700, width: 48, height: 10, streamOrder: 0 },
    { text: "की", x: 94, y: 700, width: 12, height: 10, streamOrder: 1 },
    { text: "जलवायु", x: 112, y: 700, width: 42, height: 10, streamOrder: 2 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["राजस्थान की जलवायु"]);
});

test("single-column PDF text keeps top-to-bottom order without a false gutter", () => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    text: "Line " + (index + 1), x: 55, y: 760 - index * 22, height: 10, streamOrder: index
  }));
  const result = orderPdfTextItems(items, 600);
  assert.equal(result.columnSplit, null);
  assert.deepEqual(result.lines, items.map(item => item.text));
});


test("large 400-page PDFs are covered across non-empty generation batches", () => {
  const pages = Array.from({ length: 400 }, (_, index) => ({
    pdfId: "large", label: "Large PDF", page: index + 1,
    text: ("राजस्थान भूगोल तथ्य और अवधारणाएँ पृष्ठ " + (index + 1) + "। ").repeat(35)
  }));
  const batches = buildCoverageBatches(pages, 20);
  const covered = batches.flatMap(batch => batch.pages.map(page => page.page));
  assert.equal(covered.length, 400);
  assert.deepEqual(covered, pages.map(page => page.page));
  assert.ok(batches.length > 1);
  assert.ok(batches.every(batch => batch.pages.length > 0 && batch.count > 0));
  assert.equal(batches.reduce((sum, batch) => sum + batch.count, 0), 20);
});

test("PDF text item whitespace is normalized within each reconstructed line", () => {
  const items = [
    { text: "राजस्थान   की", x: 20, y: 700, width: 80, height: 10, streamOrder: 0 },
    { text: "  जलवायु", x: 110, y: 700, width: 70, height: 10, streamOrder: 1 }
  ];
  const result = orderPdfTextItems(items, 600);
  assert.deepEqual(result.lines, ["राजस्थान की जलवायु"]);
});

test("OCR replacement updates page quality and chapter structure uses one page record", () => {
  // Regression contract for extraction integration: OCR-recovered page quality
  // is represented as usable, and page-number keyed structure cannot duplicate.
  const nativePages = [{ page: 7, lines: [""] }, { page: 8, lines: ["अध्याय 2 : राजस्थान की जलवायु"] }];
  const ocrPages = [{ page: 7, lines: ["अध्याय 1 : राजस्थान का परिचय और राजस्थान की भौगोलिक स्थिति तथा विस्तार का विस्तृत अध्ययन"] }];
  const byPage = new Map(nativePages.map(page => [page.page, page]));
  for (const page of ocrPages) byPage.set(page.page, page);
  const structure = [...byPage.values()].sort((a, b) => a.page - b.page);
  assert.equal(structure.length, 2);
  assert.deepEqual(structure.map(page => page.page), [7, 8]);
  assert.deepEqual(detectHeadingChapters(structure).map(chapter => chapter.startPage), [7, 8]);
  assert.equal(calculatePageQuality(ocrPages[0].lines.join(" ")).usable, true);
});

test("legacy Hindi font metadata survives cleaned-text quality reconciliation", () => {
  const raw = [{ page: 1, lines: ["काफी लंबा लेकिन गलत legacy font text"] }];
  const cleaned = [{ page: 1, text: "यह साफ दिखने वाला टेक्स्ट पर्याप्त लंबा है और OCR से फिर पढ़ा जाना चाहिए ताकि सही हिंदी मिले।" }];
  const quality = [{ page: 1, usable: false, legacyHindiFont: true, fontNames: ["Kruti Dev 010"] }];
  const reconciled = reconcilePageQuality(raw, cleaned, quality);
  assert.equal(reconciled[0].legacyHindiFont, true);
  assert.equal(reconciled[0].usable, false);
  assert.deepEqual(reconciled[0].fontNames, ["Kruti Dev 010"]);
});

test("legacy Hindi font metadata routes pages to OCR", () => {
  assert.equal(isLegacyHindiFont("Kruti Dev 010"), true);
  assert.equal(isLegacyHindiFont("DevLys 010"), true);
  assert.equal(isLegacyHindiFont("Chanakya"), true);
  assert.equal(isLegacyHindiFont("Noto Sans Devanagari"), false);
  assert.equal(isLegacyHindiFont("Arial"), false);
});

test("page quality exposes genuinely unreadable short native text for review", () => {
  const quality = calculatePageQuality("शीर्षक");
  assert.equal(quality.usable, false);
  assert.equal(quality.readableChars, 4);
});

test("OCR routing quality is based on cleaned text, not removed repeated headers", () => {
  const raw = Array.from({ length: 4 }, (_, index) => ({
    page: index + 1,
    lines: [
      "Springboard Academy Rajasthan Geography",
      "राजस्थान की भौतिक संरचना और जलवायु का विस्तृत अध्ययन तथा महत्वपूर्ण तथ्य " + ["अरावली", "मरुस्थल", "चंबल", "बनास"][index]
    ]
  }));
  const cleaned = cleanPages(raw);
  const rawQuality = raw.map(page => ({
    page: page.page,
    ...calculatePageQuality(page.lines.join(" "))
  }));
  const reconciled = reconcilePageQuality(raw, cleaned, rawQuality);
  assert.equal(reconciled.length, 4);
  assert.ok(reconciled.every(page => page.usable));
  assert.ok(reconciled.every(page => page.rawUsable));
});

test("a page emptied by repeated-header cleanup is routed for OCR", () => {
  const raw = Array.from({ length: 4 }, (_, index) => ({
    page: index + 1,
    lines: ["Springboard Academy Rajasthan Geography"]
  }));
  const cleaned = cleanPages(raw);
  const rawQuality = raw.map(page => ({
    page: page.page,
    ...calculatePageQuality(page.lines.join(" "))
  }));
  const reconciled = reconcilePageQuality(raw, cleaned, rawQuality);
  assert.ok(reconciled.every(page => !page.usable));
  assert.deepEqual(reconciled.map(page => page.page), [1, 2, 3, 4]);
});


test("slow-question threshold labels reflect the configured threshold", () => {
  assert.equal(formatSlowThreshold(45), "45s+");
  assert.equal(formatSlowThreshold(120), "120s+");
  assert.equal(formatSlowThreshold(5), "30s+");
  assert.equal(formatSlowThreshold(7200), "3600s+");
});

test("validated question-level marking is preserved for the CBT player", () => {
  const [question] = validateMcqPayload([{
    question: "Which value is stated in the source?",
    options: [
      { key: "A", text: "10" },
      { key: "B", text: "20" },
      { key: "C", text: "30" },
      { key: "D", text: "40" }
    ],
    answer: "B",
    marking: { correct: 2, wrong: -0.5 },
    sourcePage: "4",
    snippet: "The source states that the measured value is twenty units."
  }]);
  assert.deepEqual(question.marking, { correct: 2, wrong: -0.5 });
});


test("saved attempt normalization drops malformed analytics array entries", () => {
  const record = normalizeAttemptRecord({
    totalQuestions: 2,
    topicBreakdown: [null, "bad", { topic: "Geography", accuracy: 50 }],
    questionReview: [null, false, { qNo: 1, status: "wrong" }]
  });
  assert.deepEqual(record.topicBreakdown, [{ topic: "Geography", accuracy: 50 }]);
  assert.deepEqual(record.questionReview, [{ qNo: 1, status: "wrong" }]);
});


test("repeated body text is preserved while repeated page-edge headers are removed", () => {
  const raw = Array.from({ length: 4 }, (_, index) => ({
    page: index + 1,
    lines: [
      "Springboard Academy Rajasthan Geography",
      "अध्याय " + (index + 1) + " राजस्थान का परिचय",
      "प्रस्तावना की अलग जानकारी",
      "राजस्थान का क्षेत्रफल और विस्तार महत्वपूर्ण तथ्य",
      "राजस्थान का क्षेत्रफल और विस्तार महत्वपूर्ण तथ्य",
      "इस अध्याय की मुख्य व्याख्या और उदाहरण",
      "निष्कर्ष और संदर्भ सामग्री",
      "Springboard Academy Rajasthan Geography"
    ]
  }));
  const cleaned = cleanPages(raw);
  assert.equal(cleaned.length, 4);
  assert.ok(cleaned.every(page => page.text.includes("राजस्थान का क्षेत्रफल और विस्तार महत्वपूर्ण तथ्य")));
  assert.ok(cleaned.every(page => !page.text.includes("Springboard Academy Rajasthan Geography")));
});
