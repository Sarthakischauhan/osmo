export interface MarkupElement {
  tag: string;
  attrs: ReadonlyMap<string, string>;
  children: MarkupNode[];
}

export type MarkupNode = MarkupElement | string;

export interface MarkupLimits {
  chars: number;
  elements: number;
  depth: number;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export class MarkupError extends Error {}

function decode(text: string): string {
  return text.replace(/&([^;&]*;?)/g, (_, body: string) => {
    const name = body.endsWith(";") ? body.slice(0, -1) : "";
    const named = Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : undefined;
    if (named !== undefined) return named;
    const numeric = /^#(?:x([0-9a-f]{1,6})|(\d{1,7}))$/i.exec(name);
    const code = numeric ? parseInt(numeric[1] ?? numeric[2]!, numeric[1] ? 16 : 10) : NaN;
    if (!(code >= 0x20 || code === 0x9 || code === 0xa || code === 0xd) || code > 0x10ffff) throw new MarkupError("unknown entity");
    return String.fromCodePoint(code);
  });
}

class Reader {
  private at = 0;

  constructor(private readonly source: string) {}

  get done(): boolean {
    return this.at >= this.source.length;
  }

  take(prefix: string): boolean {
    if (!this.source.startsWith(prefix, this.at)) return false;
    this.at += prefix.length;
    return true;
  }

  until(end: string): string {
    const stop = this.source.indexOf(end, this.at);
    if (stop < 0) throw new MarkupError(`missing ${end}`);
    const text = this.source.slice(this.at, stop);
    this.at = stop + end.length;
    return text;
  }

  text(): string {
    const stop = this.source.indexOf("<", this.at);
    const end = stop < 0 ? this.source.length : stop;
    const text = this.source.slice(this.at, end);
    this.at = end;
    return text;
  }

  match(sticky: RegExp): RegExpExecArray | null {
    sticky.lastIndex = this.at;
    const found = sticky.exec(this.source);
    if (found) this.at = sticky.lastIndex;
    return found;
  }
}

function openTag(reader: Reader): { element: MarkupElement; closed: boolean } {
  const name = reader.match(/[A-Za-z_][\w.:-]*/y);
  if (!name) throw new MarkupError("bad tag");
  const attrs = new Map<string, string>();
  for (;;) {
    const attr = reader.match(/\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y);
    if (!attr) break;
    if (attrs.has(attr[1]!)) throw new MarkupError("repeated attribute");
    attrs.set(attr[1]!, decode(attr[2] ?? attr[3] ?? ""));
  }
  const end = reader.match(/\s*(\/?)>/y);
  if (!end) throw new MarkupError("bad attribute");
  return { element: { tag: name[0], attrs, children: [] }, closed: end[1] === "/" };
}

export function parseMarkup(source: string, limits: MarkupLimits): MarkupElement {
  if (source.length > limits.chars) throw new MarkupError("too long");
  const reader = new Reader(source.trim());
  if (reader.take("<?xml")) reader.until("?>");
  const open: MarkupElement[] = [];
  let root: MarkupElement | null = null;
  let elements = 0;
  while (!reader.done) {
    const parent = open[open.length - 1];
    if (reader.take("<!--")) {
      reader.until("-->");
    } else if (reader.take("<![CDATA[")) {
      if (!parent) throw new MarkupError("text outside the drawing");
      parent.children.push(reader.until("]]>"));
    } else if (reader.take("</")) {
      const name = reader.until(">").trim();
      if (!parent || parent.tag !== name) throw new MarkupError(`unexpected </${name}>`);
      open.pop();
    } else if (reader.take("<")) {
      if (root && !parent) throw new MarkupError("more than one root");
      if (++elements > limits.elements) throw new MarkupError("too many elements");
      const { element, closed } = openTag(reader);
      if (parent) parent.children.push(element);
      else root = element;
      if (!closed) open.push(element);
      if (open.length > limits.depth) throw new MarkupError("nested too deep");
    } else {
      const text = decode(reader.text());
      if (parent) parent.children.push(text);
      else if (text.trim()) throw new MarkupError("text outside the drawing");
    }
  }
  if (!root || open.length > 0) throw new MarkupError("unclosed element");
  return root;
}
