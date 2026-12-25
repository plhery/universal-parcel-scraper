import { parseSync } from 'vite';

const PARAMETER_PROPERTY = /\bconstructor\s*\([^)]*\b(?:private|public|protected|readonly)\b/;

/** `text` with each constructor's parameter properties as plain parameters, assigned on the line where its body opens. */
export function withoutParameterProperties(file, text) {
  if (!PARAMETER_PROPERTY.test(text)) return text;
  const edits = [];
  const visit = (node) => {
    if (typeof node !== 'object' || node === null) return;
    if (node.type === 'MethodDefinition' && node.kind === 'constructor' && node.value.body) {
      const properties = node.value.params.filter(({ type }) => type === 'TSParameterProperty');
      for (const { start, parameter } of properties) edits.push({ start, end: parameter.start, text: ' '.repeat(parameter.start - start) });
      const { body, start } = node.value.body;
      const parent = body.find(({ expression }) => expression?.type === 'CallExpression' && expression.callee.type === 'Super');
      const at = parent?.end ?? start + 1;
      const assigned = properties.map(({ parameter }) => (parameter.left ?? parameter).name).map((name) => ` this.${name} = ${name};`);
      if (assigned.length) edits.push({ start: at, end: at, text: assigned.join('') });
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(parseSync(file, text).program.body);
  return edits.sort((a, b) => b.start - a.start).reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);
}
