export type RichArticleMark =
  | { type: "bold" }
  | { type: "italic" }
  | { type: "underline" }
  | { type: "strike" }
  | { type: "link"; attrs: { href: string } };

export type RichArticleNode = {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: RichArticleMark[];
  content?: RichArticleNode[];
};

export type RichArticleDocument = { type: "doc"; content: RichArticleNode[] };

export const RICH_ARTICLE_TEXT_LIMIT = 20_000;
export const RICH_ARTICLE_STORAGE_LIMIT = 100_000;
const RICH_ARTICLE_NODE_LIMIT = 10_000;
const RICH_ARTICLE_DEPTH_LIMIT = 12;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function isSafeArticleUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || CONTROL.test(value) || /[\u0000-\u0020]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function validateNode(value: unknown, state: { count: number; text: number }, depth: number): RichArticleNode {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > RICH_ARTICLE_DEPTH_LIMIT) throw new Error("Invalid article document");
  state.count += 1;
  if (state.count > RICH_ARTICLE_NODE_LIMIT) throw new Error("Article has too much formatting");
  const node = value as Record<string, unknown>;
  const type = node.type;
  if (typeof type !== "string") throw new Error("Invalid article document");

  if (type === "text") {
    if (!exactKeys(node, ["type", "text", "marks"]) || typeof node.text !== "string" || CONTROL.test(node.text)) throw new Error("Invalid article text");
    state.text += node.text.length;
    if (state.text > RICH_ARTICLE_TEXT_LIMIT) throw new Error("Article is too long");
    const marks = node.marks === undefined ? undefined : validateMarks(node.marks);
    return { type, text: node.text, ...(marks?.length ? { marks } : {}) };
  }

  const isHeading = type === "heading";
  const isLeaf = type === "hardBreak";
  const isContainer = ["doc", "paragraph", "bulletList", "orderedList", "listItem", "blockquote"].includes(type);
  if (!isHeading && !isLeaf && !isContainer) throw new Error("Unsupported article formatting");
  const isOrderedList = type === "orderedList";
  const allowedNodeKeys = isHeading || isOrderedList ? ["type", "attrs", "content"] : isLeaf ? ["type"] : ["type", "content"];
  if (!exactKeys(node, allowedNodeKeys)) throw new Error("Invalid article formatting");
  if (isHeading && (!node.attrs || typeof node.attrs !== "object" || Array.isArray(node.attrs) || !exactKeys(node.attrs as Record<string, unknown>, ["level"]) || ![1, 2, 3].includes((node.attrs as Record<string, unknown>).level as number))) throw new Error("Invalid heading level");
  if (isOrderedList && (!node.attrs || typeof node.attrs !== "object" || Array.isArray(node.attrs) || !exactKeys(node.attrs as Record<string, unknown>, ["start", "type"]) || !Number.isSafeInteger((node.attrs as Record<string, unknown>).start) || Number((node.attrs as Record<string, unknown>).start) < 1 || Number((node.attrs as Record<string, unknown>).start) > 10_000 || ![null, "1", "a", "A", "i", "I"].includes((node.attrs as Record<string, unknown>).type as string | null))) throw new Error("Invalid ordered list");
  if (isLeaf) return { type };
  const rawContent = node.content ?? (type === "paragraph" || type === "heading" ? [] : undefined);
  if (!Array.isArray(rawContent)) throw new Error("Invalid article document");
  const content = rawContent.map((child) => validateNode(child, state, depth + 1));
  const childTypes = new Set(content.map((child) => child.type));
  if ((type === "doc" && content.some((child) => !["paragraph", "heading", "bulletList", "orderedList", "blockquote"].includes(child.type))) ||
      ((type === "paragraph" || type === "heading") && content.some((child) => !["text", "hardBreak"].includes(child.type))) ||
      ((type === "bulletList" || type === "orderedList") && content.some((child) => child.type !== "listItem")) ||
      ((type === "listItem" || type === "blockquote") && content.some((child) => !["paragraph", "heading", "bulletList", "orderedList", "blockquote"].includes(child.type))) ||
      ((type === "doc" || type === "paragraph" || type === "heading") && childTypes.has("listItem"))) throw new Error("Invalid article structure");
  return { type, ...(isHeading ? { attrs: { level: (node.attrs as Record<string, unknown>).level } } : isOrderedList ? { attrs: { start: (node.attrs as Record<string, unknown>).start, type: (node.attrs as Record<string, unknown>).type } } : {}), content };
}

