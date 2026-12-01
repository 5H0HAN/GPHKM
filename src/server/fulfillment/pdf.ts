import "server-only";
import { PDFDocument, PDFHexString, StandardFonts, rgb } from "pdf-lib";
import { supplierDeliveryProjection, type SupplierPacket } from "../../modules/fulfillment/workflow.ts";
import { decodeRichArticle, isSafeArticleUrl, type RichArticleMark, type RichArticleNode } from "../../modules/orders/rich-article.ts";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 52;

export class UnsupportedSupplierPacketPdfTextError extends Error {
  constructor() {
    super("The PDF font cannot preserve all packet text. Export EML or send without a PDF.");
  }
}

function splitLine(text: string, maxWidth: number, font: Awaited<ReturnType<PDFDocument["embedFont"]>>, size: number): string[] {
  const words = text.split(/[ \t]+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const parts: string[] = [];
    let remaining = word;
    while (remaining && font.widthOfTextAtSize(remaining, size) > maxWidth) {
      let cut = 1;
      while (cut < remaining.length && font.widthOfTextAtSize(remaining.slice(0, cut + 1), size) <= maxWidth) cut += 1;
      parts.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut);
    }
    if (remaining) parts.push(remaining);
    for (const part of parts) {
      const candidate = current ? `${current} ${part}` : part;
      if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
        lines.push(current);
        current = part;
      } else current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

export async function buildSupplierPacketPdf(packet: SupplierPacket): Promise<Uint8Array> {
  const delivery = supplierDeliveryProjection(packet);
  const pdf = await PDFDocument.create();
  pdf.setTitle(`GPHKM publication instructions ${delivery.id} v${delivery.version}`);
  pdf.setSubject("Supplier-specific publication packet");
  pdf.setCreator("GPHKM");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const boldItalic = await pdf.embedFont(StandardFonts.HelveticaBoldOblique);
  const characters = new Map([regular, bold, italic, boldItalic].map((font) => [font, new Set(font.getCharacterSet())]));
  const pages: ReturnType<typeof pdf.addPage>[] = [];
  let page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let y = PAGE_HEIGHT - MARGIN;

  const startPage = () => { page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]); pages.push(page); y = PAGE_HEIGHT - MARGIN; };
  const drawText = (text: string, options: { font?: typeof regular; size?: number; color?: ReturnType<typeof rgb>; indent?: number; gap?: number } = {}) => {
    const font = options.font ?? regular;
    const size = options.size ?? 10;
    const indent = options.indent ?? 0;
    const gap = options.gap ?? size * 1.45;
    const width = PAGE_WIDTH - MARGIN * 2 - indent;
    const supported = characters.get(font)!;
    for (const paragraph of text.split(/\r\n|[\r\n]/)) {
      for (const character of paragraph) {
        if (character !== "\t" && !supported.has(character.codePointAt(0)!)) throw new UnsupportedSupplierPacketPdfTextError();
      }
      for (const line of splitLine(paragraph, width, font, size)) {
        if (y < MARGIN + 28) startPage();
        page.drawText(line, { x: MARGIN + indent, y, size, font, color: options.color ?? rgb(0.12, 0.16, 0.22) });
        y -= gap;
      }
    }
  };

  type StyledRun = { text: string; marks: RichArticleMark[] };
  const flattenInline = (nodes: RichArticleNode[]): StyledRun[] => nodes.flatMap((node) => node.type === "hardBreak"
    ? [{ text: "\n", marks: [] }]
    : node.type === "text" ? [{ text: (node.text ?? "").replace(/\t/g, " "), marks: node.marks ?? [] }] : flattenInline(node.content ?? []));
  const orderedMarker = (type: unknown, value: number) => {
    if (type === "a" || type === "A") {
      let number = value;
      let marker = "";
      while (number > 0) { number -= 1; marker = String.fromCharCode((type === "a" ? 97 : 65) + number % 26) + marker; number = Math.floor(number / 26); }
      return marker || String(value);
    }
    if (type === "i" || type === "I") {
      let number = value;
      let marker = "";
      for (const [amount, symbol] of [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const) {
        while (number >= amount) { marker += symbol; number -= amount; }
      }
      return type === "i" ? marker.toLowerCase() : marker;
    }
    return String(value);
  };
  const chooseFont = (marks: RichArticleMark[]) => marks.some((mark) => mark.type === "bold")
    ? marks.some((mark) => mark.type === "italic") ? boldItalic : bold
    : marks.some((mark) => mark.type === "italic") ? italic : regular;
  const drawArticleRuns = (runs: StyledRun[], options: { size: number; indent: number; heading?: boolean; listPrefix?: string }) => {
    const size = options.size;
    const startX = MARGIN + options.indent;
    const width = PAGE_WIDTH - MARGIN * 2 - options.indent;
    let x = startX;
    let lineY = y;
    let lineUsed = false;
    const nextLine = () => {
      x = startX;
      lineY -= size * 1.5;
      lineUsed = false;
      y = lineY;
      if (y < MARGIN + 28) { startPage(); lineY = y; x = startX; }
    };
    const drawChunk = (chunk: string, marks: RichArticleMark[]) => {
      if (!chunk) return;
      const font = chooseFont(marks);
      const supported = characters.get(font)!;
      for (const character of chunk) if (!supported.has(character.codePointAt(0)!)) throw new UnsupportedSupplierPacketPdfTextError();
      const chunkWidth = font.widthOfTextAtSize(chunk, size);
      if (lineUsed && x + chunkWidth > MARGIN + PAGE_WIDTH - MARGIN - 12) nextLine();
      const link = marks.find((mark) => mark.type === "link");
      const color = link && isSafeArticleUrl(link.attrs.href) ? rgb(0.05, 0.28, 0.56) : rgb(0.12, 0.16, 0.22);
      page.drawText(chunk, { x, y: lineY, size, font, color });
      if (marks.some((mark) => mark.type === "underline" || mark.type === "link")) page.drawLine({ start: { x, y: lineY - 1.5 }, end: { x: x + chunkWidth, y: lineY - 1.5 }, thickness: 0.45, color });
      if (marks.some((mark) => mark.type === "strike")) page.drawLine({ start: { x, y: lineY + size * 0.35 }, end: { x: x + chunkWidth, y: lineY + size * 0.35 }, thickness: 0.45, color });
      if (link && isSafeArticleUrl(link.attrs.href)) {
        const uri = new URL(link.attrs.href).href;
        const annot = pdf.context.obj({ Type: "Annot", Subtype: "Link", Rect: [x, lineY - 2, x + chunkWidth, lineY + size + 2], Border: [0, 0, 0], A: { S: "URI", URI: PDFHexString.fromText(uri) } });
        page.node.addAnnot(pdf.context.register(annot));
      }
      x += chunkWidth;
      lineUsed = true;
    };
    if (options.listPrefix) drawChunk(options.listPrefix, []);
    for (const run of runs) {
      const pieces = run.text.match(/\n|[^\S\n]+|[^\s\n]+/gu) ?? [];
      for (const piece of pieces) {
        if (piece === "\n") { nextLine(); continue; }
        const font = chooseFont(run.marks);
        if (font.widthOfTextAtSize(piece, size) <= width) { drawChunk(piece, run.marks); continue; }
        let part = "";
        for (const character of piece) {
          if (part && font.widthOfTextAtSize(part + character, size) > width) { drawChunk(part, run.marks); nextLine(); part = character; }
          else part += character;
        }
        drawChunk(part, run.marks);
      }
    }
    y = lineY - size * 1.5;
  };
  const drawRichArticle = (raw: string) => {
    const document = decodeRichArticle(raw);
    const drawBlocks = (blocks: RichArticleNode[], depth = 0) => {
      for (const block of blocks) {
      if (block.type === "bulletList" || block.type === "orderedList") {
        for (const [index, item] of (block.content ?? []).entries()) {
          const prefix = block.type === "bulletList" ? "- " : `${orderedMarker(block.attrs?.type, Number(block.attrs?.start ?? 1) + index)}. `;
          let firstParagraph = true;
          for (const part of item.content ?? []) {
            if (["bulletList", "orderedList", "blockquote"].includes(part.type)) {
              drawBlocks([part], depth + 1);
              firstParagraph = false;
            }
            else {
              drawArticleRuns(flattenInline(part.content ?? []), {
                size: part.type === "heading" ? part.attrs?.level === 1 ? 12 : part.attrs?.level === 2 ? 11 : 10 : 9,
                indent: 8 + depth * 12 + (firstParagraph ? 10 : 18),
                ...(firstParagraph ? { listPrefix: prefix } : {}),
              });
              firstParagraph = false;
            }
          }
        }
      } else if (block.type === "blockquote") {
        drawBlocks(block.content ?? [], depth + 1);
      } else {
        const heading = block.type === "heading";
        drawArticleRuns(flattenInline(block.content ?? []), { size: heading ? block.attrs?.level === 1 ? 14 : block.attrs?.level === 2 ? 12 : 10 : 9, indent: 8 + depth * 12, heading });
      }
      y -= 4;
      if (y < MARGIN + 28) startPage();
      }
    };
    drawBlocks(document.content);
  };

  drawText("GPHKM - Publication instructions", { font: bold, size: 18, color: rgb(0.08, 0.2, 0.27), gap: 26 });
  drawText(`Packet ${delivery.id} - Version ${delivery.version}`, { size: 9, color: rgb(0.32, 0.39, 0.45), gap: 22 });
  drawText("Please follow the requirements for each placement below. The approved article and link instructions are included only for this packet.", { size: 10, gap: 18 });

  for (const [index, item] of delivery.items.entries()) {
    if (y < 170) startPage();
    if (index > 0) y -= 12;
    drawText(`Placement ${index + 1} - ${item.reference}`, { font: bold, size: 13, color: rgb(0.08, 0.2, 0.27), gap: 20 });
    for (const requirement of item.placementRequirements) drawText(`Requirement: ${requirement}`, { size: 9, indent: 8 });
    drawText(`Target URL: ${item.targetUrl}`, { size: 9, indent: 8 });
    drawText(`Anchor text: ${item.anchorText}`, { size: 9, indent: 8, gap: 14 });
    if (item.instructions) {
      drawText("Additional instructions", { font: bold, size: 10, gap: 14 });
      drawText(item.instructions, { size: 9, indent: 8, gap: 12 });
      y -= 5;
    }
    drawText("Approved article", { font: bold, size: 10, gap: 14 });
    drawRichArticle(item.article);
    y -= 8;
  }
  drawText(`Packet reference: ${delivery.id}`, { font: bold, size: 9, color: rgb(0.32, 0.39, 0.45), gap: 13 });
  pages.forEach((current, index) => {
    current.drawLine({ start: { x: MARGIN, y: 36 }, end: { x: PAGE_WIDTH - MARGIN, y: 36 }, thickness: 0.5, color: rgb(0.84, 0.87, 0.9) });
    current.drawText(`Confidential supplier packet  -  ${delivery.id}  -  ${index + 1} / ${pages.length}`, { x: MARGIN, y: 22, size: 8, font: regular, color: rgb(0.42, 0.47, 0.52) });
  });
  return pdf.save({ useObjectStreams: false });
}
