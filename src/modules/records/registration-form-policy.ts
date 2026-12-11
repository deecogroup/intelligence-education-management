// The center's policy text as blocks (issue #88; defaults row 112): paragraphs split on blank
// lines, consecutive "- " lines as one list, other line breaks kept inside a paragraph. The page
// renders every string as a text node, never as HTML. Pure: no server-only import.

export type PolicyBlock =
  | { type: "paragraph"; lines: string[] }
  | { type: "list"; items: string[] };

export function policyBlocks(text: string): PolicyBlock[] {
  const blocks: PolicyBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", lines: para });
    if (list.length) blocks.push({ type: "list", items: list });
    para = [];
    list = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (line.trim() === "") {
      flush();
    } else if (line.startsWith("- ")) {
      if (para.length) flush();
      list.push(line.slice(2).trim());
    } else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return blocks;
}
