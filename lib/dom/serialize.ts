import type { Segment } from './segmenter';

export const escapeText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>' } as const;
export const decodeText = (text: string) =>
  text.replace(
    /&(?:amp|lt|gt);/g,
    (entity) => entities[entity as keyof typeof entities],
  );

export type Serialized = {
  src: string;
  groups: Element[];
  atoms: Element[];
  leading: string;
  trailing: string;
};

export function serialize({ pieces }: Segment): Serialized {
  let leading = '';
  let trailing = '';
  const values = pieces.map(({ node, start, end }) =>
    node.nodeType === 3 ? (node as Text).data.slice(start, end) : undefined,
  );
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === undefined) break;
    const trimmed = (values[i] = value.trimStart());
    leading += value.slice(0, value.length - trimmed.length);
    if (trimmed) break;
  }
  for (let i = values.length - 1; i >= 0; i--) {
    const value = values[i];
    if (value === undefined) break;
    const trimmed = (values[i] = value.trimEnd());
    trailing = value.slice(trimmed.length) + trailing;
    if (trimmed) break;
  }

  const groups: Element[] = [];
  const atoms: Element[] = [];
  const open: { element: Element; id: number }[] = [];
  const output: string[] = [];
  function close(depth: number) {
    while (open.length > depth) output.push(`</g${open.pop()!.id}>`);
  }
  pieces.forEach(({ node, wrappers }, index) => {
    let depth = 0;
    while (depth < wrappers.length && open[depth]?.element === wrappers[depth])
      depth++;
    close(depth);
    for (const element of wrappers.slice(depth)) {
      const id = groups.push(element);
      open.push({ element, id });
      output.push(`<g${id}>`);
    }
    const text = values[index];
    output.push(
      text === undefined
        ? `<x${atoms.push(node as Element)}/>`
        : escapeText(text),
    );
  });
  close(0);
  return { src: output.join(''), groups, atoms, leading, trailing };
}

export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'open' | 'close' | 'atom'; id: number };

const placeholders = /<(\/?)([gx])(\d+)(\s*\/?)>/g;

export function parseTranslation(
  input: string,
  groups: number,
  atoms: number,
): Part[] | undefined {
  const parts: Part[] = [];
  const stack: number[] = [];
  const seenGroups = new Set<number>();
  const seenAtoms = new Set<number>();
  let offset = 0;
  for (const match of input.matchAll(placeholders)) {
    const [token, closing, kind, digits, suffix = ''] = match;
    const at = match.index;
    if (at > offset)
      parts.push({ kind: 'text', text: decodeText(input.slice(offset, at)) });
    offset = at + token.length;
    const id = Number(digits);
    if (!id || String(id) !== digits) return;
    if (kind === 'g') {
      if (suffix.trim() || id > groups) return;
      if (closing) {
        if (stack.pop() !== id) return;
        parts.push({ kind: 'close', id });
      } else {
        if (seenGroups.has(id)) return;
        seenGroups.add(id);
        stack.push(id);
        parts.push({ kind: 'open', id });
      }
    } else {
      if (closing || suffix.trim() !== '/' || id > atoms || seenAtoms.has(id))
        return;
      seenAtoms.add(id);
      parts.push({ kind: 'atom', id });
    }
  }
  if (stack.length || seenGroups.size !== groups) return;
  if (offset < input.length)
    parts.push({ kind: 'text', text: decodeText(input.slice(offset)) });
  for (let id = 1; id <= atoms; id++)
    if (!seenAtoms.has(id)) parts.push({ kind: 'atom', id });
  return parts;
}

export function placeholderCounts(src: string) {
  return {
    groups: [...src.matchAll(/<g\d+>/g)].length,
    atoms: [...src.matchAll(/<x\d+\/>/g)].length,
  };
}

export function plainTranslation(input: string) {
  return decodeText(input.replace(placeholders, ''));
}
