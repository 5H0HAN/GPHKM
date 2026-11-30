"use client";

import { useState } from "react";
import { RichArticleEditor } from "./rich-article-editor";

export function RichArticleFormField({ name, label, onValidityChange }: { name: string; label: string; onValidityChange?: (valid: boolean) => void }) {
  const [value, setValue] = useState("");
  const [valid, setValid] = useState(true);
  const updateValidity = (next: boolean) => { setValid(next); onValidityChange?.(next); };
  return <div>
    <RichArticleEditor value={value} onChange={setValue} onValidityChange={updateValidity} label={label} />
    <input type="hidden" name={name} value={value} />
    <input type="hidden" name={`${name}Invalid`} value={String(!valid)} />
  </div>;
}
