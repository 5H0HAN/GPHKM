"use client";

import { useEffect, useId, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { decodeRichArticle, encodeRichArticle, isSafeArticleUrl, normalizeRichArticle, RICH_ARTICLE_STORAGE_LIMIT, RICH_ARTICLE_TEXT_LIMIT } from "@/modules/orders/rich-article";
import styles from "./rich-article-editor.module.css";

type Props = { value: string; onChange: (value: string) => void; onValidityChange?: (valid: boolean) => void; disabled?: boolean; label?: string };
const SafeLink = Link.extend({
  addAttributes() { return { href: { default: null } }; },
});

export function RichArticleEditor({ value, onChange, onValidityChange, disabled = false, label = "Article" }: Props) {
  const [error, setError] = useState("");
  const editorId = useId().replaceAll(":", "");
  const helpId = `${editorId}-help`;
  const errorId = `${editorId}-error`;
  const [initial] = useState(() => decodeRichArticle(value));
  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [StarterKit.configure({
      code: false,
      codeBlock: false,
      heading: { levels: [2, 3] },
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
    },
    onUpdate: ({ editor: current }) => {
      try {
        const next = encodeRichArticle(current.getJSON(), true);
        if (current.getText().length > RICH_ARTICLE_TEXT_LIMIT) {
          setError(`Article text must be ${RICH_ARTICLE_TEXT_LIMIT.toLocaleString()} characters or fewer.`);
          onChange("");
          onValidityChange?.(false);
          return;
        }
        if (next.length > RICH_ARTICLE_STORAGE_LIMIT) {
          setError(`Formatted article must be ${RICH_ARTICLE_STORAGE_LIMIT.toLocaleString()} characters or fewer.`);
          onChange("");
          onValidityChange?.(false);
          return;
        }
        setError("");
        onChange(next);
        onValidityChange?.(true);
      } catch {
        setError("This article contains a formatting or link that cannot be saved. Remove it and try again.");
        onChange("");
        onValidityChange?.(false);
      }
    },
  });

  useEffect(() => {
    if (!editor || !value) return;
    try {
      const next = normalizeRichArticle(value, true);
      if (JSON.stringify(editor.getJSON()) !== next) editor.commands.setContent(JSON.parse(next), { emitUpdate: false });
    } catch { /* Invalid persisted content stays out of the editor and is rejected again on submit. */ }
  }, [editor, value]);

  useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled]);

  function addLink() {
    if (!editor) return;
    const current = editor.getAttributes("link").href as string | undefined;
    const value = window.prompt("Link address (HTTP or HTTPS)", current ?? "https://");
    if (value === null) return;
    const href = value.trim();
    if (!isSafeArticleUrl(href)) {
      setError("Use a complete HTTP or HTTPS link without a username or password.");
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setError("");
  }

  if (!editor) return <div className={styles.loading} role="status">Loading article editor…</div>;

  return <div className={styles.editor}>
    <div className={styles.toolbar} role="toolbar" aria-label="Article formatting">
      <button type="button" aria-label="Bold" aria-pressed={editor.isActive("bold")} disabled={disabled} onClick={() => editor.chain().focus().toggleBold().run()}><strong>B</strong></button>
      <button type="button" aria-label="Italic" aria-pressed={editor.isActive("italic")} disabled={disabled} onClick={() => editor.chain().focus().toggleItalic().run()}><em>I</em></button>
      <button type="button" aria-label="Underline" aria-pressed={editor.isActive("underline")} disabled={disabled} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>U</u></button>
      <button type="button" aria-label="Strikethrough" aria-pressed={editor.isActive("strike")} disabled={disabled} onClick={() => editor.chain().focus().toggleStrike().run()}><s>S</s></button>
      <span className={styles.separator} aria-hidden="true" />
      <button type="button" aria-label="Heading 2" aria-pressed={editor.isActive("heading", { level: 2 })} disabled={disabled} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>
      <button type="button" aria-label="Heading 3" aria-pressed={editor.isActive("heading", { level: 3 })} disabled={disabled} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>H3</button>
      <button type="button" aria-label="Bulleted list" aria-pressed={editor.isActive("bulletList")} disabled={disabled} onClick={() => editor.chain().focus().toggleBulletList().run()}>• List</button>
      <button type="button" aria-label="Numbered list" aria-pressed={editor.isActive("orderedList")} disabled={disabled} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1. List</button>
      <button type="button" aria-label={editor.isActive("link") ? "Edit or remove link" : "Add link"} aria-pressed={editor.isActive("link")} disabled={disabled} onClick={addLink}>Link</button>
      <button type="button" className={styles.clear} disabled={disabled} onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>Clear formatting</button>
    </div>
    <EditorContent editor={editor} />
    <div className={styles.footer}>
      <p id={helpId}>Paste from Word or Google Docs. Headings, emphasis, lists, and HTTP/HTTPS links are kept; unsupported formatting and embedded objects are removed.</p>
      <span>{editor.getText().length.toLocaleString()} / {RICH_ARTICLE_TEXT_LIMIT.toLocaleString()}</span>
    </div>
    <p id={errorId} className={styles.error} role={error ? "alert" : undefined}>{error}</p>
  </div>;
}
