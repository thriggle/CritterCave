let sharedTemplate: HTMLTemplateElement | null = null;

function getSharedTemplate(): HTMLTemplateElement {
  if (!sharedTemplate) {
    sharedTemplate = document.createElement('template');
  }
  return sharedTemplate;
}

function getNodeKey(node: Node): string | null {
  if (node.nodeType !== 1) return null;
  const el = node as Element;

  const id = el.getAttribute('id');
  if (id) return `${el.tagName}:id:${id}`;

  const action = el.getAttribute('data-action');
  if (action !== null) {
    const dataParts: string[] = [];
    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i];
      if (attr.name.startsWith('data-') && attr.name !== 'data-action') {
        dataParts.push(`${attr.name}=${attr.value}`);
      }
    }
    dataParts.sort();
    return `${el.tagName}:action:${action}|${dataParts.join('&')}`;
  }

  const slider = el.getAttribute('data-audio-slider');
  if (slider !== null) return `${el.tagName}:slider:${slider}`;

  const audioVal = el.getAttribute('data-audio-val');
  if (audioVal !== null) return `${el.tagName}:audioval:${audioVal}`;

  const prioritySlider = el.getAttribute('data-job-priority-slider');
  if (prioritySlider !== null) return `${el.tagName}:jobprio-slider:${prioritySlider}`;

  const priorityInput = el.getAttribute('data-job-priority-input');
  if (priorityInput !== null) return `${el.tagName}:jobprio-input:${priorityInput}`;

  const priorityVal = el.getAttribute('data-job-priority-val');
  if (priorityVal !== null) return `${el.tagName}:jobprio-val:${priorityVal}`;

  return null;
}

function canMorphUnkeyedNode(existing: Node, next: Node): boolean {
  if (existing.nodeType !== next.nodeType) return false;
  if (existing.nodeType !== 1) return true;

  const existingEl = existing as Element;
  const nextEl = next as Element;
  if (existingEl.tagName !== nextEl.tagName) return false;
  if (getNodeKey(existingEl) !== null) return false;
  if (existingEl.tagName === 'INPUT') {
    return existingEl.getAttribute('type') === nextEl.getAttribute('type');
  }
  return true;
}

function morphAttributes(target: Element, source: Element): void {
  const isFocusedInput =
    target.tagName === 'INPUT' &&
    typeof document !== 'undefined' &&
    document.activeElement === target;

  // Remove stale attributes
  for (let i = target.attributes.length - 1; i >= 0; i--) {
    const name = target.attributes[i].name;
    if (!source.hasAttribute(name)) {
      if (isFocusedInput && name === 'value') continue;
      target.removeAttribute(name);
    }
  }

  // Add or update changed attributes
  for (let i = 0; i < source.attributes.length; i++) {
    const { name, value } = source.attributes[i];
    if (isFocusedInput && name === 'value') continue;
    if (target.getAttribute(name) !== value) {
      target.setAttribute(name, value);
    }
  }

  // Keep live form control properties in sync with attributes
  if (target.tagName === 'INPUT') {
    const input = target as HTMLInputElement;
    if (!isFocusedInput) {
      const nextValue = source.getAttribute('value') ?? '';
      if (input.value !== nextValue) {
        input.value = nextValue;
      }
    }
    const nextChecked = source.hasAttribute('checked');
    if (input.checked !== nextChecked) {
      input.checked = nextChecked;
    }
  }
}

function morphNode(target: Node, source: Node): void {
  if (target.nodeType !== 1) {
    if (target.nodeValue !== source.nodeValue) {
      target.nodeValue = source.nodeValue;
    }
    return;
  }

  morphAttributes(target as Element, source as Element);
  morphChildren(target as ParentNode, source as ParentNode);
}

/**
 * Reconciles `parent`'s child nodes to match `nextParent`'s child nodes in place,
 * preserving existing DOM elements (and thus hover/active/focus states, CSS
 * transitions, and pending clicks) instead of tearing them down via innerHTML.
 */
export function morphChildren(parent: ParentNode, nextParent: ParentNode): void {
  const nextChildren = Array.from(nextParent.childNodes);

  // Index existing keyed elements in document order for stable reuse across shifts
  const keyedExisting = new Map<string, Element[]>();
  const existingSnapshot = Array.from(parent.childNodes);
  for (const node of existingSnapshot) {
    const key = getNodeKey(node);
    if (key === null) continue;
    const list = keyedExisting.get(key);
    if (list) {
      list.push(node as Element);
    } else {
      keyedExisting.set(key, [node as Element]);
    }
  }

  // Track how many times each key is still needed by upcoming nextChildren
  const remainingNextKeyCounts = new Map<string, number>();
  const nextKeys = nextChildren.map((node) => {
    const key = getNodeKey(node);
    if (key !== null) {
      remainingNextKeyCounts.set(key, (remainingNextKeyCounts.get(key) ?? 0) + 1);
    }
    return key;
  });

  const consumed = new Set<Node>();
  let cursor: Node | null = parent.firstChild;

  const popExistingKeyed = (key: string): Element | null => {
    const list = keyedExisting.get(key);
    if (!list) return null;
    while (list.length > 0) {
      const candidate = list.shift()!;
      if (!consumed.has(candidate) && candidate.parentNode === parent) {
        return candidate;
      }
    }
    return null;
  };

  for (let i = 0; i < nextChildren.length; i++) {
    const nextNode = nextChildren[i];
    const nextKey = nextKeys[i];

    if (nextKey !== null) {
      remainingNextKeyCounts.set(nextKey, (remainingNextKeyCounts.get(nextKey) ?? 1) - 1);
      const match = popExistingKeyed(nextKey);
      if (match) {
        if (match !== cursor) {
          parent.insertBefore(match, cursor);
        }
        morphNode(match, nextNode);
        consumed.add(match);
        cursor = match.nextSibling;
      } else {
        parent.insertBefore(nextNode, cursor);
        consumed.add(nextNode);
      }
      continue;
    }

    // For unkeyed nodes, avoid morphing or destroying a keyed sibling that is
    // still needed later in this pass, and drop obsolete keyed siblings first.
    while (cursor) {
      const cursorKey = getNodeKey(cursor);
      if (cursorKey === null) break;
      if ((remainingNextKeyCounts.get(cursorKey) ?? 0) > 0) {
        cursor = cursor.nextSibling;
      } else {
        const toRemove = cursor;
        cursor = cursor.nextSibling;
        parent.removeChild(toRemove);
      }
    }

    if (cursor && canMorphUnkeyedNode(cursor, nextNode)) {
      morphNode(cursor, nextNode);
      consumed.add(cursor);
      cursor = cursor.nextSibling;
    } else {
      parent.insertBefore(nextNode, cursor);
      consumed.add(nextNode);
    }
  }

  // Remove any leftover trailing nodes that were not matched or consumed
  while (cursor) {
    const next = cursor.nextSibling;
    parent.removeChild(cursor);
    cursor = next;
  }
}

export function patchHtmlContent(container: HTMLElement, nextHtml: string): void {
  if (nextHtml.length === 0) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    return;
  }

  const template = getSharedTemplate();
  template.innerHTML = nextHtml;
  morphChildren(container, template.content);
}
