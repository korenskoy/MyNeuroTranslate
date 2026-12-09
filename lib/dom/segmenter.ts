export type Piece = {
  node: Text | Element;
  wrappers: Element[];
  start?: number;
  end?: number;
};
export type Segment = { block: Element; pieces: Piece[] };

// GitHub marks inline code as .notranslate. Keep these literal terms in the
// sentence as opaque elements, just as we do for unmarked code.
const excluded =
  'head,script,style,noscript,template,pre,textarea,input,select,svg,math,canvas,iframe,object,embed,[contenteditable],[translate="no" i],.notranslate:not(code,kbd,var),mnt-t,mnt-indicator';
const controls =
  'button,label,summary,menu li,[role~="button"],[role~="tab"],[role~="menuitem"],[role~="menuitemcheckbox"],[role~="menuitemradio"],[role~="option"],nav a,[role~="navigation"] a';

export function insideControl(element: Element) {
  return element.closest(controls) !== null;
}

const blocks = new Set(
  'address article aside blockquote caption dd details dialog dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p section table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
const inline = new Set(
  'abbr b bdi bdo br cite data del dfn em i img ins kbd mark q ruby rp rt s samp small strong sub sup time u var wbr'.split(
    ' ',
  ),
);
const opaque = new Set(['br', 'img', 'code', 'kbd', 'var', 'wbr']);
const html = 'http://www.w3.org/1999/xhtml';

export function skipElement(element: Element) {
  return element.namespaceURI !== html || element.matches(excluded);
}

function displayKind(element: Element): 'block' | 'inline' | 'transparent' {
  const tag = element.localName;
  if (blocks.has(tag) || element.matches(controls)) return 'block';
  if (inline.has(tag)) return 'inline';
  const display =
    element.ownerDocument.defaultView?.getComputedStyle(element).display;
  if (display === 'contents' || element.hasAttribute('is') || tag.includes('-'))
    return 'transparent';
  if (display?.startsWith('inline')) return 'inline';
  return (display && display !== 'none') || tag === 'div' ? 'block' : 'inline';
}

export function segmentRegion(node: Node): Element | ShadowRoot | null {
  if (node instanceof ShadowRoot) return node;
  if (node instanceof Document) return node.body;
  const root = node.getRootNode();
  let boundary: Element | undefined;
  for (
    let element = node instanceof Element ? node : node.parentElement;
    element;
    element = element.parentElement
  ) {
    if (skipElement(element) || opaque.has(element.localName)) return null;
    if (!boundary && displayKind(element) === 'block') boundary = element;
  }
  return (
    boundary ??
    (root instanceof ShadowRoot ? root : (node.ownerDocument?.body ?? null))
  );
}

export function* walkSegments(
  document: Document,
  root: Element | ShadowRoot | null = document.body,
  observeShadow?: (root: ShadowRoot) => void,
  readText: (node: Text) => string = (node) => node.data,
): Generator<Segment | undefined> {
  if (!root || document.designMode === 'on') return;
  if (root instanceof Element && (skipElement(root) || root.closest(excluded)))
    return;
  if (root instanceof ShadowRoot) observeShadow?.(root);
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  let block: Element = root instanceof ShadowRoot ? root.host : root;
  if (root instanceof Element && root.shadowRoot)
    yield* walkSegments(document, root.shadowRoot, observeShadow, readText);
  let wrappers: Element[] = [];
  let pieces: Piece[] = [];
  let hasLetters = false;
  let textCount = 0;
  let run = 0;

  function flush(): Segment | undefined {
    const segment = hasLetters ? { block, pieces } : undefined;
    pieces = [];
    hasLetters = false;
    run++;
    return segment;
  }

  type Frame = {
    block: Element;
    wrappers: Element[];
    kind: ReturnType<typeof displayKind>;
    run: number;
    textCount: number;
    start: number;
  };
  const frames: Frame[] = [];
  let node = walker.firstChild();
  while (node) {
    let descend = false;
    if (node.nodeType === Node.TEXT_NODE) {
      const value = readText(node as Text);
      pieces.push({ node: node as Text, wrappers: wrappers.slice() });
      hasLetters ||= /\p{L}/u.test(value);
      if (value.trim()) textCount++;
    } else {
      const element = node as Element;
      if (skipElement(element)) {
        if (
          !element.matches('mnt-t,mnt-indicator') &&
          displayKind(element) === 'block'
        )
          yield flush();
      } else {
        if (element.shadowRoot)
          yield* walkSegments(
            document,
            element.shadowRoot,
            observeShadow,
            readText,
          );
        const kind = displayKind(element);
        const tag = element.localName;
        if (tag === 'code' && kind === 'block') {
          yield flush();
        } else if (opaque.has(tag)) {
          pieces.push({ node: element, wrappers: wrappers.slice() });
        } else {
          const frame = {
            block,
            wrappers,
            kind,
            run,
            textCount,
            start: pieces.length,
          };
          if (kind === 'block') {
            yield flush();
            block = element;
            wrappers = [];
          } else if (kind === 'inline') {
            wrappers = [...wrappers, element];
          }
          frames.push(frame);
          descend = true;
        }
      }
    }
    yield undefined;
    if (descend) {
      const child = walker.firstChild();
      if (child) {
        node = child;
        continue;
      }
    }
    for (;;) {
      if (descend) {
        const frame = frames.pop()!;
        if (frame.kind === 'block') yield flush();
        block = frame.block;
        wrappers = frame.wrappers;
        if (
          frame.kind === 'inline' &&
          run === frame.run &&
          textCount === frame.textCount
        ) {
          pieces.splice(frame.start);
          pieces.push({
            node: walker.currentNode as Element,
            wrappers: wrappers.slice(),
          });
        }
        yield undefined;
      }
      node = walker.nextSibling();
      if (node) break;
      if (!walker.parentNode() || walker.currentNode === root) {
        yield flush();
        return;
      }
      descend = true;
    }
  }
}
