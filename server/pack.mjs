import {readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, mkdtempSync, renameSync, rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';

const root = fileURLToPath(new URL('../extension/',import.meta.url));
const local = resolve(process.argv[2] || '');
if (!process.argv[2]) throw Error('Pass the local directory containing pair.key');
const key = readFileSync(join(local,'pair.key'),'utf8').trim();
if (!/^[0-9a-f]{64}$/.test(key)) throw Error('Invalid key');
const files = new Map(['main.js','manifest.json','icon.svg'].map(f=>[f,readFileSync(join(root,f),'utf8')]));
const m = JSON.parse(files.get('manifest.json'));
const js = files.get('main.js').replaceAll('\r\n','\n');
// Standard 6.5.51 loadLocal scans JS files when the file input changes.
// Require exactly one distinct candidate so the result never depends on order.
const ids = [...js.matchAll(/\bextension-(\w+)-/g)].map(match=>match[1]);
if (!ids.length || ids.some(id=>id!==m.id) || !/^\w+$/.test(m.id))
    throw Error('Blank, conflicting or invalid auto-detected extension ID');
if (m.id !== 'mcpbridge' || !/^\d+\.\d+\.\d+$/.test(m.version) || m.scripts[0] !== 'main.js' ||
    !js.startsWith('// extension-'+m.id+'-id\n') || js.split('__PAIR__').length !== 2) throw Error('Invalid extension template');
new Script(js);
files.set('main.js',js.replace('__PAIR__',key));
const out = join(local,'MCP-Bridge-'+m.version);
if (existsSync(out)) {
    if (readdirSync(out).length !== files.size) throw Error('Unexpected files in package');
    for (const [file,data] of files) if (readFileSync(join(out,file),'utf8') !== data)
        throw Error('Refusing to overwrite selected files. Increment the version or archive the old package.');
} else {
    const tmp = mkdtempSync(join(local,'.bridge-'));
    try {
        for (const [file,data] of files) writeFileSync(join(tmp,file),data,{flag:'wx',mode:0o600});
        renameSync(tmp,out);
    } finally { if (existsSync(tmp)) rmSync(tmp,{recursive:true,force:true}); }
}
console.log(out);
console.error('Auto ID: '+m.id+' ('+ids.length+' matching markers)');
