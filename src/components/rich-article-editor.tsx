"use client";

import { useEffect, useId, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { decodeRichArticle, encodeEditorRichArticle, isSafeArticleUrl, normalizeRichArticle, RICH_ARTICLE_STORAGE_LIMIT, RICH_ARTICLE_TEXT_LIMIT } from "@/modules/orders/rich-article";
import styles from "./rich-article-editor.module.css";

type Props = { value: string; onChange: (value: string) => void; onValidityChange?: (valid: boolean) => void; disabled?: boolean; label?: string };
const SafeLink = Link.extend({
  addAttributes() { return { href: { default: null } }; },
});

export function RichArticleEditor({ value, onChange, onValidityChange, disabled = false, label = "Article" }: Props) {
  const [hoveredLink, setHoveredLink] = useState("");
  const [linkEditorOpen, setLinkEditorOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [editingExistingLink, setEditingExistingLink] = useState(false);
  const linkSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const rejectedPasteRef = useRef(false);
  const editorId = useId().replaceAll(":", "");
  const helpId = `${editorId}-help`;
  const errorId = `${editorId}-error`;
  const [initialState] = useState(() => {
    try { return { document: decodeRichArticle(value), error: "" }; }
    catch { return { document: decodeRichArticle("", true), error: "This article could not be loaded safely. Paste the original content again to replace it." }; }
  });
  const [initial] = useState(initialState.document);
  const [error, setError] = useState(initialState.error);
  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [StarterKit.configure({
      code: false,
      codeBlock: false,
      heading: { levels: [1, 2, 3] },
      horizontalRule: false,
      link: false,
    }), SafeLink.configure({ openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: (url) => isSafeArticleUrl(url) })],
    content: initial,
    editorProps: {
      attributes: {
        class: styles.content,
        role: "textbox",
        "aria-label": label,
        "aria-multiline": "true",
        "aria-describedby": `${helpId} ${errorId}`,
      },
      transformPastedHTML: (html) => {
        rejectedPasteRef.current = false;
        return sanitizePastedArticleHtml(html, setError, () => { rejectedPasteRef.current = true; });
      },
      handlePaste: () => {
        const rejected = rejectedPasteRef.current;
        rejectedPasteRef.current = false;
        return rejected;
      },
    },
    onUpdate: ({ editor: current }) => {
      try {
        const next = encodeEditorRichArticle(current.getJSON(), true);
        if (current.getText().length > RICH_ARTICLE_TEXT_LIMIT) {
          setError(`Article text must be ${RICH_ARTICLE_TEXT_LIMIT.toLocaleString()} characters or fewer.`);
          onValidityChange?.(false);
          return;
        }
        if (next.length > RICH_ARTICLE_STORAGE_LIMIT) {
          setError(`Formatted article must be ${RICH_ARTICLE_STORAGE_LIMIT.toLocaleString()} characters or fewer.`);
          onValidityChange?.(false);
          return;
        }
        setError("");
        onChange(next);
        onValidityChange?.(true);
      } catch {
        setError("This edit could not be saved safely. Your previous draft is still saved; remove the last change and try again.");
        onValidityChange?.(false);
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    try {
      const next = normalizeRichArticle(value, true);
      const current = encodeEditorRichArticle(editor.getJSON(), true);
      if (current !== next) editor.commands.setContent(JSON.parse(next), { emitUpdate: false });
    } catch { /* The current safe document remains visible until the customer replaces it. */ }
  }, [editor, value]);

  useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled]);

  function openLinkEditor() {
    if (!editor) return;
    linkSelectionRef.current = { from: editor.state.selection.from, to: editor.state.selection.to };
    const current = editor.getAttributes("link").href as string | undefined;
    setLinkDraft(current ?? "https://");
    setEditingExistingLink(Boolean(current));
    setLinkEditorOpen(true);
    setError("");
  }

  function applyLink() {
    if (!editor) return;
    const href = linkDraft.trim();
    if (!isSafeArticleUrl(href)) {
      setError("Use a complete HTTP or HTTPS link without a username or password.");
      return;
    }
    const command = editor.chain().focus();
    if (linkSelectionRef.current) command.setTextSelection(linkSelectionRef.current);
    command.extendMarkRange("link").setLink({ href }).run();
    setError("");
    setLinkEditorOpen(false);
    linkSelectionRef.current = null;
  }

  function removeLink() {
    if (!editor) return;
    const command = editor.chain().focus();
    if (linkSelectionRef.current) command.setTextSelection(linkSelectionRef.current);
    command.extendMarkRange("link").unsetLink().run();
    setLinkEditorOpen(false);
    setEditingExistingLink(false);
    linkSelectionRef.current = null;
    setError("");
  }

  function cancelLinkEditor() {
    if (editor && linkSelectionRef.current) editor.chain().focus().setTextSelection(linkSelectionRef.current).run();
    setLinkEditorOpen(false);
    linkSelectionRef.current = null;
  }

  function showHoveredLink(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target;
    const anchor = target instanceof Element ? target.closest("a") : null;
    setHoveredLink(anchor && event.currentTarget.contains(anchor) ? anchor.getAttribute("href") ?? "" : "");
  }

  if (!editor) return <div className={styles.loading} role="status">Loading article editor…</div>;

  return <div className={styles.editor}>
    <div className={styles.toolbar} role="group" aria-label="Article formatting">
      <button type="button" aria-label="Bold" aria-pressed={editor.isActive("bold")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleBold().run()}><strong>B</strong></button>
      <button type="button" aria-label="Italic" aria-pressed={editor.isActive("italic")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleItalic().run()}><em>I</em></button>
      <button type="button" aria-label="Underline" aria-pressed={editor.isActive("underline")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>U</u></button>
      <button type="button" aria-label="Strikethrough" aria-pressed={editor.isActive("strike")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleStrike().run()}><s>S</s></button>
      <span className={styles.separator} aria-hidden="true" />
      <button type="button" aria-label="Heading 1" aria-pressed={editor.isActive("heading", { level: 1 })} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}>H1</button>
      <button type="button" aria-label="Heading 2" aria-pressed={editor.isActive("heading", { level: 2 })} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>
      <button type="button" aria-label="Heading 3" aria-pressed={editor.isActive("heading", { level: 3 })} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>H3</button>
      <button type="button" aria-label="Bulleted list" aria-pressed={editor.isActive("bulletList")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleBulletList().run()}>• List</button>
      <button type="button" aria-label="Numbered list" aria-pressed={editor.isActive("orderedList")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1. List</button>
      <button type="button" aria-label={editor.isActive("link") ? "Edit link" : "Add link"} aria-pressed={editor.isActive("link")} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={openLinkEditor}>Link</button>
      <button type="button" className={styles.clear} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>Clear formatting</button>
    </div>
    {linkEditorOpen && <div className={styles.linkEditor} role="group" aria-label="Edit article link">
      <label>Link address<input type="url" autoFocus value={linkDraft} onChange={(event) => setLinkDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); applyLink(); } if (event.key === "Escape") { event.preventDefault(); cancelLinkEditor(); } }} placeholder="https://example.com" /></label>
      <button type="button" onClick={applyLink}>Save link</button>
      {editingExistingLink && <button type="button" className={styles.removeLink} onClick={removeLink}>Remove link</button>}
      <button type="button" className={styles.cancelLink} onClick={cancelLinkEditor}>Cancel</button>
    </div>}
    <div onMouseOver={showHoveredLink} onMouseLeave={() => setHoveredLink("")}>
      <EditorContent editor={editor} />
    </div>
    <div className={styles.footer}>
      <p id={helpId}>Paste from Word or Google Docs. Headings, emphasis, lists, and HTTP/HTTPS links are kept; unsupported formatting and embedded objects are removed.</p>
      <span>{editor.getText().length.toLocaleString()} / {RICH_ARTICLE_TEXT_LIMIT.toLocaleString()}</span>
    </div>
    {hoveredLink && <p className={styles.linkPreview} role="status">Link: {hoveredLink}</p>}
    <p id={errorId} className={styles.error} role={error ? "alert" : undefined}>{error}</p>
  </div>;
}

