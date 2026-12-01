# ADR-0042: Safe rich text for customer-provided articles

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decision owners:** Product and security review

## Context

Customers often prepare publication articles in Microsoft Word or Google Docs. Plain-text fields remove headings, emphasis, lists, and linked anchor text. The article and its links must remain intact from the shared cart through customer approval, recipient-bound consent, staff review, and supplier handoff. Customer content remains untrusted, and the existing no-upload boundary stays in place.

## Decision

- Use a rich editor backed by a strict JSON document schema, not stored HTML. The editor imports supported formatting from pasted Word/Docs content into paragraphs, level 1/2/3 headings, bold, italic, underline, strikethrough, block quotes, ordered/unordered lists, and links. Unsupported font and layout styling becomes plain text; unsafe nodes and attributes are discarded.
- Allow only absolute HTTP and HTTPS links without embedded credentials. The server independently validates link URLs, node/mark names, attributes, document depth/node count, a 20,000-character article-text limit, and a 100,000-character serialized limit at shared-cart, checkout, and content-change boundaries.
- Reject unknown nodes, marks, or attributes. Ignore unsupported clipboard objects and formatting. Do not accept images, arbitrary HTML, scripts, event attributes, templates, or remote embeds.
- Store a canonical serialized document in the existing article field and preserve it byte-for-byte after server normalization across checkout request hashes, order content versions, recipient-bound consent hashes, packet snapshots, and packet hashes. Legacy plain-text articles are interpreted only as text and can be edited into the supported document format.
- The organization cart remains server-authoritative, with a bounded `sessionStorage` recovery snapshot per organization/listing for an edit interrupted by refresh or navigation before its save response. Validate the snapshot on restore, retain its listing revision, require compatible cart version/generation before replay, and offer a clear choice if a different generation exists. Clear it after confirmation or explicit cart removal/checkout. This is a current-tab recovery copy only, not authorization or consent; see ADR-0041 and the Product Specification.
- Render only validated nodes. React output uses escaped text and validated link anchors. Supplier HTML email and EML use an escaped HTML alternative; generated PDFs preserve text formatting and use safe HTTP/HTTPS link annotations. Other packet fields remain contextually escaped.
- No file upload or attachment path is added. Writing briefs, target URLs, anchor text, publication instructions, and Support text retain their existing field-specific controls.

## Consequences

- Customer article text is no longer plain-text-only, but it remains a bounded text document with no customer-uploaded files or executable markup.
- Customer, staff, and supplier renderers must all use the validated document and preserve the approved formatting and links. The supplier handoff must not flatten article links or formatting.
- The article's serialized payload is larger than its visible text; database and request bounds account for the markup while keeping the user-facing text limit unchanged.
- Same-tab recovery storage contains unencrypted, structured article text until the server confirms it. Keep the customer CSP strict and avoid third-party scripts on customer pages.
- Future formatting or URL types require explicit schema and security review. Do not add arbitrary HTML/style support.

## References

- [Product Specification](../PRODUCT_SPEC.md)
- [Security Baseline](../SECURITY_BASELINE.md)
- [ADR-0006: Text-only customer order input and bounded staff imports](ADR-0006-text-only-order-input.md)
