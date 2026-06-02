'use strict';

const path = require('path');
const ssh  = require('../ssh');
const logger = require('../logger');

class WireGuardManager {
  constructor(loadConn, targetConn, config) {
    this.loadConn   = loadConn;
    this.targetConn = targetConn;
    this.config     = config;
    this.peers      = []; // { id, privateKey, publicKey, tunnelIP, status }
    this.baselinePeerCount = 0;

    // Paths to scripts on the remote load VPS
    const workDir = config.remote.workDir;
    this.scripts = {
      genKeys:   `${workDir}/scripts/wireguard/generate_wg_keys.sh`,
      setupPeer: `${workDir}/scripts/wireguard/setup_wg_peer.sh`,
      teardownPeer: `${workDir}/scripts/wireguard/teardown_wg_peer.sh`,
      teardownAll:  `${workDir}/scripts/wireguard/teardown_wg_all.sh`,
    };
  }

  /**
   * Capture the current peer count on the target server as the baseline
   * so teardown can verify we returned to this exact count.
   */
  async captureBaseline() {
    const result = await ssh.runCommand(
      this.targetConn,
      `wg show ${this.config.target.wg.interface} 2>/dev/null | grep -c "^peer" || echo 0`
    );
    this.baselinePeerCount = parseInt(result.stdout.trim(), 10) || 0;
    logger.log('WG', `Baseline peer count on target: ${this.baselinePeerCount}`);
    return this.baselinePeerCount;
  }

  /**
   * Fetch the server's public key from the running wg interface if not pre-configured.
   */
  async resolveServerPubkey() {
    if (this.config.target.wg.pubkey) return this.config.target.wg.pubkey;

    const result = await ssh.runCommand(
      this.targetConn,
      `wg show ${this.config.target.wg.interface} public-key 2>/dev/null`
    );
    const pubkey = result.stdout.trim();
    if (!pubkey) throw new Error('Could not determine WG server public key. Set TARGET_WG_PUBKEY in .env');
    logger.log('WG', `Resolved server pubkey: ${pubkey.slice(0, 16)}…`);
    // Mutate config's wg.pubkey through a local reference
    this._serverPubkey = pubkey;
    return pubkey;
  }

