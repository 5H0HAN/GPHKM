"use client";

import { useState } from "react";
import { RichArticleEditor } from "./rich-article-editor";

export function RichArticleFormField({ name, label }: { name: string; label: string }) {
  const [value, setValue] = useState("");
  return <div>
    <RichArticleEditor value={value} onChange={setValue} label={label} />
    <input type="hidden" name={name} value={value} />
  </div>;
}
