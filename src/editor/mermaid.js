// Mermaid diagrams: a code block whose language is "mermaid" (```mermaid in Markdown) shows its drawing on the page. Its
// code opens above the drawing while the cursor is in it (click the drawing, or reach it with the arrow keys). The PDF
// and the printed page carry the drawing; Markdown, plain text, and the document file carry the code.
//
// A document may come from anyone, so its diagrams are drawn in a sandboxed frame of its own (no access to the page, no
// network: a diagram cannot load anything from the web), and only the resulting SVG comes back, always shown as an image,
// where nothing in it can run. The library (dist/mermaid/, copied by tools/build.mjs) loads with the first diagram.
import { Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { schema } from "./schema.js";

const { nodes } = schema;
export const isMermaid = (node) => node?.type === nodes.code_block && /^mermaid(\s|$)/i.test(node.attrs.params);

const LABELS = {
  en: { diagram: "Diagram", edit: "Click to edit the diagram", failed: "The diagram could not be drawn" },
  pt: { diagram: "Diagrama", edit: "Clique para editar o diagrama", failed: "Não foi possível desenhar o diagrama" },
  es: { diagram: "Diagrama", edit: "Haz clic para editar el diagrama", failed: "No se pudo dibujar el diagrama" },
};
const label = (key) => (LABELS[document.documentElement.lang] || LABELS.en)[key];

// ---------- Drawing ----------
const MAX_WIDTH = 642, MAX_HEIGHT = 930; // the A4 text area in pixels, with room for the space below the drawing
const TIMEOUT = 20_000;
// Runs inside the frame.
function frameMain() {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default", suppressErrorRendering: true });
  addEventListener("message", async ({ data: { id, text } }) => {
    try {
      const holder = document.createElement("template");
      holder.innerHTML = (await mermaid.render(`diagram${id}`, text)).svg;
      const svg = holder.content.querySelector("svg"), box = svg.viewBox.baseVal;
      const width = box.width, height = box.height;
      if (!(width > 0 && height > 0)) throw new Error("Empty diagram.");
      svg.style.maxWidth = "";
      svg.setAttribute("width", width);
      svg.setAttribute("height", height);
      parent.postMessage({ id, svg: new XMLSerializer().serializeToString(svg), width, height }, "*");
    } catch (error) { parent.postMessage({ id, error: String(error?.message || error) }, "*"); }
  });
  parent.postMessage({ ready: true }, "*");
}

let frame = null, counter = 0;
const waiting = new Map(); // id → resolve
function closeFrame(error) {
  frame?.element.remove();
  frame = null;
  for (const done of waiting.values()) done({ error });
  waiting.clear();
}
globalThis.addEventListener?.("message", (event) => {
  if (!frame || event.source !== frame.element.contentWindow) return;
  if (event.data?.ready) { frame.ready(); return; }
  const done = waiting.get(event.data?.id);
  waiting.delete(event.data?.id);
  done?.(event.data);
});
// The library's code as text (dist/mermaid/mermaid.js sets EdukorsMermaidSource): the frame can read no file, so it gets it.
let library = null;
const loadLibrary = () => (library ??= new Promise((resolve, reject) => {
  const script = document.createElement("script");
  script.src = new URL("dist/mermaid/mermaid.js", document.baseURI).href;
  script.onload = () => resolve(globalThis.EdukorsMermaidSource);
  script.onerror = () => { library = null; reject(new Error("The diagram library could not be loaded.")); };
  document.head.append(script);
}));
function openFrame(source) {
  const element = document.createElement("iframe");
  element.setAttribute("sandbox", "allow-scripts");
  element.setAttribute("aria-hidden", "true");
  element.tabIndex = -1;
  // Out of sight but laid out: the library measures its text.
  element.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:800px;border:0;visibility:hidden;pointer-events:none";
  element.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<body><script>addEventListener("message", (event) => { const script = document.createElement("script"); script.textContent = event.data.source; document.head.append(script); (${frameMain})(); }, { once: true });</script></body>`;
  element.addEventListener("load", () => element.contentWindow?.postMessage({ source }, "*"), { once: true });
  let ready;
  const loaded = new Promise((resolve) => { ready = resolve; });
  frame = { element, ready, loaded };
  document.body.append(element);
}
async function render(text) {
  let source;
  try { source = await loadLibrary(); } catch (error) { return { error: error.message }; }
  if (!frame) openFrame(source);
  const id = ++counter;
  const answer = new Promise((resolve) => waiting.set(id, resolve));
  // A diagram that never finishes takes the frame with it; the next one starts a new frame.
  const timer = setTimeout(() => { if (waiting.has(id)) closeFrame("Timeout."); }, TIMEOUT);
  const { loaded, element } = frame;
  void loaded.then(() => element.contentWindow?.postMessage({ id, text }, "*"));
  const result = await answer;
  clearTimeout(timer);
  if (typeof result.svg !== "string" || !(result.width > 0) || !(result.height > 0)) return { error: String(result.error || "").slice(0, 1000) };
  const scale = Math.min(1, MAX_WIDTH / result.width, MAX_HEIGHT / result.height);
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`, width: Math.round(result.width * scale), height: Math.round(result.height * scale) };
}

