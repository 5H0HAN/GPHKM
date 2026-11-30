import { consentToContentChangeAction } from "./content-change-actions";
import { RichArticleView } from "@/components/rich-article-view";
import { ContentChangeRequestForm } from "./content-change-request-form";

export type CustomerApprovedContent = Readonly<{
  version: number;
  targetUrl: string;
  anchorText: string;
  articleText: string | null;
  instructions: string;
}>;

export function ContentChangeForm(props: {
  organizationId: string;
  itemId: string;
  canAct: boolean;
  writingSelected: boolean;
  writingStopped?: boolean;
  targetUrl: string;
  anchorText: string;
  articleText: string | null;
  canRequest: boolean;
  approvedChange?: { requestId: string; purpose?: string; content: CustomerApprovedContent } | null;
}) {
  return <section aria-labelledby={`change-${props.itemId}`}>
    <h3 id={`change-${props.itemId}`}>{props.approvedChange?.purpose === "RECIPIENT_RECONSENT" ? "Confirm updated fulfillment recipient" : "Request a content change"}</h3>
    <details><summary>Current order content</summary>
      <dl><dt>Target URL</dt><dd>{props.targetUrl}</dd><dt>Anchor text</dt><dd>{props.anchorText}</dd></dl>
      {props.articleText && <><h4>{props.writingSelected && !props.writingStopped ? "Approved GPHKM Writing article" : "Current article"}</h4>{props.writingSelected && !props.writingStopped ? <pre>{props.articleText}</pre> : <RichArticleView value={props.articleText} />}</>}
    </details>
    {props.canRequest && props.canAct ? <ContentChangeRequestForm props={{ organizationId: props.organizationId, itemId: props.itemId, writingSelected: props.writingSelected, writingStopped: props.writingStopped === true }} /> : props.approvedChange ? null : <p>{props.canAct ? "Content changes are unavailable while this order item is under review or after fulfillment has started." : "Only the person who placed this order can request a content change."}</p>}
    {props.approvedChange && <div>
      {props.approvedChange.purpose === "RECIPIENT_RECONSENT" && <p role="status">The previous supplier email was confirmed not delivered. GPHKM is keeping this placement at Preparing while you approve sharing the same content with the current fulfillment contact. This does not change your order or advance its progress.</p>}
      <h4>{props.approvedChange.purpose === "RECIPIENT_RECONSENT" ? "Confirm the unchanged placement details" : "Review approved content"}, version {props.approvedChange.content.version}</h4>
      <dl>
        <dt>Target URL</dt><dd>{props.approvedChange.content.targetUrl}</dd>
        <dt>Anchor text</dt><dd>{props.approvedChange.content.anchorText}</dd>
      </dl>
      {props.approvedChange.content.articleText !== null && <><h5>Article to share</h5><RichArticleView value={props.approvedChange.content.articleText} /></>}
      {props.approvedChange.content.instructions && <><h5>Publication instructions</h5><pre>{props.approvedChange.content.instructions}</pre></>}
      <p>{props.approvedChange.purpose === "RECIPIENT_RECONSENT"
        ? "By confirming, you authorize GPHKM to share these unchanged details with the current fulfillment contact for this order. Your personal, account, organization, billing, and payment details are not shared. The order remains Preparing until delivery is confirmed."
        : "By confirming, you authorize GPHKM to share this exact approved content and the placement instructions with the publication partner that will fulfill your order. Your personal, account, organization, billing, and payment details are not shared."}</p>
      {props.canAct ? <form action={consentToContentChangeAction}>
        <input type="hidden" name="organizationId" value={props.organizationId} />
        <input type="hidden" name="requestId" value={props.approvedChange.requestId} />
        <button type="submit">{props.approvedChange.purpose === "RECIPIENT_RECONSENT" ? "Approve sharing with current contact" : "Approve sharing this version"}</button>
      </form> : <p>Only the person who placed this order can approve sharing a revised version.</p>}
    </div>}
  </section>;
}
