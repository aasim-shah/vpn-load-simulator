'use strict';

/**
 * Connects to TARGET_SERVER_IP via SSH, reads the WireGuard (and optionally
 * AmneziaWG) public keys from the live interfaces, then rewrites .env in place.
 *
 * Usage:  node scripts/fetch-pubkeys.js [--wg-only | --awg-only]
 */

const path = require('path');
const fs   = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { NodeSSH } = require('node-ssh');

const ENV_PATH = path.join(__dirname, '..', '.env');

const args = process.argv.slice(2);
const wgOnly  = args.includes('--wg-only');
const awgOnly = args.includes('--awg-only');
const fetchWG  = !awgOnly;
const fetchAWG = !wgOnly;

// ── helpers ────────────────────────────────────────────────────────────────

function get(key, fallback = '') {
  return (process.env[key] || fallback).trim();
}

function updateEnvFile(updates) {
  let src = fs.readFileSync(ENV_PATH, 'utf8');
  for (const [key, value] of Object.entries(updates)) {
    // Replace existing key=... line (handles empty value too)
    const re = new RegExp(`^(${key}=).*$`, 'm');
    if (re.test(src)) {
      src = src.replace(re, `$1${value}`);
    } else {
      // Append if not found
      src += `\n${key}=${value}`;
    }
  }
  fs.writeFileSync(ENV_PATH, src, 'utf8');
}

async function runCmd(ssh, cmd) {
  const result = await ssh.execCommand(cmd, { execOptions: { pty: false } });
  return result.stdout.trim();
}

// ── main ───────────────────────────────────────────────────────────────────

async function main() {
  const host     = get('TARGET_SERVER_IP');
  const user     = get('TARGET_SSH_USER', 'root');
  const password = get('TARGET_SSH_PASSWORD');
  const port     = parseInt(get('TARGET_SSH_PORT', '22'), 10);
  const wgIface  = get('TARGET_WG_INTERFACE',  'wg0');
  const awgIface = get('TARGET_AWG_INTERFACE', 'awg0');

  if (!host) { console.error('TARGET_SERVER_IP is not set in .env'); process.exit(1); }

  console.log(`Connecting to ${user}@${host}:${port} …`);
  const ssh = new NodeSSH();

  const opts = { host, port, username: user, readyTimeout: 30_000 };
  if (password) opts.password = password;
  else opts.agent = process.env.SSH_AUTH_SOCK;

  await ssh.connect(opts);
  console.log('Connected.');

  const updates = {};

  if (fetchWG) {
    console.log(`Fetching WireGuard public key for interface ${wgIface} …`);
    // Try `wg show <iface> public-key` (interface must be up)
    let pubkey = await runCmd(ssh, `wg show ${wgIface} public-key 2>/dev/null`);

    if (!pubkey) {
      // Interface may be down — derive from private key file instead
      pubkey = await runCmd(
        ssh,
        `cat /etc/wireguard/${wgIface}.conf 2>/dev/null | grep -i PrivateKey | head -1 | awk '{print $3}' | wg pubkey 2>/dev/null`
      );
    }

    if (pubkey && pubkey.length === 44) {
      console.log(`  WG pubkey : ${pubkey}`);
      updates['TARGET_WG_PUBKEY'] = pubkey;
    } else {
      console.warn(`  Could not read WG public key (got: "${pubkey}"). Is wg installed and ${wgIface} configured?`);
    }
  }

  if (fetchAWG) {
    console.log(`Fetching AmneziaWG public key for interface ${awgIface} …`);
    let pubkey = await runCmd(ssh, `awg show ${awgIface} public-key 2>/dev/null`);

    if (!pubkey) {
      pubkey = await runCmd(
        ssh,
        `cat /etc/amnezia/amneziawg/${awgIface}.conf 2>/dev/null | grep -i PrivateKey | head -1 | awk '{print $3}' | awg pubkey 2>/dev/null`
      );
    }

    // Fallback: try same path convention as wg
    if (!pubkey) {
      pubkey = await runCmd(
        ssh,
        `cat /etc/wireguard/${awgIface}.conf 2>/dev/null | grep -i PrivateKey | head -1 | awk '{print $3}' | awg pubkey 2>/dev/null`
      );
    }

    if (pubkey && pubkey.length === 44) {
      console.log(`  AWG pubkey: ${pubkey}`);
      updates['TARGET_AWG_PUBKEY'] = pubkey;
    } else {
      console.warn(`  Could not read AWG public key (got: "${pubkey}"). Is awg installed and ${awgIface} configured?`);
    }
  }

  ssh.dispose();

  if (Object.keys(updates).length === 0) {
    console.error('No public keys retrieved — .env was not modified.');
    process.exit(1);
  }

  updateEnvFile(updates);
  console.log('\n.env updated:');
  for (const [k, v] of Object.entries(updates)) console.log(`  ${k}=${v}`);
}

main().catch(err => { console.error(err.message); process.exit(1); });
