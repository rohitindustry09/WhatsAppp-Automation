/**
 * Lays out any reply the model wrote as a message a person would send on WhatsApp: short paragraphs, a link on its own
 * line, bullets on separate lines, the closing question on its own. The words are the model's; only the shape changes.
 */

const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9₹*"'(])/;
const MAX_SENTENCES_PER_PARAGRAPH = 2;


/** A paragraph of plain sentences cut into groups of two, with a closing question standing alone. */
function paragraphs(text: string): string[] {
  const sentences = text.split(SENTENCE_END).map((s) => s.trim()).filter(Boolean);
  const closingQuestion = (s: string | undefined): boolean => /\?(?:\s*\p{Extended_Pictographic}\uFE0F?)*$/u.test(s ?? "");
  if (sentences.length === 2 && closingQuestion(sentences[1]) && !closingQuestion(sentences[0])) return sentences;
  if (sentences.length <= MAX_SENTENCES_PER_PARAGRAPH) return [text];
  const out: string[] = [];
  let last = sentences[sentences.length - 1] ?? "";
  const question = /\?(?:\s*\p{Extended_Pictographic}️?)*$/u.test(last);
  const body = question ? sentences.slice(0, -1) : sentences;
  if (!question) last = "";
  for (let i = 0; i < body.length; i += MAX_SENTENCES_PER_PARAGRAPH) out.push(body.slice(i, i + MAX_SENTENCES_PER_PARAGRAPH).join(" "));
  if (last) out.push(last);
  return out;
}

export function beautifyReply(raw: string): string {
  let text = raw.replace(/\r/g, "").trim();
  if (!text) return text;

  // Stray asterisks around a link ("*https://…*") break it in WhatsApp.
  text = text.replace(/\*+(?=\s*\n*\s*https?:\/\/)/g, "").replace(/(https?:\/\/[^\s*)]+)\*+/g, "$1");

  // Leftovers of the fact lines: a bullet with nothing after it, and "Name | ₹1,499 | in stock |" separators.
  text = text
    .replace(/^[ \t]*•[ \t]*$/gm, "")
    .replace(/^([ \t]*•[ \t]*)(.+\|.*)$/gm, (_m, lead: string, rest: string) => `${lead}${rest.split("|").map((x) => x.trim()).filter((x) => x && !/^in stock$/i.test(x)).join(" – ")}`);

  // Bullets run together in one line ("• Height: 13 cm • Width: 10 cm") go one per line.
  text = text.replace(/([^\n])\s+•\s+/g, "$1\n• ");

  // A link goes on its own line, with the words before it ending cleanly.
  text = text.replace(/([^\n])[ \t]*(https?:\/\/[^\s)]+)/g, (_m, before: string, url: string) => `${before.replace(/[:\s]+$/, ":")}\n${url}`);
  text = text.replace(/(https?:\/\/[^\s)]+)[ \t]+(?=\S)/g, "$1\n");

  // Putting a link on its own line can leave a bullet sign alone above it ("• https://…"): the sign is dropped.
  text = text.replace(/^[ \t]*•[ \t]*\n/gm, "");

  const blocks = text.split(/\n{2,}/).flatMap((block) => {
    // Lists and link lines stay as they are; runs of plain prose around them are cut into short paragraphs.
    const out: string[] = [];
    let prose: string[] = [];
    const list: string[] = [];
    const flushProse = () => {
      if (prose.length) out.push(...paragraphs(prose.join(" ")));
      prose = [];
    };
    const flushList = () => {
      if (list.length) out.push(list.splice(0).join("\n"));
    };
    for (const line of block.split("\n")) {
      const t = line.trim();
      if (t.startsWith("•")) {
        flushProse();
        list.push(t);
      } else if (/^https?:\/\//.test(t)) {
        flushProse();
        flushList();
        out.push(t);
      } else {
        flushList();
        prose.push(t);
      }
    }
    flushProse();
    flushList();
    return out;
  });
  // A line that ends with a colon stays attached to the list or link it introduces.
  const joined = blocks.reduce((acc, block, k) => {
    if (k === 0) return block;
    const prev = blocks[k - 1] ?? "";
    // A link follows the line it belongs to: an intro ending in a colon, or the product bullet just above it.
    const attach = prev.endsWith(":") || (/^https?:\/\//.test(block) && Boolean(prev.split("\n").pop()?.trim().startsWith("•")));
    return `${acc}${attach ? "\n" : "\n\n"}${block}`;
  }, "");
  return joined.replace(/\n{3,}/g, "\n\n").trim();
}
