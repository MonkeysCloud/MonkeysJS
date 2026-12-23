import { describe, expect, it, vi } from 'vitest';
import { effect, reactive, stop } from '../src/core/reactive.js';
import {
  evaluateExpression as evaluate,
  executeExpression as execute,
  parseDataExpression as data,
  setExpression as set,
} from '../src/dom/expression.js';

describe('directive expressions', () => {
  it('respects precedence, associativity and grouping', () => {
    expect(evaluate('1 + 2 * 3 ** 2')).toBe(19);
    expect(evaluate('2 ** 3 ** 2')).toBe(512);
    expect(evaluate('(2 + 3) * (8 - 5)')).toBe(15);
    expect(evaluate('10 - 5 - 2')).toBe(3);
    expect(evaluate('1 << 2 + 1')).toBe(8);
    expect(evaluate("3 == '3' && 3 !== '3' && ~2 < -2")).toBe(true);
    expect(evaluate("typeof '++' === 'string' && !false")).toBe(true);
    expect(evaluate('false ? 1 : true ? 2 : 3')).toBe(2);
  });

  it('tokenizes literals, comments, and unicode names without treating strings as operators', () => {
    expect(evaluate(String.raw`["\u{1f412}", '\x21\n', 'x\'y', 0x10, .5e1, 0b11, café, ']',] /* end */`,
      { café: 'coffee' })).toEqual(['🐒', '!\n', "x'y", 16, 5, 3, 'coffee', ']']);
    expect(evaluate('{ done: todo.done, size, [todo.kind]: 5 }', {
      todo: { done: true, kind: 'type' }, size: 'small',
    })).toEqual({ done: true, size: 'small', type: 5 });
  });

  it('resolves scope before helpers and preserves receivers for scoped and member calls', () => {
    const scope = {
      count: 2,
      add(amount) { return this.count + amount; },
      item: { count: 4, add(amount) { return this.count + amount; } },
      words: ['hello', 'world'],
      key: 'add',
    };
    expect(evaluate('(add)(3) + item[key](2)', scope, { add: () => 100 })).toBe(11);
    expect(evaluate("words.join(' ').toUpperCase()", scope)).toBe('HELLO WORLD');
    expect(evaluate('$el.value + $refs.input.value', scope, {
      $el: { value: 'a' }, $refs: { input: { value: 'b' } },
    })).toBe('ab');
    const element = document.createElement('input');
    const focus = vi.spyOn(element, 'focus');
    evaluate('$el.focus()', scope, { $el: element });
    expect(focus).toHaveBeenCalledOnce();
  });

  it('short circuits operators, ternaries and optional chains', () => {
    const mark = vi.fn(() => 7);
    const scope = { mark, empty: null };
    expect(evaluate("[false && mark(), true || mark(), 0 ?? mark(), true ? 2 : mark()]", scope))
      .toEqual([false, true, 0, 2]);
    expect(evaluate('empty?.[mark()].value', scope)).toBeUndefined();
    expect(evaluate('empty?.(mark()) ?? "absent"', scope)).toBe('absent');
    expect(mark).not.toHaveBeenCalled();
    expect(evaluate('empty ?? mark()', scope)).toBe(7);
    expect(mark).toHaveBeenCalledOnce();
    expect(() => evaluate('(empty?.item).value', scope)).toThrow(TypeError);
  });

  it('executes ordered statements with assignment and prefix/postfix updates', () => {
    const scope = { count: '2', next: 0, ready: false, note: null };
    const dispatch = vi.fn();
    const result = execute(`; next = count++; next += ++count;
      ready ||= true; note ??= $event.detail.msg;
      $dispatch('saved', { total: next, note }), --count;`, scope, {
      $event: { detail: { msg: 'hello' } }, $dispatch: dispatch,
    });
    expect(result).toBe(3);
    expect(scope).toEqual({ count: 3, next: 6, ready: true, note: 'hello' });
    expect(dispatch).toHaveBeenCalledWith('saved', { total: 6, note: 'hello' });
    expect(execute('next = count = 8', scope)).toBe(8);
    expect(execute('ready || (next = 0); next', scope)).toBe(8);
  });

  it('evaluates compound targets once and keeps reads and writes on reactive proxies', () => {
    const row = vi.fn(() => 0);
    const scope = reactive({
      rows: [{ quantity: 1, add(amount) { this.quantity += amount; } }], row,
    });
    const observed = [];
    const runner = effect(() => observed.push(evaluate('rows[0].quantity', scope)));
    try {
      expect(execute('rows[row()].quantity += 2', scope)).toBe(3);
      expect(row).toHaveBeenCalledOnce();
      expect(set('rows[0].quantity', scope, 4)).toBe(4);
      execute('rows[0].add(2)', scope);
      expect(observed).toEqual([1, 3, 4, 6]);
      expect(set('created', scope, true)).toBe(true);
      expect(evaluate('created', scope)).toBe(true);
    } finally {
      stop(runner);
    }
  });

  it('rejects malformed input before running statements, and rejects writes in read mode', () => {
    const scope = { value: 1, nested: null };
    for (const source of ['value = 2', 'value++', 'false && (++value)', 'value; value', 'value.', '()',
      'value => value', 'value +', '0b2', '"unterminated', 'null ?? true && false', '-2 ** 2']) {
      expect(() => evaluate(source, scope), source).toThrow(SyntaxError);
    }
    expect(() => execute('value = 2; 3++', scope)).toThrow(SyntaxError);
    expect(() => execute('value = 2,;', scope)).toThrow(SyntaxError);
    expect(() => execute('nested?.value = 2', scope)).toThrow(SyntaxError);
    expect(() => set('value + 1', scope, 2)).toThrow(SyntaxError);
    expect(() => set('nested?.value', scope, 2)).toThrow(SyntaxError);
    expect(scope.value).toBe(1);
  });

  it('does not resolve ambient or inherited names, or expose blocked properties', () => {
    const scope = Object.assign(Object.create({ inherited: 1 }), {
      item: {}, key: 'prototype', list: [], ambient: globalThis, dynamic: globalThis.Function,
    });
    for (const source of ['inherited', 'window', 'document', 'globalThis', 'eval', 'Math.random()']) {
      expect(() => evaluate(source, scope), source).toThrow(ReferenceError);
    }
    for (const source of ['item.constructor', 'item[key]', 'item["__" + "proto__"]',
      String.raw`list['\u0063onstructor']`, 'ambient', 'dynamic', 'helper()', 'item.getPrototypeOf']) {
      expect(() => evaluate(source, scope, { helper: () => window }), source).toThrow(TypeError);
    }
    expect(() => set('item["__proto__"]', scope, {})).toThrow(TypeError);
    expect(() => execute('$event = null', scope, { $event: {} })).toThrow(TypeError);
    expect(() => evaluate('$el.ownerDocument', scope, { $el: document.createElement('div') })).toThrow(TypeError);
  });
});

