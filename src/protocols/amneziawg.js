'use strict';

const ssh    = require('../ssh');
const logger = require('../logger');

class AmneziaWGManager {
  constructor(loadConn, targetConn, config) {
    this.loadConn   = loadConn;
    this.targetConn = targetConn;
    this.config     = config;
    this.peers      = [];
    this.baselinePeerCount = 0;
    this.disabled   = false; // set true if awg kernel module fails to load

    const workDir = config.remote.workDir;
    this.scripts = {
      genKeys:      `${workDir}/scripts/amneziawg/generate_awg_keys.sh`,
      setupPeer:    `${workDir}/scripts/amneziawg/setup_awg_peer.sh`,
      teardownPeer: `${workDir}/scripts/amneziawg/teardown_awg_peer.sh`,
      teardownAll:  `${workDir}/scripts/amneziawg/teardown_awg_all.sh`,
    };
  }

  /**
   * Verify that the awg kernel module and tools are functional on the load VPS.
   * If not, disables AWG testing gracefully instead of crashing.
   */
  async checkAvailability() {
    const result = await ssh.runCommand(
      this.loadConn,
      'which awg && lsmod | grep -q amneziawg && echo OK || echo UNAVAILABLE'
    );

    if (!result.stdout.includes('OK')) {
      logger.warn('AmneziaWG kernel module or tools not available on load VPS — disabling AWG test');
      this.disabled = true;
      return false;
    }
    return true;
  }

  async captureBaseline() {
    if (this.disabled) return 0;

    const result = await ssh.runCommand(
      this.targetConn,
      `awg show ${this.config.target.awg.interface} 2>/dev/null | grep -c "^peer" || echo 0`
    );
    this.baselinePeerCount = parseInt(result.stdout.trim(), 10) || 0;
    logger.log('AWG', `Baseline peer count on target: ${this.baselinePeerCount}`);
    return this.baselinePeerCount;
  }

  async resolveServerPubkey() {
    if (this._serverPubkey) return this._serverPubkey;
    if (this.config.target.awg.pubkey) {
      this._serverPubkey = this.config.target.awg.pubkey;
      return this._serverPubkey;
    }

    const result = await ssh.runCommand(
      this.targetConn,
      `awg show ${this.config.target.awg.interface} public-key 2>/dev/null`
    );
    const pubkey = result.stdout.trim();
    if (!pubkey) throw new Error('Could not determine AWG server public key. Set TARGET_AWG_PUBKEY in .env');
    logger.log('AWG', `Resolved server pubkey: ${pubkey.slice(0, 16)}…`);
    this._serverPubkey = pubkey;
    return pubkey;
  }