function validateMarks(value: unknown): RichArticleMark[] {
  if (!Array.isArray(value) || value.length > 5) throw new Error("Invalid article formatting");
  const allowed = new Set(["bold", "italic", "underline", "strike", "link"]);
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid article formatting");
    const mark = raw as Record<string, unknown>;
    if (typeof mark.type !== "string" || !allowed.has(mark.type) || seen.has(mark.type)) throw new Error("Unsupported article formatting");
    seen.add(mark.type);
    if (mark.type === "link") {
      if (!exactKeys(mark, ["type", "attrs"]) || !mark.attrs || typeof mark.attrs !== "object" || Array.isArray(mark.attrs)) throw new Error("Invalid article link");
      const attrs = mark.attrs as Record<string, unknown>;
      if (!exactKeys(attrs, ["href"]) || !isSafeArticleUrl(attrs.href)) throw new Error("Article links must use a valid HTTP or HTTPS URL");
      return { type: "link", attrs: { href: attrs.href } };
    }
    if (!exactKeys(mark, ["type"])) throw new Error("Invalid article formatting");
    return { type: mark.type } as RichArticleMark;
  });
}

export function validateRichArticleDocument(value: unknown, allowEmpty = false): RichArticleDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Enter an article");
  const root = value as Record<string, unknown>;
  if (!exactKeys(root, ["type", "content"]) || root.type !== "doc" || !Array.isArray(root.content)) throw new Error("Invalid article document");
  if (root.content.some((node) => !node || typeof node !== "object" || !["paragraph", "heading", "bulletList", "orderedList", "blockquote"].includes((node as Record<string, unknown>).type as string))) throw new Error("Invalid article structure");
  const state = { count: 0, text: 0 };
  const document = { type: "doc", content: root.content.map((node) => validateNode(node, state, 1)) } as RichArticleDocument;
  if (!allowEmpty && !hasNonWhitespaceText(document.content)) throw new Error("Enter an article");
  return document;
}

function hasNonWhitespaceText(nodes: RichArticleNode[]): boolean {
  return nodes.some((node) => node.type === "text" ? Boolean(node.text?.trim()) : hasNonWhitespaceText(node.content ?? []));
}

export function encodeRichArticle(document: unknown, allowEmpty = false): string {
  return JSON.stringify(validateRichArticleDocument(document, allowEmpty));
}

/** Project Tiptap's schema-shaped output into the smaller persisted article schema. */
export function encodeEditorRichArticle(value: unknown, allowEmpty = false): string {
  const projectNode = (input: unknown, depth = 0): RichArticleNode | null => {
    if (depth > RICH_ARTICLE_DEPTH_LIMIT) throw new Error("Article formatting is nested too deeply");
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const node = input as Record<string, unknown>;
    if (node.type === "text" && typeof node.text === "string") {
      const marks: RichArticleMark[] = [];
      if (Array.isArray(node.marks)) for (const raw of node.marks) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const mark = raw as Record<string, unknown>;
        if (["bold", "italic", "underline", "strike"].includes(String(mark.type))) marks.push({ type: mark.type as "bold" | "italic" | "underline" | "strike" });
        else if (mark.type === "link" && mark.attrs && typeof mark.attrs === "object" && !Array.isArray(mark.attrs)) {
          const href = (mark.attrs as Record<string, unknown>).href;
          if (isSafeArticleUrl(href)) marks.push({ type: "link", attrs: { href } });
        }
      }
      return { type: "text", text: node.text, ...(marks.length ? { marks: marks.slice(0, 5) } : {}) };
    }
    if (["hardBreak"].includes(String(node.type))) return { type: "hardBreak" };
    const containers = new Set(["doc", "paragraph", "heading", "bulletList", "orderedList", "listItem", "blockquote"]);
    if (!containers.has(String(node.type)) || !Array.isArray(node.content)) return null;
    const type = String(node.type);
    const content = node.content.map((child) => projectNode(child, depth + 1)).filter((child): child is RichArticleNode => child !== null);
    if (type === "heading") {
      const level = (node.attrs as Record<string, unknown> | undefined)?.level;
      return { type, attrs: { level: [1, 2, 3].includes(Number(level)) ? Number(level) : 3 }, content };
    }
    if (type === "orderedList") {
      const attrs = node.attrs as Record<string, unknown> | undefined;
      const startValue = Number(attrs?.start ?? 1);
      const start = Number.isSafeInteger(startValue) && startValue > 0 && startValue <= 10_000 ? startValue : 1;
      const listType = [null, "1", "a", "A", "i", "I"].includes(attrs?.type as string | null) ? attrs?.type as string | null : "1";
      return { type, attrs: { start, type: listType }, content };
    }
    return { type, content };
  };
  return encodeRichArticle(projectNode(value), allowEmpty);
}

function legacyPlainTextDocument(value: string): RichArticleDocument {
  if (value.length > RICH_ARTICLE_TEXT_LIMIT || CONTROL.test(value)) throw new Error("Article is too long or contains unsupported characters");
  const paragraphs = value.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((paragraph) => ({
    type: "paragraph",
    content: paragraph.split("\n").flatMap((line, index) => index ? [{ type: "hardBreak" }, ...(line ? [{ type: "text", text: line }] : [])] : line ? [{ type: "text", text: line }] : []),
  }));
  return { type: "doc", content: paragraphs.length ? paragraphs : [{ type: "paragraph", content: [] }] };
}

