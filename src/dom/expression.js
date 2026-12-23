/**
 * CSP-safe directive expressions. Names resolve only against supplied state and
 * helpers. Functions, getters, and DOM objects supplied by the app are trusted
 * capabilities; this is an interpreter, not a sandbox for untrusted templates.
 */

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const blockedKeys = new Set([
  '__proto__', 'prototype', 'constructor', '__raw', 'getPrototypeOf', 'setPrototypeOf',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'defaultView', 'contentWindow', 'contentDocument', 'ownerDocument',
]);
const reserved = new Set([
  'this', 'new', 'function', 'class', 'import', 'super', 'delete', 'await', 'yield',
  'return', 'throw', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'try',
  'catch', 'finally', 'let', 'const', 'var', 'with', 'break', 'continue', 'debugger',
]);
const dynamicCode = new Set([
  globalThis.eval, globalThis.Function,
  Object.getPrototypeOf(async function () {}).constructor,
  Object.getPrototypeOf(function* () {}).constructor,
  Object.getPrototypeOf(async function* () {}).constructor,
]);

function safeKey(key) {
  if (typeof key === 'symbol' || (key !== null && ['object', 'function'].includes(typeof key))) {
    throw new TypeError('Expression property keys cannot be objects, functions, or symbols');
  }
  key = String(key);
  if (blockedKeys.has(key)) throw new TypeError(`Blocked expression property: ${key}`);
  return key;
}

function safeValue(value) {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (dynamicCode.has(value) || value === globalThis || value === globalThis.window ||
      value === globalThis.document || value === globalThis.self) {
    throw new TypeError('Global or dynamic code access is not allowed in expressions');
  }
  // Detect browser ambient objects from other realms without invoking getters on
  // app state (including reactive proxies) or relying on a realm-specific instanceof.
  for (let object = value; object; object = Object.getPrototypeOf(object)) {
    const tag = Object.getOwnPropertyDescriptor(object, Symbol.toStringTag)?.value;
    if (tag === 'Window' || tag === 'DOMWindow' || tag === 'Document' ||
        tag === 'HTMLDocument' || tag === 'XMLDocument' || tag === 'global') {
      throw new TypeError('Global or document access is not allowed in expressions');
    }
  }
  return value;
}

const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
const number = /(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/y;
const operator = />>>=|\*\*=|===|!==|>>>|<<=|>>=|&&=|\|\|=|\?\?=|\?\.(?!\d)|\+\+|--|\*\*|&&|\|\||\?\?|==|!=|<=|>=|<<|>>|[+\-*/%&^|]=|[()[\]{}.,:;?+\-*/%!~<>=&^|]/y;
const trivia = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)+/y;
const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

function syntax(message, offset) {
  return new SyntaxError(`${message} at offset ${offset}`);
}

function readString(source, start) {
  const quote = source[start];
  let value = '';
  let i = start + 1;
  while (i < source.length) {
    let char = source[i++];
    if (char === quote) return { kind: 'string', value, start, end: i };
    if (char === '\n' || char === '\r') throw syntax('Unterminated string', start);
    if (char !== '\\') {
      value += char;
      continue;
    }
    char = source[i++];
    if (char === undefined) break;
    if (char === '\r' || char === '\n' || char === '\u2028' || char === '\u2029') {
      if (char === '\r' && source[i] === '\n') i++;
      continue;
    }
    if (char === 'x' || char === 'u') {
      let hex;
      if (char === 'u' && source[i] === '{') {
        const end = source.indexOf('}', i + 1);
        if (end < 0) throw syntax('Invalid Unicode escape', i);
        hex = source.slice(i + 1, end);
        i = end + 1;
        if (!/^[\da-f]+$/i.test(hex) || parseInt(hex, 16) > 0x10FFFF) {
          throw syntax('Invalid Unicode escape', i);
        }
        value += String.fromCodePoint(parseInt(hex, 16));
      } else {
        const size = char === 'x' ? 2 : 4;
        hex = source.slice(i, i + size);
        if (hex.length !== size || !/^[\da-f]+$/i.test(hex)) throw syntax('Invalid string escape', i);
        value += String.fromCharCode(parseInt(hex, 16));
        i += size;
      }
      continue;
    }
    if (/[1-9]/.test(char) || (char === '0' && /\d/.test(source[i] ?? ''))) {
      throw syntax('Unsupported numeric escape', i - 1);
    }
    value += hasOwn(escapes, char) ? escapes[char] : char;
  }
  throw syntax('Unterminated string', start);
}