  /**
   * Generate N keypairs in a single SSH call.
   * Returns array of { privateKey, publicKey }.
   */
  async generateKeypairs(count) {
    logger.log('WG', `Generating ${count} keypairs on load VPS...`);
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.genKeys} ${count}`,
      { timeout: 120_000 }
    );

    if (result.code !== 0) {
      throw new Error(`Key generation failed: ${result.stderr}`);
    }

    const pairs = result.stdout.trim().split('\n').map(line => {
      const [privateKey, publicKey] = line.split(':');
      if (!privateKey || !publicKey) throw new Error(`Bad keypair line: ${line}`);
      return { privateKey: privateKey.trim(), publicKey: publicKey.trim() };
    });

    if (pairs.length !== count) {
      throw new Error(`Expected ${count} keypairs, got ${pairs.length}`);
    }

    logger.log('WG', `✓ Keypairs generated`);
    return pairs;
  }

  /**
   * Register a peer on the target VPN server.
   * Runs: wg set <iface> peer <pubkey> allowed-ips <tunnelIP>/32
   */
  async addPeerToServer(publicKey, tunnelIP) {
    const iface = this.config.target.wg.interface;
    await ssh.runCommand(
      this.targetConn,
      `wg set ${iface} peer ${publicKey} allowed-ips ${tunnelIP}/32`
    );
  }

  /**
   * Add multiple peers to the server in one compound SSH call for speed.
   * Builds: wg set <iface> peer A allowed-ips X && wg set <iface> peer B ...
   */
  async addPeersBatchToServer(peerList) {
    logger.log('WG', `Adding ${peerList.length} peers to target server...`);
    const iface = this.config.target.wg.interface;

    const cmds = peerList.map(p =>
      `wg set ${iface} peer ${p.publicKey} allowed-ips ${p.tunnelIP}/32`
    );
    const compound = cmds.join(' && ');

    const result = await ssh.runCommand(this.targetConn, compound, { timeout: 120_000 });
    if (result.code !== 0) {
      throw new Error(`Batch peer add failed: ${result.stderr}`);
    }

    // Verify the count increased by the expected amount
    const countResult = await ssh.runCommand(
      this.targetConn,
      `wg show ${iface} | grep -c "^peer" || echo 0`
    );
    const newCount = parseInt(countResult.stdout.trim(), 10) || 0;
    const expected = this.baselinePeerCount + this.peers.length + peerList.length;

    if (newCount < expected) {
      logger.warn(`Peer count verification: expected ${expected}, got ${newCount}`);
    } else {
      logger.log('WG', `✓ All peers added and verified (total on server: ${newCount})`);
    }
  }

  /**
   * Set up one WireGuard peer namespace on the load VPS.
   * Calls setup_wg_peer.sh with all required arguments.
   */
  async setupPeer(peerId, privateKey, tunnelIP, serverPubkey) {
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.setupPeer} ${peerId} '${privateKey}' ${tunnelIP} ${this.config.target.ip} ${this.config.target.wg.port} ${serverPubkey}`,
      { timeout: 60_000 }
    );

    if (!result.stdout.includes(`OK:${peerId}`)) {
      throw new Error(`Peer ${peerId} setup failed: ${result.stdout} ${result.stderr}`);
    }
  }

  /**
   * Remove a peer's public key from the target VPN server.
   */
  async removePeerFromServer(publicKey) {
    const iface = this.config.target.wg.interface;
    await ssh.runCommand(
      this.targetConn,
      `wg set ${iface} peer ${publicKey} remove`
    );
  }

  /**
   * Full teardown: stop traffic, remove all peers from target server,
   * and destroy all namespaces on the load VPS.
   */
  async teardownAllPeers() {
    logger.log('WG', `Removing ${this.peers.length} peers from target server...`);

    // Remove all pubkeys from target in one compound command
    if (this.peers.length > 0) {
      const iface = this.config.target.wg.interface;
      const removeCmds = this.peers.map(p =>
        `wg set ${iface} peer ${p.publicKey} remove 2>/dev/null || true`
      );
      // Split into batches of 50 to avoid shell line-length limits
      for (let i = 0; i < removeCmds.length; i += 50) {
        const batch = removeCmds.slice(i, i + 50).join(' && ');
        await ssh.runCommand(this.targetConn, batch, { timeout: 60_000 });
      }
    }

    // Tear down all namespaces on load VPS in one script call
    logger.log('WG', `Tearing down namespaces on load VPS...`);
    await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.teardownAll}`,
      { timeout: 120_000 }
    );

    // Verify peer count returned to baseline
    const countResult = await ssh.runCommand(
      this.targetConn,
      `wg show ${this.config.target.wg.interface} 2>/dev/null | grep -c "^peer" || echo 0`
    );
    const remaining = parseInt(countResult.stdout.trim(), 10) || 0;

    if (remaining > this.baselinePeerCount) {
      logger.warn(`WG peer count after teardown: ${remaining} (baseline was ${this.baselinePeerCount}) — sweeping orphans...`);
      await this._sweepOrphanedPeers();
      // Re-check
      const recheck = await ssh.runCommand(
        this.targetConn,
        `wg show ${this.config.target.wg.interface} 2>/dev/null | grep -c "^peer" || echo 0`
      );
      const finalCount = parseInt(recheck.stdout.trim(), 10) || 0;
      logger.log('WG', `✓ WG peers: ${finalCount} after sweep (baseline: ${this.baselinePeerCount})`);
    } else {
      logger.log('WG', `✓ WG peers: ${remaining} (baseline restored)`);
    }

    this.peers = [];
    return remaining;
  }

  /**
   * Emergency teardown — used by --cleanup flag.
   * Runs teardown scripts unconditionally, regardless of local state.
   * Also sweeps the target server for any peers with our tunnel IPs.
   */
  async emergencyTeardown() {
    logger.log('WG', 'Running emergency teardown...');
    await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.teardownAll} 2>/dev/null || true`,
      { timeout: 120_000 }
    );

    // Sweep target server: remove any peer whose allowed-ips fall in our tunnel IP base
    await this._sweepOrphanedPeers();
  }

  /**
   * Read all peers from the WG interface on target, and remove any whose
   * allowed-ips match our test tunnel IP base (e.g. 10.8.0.X/32).
   * Safe to call even when this.peers is empty.
   */
  async _sweepOrphanedPeers() {
    const iface   = this.config.target.wg.interface;
    const base    = this.config.tunnels.wgBase; // e.g. "10.8.0"

    const result = await ssh.runCommand(
      this.targetConn,
      `wg show ${iface} dump 2>/dev/null || true`
    );

    if (!result.stdout.trim()) return;

    // dump format: pubkey  preshared-key  endpoint  allowed-ips  handshake  rx  tx  keepalive
    const orphans = [];
    for (const line of result.stdout.trim().split('\n')) {
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      const pubkey     = parts[0].trim();
      const allowedIps = parts[3].trim(); // e.g. "10.8.0.5/32"
      if (allowedIps.startsWith(base + '.')) {
        orphans.push(pubkey);
      }
    }

    if (orphans.length === 0) return;

    logger.log('WG', `Sweeping ${orphans.length} orphaned peers from target server...`);
    const cmds = orphans.map(pk => `wg set ${iface} peer ${pk} remove 2>/dev/null || true`);
    for (let i = 0; i < cmds.length; i += 50) {
      await ssh.runCommand(this.targetConn, cmds.slice(i, i + 50).join(' && '), { timeout: 60_000 });
    }
    logger.log('WG', `✓ Swept ${orphans.length} orphaned peers`);
  }

  getPeers() {
    return this.peers;
  }

  /**
   * Add peers to this.peers registry and setup both server-side and namespace.
   * Called by WaveController for each batch of new peers in a wave.
   */
  async deployPeerBatch(peerDefs) {
    // peerDefs: [{ id, privateKey, publicKey, tunnelIP }]
    const serverPubkey = await this.resolveServerPubkey();

    // 1. Register all peers on the target server in one batch call
    await this.addPeersBatchToServer(peerDefs);

    // 2. Register in local peers list NOW — before namespace setup —
    //    so teardown can remove them from the target server even if setup later fails
    for (const p of peerDefs) {
      this.peers.push({ ...p, status: 'pending' });
    }

    // 3. Create namespaces in parallel (up to 5 concurrent to avoid kernel race conditions)
    logger.log('WG', `Setting up ${peerDefs.length} namespaces on load VPS...`);
    const CONCURRENCY = 5;
    const failed = [];
    for (let i = 0; i < peerDefs.length; i += CONCURRENCY) {
      const slice = peerDefs.slice(i, i + CONCURRENCY);
      const results = await Promise.allSettled(
        slice.map(p => this.setupPeer(p.id, p.privateKey, p.tunnelIP, serverPubkey))
      );
      const retryNeeded = [];
      for (let j = 0; j < results.length; j++) {
        const r = results[j];
        const p = slice[j];
        if (r.status === 'fulfilled') {
          const peer = this.peers.find(x => x.id === p.id);
          if (peer) peer.status = 'active';
        } else {
          logger.warn(`Peer ${p.id} namespace setup failed (will retry): ${r.reason?.message}`);
          retryNeeded.push(p);
        }
      }
      // One retry after a short pause — handles transient SSH timeouts under load
      if (retryNeeded.length > 0) {
        await new Promise(res => setTimeout(res, 2000));
        const retryResults = await Promise.allSettled(
          retryNeeded.map(p => this.setupPeer(p.id, p.privateKey, p.tunnelIP, serverPubkey))
        );
        for (let j = 0; j < retryResults.length; j++) {
          const r = retryResults[j];
          const p = retryNeeded[j];
          if (r.status === 'fulfilled') {
            const peer = this.peers.find(x => x.id === p.id);
            if (peer) peer.status = 'active';
            logger.log('WG', `Peer ${p.id} namespace setup succeeded on retry`);
          } else {
            logger.warn(`Peer ${p.id} namespace setup failed after retry: ${r.reason?.message}`);
            failed.push(p.id);
          }
        }
      }
    }

    if (failed.length > 0) {
      throw new Error(`${failed.length} peer namespace(s) failed to set up: ${failed.join(', ')}`);
    }
    logger.log('WG', `✓ All namespaces up`);
  }
}

module.exports = { WireGuardManager };
