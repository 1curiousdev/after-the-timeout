'use strict';
// Produce the standalone release on stdout. No build step needed for local use.
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const page = read('index.html');
const engine = read('engine.js');
const include = '<script src="engine.js"></script>';
if (page.split(include).length !== 2 || /<\/script/i.test(engine)) {
  throw new Error('Expected a single engine script that can be inlined.');
}
process.stdout.write(page.replace(include, () => '<script>\n' + engine + '</script>'));
