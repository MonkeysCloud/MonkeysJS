import { expect, it, vi } from 'vitest';
import { processDirectives } from '../../src/live/directives.js';

it('dispatches Live arguments as literals and does not dispatch invalid expressions', () => {
  const root = document.createElement('section');
  root.dataset.mlId = 'draft';
  root.innerHTML = `<button ml:click="save(2, 'draft', {reviewed: true})"></button>
    <button ml:click="refresh()"></button>
    <button ml:click="save(getDraft())"></button>`;
  const manager = { callAction: vi.fn() };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    processDirectives(root, manager);
    for (const button of root.children) button.click();
    expect(manager.callAction.mock.calls).toEqual([
      ['draft', 'save', [2, 'draft', { reviewed: true }]],
      ['draft', 'refresh', []],
    ]);
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
});
