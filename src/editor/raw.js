// The raw view of a formatted document: its text as Markdown, edited in the code view (src/editor/index.js). Markdown
// cannot say everything a document has (colors, fonts, alignment, underline, pictures, shapes, empty paragraphs), so an
// edit never replaces the document with what the new text gives. Each block is paired with what its Markdown parsed to;
// blocks whose text did not change stay as they were, and a changed block keeps its formatting outside the edited words.
// Blocks with no text in Markdown (pictures, shapes, empty paragraphs) stay beside their neighbors.
import { schema } from "./schema.js";
import { fromMarkdown, toMarkdown } from "./convert.js";

const { nodes } = schema;
const listOf = (node) => { const out = []; node.forEach((child) => out.push(child)); return out; };
const unseen = (node) => node.type === nodes.image || node.type === nodes.shape || (node.type === nodes.paragraph && !node.childCount);
const keyOf = (node) => JSON.stringify(node.toJSON());
const pairUp = (own, parsed) => { let i = 0; return own.map((node) => ({ node, parsed: unseen(node) ? null : parsed[i++] })); };
const matches = (own, parsed) => { const seen = own.filter((node) => !unseen(node)); return seen.length === parsed.length && seen.every((node, i) => node.type === parsed[i].type); };

/** The document's blocks, each with the block its Markdown gives (null when it has none). `text` is the whole Markdown. */
export function entriesOf(doc, text) {
  const own = listOf(doc), parsed = listOf(fromMarkdown(text)).filter((node) => !unseen(node));
  if (matches(own, parsed)) return pairUp(own, parsed);
  // Markdown reads some neighbors as one (two lists in a row): each block is then read by itself.
  return own.flatMap((node) => {
    const alone = unseen(node) ? [] : listOf(fromMarkdown(toMarkdown(nodes.doc.create(null, [node])))).filter((block) => !unseen(block));
    return alone.length === 0 ? [{ node, parsed: null }] : alone.length === 1 ? [{ node, parsed: alone[0] }] : alone.map((block) => ({ node: block, parsed: block }));
  });
}

// What an edit changed between two fragments, as { start, a, b }: from `start` to `a` in the first, to `b` in the second.
function changed(first, second) {
  const start = first.findDiffStart(second);
  if (start === null) return null;
  let { a, b } = first.findDiffEnd(second);
  const overlap = start - Math.min(a, b);
  if (overlap > 0) { a += overlap; b += overlap; }
  return { start, a, b };
}

// `node` with the change from `base` (what its Markdown gave) to `next` (what the edited text gives).
function merge(node, base, next) {
  if (base.eq(next)) return node;
  if (node.isTextblock && next.isTextblock) {
    const attrs = { ...next.attrs };
    if (node.type === next.type) { for (const key in attrs) if (base.attrs[key] === next.attrs[key]) attrs[key] = node.attrs[key]; }
    else if ("align" in attrs && node.attrs.align) attrs.align = node.attrs.align;
    let { content } = next;
    if (next.type !== nodes.code_block && node.type !== nodes.code_block && node.content.size === base.content.size && node.textContent === base.textContent) {
      const diff = changed(base.content, next.content);
      content = diff ? node.content.cut(0, diff.start).append(next.content.cut(diff.start, diff.b)).append(node.content.cut(diff.a)) : node.content;
    }
    return next.type.create(attrs, content);
  }
  if (node.type !== next.type || node.isLeaf || node.isTextblock) return next;
  const own = listOf(node), parsed = listOf(base);
  if (!matches(own, parsed)) return next;
  const attrs = { ...node.attrs };
  for (const key in attrs) if (base.attrs[key] !== next.attrs[key]) attrs[key] = next.attrs[key];
  const merged = next.type.create(attrs, align(pairUp(own, parsed), listOf(next)).map((entry) => entry.node));
  try { merged.check(); return merged; } catch { return next; }
}

// How many characters two blocks share at their start and end.
function likeness(first, second) {
  const a = first.textContent, b = second.textContent, most = Math.min(a.length, b.length);
  let start = 0, end = 0;
  while (start < most && a[start] === b[start]) start++;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return start + end;
}

