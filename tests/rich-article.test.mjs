import test from "node:test";
import assert from "node:assert/strict";
import { decodeRichArticle, encodeEditorRichArticle, normalizeRichArticle, renderRichArticleHtml, renderRichArticleText, richArticleHasText } from "../src/modules/orders/rich-article.ts";

test("rich article keeps supported formatting and safe links in canonical HTML output", () => {
  const article = JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [
      { type: "text", text: "Read " },
      { type: "text", text: "our guide", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.test/guide?a=1&b=2" } }] },
    ] }],
  });
  const normalized = normalizeRichArticle(article, false);
  assert.equal(decodeRichArticle(normalized).content[0].content[1].text, "our guide");
  assert.match(renderRichArticleHtml(normalized), /<a href="https:\/\/example\.test\/guide\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"><strong>our guide<\/strong><\/a>/);
  assert.match(renderRichArticleText(normalized), /our guide \(https:\/\/example\.test\/guide\?a=1&b=2\)/);
});

test("article text is escaped, legacy text stays plain, and unsafe or unknown markup is rejected", () => {
  const legacy = normalizeRichArticle("<script>alert(1)</script>", false);
  assert.match(renderRichArticleHtml(legacy), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const braceLegacy = normalizeRichArticle("{Introduction}", false);
  assert.equal(renderRichArticleText(braceLegacy), "{Introduction}");
  const unsafeLink = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "bad", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }] }] });
  assert.throws(() => normalizeRichArticle(unsafeLink, false), /HTTP or HTTPS/);
  const unknownNode = JSON.stringify({ type: "doc", content: [{ type: "script", attrs: { src: "https://example.test/x.js" }, content: [] }] });
  assert.throws(() => normalizeRichArticle(unknownNode, false), /Invalid article structure/);
  const topLevelText = JSON.stringify({ type: "doc", content: [{ type: "text", text: "orphan" }] });
  assert.throws(() => normalizeRichArticle(topLevelText, false), /Invalid article structure/);
  const emptyParagraph = normalizeRichArticle(JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }), true);
  assert.deepEqual(decodeRichArticle(emptyParagraph).content, [{ type: "paragraph", content: [] }]);
  assert.throws(() => normalizeRichArticle("   ", false), /Enter an article/);
});

test("editor output keeps heading one and strips extension-only or unsafe pasted link attributes", () => {
  const encoded = encodeEditorRichArticle({ type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Skills" }] },
    { type: "paragraph", content: [{ type: "text", text: "Safe link", marks: [{ type: "link", attrs: { href: "https://example.test/?a=1&b=2", target: "_blank", rel: "noopener noreferrer", class: "copied-link" } }] }] },
    { type: "paragraph", content: [{ type: "text", text: "Unsafe link stays readable", marks: [{ type: "link", attrs: { href: "javascript:alert(1)", target: "_blank" } }] }] },
  ] }, false);
  const document = decodeRichArticle(encoded);
  assert.equal(document.content[0].attrs.level, 1);
  assert.deepEqual(document.content[1].content[0].marks, [{ type: "link", attrs: { href: "https://example.test/?a=1&b=2" } }]);
  assert.equal(document.content[2].content[0].marks, undefined);
  assert.match(renderRichArticleHtml(encoded), /<h1>Skills<\/h1>/);
  assert.equal(richArticleHasText('{"type":"doc","content":[{"type":"wat"}]}'), false);
});

test("editor output rejects deeply nested formatting instead of saving a truncated document", () => {
  let nested = { type: "paragraph", content: [{ type: "text", text: "Keep this text" }] };
  for (let level = 0; level < 14; level += 1) nested = { type: "bulletList", content: [{ type: "listItem", content: [nested] }] };
  assert.throws(() => encodeEditorRichArticle({ type: "doc", content: [nested] }, true), /nested too deeply/);
});
