import { describe, expect, it } from 'vitest';

import { morphChildren } from '../src/ui/domPatch';

interface FakeAttr {
  name: string;
  value: string;
}

class FakeNode {
  nodeType: number;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue: string | null;

  constructor(nodeType: number, nodeValue: string | null = null) {
    this.nodeType = nodeType;
    this.nodeValue = nodeValue;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx === -1 || idx + 1 >= this.parentNode.childNodes.length) return null;
    return this.parentNode.childNodes[idx + 1];
  }

  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FakeNode, refNode: FakeNode | null): FakeNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (refNode === null) {
      this.childNodes.push(child);
    } else {
      const idx = this.childNodes.indexOf(refNode);
      if (idx === -1) {
        this.childNodes.push(child);
      } else {
        this.childNodes.splice(idx, 0, child);
      }
    }
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class FakeText extends FakeNode {
  constructor(text: string) {
    super(3, text);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  private attrMap = new Map<string, string>();
  value = '';
  checked = false;

  constructor(tagName: string, attrs: Record<string, string> = {}, children: FakeNode[] = []) {
    super(1, null);
    this.tagName = tagName.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
    for (const child of children) {
      this.appendChild(child);
    }
  }

  get attributes(): FakeAttr[] {
    return Array.from(this.attrMap.entries()).map(([name, value]) => ({ name, value }));
  }

  getAttribute(name: string): string | null {
    return this.attrMap.has(name) ? this.attrMap.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrMap.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrMap.set(name, value);
    if (this.tagName === 'INPUT' && name === 'value') {
      this.value = value;
    }
    if (this.tagName === 'INPUT' && name === 'checked') {
      this.checked = true;
    }
  }

  removeAttribute(name: string): void {
    this.attrMap.delete(name);
    if (this.tagName === 'INPUT' && name === 'checked') {
      this.checked = false;
    }
  }

  get textContent(): string {
    return this.childNodes
      .map((n) => (n.nodeType === 3 ? n.nodeValue ?? '' : (n as FakeElement).textContent))
      .join('');
  }
}

function el(
  tag: string,
  attrs: Record<string, string> = {},
  children: Array<FakeNode | string> = []
): FakeElement {
  return new FakeElement(
    tag,
    attrs,
    children.map((c) => (typeof c === 'string' ? new FakeText(c) : c))
  );
}

function serialize(node: FakeNode): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  const e = node as FakeElement;
  const attrs = e.attributes
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ` ${a.name}="${a.value}"`)
    .join('');
  return `<${e.tagName.toLowerCase()}${attrs}>${e.childNodes.map(serialize).join('')}</${e.tagName.toLowerCase()}>`;
}

