import { skipElement, type Segment } from './segmenter';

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
  slots: number[];
  leading: string;
  trailing: string;
};

// Only send the visible spelling of inline terms. An opaque wrapper can also
// contain an image, a hidden label or an explicitly excluded subtree.
function inlineTerm(element: Element): string {
  const terms = 'code,kbd,var';
  if (!element.matches(terms) && !element.querySelector(terms)) return '';
  function read(el: Element, inTerm: boolean): string {
    if (skipElement(el) || el.matches('[hidden],[aria-hidden="true"]'))
      return '';
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (
      style?.display === 'none' ||
      style?.visibility === 'hidden' ||
      style?.opacity === '0'
    )
      return '';
    inTerm ||= el.matches(terms);
    return Array.from(el.childNodes, (child) => {
      if (child.nodeType === 1) return read(child as Element, inTerm);
      return inTerm && child.nodeType === 3 ? (child as Text).data : '';
    }).join('');
  }
  const value = read(element, false);
  return value.length <= 512 ? value : '';
}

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
  const slots: number[] = [];
  let slot = 0;
  function tag(value: string) {
    output.push(value);
    slot++;
  }
  function close(depth: number) {
    while (open.length > depth) tag(`</g${open.pop()!.id}>`);
  }
  pieces.forEach(({ node, wrappers }, index) => {
    let depth = 0;
    while (depth < wrappers.length && open[depth]?.element === wrappers[depth])
      depth++;
    close(depth);
    for (const element of wrappers.slice(depth)) {
      const id = groups.push(element);
      open.push({ element, id });
      tag(`<g${id}>`);
    }
    const text = values[index];
    slots.push(slot);
    if (text === undefined) {
      const element = node as Element;
      const id = atoms.push(element);
      const term = inlineTerm(element);
      tag(term ? `<x${id}>${escapeText(term)}</x${id}>` : `<x${id}/>`);
    } else output.push(escapeText(text));
  });
  close(0);
  return { src: output.join(''), groups, atoms, slots, leading, trailing };
}

export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'open' | 'close'; id: number }
  | { kind: 'atom'; id: number; term?: string };

const placeholders = /<x(\d+)>([^<>]*)<\/x\1>|<(\/?)([gx])(\d+)(\s*\/?)>/g;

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
    const [token, pairedId, term, closing, kind, number, suffix = ''] = match;
    const at = match.index;
    if (at > offset)
      parts.push({ kind: 'text', text: decodeText(input.slice(offset, at)) });
    offset = at + token.length;
    const digits = pairedId ?? number;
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
      if (
        closing ||
        (!pairedId && suffix.trim() !== '/') ||
        id > atoms ||
        seenAtoms.has(id)
      )
        return;
      seenAtoms.add(id);
      parts.push(
        pairedId
          ? { kind: 'atom', id, term: decodeText(term!) }
          : { kind: 'atom', id },
      );
    }
  }
  if (stack.length || seenGroups.size !== groups || seenAtoms.size !== atoms)
    return;
  if (offset < input.length)
    parts.push({ kind: 'text', text: decodeText(input.slice(offset)) });
  return parts;
}

export function parsePageTranslation(src: string, dst: string) {
  const { groups, atoms } = placeholderCounts(src);
  const parts = parseTranslation(dst, groups, atoms);
  if (!parts || (!groups && !atoms)) return parts;
  const original = parseTranslation(src, groups, atoms);
  if (!original) return;
  const hasTerms = original.some((part) => part.kind === 'atom' && part.term);
  const word = /[\p{L}\p{N}]/u;
  let i = 0;
  let j = 0;
  while (i < original.length || j < parts.length) {
    const source = original[i],
      target = parts[j];
    const before = source?.kind === 'text' ? source.text : '';
    const after = target?.kind === 'text' ? target.text : '';
    if (source?.kind === 'text') i++;
    if (target?.kind === 'text') j++;
    if (!before && after.trim()) return;
    // In a technical paragraph, losing even one gap can attach a term
    // to the wrong clause while all the marker IDs still appear in order.
    if (hasTerms && word.test(before) && !word.test(after)) return;
    const left = original[i++],
      right = parts[j++];
    if (!left && !right) break;
    if (
      !left ||
      !right ||
      left.kind === 'text' ||
      right.kind === 'text' ||
      left.kind !== right.kind ||
      left.id !== right.id
    )
      return;
    if (
      left.kind === 'atom' &&
      right.kind === 'atom' &&
      right.term !== undefined &&
      left.term !== right.term
    )
      return;
  }
  return parts;
}

export function placeholderCounts(src: string) {
  return {
    groups: [...src.matchAll(/<g\d+>/g)].length,
    atoms: [...src.matchAll(/<x\d+\/?>/g)].length,
  };
}

export function plainTranslation(input: string) {
  return decodeText(input.replace(placeholders, ''));
}