function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    trivia.lastIndex = i;
    if (trivia.test(source)) {
      i = trivia.lastIndex;
      continue;
    }
    const char = source[i];
    if (char === "'" || char === '"') {
      const token = readString(source, i);
      tokens.push(token);
      i = token.end;
      continue;
    }
    number.lastIndex = identifier.lastIndex = operator.lastIndex = i;
    const numeric = number.exec(source);
    const name = numeric ? null : identifier.exec(source);
    const match = numeric || name || operator.exec(source);
    if (!match) throw syntax(`Unexpected character ${char}`, i);
    const end = i + match[0].length;
    const kind = numeric ? 'number' : name ? 'name' : 'operator';
    tokens.push({ kind, value: numeric ? Number(match[0]) : match[0], start: i, end });
    i = end;
  }
  tokens.push({ kind: 'end', start: i, end: i });
  return tokens;
}

const binaryLevels = [
  ['||'], ['??'], ['&&'], ['|'], ['^'], ['&'],
  ['===', '!==', '==', '!='], ['<', '<=', '>', '>='], ['<<', '>>', '>>>'],
  ['+', '-'], ['*', '/', '%'], ['**'],
];
const binaryPower = new Map(binaryLevels.flatMap((ops, i) => ops.map(op => [op, i + 3])));
const assignments = new Set([
  '=', '+=', '-=', '*=', '/=', '%=', '**=', '&&=', '||=', '??=',
  '&=', '^=', '|=', '<<=', '>>=', '>>>=',
]);
const literals = new Map([['null', null], ['true', true], ['false', false], ['undefined', undefined]]);
const unary = new Set(['!', '+', '-', '~', 'typeof', 'void']);
const isUpdate = op => op === '++' || op === '--';
const ungroup = node => node.type === 'group' ? ungroup(node.value) : node;

function isReference(node) {
  node = ungroup(node);
  return node.type === 'name' || (node.type === 'chain' &&
    node.parts[node.parts.length - 1].type === 'member' && !node.parts.some(part => part.optional));
}

class Parser {
  constructor(source, mode) {
    this.tokens = tokenize(source);
    this.i = 0;
    this.source = source;
    this.mode = mode;
  }

  get token() { return this.tokens[this.i]; }

  at(value) { return this.token.kind === 'operator' && this.token.value === value; }

  take(value) {
    if (!this.at(value)) return false;
    this.i++;
    return true;
  }

  expect(value) {
    if (!this.take(value)) throw syntax(`Expected ${value}`, this.token.start);
  }

  parse() {
    const node = this.mode === 'event' ? this.sequence() : this.expression();
    if (this.token.kind !== 'end') throw syntax('Unexpected token', this.token.start);
    return node;
  }

  sequence() {
    const items = [];
    while (this.token.kind !== 'end') {
      if (this.take(';')) continue;
      items.push(this.expression());
      while (this.take(',')) items.push(this.expression());
      if (!this.take(';')) break;
    }
    return { type: 'sequence', items };
  }

  expression(min = 1) {
    let left = this.prefix();
    if (this.mode === 'data') return left;
    if (this.at('?.') || this.at('.') || this.at('[') || this.at('(')) left = this.chain(left);
    if (isUpdate(this.token.value) && this.token.kind === 'operator' &&
        !/[\r\n\u2028\u2029]/.test(this.source.slice(this.tokens[this.i - 1].end, this.token.start))) {
      const op = this.tokens[this.i++];
      left = this.update(left, op, false);
    }
    while (this.token.kind === 'operator') {
      const token = this.token;
      const op = token.value;
      const power = assignments.has(op) ? 1 : op === '?' ? 2 : binaryPower.get(op);
      if (power === undefined || power < min) break;
      this.i++;
      if (op === '?') {
        const yes = this.expression();
        this.expect(':');
        left = { type: 'conditional', test: left, yes, no: this.expression() };
      } else if (power === 1) {
        if (this.mode !== 'event' || !isReference(left)) throw syntax('Invalid assignment', token.start);
        left = { type: 'assign', target: left, op, value: this.expression() };
      } else {
        if (op === '**' && left.type === 'unary') throw syntax('Parenthesize the base of **', token.start);
        const right = this.expression(power + (op === '**' ? 0 : 1));
        const mixesNullish = node => node.type === 'binary' &&
          (op === '??' ? node.op === '&&' || node.op === '||' :
            (op === '&&' || op === '||') && node.op === '??');
        if (mixesNullish(left) || mixesNullish(right)) {
          throw syntax('Parenthesize mixtures of ?? with && or ||', token.start);
        }
        left = { type: 'binary', left, op, right };
      }
    }
    return left;
  }

