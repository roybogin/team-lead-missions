// Lets `node --test app/test/` work on Node 21 and later, which no longer search a directory
// argument for test files: Node then loads this file, and it loads every *.test.mjs beside it.
// Node 18 and 20 search the directory themselves, so this file does nothing there.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

if (parseInt(process.versions.node, 10) >= 21) {
  for (const name of fs.readdirSync(__dirname).filter((n) => n.endsWith('.test.mjs')).sort()) {
    import(pathToFileURL(path.join(__dirname, name)).href);
  }
}
