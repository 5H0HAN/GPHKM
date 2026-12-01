import type { ReactNode } from "react";
import { decodeRichArticle, isSafeArticleUrl, type RichArticleNode } from "@/modules/orders/rich-article";
import styles from "./rich-article-view.module.css";

function keyedNodes(nodes: RichArticleNode[], prefix: string) {
  const occurrences = new Map<string, number>();
  return nodes.map((node) => {
    const signature = JSON.stringify(node);
    const occurrence = occurrences.get(signature) ?? 0;
    occurrences.set(signature, occurrence + 1);
    return { node, key: `${prefix}-${node.type}-${signature}-${occurrence}` };
  });
}

function inline(node: RichArticleNode, key: string): ReactNode {
  if (node.type === "hardBreak") return <br key={key} />;
  if (node.type !== "text") return <>{keyedNodes(node.content ?? [], key).map(({ node: child, key: childKey }) => inline(child, childKey))}</>;
  let output: ReactNode = node.text ?? "";
  for (const [index, mark] of (node.marks ?? []).entries()) {
    if (mark.type === "bold") output = <strong key={`b-${key}-${index}`}>{output}</strong>;
    else if (mark.type === "italic") output = <em key={`i-${key}-${index}`}>{output}</em>;
    else if (mark.type === "underline") output = <u key={`u-${key}-${index}`}>{output}</u>;
    else if (mark.type === "strike") output = <s key={`s-${key}-${index}`}>{output}</s>;
    else if (mark.type === "link" && isSafeArticleUrl(mark.attrs.href)) output = <a key={`a-${key}-${index}`} href={mark.attrs.href} target="_blank" rel="noopener noreferrer">{output}</a>;
  }
  return <span key={key}>{output}</span>;
}

function blocks(nodes: RichArticleNode[], prefix: string): ReactNode[] {
  return keyedNodes(nodes, prefix).map(({ node, key }) => {
    if (node.type === "heading") {
      const content = keyedNodes(node.content ?? [], key).map(({ node: child, key: childKey }) => inline(child, childKey));
      if (node.attrs?.level === 1) return <h1 key={key}>{content}</h1>;
      if (node.attrs?.level === 2) return <h2 key={key}>{content}</h2>;
      return <h3 key={key}>{content}</h3>;
    }
    if (node.type === "bulletList") return <ul key={key}>{keyedNodes(node.content ?? [], key).map(({ node: item, key: itemKey }) => <li key={itemKey}>{blocks(item.content ?? [], itemKey)}</li>)}</ul>;
    if (node.type === "orderedList") return <ol key={key} start={Number(node.attrs?.start ?? 1)} type={node.attrs?.type as "1" | "a" | "A" | "i" | "I" | undefined}>{keyedNodes(node.content ?? [], key).map(({ node: item, key: itemKey }) => <li key={itemKey}>{blocks(item.content ?? [], itemKey)}</li>)}</ol>;
    if (node.type === "blockquote") return <blockquote key={key}>{blocks(node.content ?? [], key)}</blockquote>;
    return <p key={key}>{(node.content ?? []).map((child, childIndex) => inline(child, `${key}-${childIndex}`))}</p>;
  });
}

export function RichArticleView({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  const doc = decodeRichArticle(value);
  return <div className={[styles.article, className].filter(Boolean).join(" ")}>{blocks(doc.content, "article")}</div>;
}