  prefix() {
    const token = this.token;
    const { kind, value, start } = token;
    if (kind === 'number' || kind === 'string' || (kind === 'name' && literals.has(value) &&
        (this.mode !== 'data' || value !== 'undefined'))) {
      this.i++;
      return { type: 'literal', value: kind === 'name' ? literals.get(value) : value };
    }
    if (this.take('[')) return { type: 'array', items: this.list(']', () => this.expression()) };
    if (this.take('{')) return { type: 'object', entries: this.list('}', () => this.entry()) };
    if (this.mode === 'data') {
      if ((this.take('-') || this.take('+')) && this.token.kind === 'number') {
        const numberValue = this.tokens[this.i++].value;
        return { type: 'literal', value: value === '-' ? -numberValue : numberValue };
      }
      throw syntax('Expected a data literal', start);
    }
    if (this.take('(')) {
      const value = this.expression();
      this.expect(')');
      return { type: 'group', value };
    }
    if ((kind === 'operator' || kind === 'name') && unary.has(value)) {
      this.i++;
      return { type: 'unary', op: value, value: this.expression(15) };
    }
    if (kind === 'operator' && isUpdate(value)) {
      this.i++;
      return this.update(this.expression(15), token, true);
    }
    if (kind === 'name' && !reserved.has(value)) {
      this.i++;
      return { type: 'name', key: safeKey(value) };
    }
    throw syntax('Expected an expression', start);
  }

  update(target, token, prefix) {
    if (this.mode !== 'event' || !isReference(target)) throw syntax('Invalid update', token.start);
    return { type: 'update', target, op: token.value, prefix };
  }

  chain(base) {
    const parts = [];
    do {
      const optional = this.take('?.');
      if (this.take('(')) {
        parts.push({ type: 'call', args: this.list(')', () => this.expression()), optional });
      } else if (this.take('[')) {
        parts.push({ type: 'member', key: this.expression(), optional });
        this.expect(']');
      } else {
        if (!optional) this.expect('.');
        const token = this.token;
        if (token.kind !== 'name') throw syntax('Expected a property name', token.start);
        this.i++;
        parts.push({ type: 'member', key: { type: 'literal', value: safeKey(token.value) }, optional });
      }
    } while (this.at('?.') || this.at('.') || this.at('[') || this.at('('));
    return { type: 'chain', base, parts };
  }

  list(end, item) {
    const items = [];
    while (!this.take(end)) {
      items.push(item());
      if (!this.take(',')) {
        this.expect(end);
        break;
      }
    }
    return items;
  }

  entry() {
    const token = this.token;
    let key;
    if (this.mode !== 'data' && this.take('[')) {
      key = this.expression();
      this.expect(']');
    } else {
      if (!['name', 'number', 'string'].includes(token.kind)) throw syntax('Expected an object key', token.start);
      this.i++;
      key = { type: 'literal', value: safeKey(token.value) };
      if (this.mode !== 'data' && token.kind === 'name' && !this.at(':') &&
          !reserved.has(token.value) && !unary.has(token.value) && !literals.has(token.value)) {
        return { key, value: { type: 'name', key: key.value } };
      }
    }
    this.expect(':');
    return { key, value: this.expression() };
  }
}

function get(ref) {
  return safeValue(ref.object[ref.key]);
}

function put(ref, value) {
  if (ref.readonly || !Reflect.set(ref.object, ref.key, value)) {
    throw new TypeError(`Cannot assign to ${ref.key}`);
  }
  return value;
}

function nameReference(key, env, missing = false) {
  const { scope, helpers } = env;
  // `in` lets reactive scopes subscribe to names that are not yet defined;
  // the own-property check prevents implicit lookup through the prototype.
  const present = key in scope;
  if (present && hasOwn(scope, key)) return { object: scope, key };
  if (hasOwn(helpers, key)) return { object: helpers, key, readonly: true };
  if (missing && !present) return { object: scope, key };
  throw new ReferenceError(`Unknown expression identifier: ${key}`);
}

function reference(node, env, missing = false) {
  node = ungroup(node);
  if (node.type === 'name') return nameReference(node.key, env, missing);
  if (node.type === 'chain') return runChain(node, env, true);
  return { value: run(node, env), object: undefined };
}

function read(ref) {
  return ref.object === undefined ? ref.value : get(ref);
}

function runChain(node, env, wantReference) {
  let ref = reference(node.base, env);
  for (const part of node.parts) {
    const value = read(ref);
    if (part.optional && value == null) return wantReference ? { value: undefined } : undefined;
    if (part.type === 'member') {
      if (value == null) throw new TypeError('Cannot read a property of null or undefined');
      const key = safeKey(run(part.key, env));
      ref = { object: value, key };
    } else {
      if (typeof value !== 'function') throw new TypeError('Expression target is not callable');
      ref = { value: safeValue(Reflect.apply(value, ref.object, part.args.map(arg => run(arg, env)))) };
    }
  }
  return wantReference ? ref : read(ref);
}

