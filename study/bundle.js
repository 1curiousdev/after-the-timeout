'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {load} = require('./verify.js');
load();
const read = name=>fs.readFileSync(path.join(__dirname,name),'utf8');
let html = read('index.html');
for (const name of ['../engine.js','results.js']) {
  const tag = '<script src="'+name+'"></script>';
  const body=read(name);
  if(html.split(tag).length!==2 || /<\/script/i.test(body)) throw Error('Cannot inline '+name);
  html=html.replace(tag,()=>'<script>\n'+body+'</script>');
}
process.stdout.write(html);