const drawn = new Map(); // text → promise of { url, width, height } or { error }; the most recent ones
/** Draws a diagram: { url (a data: URL), width, height } at most the size of the page, or { error }. */
export function drawMermaid(text) {
  let result = drawn.get(text);
  drawn.delete(text);
  result ??= text.trim() ? render(text) : Promise.resolve({ error: "" });
  drawn.set(text, result);
  if (drawn.size > 60) drawn.delete(drawn.keys().next().value);
  return result;
}
export function drawingImage({ url, width, height }) {
  const img = document.createElement("img");
  img.src = url;
  img.width = width;
  img.height = height;
  img.alt = label("diagram");
  return img;
}

// ---------- On the page ----------
// Any other code block: shown as the schema writes it.
class CodeView {
  constructor(node) {
    this.node = node;
    this.dom = document.createElement("pre");
    this.contentDOM = document.createElement("code");
    this.dom.append(this.contentDOM);
  }
  update(node) { if (node.type !== this.node.type || isMermaid(node)) return false; this.node = node; return true; }
}

class MermaidView {
  constructor(node, view, getPos) {
    this.node = node; this.view = view; this.getPos = getPos;
    this.dom = document.createElement("div");
    this.dom.className = "doc-mermaid";
    const pre = document.createElement("pre");
    this.contentDOM = document.createElement("code");
    pre.append(this.contentDOM);
    this.drawing = document.createElement("div");
    this.drawing.className = "doc-mermaid-drawing";
    this.drawing.contentEditable = "false";
    this.drawing.title = label("edit");
    this.drawing.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const pos = this.getPos();
      if (pos === undefined) return;
      const { state } = this.view;
      this.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos + 1)));
      this.view.focus();
    });
    this.message = document.createElement("div");
    this.message.className = "doc-mermaid-error";
    this.message.contentEditable = "false";
    this.message.hidden = true;
    this.dom.append(pre, this.drawing, this.message);
    void this.draw();
  }
  update(node) {
    if (!isMermaid(node)) return false;
    const changed = node.textContent !== this.node.textContent;
    this.node = node;
    if (changed) { clearTimeout(this.timer); this.timer = setTimeout(() => this.draw(), 350); }
    return true;
  }
  // While the code has a mistake, the last drawing stays and the message says what is wrong.
  async draw() {
    const text = this.node.textContent, result = await drawMermaid(text);
    if (this.gone || text !== this.node.textContent) return;
    if (result.url) this.drawing.replaceChildren(drawingImage(result));
    else if (!text.trim()) this.drawing.replaceChildren();
    this.dom.classList.toggle("is-drawn", !!result.url);
    this.message.hidden = !result.error;
    this.message.textContent = result.error ? `${label("failed")}: ${result.error}` : "";
  }
  stopEvent(event) { return this.drawing.contains(event.target) || this.message.contains(event.target); }
  ignoreMutation(mutation) { return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target); }
  destroy() { this.gone = true; clearTimeout(this.timer); }
}
export const codeBlockView = (node, view, getPos) => (isMermaid(node) ? new MermaidView(node, view, getPos) : new CodeView(node));

// ---------- Plugin ----------
const ARROWS = { ArrowUp: ["up", -1], ArrowLeft: ["left", -1], ArrowDown: ["down", 1], ArrowRight: ["right", 1] };
export const mermaidPlugin = () => new Plugin({
  props: {
    // The block with the cursor shows its code (editor.css).
    decorations(state) {
      const { $from, $to } = state.selection;
      return $from.sameParent($to) && isMermaid($from.parent) ? DecorationSet.create(state.doc, [Decoration.node($from.before(), $from.after(), { class: "is-editing" })]) : null;
    },
    handleKeyDown(view, event) {
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
      const { state } = view, { $head, empty } = state.selection;
      if (!empty || !$head.parent.isTextblock) return false;
      // ```mermaid: the three backticks already made a code block; Enter after its name makes it a diagram.
      if (event.key === "Enter" && $head.parent.type === nodes.code_block && !$head.parent.attrs.params && $head.parent.textContent.trim().toLowerCase() === "mermaid") {
        const pos = $head.before();
        view.dispatch(state.tr.delete($head.start(), $head.end()).setNodeMarkup(pos, null, { params: "mermaid" }).scrollIntoView());
        return true;
      }
      // The code of a drawn diagram is hidden, and the browser's arrow keys would skip it.
      const arrow = ARROWS[event.key];
      if (!arrow || !view.endOfTextblock(arrow[0])) return false;
      const next = TextSelection.findFrom(state.doc.resolve(arrow[1] < 0 ? $head.before() : $head.after()), arrow[1], true);
      if (!next || !isMermaid(next.$head.parent)) return false;
      view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return true;
    },
  },
});