function applyBinary(op, left, right) {
  switch (op) {
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return left / right;
    case '%': return left % right;
    case '**': return left ** right;
    case '<': return left < right;
    case '<=': return left <= right;
    case '>': return left > right;
    case '>=': return left >= right;
    case '===': return left === right;
    case '!==': return left !== right;
    case '==': return left == right;
    case '!=': return left != right;
    case '|': return left | right;
    case '^': return left ^ right;
    case '&': return left & right;
    case '<<': return left << right;
    case '>>': return left >> right;
    case '>>>': return left >>> right;
  }
}

function shortCircuits(op, left) {
  return (op === '&&' && !left) || (op === '||' && !!left) || (op === '??' && left != null);
}

function run(node, env) {
  switch (node.type) {
    case 'literal': return node.value;
    case 'name': return get(nameReference(node.key, env));
    case 'group': return run(node.value, env);
    case 'array': return node.items.map(item => run(item, env));
    case 'object': {
      const result = {};
      for (const { key, value } of node.entries) {
        Object.defineProperty(result, safeKey(run(key, env)), {
          value: run(value, env), writable: true, enumerable: true, configurable: true,
        });
      }
      return result;
    }
    case 'chain': return runChain(node, env, false);
    case 'conditional': return run(node.test, env) ? run(node.yes, env) : run(node.no, env);
    case 'sequence': {
      let value;
      for (const item of node.items) value = run(item, env);
      return value;
    }
    case 'unary': {
      const value = run(node.value, env);
      switch (node.op) {
        case '!': return !value;
        case '+': return +value;
        case '-': return -value;
        case '~': return ~value;
        case 'typeof': return typeof value;
        case 'void': return undefined;
      }
      break;
    }
    case 'binary': {
      const left = run(node.left, env);
      if (shortCircuits(node.op, left)) return left;
      const right = run(node.right, env);
      return ['&&', '||', '??'].includes(node.op) ? right : applyBinary(node.op, left, right);
    }
    case 'assign': {
      const ref = reference(node.target, env, node.op === '=');
      if (node.op === '=') return put(ref, run(node.value, env));
      const op = node.op.slice(0, -1);
      const left = get(ref);
      if (shortCircuits(op, left)) return left;
      const right = run(node.value, env);
      return put(ref, ['&&', '||', '??'].includes(op) ? right : applyBinary(op, left, right));
    }
    case 'update': {
      const ref = reference(node.target, env);
      let updated = get(ref);
      const previous = node.op === '++' ? updated++ : updated--;
      put(ref, updated);
      return node.prefix ? updated : previous;
    }
  }
}

const cache = new Map();
function parse(source, mode) {
  if (typeof source !== 'string') throw new TypeError('Expression source must be a string');
  if (source.length > 2048) return new Parser(source, mode).parse();
  const key = `${mode}:${source}`;
  if (!cache.has(key)) {
    const node = new Parser(source, mode).parse();
    if (cache.size >= 256) cache.delete(cache.keys().next().value);
    cache.set(key, node);
  }
  return cache.get(key);
}

function environment(scope, helpers) {
  return { scope: safeValue(scope) ?? Object.create(null), helpers: safeValue(helpers) ?? {} };
}

/** Evaluate one expression; assignment and update operators are not allowed. */
export function evaluateExpression(source, scope, helpers = {}) {
  return run(parse(source, 'read'), environment(scope, helpers));
}

/** Execute a semicolon/comma-delimited expression sequence and return its last value. */
export function executeExpression(source, scope, helpers = {}) {
  return run(parse(source, 'event'), environment(scope, helpers));
}

/** Set a scoped identifier or member (such as an m-model target). */
export function setExpression(source, scope, value) {
  const target = parse(source, 'read');
  if (!isReference(target)) throw new SyntaxError('Expected an assignable expression');
  return put(reference(target, environment(scope, {}), true), safeValue(value));
}

function validateData(value) {
  // Walk JSON iteratively; the browser parser can accept very deep input.
  const pending = [value];
  while (pending.length) {
    const object = pending.pop();
    if (object === null || typeof object !== 'object') continue;
    for (const key of Object.keys(object)) {
      safeKey(key);
      if (object[key] !== null && typeof object[key] === 'object') pending.push(object[key]);
    }
  }
  return value;
}

/** Parse a JSON or JS-style object/array literal without any executable syntax. */
export function parseDataExpression(source) {
  if (typeof source !== 'string') throw new TypeError('Data source must be a string');
  let value;
  try {
    value = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const node = parse(source, 'data');
    if (node.type !== 'object' && node.type !== 'array') throw new SyntaxError('Expected a data object or array');
    return run(node);
  }
  if (value === null || typeof value !== 'object') throw new SyntaxError('Expected a data object or array');
  return validateData(value);
}