// The edited blocks `next`, each made from the block it was: equal ones are matched in order (longest common
// subsequence), and those between two matches are paired with the changed ones there.
function align(entries, next) {
  const seen = entries.map((entry, at) => ({ entry, at })).filter(({ entry }) => entry.parsed);
  const before = seen.map(({ entry }) => keyOf(entry.parsed)), after = next.map(keyOf), pairs = [];
  let first = 0, oldEnd = before.length, newEnd = after.length;
  while (first < oldEnd && first < newEnd && before[first] === after[first]) { pairs.push([first, first]); first++; }
  const tail = [];
  while (oldEnd > first && newEnd > first && before[oldEnd - 1] === after[newEnd - 1]) tail.unshift([--oldEnd, --newEnd]);
  const rows = oldEnd - first, cols = newEnd - first;
  if (rows && cols && rows * cols <= 4e6) {
    const width = cols + 1, best = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) for (let j = cols - 1; j >= 0; j--) {
      best[i * width + j] = before[first + i] === after[first + j] ? best[(i + 1) * width + j + 1] + 1 : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
    }
    for (let i = 0, j = 0; i < rows && j < cols;) {
      if (before[first + i] === after[first + j]) pairs.push([first + i++, first + j++]);
      else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i++; else j++;
    }
  }
  pairs.push(...tail);

  const out = [];
  let at = 0, from = 0; // the next of `entries` and of `next`
  const between = (to, until) => {
    const old = entries.slice(at, to), fresh = next.slice(from, until), was = old.filter((entry) => entry.parsed);
    if (was.length === fresh.length) { let i = 0; for (const entry of old) { if (!entry.parsed) out.push(entry); else { const parsed = fresh[i++]; out.push({ node: merge(entry.node, entry.parsed, parsed), parsed }); } } return; }
    const firstSeen = old.findIndex((entry) => entry.parsed), lead = firstSeen < 0 ? old.length : firstSeen;
    out.push(...old.slice(0, lead));
    for (const parsed of fresh) {
      let source = null, most = parsed.textContent.length / 2;
      for (const entry of was) { const score = likeness(entry.parsed, parsed); if (score > 0 && score >= most && (!source || score > most)) { source = entry; most = score; } }
      out.push({ node: source ? merge(source.node, source.parsed, parsed) : parsed, parsed });
    }
    out.push(...old.slice(lead).filter((entry) => !entry.parsed));
  };
  for (const [i, j] of pairs) {
    between(seen[i].at, j);
    out.push({ node: seen[i].entry.node, parsed: next[j] });
    at = seen[i].at + 1; from = j + 1;
  }
  between(entries.length, next.length);
  return out;
}

/** The document after its Markdown was edited to `text`: { doc, entries } (the entries for the next edit). */
export function applyMarkdown(entries, text) {
  const parsed = listOf(fromMarkdown(text)).filter((node) => !unseen(node)), merged = align(entries, parsed);
  if (!merged.length) merged.push({ node: nodes.paragraph.create(), parsed: null });
  const doc = nodes.doc.create(null, merged.map((entry) => entry.node));
  doc.check();
  return { doc, entries: merged };
}

/** The position in `text` of the block with the cursor: its first words, where they are nearest to the same relative place. */
export function offsetInText(state, text) {
  const { $from } = state.selection;
  let words = "";
  $from.parent.descendants((node) => { if (!words && node.isText) words = node.text.trim().slice(0, 60); return !words; });
  const near = text.length * $from.pos / (state.doc.content.size || 1);
  if (!words) return Math.min(text.length, Math.round(near));
  let best = -1;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) if (best < 0 || Math.abs(at - near) < Math.abs(best - near)) best = at;
  return Math.max(0, best);
}

/** The position in the document of the block at `offset` of its text (the end of that line, as blocks are counted). */
export function positionOf(entries, text, offset) {
  const lineEnd = text.indexOf("\n", offset);
  let count = listOf(fromMarkdown(lineEnd < 0 ? text : text.slice(0, lineEnd))).filter((node) => !unseen(node)).length, pos = 0;
  for (const entry of entries) {
    if (entry.parsed && --count <= 0) return pos;
    pos += entry.node.nodeSize;
  }
  return 0;
}
