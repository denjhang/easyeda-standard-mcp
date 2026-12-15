import { readFileSync, readdirSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = fileURLToPath(new URL('.', import.meta.url));
const base = join(root, 'local');
const id = 'lcedamcp';
const version = '1.3.0';
const out = join(base, 'LCEDA-STD-MCP-v' + version);
const key = readFileSync(join(base, 'pair.key'), 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Start the server to generate a valid local pairing key');

// EasyEDA Standard detects the ID in the first line of the main script.
// See turbobabr/easyeda-ibom-extension/scripts/tasks.js, autoIDPrefix.
const header = '// extension-' + id + '-id\n';
const template = readFileSync(join(root, 'editor.js'), 'utf8').replaceAll('\r\n', '\n');
if (template.split('__PAIR__').length !== 2 || template.split('__EXTENSION_ID__').length !== 2)
  throw Error('Invalid editor template');
const js = header + template.replace('__PAIR__', key).replace('__EXTENSION_ID__', id);
if (!js.includes('ws://127.0.0.1:3579/editor/' + key)) throw Error('Unexpected editor endpoint');
new Script(js, {filename:'main.js'});
const manifest = {
  id, name:id, description:'Connect the Standard editor to the local MCP service',
  version, icons:{default:'icon.svg'}, locale:'locale.txt', scripts:['main.js']
};
const files = {
  'manifest.json': JSON.stringify(manifest,null,2),
  'main.js': js,
  'locale.txt': '\uFEFF[zh-cn]\nlcedamcp = LCEDA MCP\nReconnect = 重新连接\nConnect the Standard editor to the local MCP service = 连接本机 MCP 服务，读取和编辑标准版原理图\n',
  'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect width="32" height="32" rx="7" fill="#174B79"/><path d="M4 16h5l3-7 7 14 3-7h6" fill="none" stroke="#8EF1DE" stroke-width="3" stroke-linejoin="round"/></svg>'
};

function validate(dir) {
  if (readdirSync(dir).length !== Object.keys(files).length) throw Error('Unexpected files in extension directory');
  for (const [name, expected] of Object.entries(files)) {
    if (!expected || !readFileSync(join(dir,name)).equals(Buffer.from(expected)))
      throw Error('Refusing to overwrite changed ' + name + '. Use a new version or move the previous package.');
  }
  const m = JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
  const firstLine = readFileSync(join(dir,m.scripts[0]),'utf8').split('\n')[0];
  if (m.id !== id || m.name !== id || firstLine !== '// extension-' + m.id + '-id') throw Error('Invalid Standard auto ID');
}

// Browsers retain snapshots of selected files. Never rewrite a published directory.
if (existsSync(out)) {
  validate(out);
} else {
  const temp = mkdtempSync(join(base,'.pack-'));
  try {
    for (const [name, content] of Object.entries(files))
      writeFileSync(join(temp,name),content,{flag:'wx',mode:0o600});
    validate(temp);
    renameSync(temp,out);
  } finally {
    if (existsSync(temp)) rmSync(temp,{recursive:true,force:true});
  }
}
console.log(out);