export function decodeRichArticle(value: string | null | undefined, allowEmpty = true): RichArticleDocument {
  if (!value) return { type: "doc", content: [{ type: "paragraph", content: [] }] };
  if (value.length > RICH_ARTICLE_STORAGE_LIMIT) throw new Error("Article is too long");
  const decodeLegacyText = () => {
    const document = legacyPlainTextDocument(value);
    if (!allowEmpty && !hasNonWhitespaceText(document.content)) throw new Error("Enter an article");
    return document;
  };
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    return decodeLegacyText();
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || (decoded as Record<string, unknown>).type !== "doc") {
    // Older orders contain plain text, even when it begins with JSON-like punctuation.
    return decodeLegacyText();
  }
  return validateRichArticleDocument(decoded, allowEmpty);
}

export function normalizeRichArticle(value: unknown, allowEmpty = true): string {
  if (typeof value !== "string" || value.length > RICH_ARTICLE_STORAGE_LIMIT) throw new Error("Invalid article");
  const document = decodeRichArticle(value, allowEmpty);
  const encoded = JSON.stringify(document);
  if (encoded.length > RICH_ARTICLE_STORAGE_LIMIT) throw new Error("Article formatting is too large");
  return encoded;
}

export function richArticleHasText(value: string): boolean {
  try {
    const doc = decodeRichArticle(value, true);
    const read = (nodes: RichArticleNode[]): string => nodes.map((node) => node.text ?? read(node.content ?? [])).join("");
    return read(doc.content).trim().length > 0;
  } catch {
    try {
      const decoded: unknown = JSON.parse(value);
      if (decoded && typeof decoded === "object" && !Array.isArray(decoded) && (decoded as Record<string, unknown>).type === "doc") return false;
    } catch { /* Existing plain-text articles may contain JSON-like prose. */ }
    return Boolean(value.trim());
  }
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function renderInlineHtml(node: RichArticleNode): string {
  if (node.type === "hardBreak") return "<br>";
  if (node.type !== "text") return (node.content ?? []).map(renderInlineHtml).join("");
  let output = escapeHtml(node.text ?? "");
  for (const mark of node.marks ?? []) {
    if (mark.type === "bold") output = `<strong>${output}</strong>`;
    else if (mark.type === "italic") output = `<em>${output}</em>`;
    else if (mark.type === "underline") output = `<u>${output}</u>`;
    else if (mark.type === "strike") output = `<s>${output}</s>`;
    else if (mark.type === "link") output = `<a href="${escapeHtml(mark.attrs.href)}" target="_blank" rel="noopener noreferrer">${output}</a>`;
  }
  return output;
}

export function renderRichArticleHtml(value: string): string {
  const document = decodeRichArticle(value);
  const renderBlock = (node: RichArticleNode): string => {
    const children = (node.content ?? []).map(renderInlineHtml).join("");
    if (node.type === "heading") return `<h${node.attrs?.level}>${children}</h${node.attrs?.level}>`;
    if (node.type === "bulletList" || node.type === "orderedList") {
      const tag = node.type === "bulletList" ? "ul" : "ol";
      const attrs = node.type === "orderedList" ? ` start="${node.attrs?.start}"${node.attrs?.type ? ` type="${node.attrs.type}"` : ""}` : "";
      return `<${tag}${attrs}>${(node.content ?? []).map((item) => `<li>${(item.content ?? []).map(renderBlock).join("")}</li>`).join("")}</${tag}>`;
    }
    if (node.type === "blockquote") return `<blockquote>${(node.content ?? []).map(renderBlock).join("")}</blockquote>`;
    return `<p>${children}</p>`;
  };
  return document.content.map(renderBlock).join("\n");
}

export function renderRichArticleText(value: string): string {
  const document = decodeRichArticle(value);
  const inline = (nodes: RichArticleNode[]): string => nodes.map((node) => {
    if (node.type === "hardBreak") return "\n";
    if (node.type !== "text") return inline(node.content ?? []);
    const text = node.text ?? "";
    const link = node.marks?.find((mark) => mark.type === "link");
    return link ? `${text} (${link.attrs.href})` : text;
  }).join("");
  const block = (node: RichArticleNode, depth = 0): string => {
    if (node.type === "paragraph") return inline(node.content ?? []);
    if (node.type === "heading") return inline(node.content ?? []);
    if (node.type === "blockquote") return (node.content ?? []).map((child) => block(child, depth + 1)).join("\n").split("\n").map((line) => `${"> ".repeat(depth + 1)}${line}`).join("\n");
    if (node.type === "bulletList" || node.type === "orderedList") return (node.content ?? []).map((item, index) => {
      const marker = node.type === "bulletList" ? "- " : `${Number(node.attrs?.start ?? 1) + index}. `;
      const parts = (item.content ?? []).map((child) => block(child, depth + 1));
      return `${"  ".repeat(depth)}${marker}${parts.join(`\n${"  ".repeat(depth + 1)}`)}`;
    }).join("\n");
    return (node.content ?? []).map((child) => block(child, depth)).join("\n\n");
  };
  return document.content.map((node) => block(node)).join("\n\n");
}
