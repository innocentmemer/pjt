'use strict';

const config = {
  sources: ['xnxx', 'xvideos', 'xhamster'],
  group: 1,
  groupTotal: 1
};

const encoded = Buffer.from(JSON.stringify(config)).toString('base64url');
console.log('Configuration JSON:');
console.log(JSON.stringify(config, null, 2));
console.log('\nBase64url path segment:');
console.log(encoded);
console.log('\nInstall manifest path:');
console.log(`/<${encoded}>/manifest.json`);
