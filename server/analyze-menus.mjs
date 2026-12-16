// Offline inspection of user-supplied editor assets. Never execute the editor bundle.
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const [dir,version] = process.argv.slice(2);
if (!dir || !/^\d+\.\d+\.\d+$/.test(version))
  throw Error('Usage: node server/analyze-menus.mjs <directory with editor.html and main.min.js> <version>');
const html = readFileSync(join(resolve(dir),'editor.html'),'utf8');
const source = readFileSync(join(resolve(dir),'main.min.js'),'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const commands = new Set();
for (const tag of html.matchAll(/<[a-z][^>]*?\scmd\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
  const name = tag[1] || tag[2] || tag[3];
  if (/^[\w .(),=+-]{1,96}$/.test(name)) commands.add(name);
}
const tree = ts.createSourceFile('main.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
if (tree.parseDiagnostics.length) throw Error('Cannot parse this editor bundle');
const apis = new Set(), direct = new Set(), parameterized = new Set();
const keys = obj => obj.properties.map(prop => prop.name?.text).filter(Boolean);
const cases = node => node.caseBlock.clauses.map(c => c.expression?.text).filter(Boolean);
function visit(node) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'extendApi') {
    const obj = node.arguments[0];
    if (obj && ts.isObjectLiteralExpression(obj)) keys(obj).forEach(k => apis.add(k));
    // A short group of transforms is built in an array loop immediately before registration.
    if (obj && ts.isIdentifier(obj) && ts.isBinaryExpression(node.parent)
        && node.parent.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      const loop = node.parent.left.right;
      if (loop && ts.isCallExpression(loop) && ts.isPropertyAccessExpression(loop.expression)
          && loop.expression.name.text === 'forEach' && ts.isArrayLiteralExpression(loop.expression.expression)
          && loop.arguments[0]?.getText().includes(obj.text+'[')) {
        for (const item of loop.expression.expression.elements)
          if (ts.isStringLiteral(item)) apis.add(item.text);
      }
    }
  }
  if (ts.isObjectLiteralExpression(node) && keys(node).includes('getActiveProjectSchCompressStr')) {
    // Only count the named object if also passed to extendApi.
    const parent = node.parent;
    const id = ts.isVariableDeclaration(parent) ? parent.name : ts.isBinaryExpression(parent) ? parent.left : null;
    if (id && ts.isIdentifier(id) && source.includes('.extendApi(' + id.text + ')'))
      keys(node).forEach(k => apis.add(k));
  }
  if (ts.isSwitchStatement(node)) {
    const names = cases(node);
    if (names.includes('file_save') && names.includes('export_easyEDA')) names.forEach(k => direct.add(k));
    if (names.includes('Netlist') && names.includes('export')) names.forEach(k => parameterized.add(k));
  }
  ts.forEachChild(node,visit);
}
visit(tree);
if (!commands.has('export_easyEDA') || !direct.size || !parameterized.size || !apis.has('getSource'))
  throw Error('Unrecognized menu or dispatch structure. Existing index preserved.');
const entries = [...commands].sort().map(command => {
  const prefix = command.match(/^(\w+)\(.*\)$/)?.[1];
  const route = direct.has(command) ? 'direct' :
    prefix && parameterized.has(prefix) ? 'parameterized' : 'unresolved';
  return {command, route};
});
const report = {version, htmlHash:digest(html), scriptHash:digest(source), apis:[...apis].sort(),entries};
const output = new URL('../core/local/',import.meta.url);
mkdirSync(output,{recursive:true});
const file = new URL('menu-index.json',output);
writeFileSync(file,JSON.stringify(report,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({file:fileURLToPath(file),version,commands:commands.size,apis:apis.size,
  directCases:direct.size, parameterizedCases:parameterized.size,
  routes:entries.reduce((counts,e)=>{counts[e.route]=(counts[e.route]||0)+1;return counts;},{})}));
