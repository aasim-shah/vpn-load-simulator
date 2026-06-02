'use strict';

const { NodeSSH } = require('node-ssh');
const path = require('path');
const logger = require('./logger');

const CMD_TIMEOUT_MS = 120_000; // 2 minutes for long operations like installs

/**
 * Open a persistent SSH connection to a remote host.
 * Returns a node-ssh instance that stays connected for the lifetime of the test.
 */
async function connect(host, user, password, port = 22) {
  logger.log('SSH', `Connecting to ${user}@${host}:${port}...`);
  const ssh = new NodeSSH();

  const opts = {
    host,
    port,
    username: user,
    readyTimeout: 30_000,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 6,
  };

  if (password) {
    opts.password = password;
  } else {
    // Fall back to SSH agent / default key files
    opts.agent = process.env.SSH_AUTH_SOCK;
  }

  await ssh.connect(opts);
  logger.log('SSH', `✓ Connected to ${host}`);
  return ssh;
}

/**
 * Run a shell command on the remote host.
 * Returns { stdout, stderr, code }.
 * Throws if the command times out.
 */
async function runCommand(conn, cmd, opts = {}) {
  const timeout = opts.timeout || CMD_TIMEOUT_MS;
  logger.log('SSH', `→ ${cmd.length > 120 ? cmd.slice(0, 120) + '…' : cmd}`);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Command timed out after ${timeout}ms: ${cmd.slice(0, 80)}`));
    }, timeout);

    conn.execCommand(cmd, { execOptions: { pty: false } })
      .then(result => {
        clearTimeout(timer);
        if (result.stderr && result.stderr.trim()) {
          logger.log('SSH', `stderr: ${result.stderr.trim().slice(0, 200)}`);
        }
        resolve({
          stdout: result.stdout || '',
          stderr: result.stderr || '',
          code:   result.code ?? 0,
        });
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Upload a local script, chmod +x it, and execute it with the given args.
 * Returns the same { stdout, stderr, code } as runCommand.
 */
async function runScript(conn, localScriptPath, args = [], opts = {}) {
  const remoteName = path.basename(localScriptPath);
  const remoteTmp  = `/tmp/${remoteName}`;

  await conn.putFile(localScriptPath, remoteTmp);
  await runCommand(conn, `chmod +x ${remoteTmp}`);

  const argStr = args.map(a => `'${String(a).replace(/'/g, "'\\''")}'`).join(' ');
  return runCommand(conn, `${remoteTmp} ${argStr}`, opts);
}

/**
 * Upload an entire local directory to a remote path.
 * Creates the remote directory if it doesn't exist.
 */
async function uploadDirectory(conn, localPath, remotePath) {
  logger.log('SSH', `Uploading ${localPath} → ${remotePath}`);
  await runCommand(conn, `mkdir -p ${remotePath}`);

  await conn.putDirectory(localPath, remotePath, {
    recursive: true,
    concurrency: 5,
    tick(localFile, remoteFile, error) {
      if (error) {
        logger.warn(`Upload failed: ${localFile} → ${error.message}`);
      }
    },
  });
}

/**
 * Upload a single file to a remote path (directory or full file path).
 */
async function uploadFile(conn, localPath, remotePath) {
  logger.log('SSH', `Uploading file ${path.basename(localPath)} → ${remotePath}`);
  await conn.putFile(localPath, remotePath);
}

module.exports = { connect, runCommand, runScript, uploadDirectory, uploadFile };
