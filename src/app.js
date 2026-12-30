async function startTestFlow() {
  const apiKey = cache.getByokKey();
  const targetCount = packSize === "mock" ? 120 : 15;

  if (!apiKey) {
    byokSheet?.classList.add("open");
    return;
  }

  const hasExtractedText = pdfs.some(
    (p) => Array.isArray(p.extractedPages) && p.extractedPages.length > 0
  );
  if (!hasExtractedText) {
    window.alert("PDF से टेक्स्ट नहीं निकल पाया। कृपया PDF दोबारा अपलोड करें।");
    return;
  }

  const res = await generateMockQuestions({ exam, mode, count: targetCount, pdfs, apiKey });
  if (!res.ok) {
    window.alert(res.message || "AI से सवाल नहीं बन पाए।");
    return;
  }

  session = createTestSession(res.questions);
  session.elapsedSec = 0;
  session.questionSec = 0;
  renderPlayerQuestion();
  startPlayerTimer();
  router.openPlayer();
}
