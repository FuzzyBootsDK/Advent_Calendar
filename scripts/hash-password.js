#!/usr/bin/env node
'use strict';
const { hashPassword } = require('../src/auth');

if (process.argv.length > 2) {
  console.error('Refusing arguments: the password must be piped on stdin, never passed as an argument.');
  console.error('Usage: printf "%s" "$PASSWORD" | node scripts/hash-password.js');
  process.exit(1);
}

let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { data += c; });
process.stdin.on('end', async () => {
  const password = data.split('\n')[0].replace(/\r$/, '');
  if (password === '') {
    console.error('Empty password: provide it on stdin.');
    process.exit(1);
  }
  process.stdout.write(`${await hashPassword(password)}\n`);
});
