'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const { ensureIcons } = require('./ensure-icons.cjs');

ensureIcons(path.join(__dirname, '..'));

const viteBin = path.join(
  __dirname,
  '..',
  'node_modules',
  'vite',
  'bin',
  'vite.js'
);

const result = spawnSync(
  process.execPath,
  ['--max-old-space-size=4096', viteBin, 'build'],
  {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
    shell: false,
    env: {
      ...process.env,
      ELECTRON_BUILD: 'true',
    },
  }
);

if (result.error) {
  console.error('Failed to run Vite production build for Electron:', result.error);
  process.exit(1);
}

process.exit(typeof result.status === 'number' ? result.status : 0);
