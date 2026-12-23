// Explicit legacy build only. Never include this module in a strict-CSP bundle.
function run(source, scope, helpers, body) {
  const names = Object.keys(helpers);
  const fn = new Function('$scope', ...names, `with ($scope) { ${body(source)} }`);
  return fn(scope, ...names.map(name => helpers[name]));
}

export function evaluateExpression(source, scope, helpers = {}) {
  return run(source, scope, helpers, value => `return (${value});`);
}

export function executeExpression(source, scope, helpers = {}) {
  return run(source, scope, helpers, value => value);
}

export function setExpression(source, scope, value) {
  return new Function('$scope', '$modelValue', `with ($scope) { ${source} = $modelValue; }`)(scope, value);
}

export function parseDataExpression(source) {
  try {
    return JSON.parse(source);
  } catch {
    return new Function(`return (${source});`)();
  }
}
