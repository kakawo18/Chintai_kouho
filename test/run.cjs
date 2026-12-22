// 画面のテストをすべて並列に動かす。エミュレータは先に起動しておくこと。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, 'e2e');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.cjs') && f !== 'helpers.cjs');

Promise.all(files.map(f => new Promise(resolve => {
  let out = '';
  const p = spawn(process.execPath, [path.join(dir, f)]);
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { out += d; });
  p.on('close', code => { console.log('=== ' + f + '\n' + out); resolve(code); });
}))).then(codes => process.exit(codes.some(Boolean) ? 1 : 0));
