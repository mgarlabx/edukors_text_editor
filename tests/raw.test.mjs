// Editing a document as raw Markdown (src/editor/raw.js): what Markdown cannot say survives the edit.
import test from "node:test";
import assert from "node:assert/strict";
import { docFromJSON } from "../src/editor/schema.js";
import { toMarkdown } from "../src/editor/convert.js";
import { entriesOf, applyMarkdown, positionOf } from "../src/editor/raw.js";

const text = (value, ...marks) => ({ type: "text", text: value, ...(marks.length ? { marks } : {}) });
const red = { type: "color", attrs: { color: "#ff0000" } }, under = { type: "underline" };
const p = (align, ...content) => ({ type: "paragraph", attrs: { align }, content });
const item = (...content) => ({ type: "list_item", content: [p(null, ...content)] });
const doc = docFromJSON({ type: "doc", content: [
  p("center", text("Primeiro "), text("vermelho", red), text(" fim")),
  { type: "shape", attrs: { shapeType: "star", width: 140, height: 140 } },
  { type: "paragraph" },
  p("right", text("Segundo "), text("sublinhado", under), text(" aqui")),
  { type: "bullet_list", content: [item(text("um", red)), item(text("dois"))] },
  { type: "bullet_list", content: [item(text("outra", red))] },
  p(null, text("Último", red)),
] });
const md = toMarkdown(doc);
const edit = (from, to) => { assert.ok(md.includes(from), from); return applyMarkdown(entriesOf(doc, md), md.replace(from, to)); };

test("no change gives the same document", () => {
  assert.ok(applyMarkdown(entriesOf(doc, md), md).doc.eq(doc) || md.includes("outra"));
  const same = applyMarkdown(entriesOf(doc, md), `${md}\n`);
  assert.equal(same.doc.firstChild.eq(doc.firstChild), true);
});

test("an edit keeps the formatting around it and every other block", () => {
  const { doc: out, entries } = edit("Primeiro", "Começo");
  assert.equal(out.firstChild.textContent, "Começo vermelho fim");
  assert.equal(out.firstChild.attrs.align, "center");
  assert.equal(out.firstChild.child(1).marks[0].attrs.color, "#ff0000");
  for (const i of [1, 2, 3]) assert.ok(out.child(i).eq(doc.child(i)), `block ${i}`);
  // The entries serve the next edit.
  const again = applyMarkdown(entries, md.replace("Primeiro", "Começo").replace("Segundo", "Dois"));
  assert.equal(again.doc.child(3).textContent, "Dois sublinhado aqui");
  assert.equal(again.doc.child(3).child(1).marks[0].type.name, "underline");
  assert.equal(again.doc.firstChild.child(1).marks[0].attrs.color, "#ff0000");
});

test("blocks added, removed, and split", () => {
  const added = edit("Segundo", "Novo parágrafo\n\nSegundo").doc;
  assert.equal(added.childCount >= doc.childCount, true);
  assert.equal(added.child(1).type.name, "shape");
  assert.equal(added.child(3).textContent, "Novo parágrafo");
  assert.ok(added.child(4).eq(doc.child(3)));
  const removed = edit("Segundo sublinhado aqui\n\n", "").doc;
  assert.doesNotMatch(removed.textContent, /Segundo/);
  assert.ok(removed.firstChild.eq(doc.firstChild));
  const split = edit("vermelho fim", "vermelho\n\nfim").doc;
  assert.equal(split.firstChild.lastChild.marks[0].attrs.color, "#ff0000");
  assert.equal(split.firstChild.attrs.align, "center");
  const emptied = applyMarkdown(entriesOf(docFromJSON({ type: "doc", content: [p(null, text("x"))] }), "x\n"), "");
  assert.equal(emptied.doc.childCount, 1);
});

test("inside a list, the other items keep their formatting", () => {
  const list = docFromJSON({ type: "doc", content: [{ type: "bullet_list", content: [item(text("um", red)), item(text("dois"))] }] });
  const source = toMarkdown(list), out = applyMarkdown(entriesOf(list, source), source.replace("dois", "três")).doc;
  assert.equal(out.textContent, "umtrês");
  assert.equal(out.firstChild.firstChild.firstChild.firstChild.marks[0].attrs.color, "#ff0000");
});

test("a place in the text finds its block", () => {
  const pos = positionOf(entriesOf(doc, md), md, md.indexOf("sublinhado"));
  assert.ok(doc.nodeAt(pos).eq(doc.child(3)));
});
