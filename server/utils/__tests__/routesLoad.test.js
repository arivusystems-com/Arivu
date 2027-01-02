const { it } = require('node:test');
const fs = require('fs');
const path = require('path');

// A missing handler export throws when the router is built, which crashes the server on start.
const routesDir = path.join(__dirname, '../../routes');

for (const file of fs.readdirSync(routesDir).filter((name) => name.endsWith('.js'))) {
  it(`loads routes/${file}`, () => {
    require(path.join(routesDir, file));
  });
}