  async generateKeypairs(count) {
    if (this.disabled) return [];
    logger.log('AWG', `Generating ${count} keypairs on load VPS...`);

    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.genKeys} ${count}`,
      { timeout: 120_000 }
    );

    if (result.code !== 0) {
      throw new Error(`AWG key generation failed: ${result.stderr}`);
    }

    const pairs = result.stdout.trim().split('\n').map(line => {
      const [privateKey, publicKey] = line.split(':');
      if (!privateKey || !publicKey) throw new Error(`Bad AWG keypair line: ${line}`);
      return { privateKey: privateKey.trim(), publicKey: publicKey.trim() };
    });

    if (pairs.length !== count) {
      throw new Error(`Expected ${count} AWG keypairs, got ${pairs.length}`);
    }

    logger.log('AWG', `✓ Keypairs generated`);
    return pairs;
  }

  async addPeersBatchToServer(peerList) {
    logger.log('AWG', `Adding ${peerList.length} peers to target server...`);
    const iface = this.config.target.awg.interface;

    const cmds = peerList.map(p =>
      `awg set ${iface} peer ${p.publicKey} allowed-ips ${p.tunnelIP}/32`
    );

    for (let i = 0; i < cmds.length; i += 50) {
      const batch = cmds.slice(i, i + 50).join(' && ');
      const result = await ssh.runCommand(this.targetConn, batch, { timeout: 120_000 });
      if (result.code !== 0) {
        throw new Error(`AWG batch peer add failed: ${result.stderr}`);
      }
    }

    // Verify count
    const countResult = await ssh.runCommand(
      this.targetConn,
      `awg show ${iface} | grep -c "^peer" || echo 0`
    );
    const newCount = parseInt(countResult.stdout.trim(), 10) || 0;
    const expected = this.baselinePeerCount + this.peers.length + peerList.length;

    if (newCount < expected) {
      logger.warn(`AWG peer count verification: expected ${expected}, got ${newCount}`);
    } else {
      logger.log('AWG', `✓ All peers added and verified (total on server: ${newCount})`);
    }
  }

  async setupPeer(peerId, privateKey, tunnelIP, serverPubkey) {
    const { jc, jmin, jmax, s1, s2, h1, h2, h3, h4 } = this.config.target.awg;
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.setupPeer} ${peerId} '${privateKey}' ${tunnelIP} ${this.config.target.ip} ${this.config.target.awg.port} ${serverPubkey} ${jc} ${jmin} ${jmax} ${s1||''} ${s2||''} ${h1||''} ${h2||''} ${h3||''} ${h4||''}`,
      { timeout: 60_000 }
    );

    if (!result.stdout.includes(`OK:${peerId}`)) {
      throw new Error(`AWG peer ${peerId} setup failed: ${result.stdout} ${result.stderr}`);
    }
  }

  async removePeerFromServer(publicKey) {
    const iface = this.config.target.awg.interface;
    await ssh.runCommand(
      this.targetConn,
      `awg set ${iface} peer ${publicKey} remove`
    );
  }

  async teardownAllPeers() {
    if (this.disabled) return 0;

    logger.log('AWG', `Removing ${this.peers.length} peers from target server...`);

    if (this.peers.length > 0) {
      const iface = this.config.target.awg.interface;
      const removeCmds = this.peers.map(p =>
        `awg set ${iface} peer ${p.publicKey} remove 2>/dev/null || true`
      );
      for (let i = 0; i < removeCmds.length; i += 50) {
        const batch = removeCmds.slice(i, i + 50).join(' && ');
        await ssh.runCommand(this.targetConn, batch, { timeout: 60_000 });
      }
    }

    logger.log('AWG', `Tearing down namespaces on load VPS...`);
    await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.teardownAll}`,
      { timeout: 120_000 }
    );

    const countResult = await ssh.runCommand(
      this.targetConn,
      `awg show ${this.config.target.awg.interface} 2>/dev/null | grep -c "^peer" || echo 0`
    );
    const remaining = parseInt(countResult.stdout.trim(), 10) || 0;

    if (remaining <= this.baselinePeerCount) {
      logger.log('AWG', `✓ AWG peers: ${remaining} (baseline restored)`);
    } else {
      logger.warn(`AWG peer count after teardown: ${remaining} (baseline was ${this.baselinePeerCount})`);
    }

    this.peers = [];
    return remaining;
  }

  async emergencyTeardown() {
    if (this.disabled) return;
    logger.log('AWG', 'Running emergency teardown...');
    await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.teardownAll} 2>/dev/null || true`,
      { timeout: 120_000 }
    );
  }

  getPeers() {
    return this.peers;
  }

  async deployPeerBatch(peerDefs) {
    if (this.disabled) return;
    const serverPubkey = await this.resolveServerPubkey();

    await this.addPeersBatchToServer(peerDefs);

    // Register peers immediately so teardown can clean up even if namespace setup fails
    for (const p of peerDefs) {
      this.peers.push({ ...p, status: 'pending' });
    }

    logger.log('AWG', `Setting up ${peerDefs.length} namespaces on load VPS...`);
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
          logger.warn(`AWG peer ${p.id} namespace setup failed (will retry): ${r.reason?.message}`);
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
            logger.log('AWG', `AWG peer ${p.id} namespace setup succeeded on retry`);
          } else {
            logger.warn(`AWG peer ${p.id} namespace setup failed after retry: ${r.reason?.message}`);
            failed.push(p.id);
          }
        }
      }
    }

    if (failed.length > 0) {
      throw new Error(`${failed.length} AWG peer namespace(s) failed to set up: ${failed.join(', ')}`);
    }
    logger.log('AWG', `✓ All namespaces up`);
  }
}

module.exports = { AmneziaWGManager };
