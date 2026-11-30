"use client";

import { useState } from "react";
import { RichArticleFormField } from "@/components/rich-article-form-field";
import { submitContentChangeAction } from "./content-change-actions";

export function ContentChangeRequestForm({ props }: { props: {
  organizationId: string;
  itemId: string;
  writingSelected: boolean;
  writingStopped: boolean;
} }) {
  const [articleValid, setArticleValid] = useState(true);
  const editsArticle = !props.writingSelected || props.writingStopped;
  return <form action={submitContentChangeAction} onSubmit={(event) => { if (!articleValid) event.preventDefault(); }}>
    <input type="hidden" name="organizationId" value={props.organizationId} />
    <input type="hidden" name="itemId" value={props.itemId} />
    <input type="hidden" name="writingSelected" value={String(props.writingSelected)} />
    <p>{props.writingStopped ? "GPHKM Writing has stopped. Submit your complete article for review; the placement will stay on hold until it is approved and you consent to sharing it with the publication partner." : "Requests are reviewed by GPHKM before any content is changed. Your purchased order details remain unchanged until a request is approved."}</p>
    <label>Target URL<input name="targetUrl" type="url" maxLength={2048} placeholder="Leave blank to keep the current URL" /></label>
    <label>Anchor text<input name="anchorText" maxLength={200} placeholder="Leave blank to keep the current anchor" /></label>
    {editsArticle && <div className="detailsBody"><label>{props.writingStopped ? "Your complete article" : "Article"}</label><RichArticleFormField name="articleText" label={props.writingStopped ? "Your complete article" : "Replacement article"} onValidityChange={setArticleValid} /><p>{props.writingStopped ? "Required to continue this placement." : "Leave blank to keep the current article. Headings, emphasis, lists, and HTTP/HTTPS links are supported."}</p></div>}
    <label>Publication instructions<textarea name="instructions" maxLength={4000} rows={4} placeholder="Optional text instructions; leave blank to keep the current instructions" /></label>
    <button type="submit" disabled={editsArticle && !articleValid}>Submit for review</button>
  </form>;
}
