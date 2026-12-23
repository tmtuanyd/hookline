/** One printed line of a JSON document, ready to be coloured and folded. */
export type JsonLine = {
  indent: number;
  tokens: JsonToken[];
  /** Set on a line that opens an object or array: the index of the line that closes it. */
  closesAt: number | null;
  /** What a folded line shows instead of its content. */
  summary: string | null;
};
export type JsonToken = { kind: 'key' | 'string' | 'number' | 'literal' | 'punctuation'; text: string };

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Pretty-prints JSON into lines. Returns null for text that is not JSON. */
export function toJsonLines(source: string): JsonLine[] | null {
  let value: JsonValue;
  try {
    value = JSON.parse(source) as JsonValue;
  } catch {
    return null;
  }
  const lines: JsonLine[] = [];
  print(lines, value, 0, [], '');
  return lines;
}

function print(lines: JsonLine[], value: JsonValue, indent: number, lead: JsonToken[], trail: string): void {
  const end = trail === '' ? [] : [punctuation(trail)];
  if (value === null || typeof value !== 'object') {
    lines.push({ indent, tokens: [...lead, scalar(value), ...end], closesAt: null, summary: null });
    return;
  }
  const isArray = Array.isArray(value);
  const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
  const entries: [string | null, JsonValue][] = isArray
    ? value.map((item) => [null, item])
    : Object.entries(value);
  if (entries.length === 0) {
    lines.push({
      indent,
      tokens: [...lead, punctuation(open + close), ...end],
      closesAt: null,
      summary: null,
    });
    return;
  }
  const opening: JsonLine = {
    indent,
    tokens: [...lead, punctuation(open)],
    closesAt: null,
    summary: `${entries.length} ${isArray ? 'item' : 'field'}${entries.length === 1 ? '' : 's'} ${close}${trail}`,
  };
  lines.push(opening);
  for (const [index, [key, item]] of entries.entries()) {
    const itemLead: JsonToken[] =
      key === null ? [] : [{ kind: 'key', text: JSON.stringify(key) }, punctuation(': ')];
    print(lines, item, indent + 1, itemLead, index < entries.length - 1 ? ',' : '');
  }
  opening.closesAt = lines.length;
  lines.push({ indent, tokens: [punctuation(close), ...end], closesAt: null, summary: null });
}

function scalar(value: string | number | boolean | null): JsonToken {
  const kind = typeof value === 'string' ? 'string' : typeof value === 'number' ? 'number' : 'literal';
  return { kind, text: JSON.stringify(value) };
}

function punctuation(text: string): JsonToken {
  return { kind: 'punctuation', text };
}

/** The lines left to show when the lines at the given indexes are folded. */
export function visibleLines(lines: readonly JsonLine[], folded: ReadonlySet<number>): number[] {
  const visible: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    visible.push(index);
    const closesAt = lines[index]?.closesAt;
    if (closesAt != null && folded.has(index)) index = closesAt;
  }
  return visible;
}