describe('data literals', () => {
  it('reads JSON or nested JS-style object/array literals without a scope', () => {
    expect(data('{"n":1,"value":[null,true,false]}')).toEqual({ n: 1, value: [null, true, false] });
    expect(data("{ title: 'Todos', rows: [{ id: -1, done: false, },], 0: +2, }"))
      .toEqual({ title: 'Todos', rows: [{ id: -1, done: false }], 0: 2 });
    expect(data('[{ todos: [] }, -0.5e1]')).toEqual([{ todos: [] }, -5]);
  });

  it('rejects executable syntax, scope lookups and non-container roots', () => {
    for (const source of ['{ x: count }', '{ x: f() }', '{ x: (count = 1) }', '{ x: [1 + 2] }',
      '{ x: data.item }', '{ run() {} }', '{ get value() {} }', '{ x: undefined }',
      '{ [key]: 1 }', '{ ...state }', '{ x }', '{ x: () => 1 }', '{}; run()', 'null', '3', '']) {
      expect(() => data(source), source).toThrow(SyntaxError);
    }
  });

  it('blocks prototype keys both on the JSON path and on literal fallback', () => {
    for (const source of ['{"rows":[{"__proto__":{}}]}', '{ rows: [{ constructor: 0 }] }',
      String.raw`{ '\u0070rototype': null }`]) {
      expect(() => data(source), source).toThrow(TypeError);
    }
  });
});