describe('morphChildren', () => {
  it('preserves button node identity while sibling timer text and progress bar update', () => {
    const cancelBtn = el(
      'button',
      { 'data-action': 'cancel-slot-craft', 'data-chamber-id': 'c1', 'data-slot-index': '0' },
      ['Cancel Craft']
    );
    const barFill = el('div', { class: 'progress-fill', style: 'width:12%' });
    const live = el('div', { class: 'section-card' }, [
      el('div', { class: 'small-note' }, ['Harvest Cycle: 12%']),
      el('div', { class: 'progress-track' }, [barFill]),
      cancelBtn
    ]);

    const next = el('div', { class: 'section-card' }, [
      el('div', { class: 'small-note' }, ['Harvest Cycle: 47%']),
      el('div', { class: 'progress-track' }, [
        el('div', { class: 'progress-fill', style: 'width:47%' })
      ]),
      el(
        'button',
        { 'data-action': 'cancel-slot-craft', 'data-chamber-id': 'c1', 'data-slot-index': '0' },
        ['Cancel Craft']
      )
    ]);

    const liveRoot = el('div', {}, [live]);
    const nextRoot = el('div', {}, [next]);
    morphChildren(liveRoot as unknown as ParentNode, nextRoot as unknown as ParentNode);

    expect(live.childNodes[2]).toBe(cancelBtn);
    expect(live.childNodes[1].childNodes[0]).toBe(barFill);
    expect(barFill.getAttribute('style')).toBe('width:47%');
    expect((live.childNodes[0] as FakeElement).textContent).toBe('Harvest Cycle: 47%');
    expect(serialize(liveRoot)).toBe(serialize(nextRoot));
  });

  it('preserves button identity when its own label and disabled state change', () => {
    const btn = el(
      'button',
      {
        'data-action': 'build-component',
        'data-chamber-id': 'c1',
        'data-slot-index': '0',
        'data-component': 'den',
        disabled: ''
      },
      ['Build']
    );
    const liveRoot = el('div', {}, [btn]);
    const nextRoot = el('div', {}, [
      el(
        'button',
        {
          'data-action': 'build-component',
          'data-chamber-id': 'c1',
          'data-slot-index': '0',
          'data-component': 'den',
          class: 'btn-primary'
        },
        ['Build Now']
      )
    ]);

    morphChildren(liveRoot as unknown as ParentNode, nextRoot as unknown as ParentNode);

    expect(liveRoot.childNodes[0]).toBe(btn);
    expect(btn.hasAttribute('disabled')).toBe(false);
    expect(btn.getAttribute('class')).toBe('btn-primary');
    expect(btn.textContent).toBe('Build Now');
  });

  it('reuses keyed buttons when siblings are inserted or removed before them', () => {
    const btnA = el('button', { 'data-action': 'a', 'data-id': '1' }, ['A']);
    const btnB = el('button', { 'data-action': 'b', 'data-id': '2' }, ['B']);
    const liveRoot = el('div', {}, [btnA, btnB]);

    const nextInserted = el('div', {}, [
      el('div', { class: 'warning' }, ['Low materials']),
      el('button', { 'data-action': 'a', 'data-id': '1' }, ['A']),
      el('button', { 'data-action': 'b', 'data-id': '2' }, ['B'])
    ]);
    morphChildren(liveRoot as unknown as ParentNode, nextInserted as unknown as ParentNode);

    expect(liveRoot.childNodes.length).toBe(3);
    expect(liveRoot.childNodes[1]).toBe(btnA);
    expect(liveRoot.childNodes[2]).toBe(btnB);

    const nextRemoved = el('div', {}, [
      el('button', { 'data-action': 'b', 'data-id': '2' }, ['B'])
    ]);
    morphChildren(liveRoot as unknown as ParentNode, nextRemoved as unknown as ParentNode);

    expect(liveRoot.childNodes.length).toBe(1);
    expect(liveRoot.childNodes[0]).toBe(btnB);
  });

  it('does not overwrite dead keyed siblings into unrelated unkeyed siblings', () => {
    const liveRoot = el('div', {}, [
      el('button', { 'data-action': 'old-btn' }, ['Old']),
      el('div', { class: 'note' }, ['Keep me'])
    ]);
    const keptNote = liveRoot.childNodes[1];

    const nextRoot = el('div', {}, [el('div', { class: 'note' }, ['Keep me updated'])]);
    morphChildren(liveRoot as unknown as ParentNode, nextRoot as unknown as ParentNode);

    expect(liveRoot.childNodes.length).toBe(1);
    expect(liveRoot.childNodes[0]).toBe(keptNote);
    expect((keptNote as FakeElement).textContent).toBe('Keep me updated');
  });

  it('keeps focused input value intact while updating unfocused inputs', () => {
    const focused = el('input', { type: 'range', 'data-audio-slider': 'masterVolume', value: '35' });
    const unfocused = el('input', { type: 'range', 'data-audio-slider': 'musicVolume', value: '20' });
    const liveRoot = el('div', {}, [focused, unfocused]);

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { activeElement: focused };
    try {
      const nextRoot = el('div', {}, [
        el('input', { type: 'range', 'data-audio-slider': 'masterVolume', value: '80' }),
        el('input', { type: 'range', 'data-audio-slider': 'musicVolume', value: '60' })
      ]);
      morphChildren(liveRoot as unknown as ParentNode, nextRoot as unknown as ParentNode);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }

    expect(liveRoot.childNodes[0]).toBe(focused);
    expect(focused.value).toBe('35');
    expect(liveRoot.childNodes[1]).toBe(unfocused);
    expect(unfocused.value).toBe('60');
  });

  it('preserves keyed job priority slider, input, and badge nodes across updates', () => {
    const slider = el('input', {
      type: 'range',
      'data-job-priority-slider': 'tend_egg_nest',
      value: '64'
    });
    const numInput = el('input', {
      type: 'number',
      'data-job-priority-input': 'tend_egg_nest',
      value: '64'
    });
    const badge = el('span', { 'data-job-priority-val': 'tend_egg_nest' }, ['64']);
    const liveRoot = el('div', {}, [slider, numInput, badge]);

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { activeElement: numInput };
    try {
      const nextRoot = el('div', {}, [
        el('input', {
          type: 'range',
          'data-job-priority-slider': 'tend_egg_nest',
          value: '95'
        }),
        el('input', {
          type: 'number',
          'data-job-priority-input': 'tend_egg_nest',
          value: '95'
        }),
        el('span', { 'data-job-priority-val': 'tend_egg_nest' }, ['95'])
      ]);
      morphChildren(liveRoot as unknown as ParentNode, nextRoot as unknown as ParentNode);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }

    expect(liveRoot.childNodes[0]).toBe(slider);
    expect(slider.value).toBe('95');
    expect(liveRoot.childNodes[1]).toBe(numInput);
    expect(numInput.value).toBe('64');
    expect(liveRoot.childNodes[2]).toBe(badge);
    expect(badge.textContent).toBe('95');
  });
});
