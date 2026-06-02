#!/usr/bin/env node
'use strict';

const { NodeSSH } = require('node-ssh');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const ip       = process.env.TARGET_SERVER_IP;
const user     = process.env.TARGET_SSH_USER     || 'root';
const password = process.env.TARGET_SSH_PASSWORD;
const port     = parseInt(process.env.TARGET_SSH_PORT || '22', 10);

if (!ip || !password) {
    console.error('Missing TARGET_SERVER_IP or TARGET_SSH_PASSWORD in .env');
    process.exit(1);
}

const scriptPath = path.resolve(__dirname, 'tune-server.sh');
if (!fs.existsSync(scriptPath)) {
    console.error(`Script not found: ${scriptPath}`);
    process.exit(1);
}

const scriptContent = fs.readFileSync(scriptPath, 'utf8');

// Escape single quotes in the script so it survives the heredoc
const escaped = scriptContent.replace(/'/g, `'"'"'`);

console.log(`\nConnecting to ${user}@${ip}:${port} ...\n`);

(async () => {
    const ssh = new NodeSSH();

    await ssh.connect({ host: ip, port, username: user, password,
        readyTimeout: 20000, hostVerifier: () => true });

    // Stream output line-by-line as the script runs
    const result = await ssh.execCommand(`bash -s << 'TUNE_EOF'\n${scriptContent}\nTUNE_EOF`, {
        onStdout: chunk => process.stdout.write(chunk),
        onStderr: chunk => process.stderr.write(chunk),
    });

    ssh.dispose();
    process.exit(result.code ?? 0);
})().catch(err => {
    console.error('\nConnection error:', err.message);
    process.exit(1);
});