function sanitizePastedArticleHtml(html: string, reportError: (message: string) => void, rejectPaste: () => void): string {
  if (html.length > RICH_ARTICLE_STORAGE_LIMIT * 8) {
    rejectPaste();
    reportError("This pasted section is too large. Copy a smaller part of the article and paste it again.");
    return "";
  }
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const pendingNodes: Array<{ node: Node; depth: number }> = Array.from(parsed.body.childNodes, (node) => ({ node, depth: 1 }));
  let nodeCount = 0;
  while (pendingNodes.length) {
    const { node, depth } = pendingNodes.pop()!;
    nodeCount += 1;
    if (nodeCount > 50_000 || depth > 64) {
      rejectPaste();
      reportError("This pasted section is too deeply nested or complex to edit safely. Copy a smaller, simpler section and paste it again.");
      return "";
    }
    for (const child of Array.from(node.childNodes)) pendingNodes.push({ node: child, depth: depth + 1 });
  }
  const blocked = new Set(["script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "template", "form", "input", "button", "select", "textarea", "video", "audio", "source", "img", "picture", "link", "meta", "base"]);
  let removedUnsafeLink = false;
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
  const styledMarks = (element: Element, content: string) => {
    const style = (element.getAttribute("style") ?? "").toLowerCase();
    const marks = [
      /(?:^|;)\s*font-weight\s*:\s*(?:[6-9]00|bold|bolder)\b/.test(style) ? "strong" : "",
      /(?:^|;)\s*font-style\s*:\s*italic\b/.test(style) ? "em" : "",
      /(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bunderline\b/.test(style) ? "u" : "",
      /(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bline-through\b/.test(style) ? "s" : "",
    ].filter(Boolean);
    return marks.reduceRight((result, tag) => `<${tag}>${result}</${tag}>`, content);
  };
  const serialize = (node: Node, stripMarker?: { value: boolean }): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      const safeText = stripMarker?.value ? text.replace(/^\s*(?:[•●▪◦‣]|\d+[.)]|[A-Za-z][.)])\s*/, "") : text;
      if (safeText !== text && stripMarker) stripMarker.value = false;
      return escape(safeText);
    }
    if (!(node instanceof Element)) return "";
    const name = node.tagName.toLowerCase();
    if (blocked.has(name)) return "";
    const children = () => serializeChildren(node);
    if (name === "br") return "<br>";
    if (name === "a") {
      const href = node.getAttribute("href");
      const content = children();
      if (!isSafeArticleUrl(href)) {
        removedUnsafeLink = true;
        return content;
      }
      return `<a href="${escape(href)}">${content}</a>`;
    }
    if (["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote"].includes(name)) {
      const wordHeading = name === "p" ? (node.getAttribute("class") ?? "").match(/\bMsoHeading([1-3])\b/i)?.[1] : null;
      const titleHeading = name === "p" && /\bMsoTitle\b/i.test(node.getAttribute("class") ?? "");
      const tag = wordHeading ? `h${wordHeading}` : titleHeading ? "h1" : name === "h4" || name === "h5" || name === "h6" ? "h3" : name;
      const content = children();
      if (tag === "ol") {
        const startNumber = Number(node.getAttribute("start") ?? 1);
        const start = Number.isSafeInteger(startNumber) && startNumber > 0 && startNumber <= 10_000 ? startNumber : 1;
        const listType = ["1", "a", "A", "i", "I"].includes(node.getAttribute("type") ?? "") ? node.getAttribute("type")! : "1";
        return `<ol start="${start}" type="${listType}">${content}</ol>`;
      }
      const inlineContent = name === "p" || name.startsWith("h") ? styledMarks(node, content) : content;
      return `<${tag}>${inlineContent}</${tag}>`;
    }
    if (name === "b" || name === "strong") return `<strong>${children()}</strong>`;
    if (name === "i" || name === "em") return `<em>${children()}</em>`;
    if (name === "u") return `<u>${children()}</u>`;
    if (["s", "del", "strike"].includes(name)) return `<s>${children()}</s>`;
    const content = children();
    return name === "span" || name === "font" ? styledMarks(node, content) : content;
  };
  function serializeChildren(parent: ParentNode): string {
    const nodes = Array.from(parent.childNodes);
    let output = "";
    for (let index = 0; index < nodes.length;) {
      const current = nodes[index];
      const isWordList = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.tagName.toLowerCase() === "p" && /MsoListParagraph|mso-list\s*:/i.test(`${node.className} ${node.getAttribute("style") ?? ""}`);
      if (isWordList(current)) {
        type WordList = { tag: "ol" | "ul"; listType: "1" | "a" | "A" | "i" | "I"; start: number; items: Array<{ content: string; nested: WordList[] }> };
        const roots: WordList[] = [];
        const path: Array<{ list: WordList; item: WordList["items"][number] }> = [];
        const getListTag = (node: HTMLElement): WordList["tag"] => /^[0-9]+[.)]|^[A-Za-z][.)]/i.test((node.textContent ?? "").trim()) ? "ol" : "ul";
        const getListType = (node: HTMLElement): WordList["listType"] => {
          const marker = (node.textContent ?? "").trim().match(/^([A-Za-z]+)[.)]/)?.[1] ?? "";
          if (!marker) return "1";
          if (/^[ivxlcdm]+$/i.test(marker)) return marker === marker.toUpperCase() ? "I" : "i";
          if (/^[A-Za-z]$/.test(marker)) return marker === marker.toUpperCase() ? "A" : "a";
          return "1";
        };
        const getListStart = (node: HTMLElement) => {
          const marker = (node.textContent ?? "").trim().match(/^(\d+)[.)]/)?.[1];
          const start = Number(marker ?? 1);
          return Number.isSafeInteger(start) && start > 0 && start <= 10_000 ? start : 1;
        };
        const getListLevel = (node: HTMLElement) => {
          const listStyle = node.getAttribute("style") ?? "";
          const wordLevel = listStyle.match(/mso-list\s*:[^;]*?\blevel\s*(\d+)/i)?.[1];
          if (wordLevel) return Math.max(0, Number(wordLevel) - 1);
          const margin = listStyle.match(/margin-left\s*:\s*([\d.]+)\s*(pt|px|in)/i);
          if (!margin) return 0;
          const amount = Number(margin[1]) * (margin[2].toLowerCase() === "in" ? 72 : margin[2].toLowerCase() === "px" ? 0.75 : 1);
          return Math.max(0, Math.min(8, Math.round((amount - 36) / 36)));
        };
        while (index < nodes.length) {
          const candidate = nodes[index];
          if (!isWordList(candidate)) break;
          const tag = getListTag(candidate);
          const level = Math.min(getListLevel(candidate), path.length);
          const listType = tag === "ol" ? getListType(candidate) : "1";
          if (level < path.length) path.length = level;
          const siblings = level === 0 ? roots : path[level - 1]?.item.nested;
          if (!siblings) break;
          let list = siblings.at(-1);
          if (!list || list.tag !== tag || list.listType !== listType) {
            list = { tag, listType, start: getListStart(candidate), items: [] };
            siblings.push(list);
          }
          const marker = { value: /^[0-9]+[.)]|^[A-Za-z][.)]|^[•●▪◦‣]/i.test((candidate.textContent ?? "").trim()) };
          const item = { content: Array.from(candidate.childNodes).map((child) => serialize(child, marker)).join(""), nested: [] };
          list.items.push(item);
          path[level] = { list, item };
          path.length = level + 1;
          index += 1;
        }
        const renderList = (list: WordList): string => `<${list.tag}${list.tag === "ol" ? ` start="${list.start}" type="${list.listType}"` : ""}>${list.items.map((item) => `<li>${item.content}${item.nested.map(renderList).join("")}</li>`).join("")}</${list.tag}>`;
        output += roots.map(renderList).join("");
      } else {
        output += serialize(current);
        index += 1;
      }
    }
    return output;
  }
  const output = serializeChildren(parsed.body);
  reportError(removedUnsafeLink ? "Some pasted links were removed because they did not use a safe HTTP or HTTPS address." : "");
  return output;
}
