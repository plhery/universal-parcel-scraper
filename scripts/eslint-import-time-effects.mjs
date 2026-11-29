/**
 * An ESLint rule: code that runs when a module loads builds the module's own
 * values and never changes an imported value or a global. The package declares
 * "sideEffects": false, so a bundler drops a module whose exports a page does
 * not use, and a change made at load would vanish with it. Function bodies run
 * later and are not checked.
 */
const MUTATORS = new Set(['add', 'assign', 'clear', 'copyWithin', 'defineProperties', 'defineProperty', 'delete', 'fill',
  'freeze', 'pop', 'push', 'reverse', 'seal', 'set', 'setPrototypeOf', 'shift', 'sort', 'splice', 'unshift']);
// These change their first argument rather than themselves.
const BY_ARGUMENT = new Set(['Object', 'Reflect']);
const WRAPPERS = new Set(['ChainExpression', 'TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression']);

/** Whether the node runs as the module loads, outside any function body or instance field. */
function atLoad(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') return false;
    if (n.type === 'PropertyDefinition' && !n.static && n.value && n !== node) return false;
  }
  return true;
}

/** The outermost member expression or wrapper whose innermost object is the node. */
function chainTop(node) {
  let top = node;
  while ((top.parent.type === 'MemberExpression' && top.parent.object === top) || (WRAPPERS.has(top.parent.type) && top.parent.expression === top)) top = top.parent;
  return top;
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { effect: '{{name}} is not this module\'s own: code that runs at load must not change it, because a bundler may drop the module ("sideEffects": false) and the change with it.' },
  },
  create(context) {
    const { sourceCode } = context;
    /** The variable a name resolves to from the node, or undefined for an undeclared global. */
    const resolve = (node, name) => {
      for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(name);
        if (variable) return variable;
      }
      return undefined;
    };
    /** Whether the name is an import or a global (declared by the environment or not at all). */
    const foreign = (node, name) => {
      const variable = resolve(node, name);
      return !variable || variable.scope.type === 'global' || variable.defs.some(def => def.type === 'ImportBinding');
    };
    const root = (node) => {
      while (node && (node.type === 'MemberExpression' || WRAPPERS.has(node.type))) node = node.type === 'MemberExpression' ? node.object : node.expression;
      return node?.type === 'Identifier' ? node : undefined;
    };
    const changed = (node) => {
      const top = chainTop(node);
      const parent = top.parent;
      if (parent.type === 'AssignmentExpression' && parent.left === top) return true;
      if (parent.type === 'UpdateExpression') return true;
      if (parent.type === 'UnaryExpression' && parent.operator === 'delete' && top !== node) return true;
      return parent.type === 'CallExpression' && parent.callee === top && top !== node && top.type === 'MemberExpression'
        && !top.computed && MUTATORS.has(top.property.name) && !BY_ARGUMENT.has(node.name);
    };
    return {
      Identifier(node) {
        if (!atLoad(node)) return;
        const { parent } = node;
        // Names that are not references: properties, keys, declarations, labels, types.
        if ((parent.type === 'MemberExpression' && parent.property === node && !parent.computed)
          || (parent.type === 'Property' && parent.key === node && !parent.computed && parent.value !== node)
          || parent.type === 'PropertyDefinition' || parent.type === 'MethodDefinition' || parent.type.startsWith('TS')
          || parent.type.startsWith('Import') || parent.type.startsWith('Export') || parent.type === 'LabeledStatement'
          || parent.type === 'VariableDeclarator' && parent.id === node) return;
        if (changed(node) && foreign(node, node.name)) context.report({ node, messageId: 'effect', data: { name: node.name } });
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'Identifier' || !BY_ARGUMENT.has(callee.object.name)) return;
        if (!MUTATORS.has(callee.property.name) || !atLoad(node)) return;
        const target = root(node.arguments[0]);
        if (target && foreign(target, target.name)) context.report({ node: target, messageId: 'effect', data: { name: target.name } });
      },
    };
  },
};
