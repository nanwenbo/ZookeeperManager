'use strict';

const { EventEmitter } = require('events');
const net = require('net');
const zookeeper = require('node-zookeeper-client');

const CREATE_MODES = {
  PERSISTENT: zookeeper.CreateMode.PERSISTENT,
  PERSISTENT_SEQUENTIAL: zookeeper.CreateMode.PERSISTENT_SEQUENTIAL,
  EPHEMERAL: zookeeper.CreateMode.EPHEMERAL,
  EPHEMERAL_SEQUENTIAL: zookeeper.CreateMode.EPHEMERAL_SEQUENTIAL
};

const ERROR_TEXT = {
  '-1': '系统错误',
  '-2': '运行时不一致',
  '-3': '数据不一致',
  '-4': '连接已断开，操作失败 (CONNECTION_LOSS)',
  '-5': '数据编解码错误',
  '-6': '操作未实现',
  '-7': '操作超时',
  '-8': '参数错误 (BAD_ARGUMENTS)',
  '-100': 'API 错误',
  '-101': '节点不存在 (NO_NODE)',
  '-102': '权限不足 (NO_AUTH)',
  '-103': '版本冲突：节点已被修改 (BAD_VERSION)',
  '-108': '临时节点不能创建子节点',
  '-110': '节点已存在 (NODE_EXISTS)',
  '-111': '节点非空，请先删除子节点 (NOT_EMPTY)',
  '-112': '会话已过期 (SESSION_EXPIRED)',
  '-113': '回调无效',
  '-114': 'ACL 无效 (INVALID_ACL)',
  '-115': '认证失败 (AUTH_FAILED)'
};

function toHex(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  return '0x' + buf.toString('hex').padStart(16, '0');
}

function toLongNumber(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return 0;
  const value = BigInt('0x' + buf.toString('hex'));
  return Number(BigInt.asIntN(64, value));
}

function normalizeStat(stat) {
  if (!stat) return null;
  return {
    czxid: toHex(stat.czxid),
    mzxid: toHex(stat.mzxid),
    pzxid: toHex(stat.pzxid),
    ctime: toLongNumber(stat.ctime),
    mtime: toLongNumber(stat.mtime),
    version: Number(stat.version) || 0,
    cversion: Number(stat.cversion) || 0,
    aversion: Number(stat.aversion) || 0,
    ephemeralOwner: toHex(stat.ephemeralOwner),
    dataLength: Number(stat.dataLength) || 0,
    numChildren: Number(stat.numChildren) || 0
  };
}

function permsText(perms) {
  if (perms === 31) return 'ALL (cdrwa)';
  const parts = [];
  if (perms & 1) parts.push('CREATE');
  if (perms & 2) parts.push('DELETE');
  if (perms & 4) parts.push('WRITE');
  if (perms & 8) parts.push('READ');
  if (perms & 16) parts.push('ADMIN');
  return parts.length ? parts.join(', ') : 'NONE';
}

function normalizeAcl(acl) {
  return {
    scheme: acl && acl.id ? acl.id.scheme : '',
    id: acl && acl.id ? acl.id.id : '',
    perms: acl ? acl.permission : 0,
    permsText: permsText(acl ? acl.permission : 0)
  };
}

function toError(err) {
  if (err instanceof Error && err._normalized) return err;
  const code = err && typeof err.getCode === 'function' ? err.getCode() : err && err.code;
  const message =
    (code !== undefined && code !== null && ERROR_TEXT[String(code)]) ||
    (err && err.message) ||
    String(err);
  const error = new Error(message);
  error.code = code;
  error._normalized = true;
  return error;
}

function normalizePath(input) {
  if (typeof input !== 'string' || !input.startsWith('/')) {
    throw Object.assign(new Error(`非法路径: ${input}`), { code: 'BAD_PATH' });
  }
  if (input === '/') return '/';
  const parts = input.replace(/\/+$/, '').split('/').slice(1);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes('\0')) {
      throw Object.assign(new Error(`非法路径: ${input}`), { code: 'BAD_PATH' });
    }
  }
  return '/' + parts.join('/');
}

function joinPath(parent, name) {
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

function parentPath(path) {
  if (path === '/') return '/';
  const index = path.lastIndexOf('/');
  return index === 0 ? '/' : path.slice(0, index);
}

function validateNodeName(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw Object.assign(new Error('节点名不能为空'), { code: 'BAD_NAME' });
  }
  if (name === '.' || name === '..') {
    throw Object.assign(new Error('节点名不能为 . 或 ..'), { code: 'BAD_NAME' });
  }
  if (name.includes('/')) {
    throw Object.assign(new Error('节点名不能包含 /'), { code: 'BAD_NAME' });
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw Object.assign(new Error('节点名不能包含控制字符'), { code: 'BAD_NAME' });
  }
  if (/[\ud800-\uf8ff]/.test(name)) {
    throw Object.assign(new Error('节点名不能包含非法 Unicode 字符'), { code: 'BAD_NAME' });
  }
}

function fourLetterWord(host, port, command) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let output = '';
    let settled = false;
    const finish = (text) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(text);
    };
    socket.setTimeout(4000);
    socket.on('connect', () => socket.write(`${command}\n`));
    socket.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    socket.on('timeout', () => finish(output.trim() || `命令 ${command} 超时（服务器可能未启用四字母命令）`));
    socket.on('error', (error) => finish(`命令 ${command} 执行失败: ${error.code || error.message}`));
    socket.on('close', () => finish(output.trim()));
  });
}

class ZkService extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.host = '';
    this.port = 0;
    this.sessionTimeout = 0;
    this.state = 'DISCONNECTED';
    this.sessionId = null;
    this._connecting = false;
  }

  getStatus() {
    return {
      connected: this.state === 'SYNC_CONNECTED',
      connecting: this._connecting,
      state: this.state,
      host: this.host,
      port: this.port,
      sessionTimeout: this.sessionTimeout,
      sessionId: this.sessionId
    };
  }

  _emitState() {
    this.emit('state', this.getStatus());
  }

  _closeQuietly() {
    if (!this.client) return;
    const client = this.client;
    this.client = null;
    try {
      client.close();
    } catch (error) {
      /* ignore close errors */
    }
  }

  _requireClient() {
    if (!this.client || this.state !== 'SYNC_CONNECTED') {
      throw Object.assign(new Error('尚未连接到 ZooKeeper'), { code: 'DISCONNECTED' });
    }
    return this.client;
  }

  connect({ host, port, sessionTimeout = 8000 }) {
    const targetHost = String(host || '').trim();
    const targetPort = Number(port);
    if (!targetHost) {
      return Promise.reject(Object.assign(new Error('主机地址不能为空'), { code: 'BAD_HOST' }));
    }
    if (!Number.isInteger(targetPort) || targetPort <= 0 || targetPort > 65535) {
      return Promise.reject(Object.assign(new Error('端口必须为 1-65535 之间的整数'), { code: 'BAD_PORT' }));
    }

    this._closeQuietly();
    this.host = targetHost;
    this.port = targetPort;
    this.sessionTimeout = sessionTimeout;
    this.state = 'CONNECTING';
    this.sessionId = null;
    this._connecting = true;
    this._emitState();

    return new Promise((resolve, reject) => {
      const client = zookeeper.createClient(`${targetHost}:${targetPort}`, {
        sessionTimeout,
        spinDelay: 1000,
        retries: 0
      });
      this.client = client;
      let settled = false;

      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => {
          this._closeQuietly();
          this.state = 'DISCONNECTED';
          this._connecting = false;
          this._emitState();
          reject(Object.assign(new Error(`连接 ${targetHost}:${targetPort} 超时，请检查地址与网络`), { code: 'TIMEOUT' }));
        });
      }, 15000);

      client.on('state', (state) => {
        const name = state && state.getName ? state.getName() : String(state);
        this.state = name;
        if (name === 'SYNC_CONNECTED') {
          try {
            this.sessionId = client.getSessionId().toString('hex');
          } catch (error) {
            this.sessionId = null;
          }
          this._connecting = false;
        }
        this._emitState();

        if (name === 'SYNC_CONNECTED') {
          finish(() => resolve(this.getStatus()));
        } else if (name === 'AUTH_FAILED' || name === 'SESSION_EXPIRED') {
          finish(() => {
            this._connecting = false;
            this._closeQuietly();
            const message = name === 'AUTH_FAILED' ? '认证失败 (AUTH_FAILED)' : '会话已过期 (SESSION_EXPIRED)';
            reject(Object.assign(new Error(message), { code: name }));
          });
        }
      });

      client.connect();
    });
  }

  disconnect() {
    this._closeQuietly();
    this.state = 'DISCONNECTED';
    this.sessionId = null;
    this._connecting = false;
    this._emitState();
    return this.getStatus();
  }

  close() {
    this._closeQuietly();
  }

  children({ path, watch = false }) {
    const client = this._requireClient();
    const target = normalizePath(path);
    return new Promise((resolve, reject) => {
      const watcher = watch
        ? (event) => {
            this.emit('event', {
              type: event.getName(),
              path: event.getPath(),
              at: Date.now()
            });
          }
        : undefined;
      client.getChildren(target, watcher, (error, childNames, stat) => {
        if (error) {
          reject(toError(error));
          return;
        }
        resolve({
          path: target,
          children: (childNames || []).slice(),
          stat: normalizeStat(stat)
        });
      });
    });
  }

  node({ path, watchData = false }) {
    const client = this._requireClient();
    const target = normalizePath(path);
    return new Promise((resolve, reject) => {
      const watcher = watchData
        ? (event) => {
            this.emit('event', {
              type: event.getName(),
              path: event.getPath(),
              at: Date.now()
            });
          }
        : undefined;
      client.getData(target, watcher, (error, data, stat) => {
        if (error) {
          reject(toError(error));
          return;
        }
        const buffer = data || Buffer.alloc(0);
        let text = '';
        let isText = false;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
          isText = true;
        } catch (decodeError) {
          isText = false;
        }
        client.getACL(target, (aclError, acls) => {
          resolve({
            path: target,
            dataBase64: buffer.toString('base64'),
            dataText: text,
            isText,
            dataLength: buffer.length,
            stat: normalizeStat(stat),
            acls: aclError ? [] : (acls || []).map(normalizeAcl)
          });
        });
      });
    });
  }

  setData({ path, dataBase64, version = -1 }) {
    const client = this._requireClient();
    const target = normalizePath(path);
    const buffer = dataBase64 ? Buffer.from(dataBase64, 'base64') : Buffer.alloc(0);
    return new Promise((resolve, reject) => {
      client.setData(target, buffer, version, (error, stat) => {
        if (error) {
          reject(toError(error));
          return;
        }
        resolve({ path: target, stat: normalizeStat(stat) });
      });
    });
  }

  create({ parentPath: parent, name, dataBase64, mode = 'PERSISTENT' }) {
    const client = this._requireClient();
    const targetParent = normalizePath(parent);
    validateNodeName(name);
    const createMode = CREATE_MODES[mode];
    if (createMode === undefined) {
      return Promise.reject(Object.assign(new Error(`不支持的节点类型: ${mode}`), { code: 'BAD_MODE' }));
    }
    const target = joinPath(targetParent, name);
    const buffer = dataBase64 ? Buffer.from(dataBase64, 'base64') : Buffer.alloc(0);
    return new Promise((resolve, reject) => {
      client.create(target, buffer, zookeeper.ACL.OPEN_ACL_UNSAFE, createMode, (error, createdPath) => {
        if (error) {
          reject(toError(error));
          return;
        }
        client.exists(createdPath, (existsError, stat) => {
          resolve({
            path: createdPath,
            stat: existsError ? null : normalizeStat(stat)
          });
        });
      });
    });
  }

  remove({ path, version = -1, recursive = false }) {
    const client = this._requireClient();
    const target = normalizePath(path);
    if (recursive) {
      return new Promise((resolve, reject) => {
        client.listSubTreeBFS(target, (error, paths) => {
          if (error) {
            reject(toError(error));
            return;
          }
          const queue = (paths || []).slice().reverse();
          let deleted = 0;
          const next = () => {
            const nodePath = queue.shift();
            if (nodePath === undefined) {
              resolve({ deleted });
              return;
            }
            client.remove(nodePath, -1, (removeError) => {
              if (removeError && removeError.getCode() !== -101) {
                reject(toError(removeError));
                return;
              }
              deleted += 1;
              next();
            });
          };
          next();
        });
      });
    }
    return new Promise((resolve, reject) => {
      client.remove(target, version, (error) => {
        if (error) {
          reject(toError(error));
          return;
        }
        resolve({ deleted: 1 });
      });
    });
  }

  async search({ root = '/', query = '', maxResults = 200, maxVisited = 5000 } = {}) {
    const keyword = String(query || '').trim().toLowerCase();
    if (!keyword) {
      throw Object.assign(new Error('搜索关键字不能为空'), { code: 'BAD_QUERY' });
    }
    const start = normalizePath(root);
    const results = [];
    let visited = 0;
    let truncated = false;
    let stopped = false;
    let inFlight = 0;
    let waiters = [];
    const queue = [start];
    const concurrency = Math.min(32, Math.max(1, maxVisited));
    const notify = () => {
      const list = waiters;
      waiters = [];
      list.forEach((resolve) => resolve());
    };
    const waitForWork = () => new Promise((resolve) => waiters.push(resolve));

    const worker = async () => {
      while (!stopped) {
        if (results.length >= maxResults || visited >= maxVisited) {
          truncated = results.length >= maxResults || queue.length > 0 || inFlight > 0;
          stopped = true;
          break;
        }
        if (queue.length === 0) {
          if (inFlight === 0) break;
          await waitForWork();
          continue;
        }
        const current = queue.shift();
        visited += 1;
        inFlight += 1;
        let childNames;
        try {
          childNames = await this._childrenNames(current);
        } catch (error) {
          childNames = null;
        } finally {
          inFlight -= 1;
          notify();
        }
        if (stopped || childNames === null) continue;
        for (const childName of childNames) {
          if (childName.toLowerCase().includes(keyword)) {
            if (results.length < maxResults) {
              results.push({ path: joinPath(current, childName), name: childName });
            } else {
              truncated = true;
              stopped = true;
              break;
            }
          }
          if (visited + queue.length < maxVisited) {
            queue.push(joinPath(current, childName));
          }
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    results.sort((a, b) => a.path.localeCompare(b.path));

    return { results, visited, truncated };
  }

  _childrenNames(path) {
    const client = this._requireClient();
    return new Promise((resolve, reject) => {
      client.getChildren(path, (error, childNames) => {
        if (error) {
          reject(toError(error));
          return;
        }
        resolve(childNames || []);
      });
    });
  }

  async buildExport({ path, maxNodes = 5000 } = {}) {
    const root = normalizePath(path);
    const client = this._requireClient();
    const nodes = [];
    const queue = [root];

    while (queue.length > 0) {
      if (nodes.length >= maxNodes) {
        throw Object.assign(new Error(`导出节点数超过限制（${maxNodes}），请选择更小的子树`), { code: 'TOO_LARGE' });
      }
      const current = queue.shift();
      const node = await new Promise((resolve, reject) => {
        client.getData(current, (dataError, data, stat) => {
          if (dataError) {
            reject(toError(dataError));
            return;
          }
          client.getChildren(current, (childrenError, childNames) => {
            if (childrenError) {
              reject(toError(childrenError));
              return;
            }
            const buffer = data || Buffer.alloc(0);
            let text = '';
            let isText = false;
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
              isText = true;
            } catch (decodeError) {
              isText = false;
            }
            resolve({
              path: current,
              stat: normalizeStat(stat),
              dataLength: buffer.length,
              dataText: isText ? text : null,
              dataBase64: buffer.toString('base64'),
              children: (childNames || []).slice()
            });
          });
        });
      });
      nodes.push(node);
      for (const childName of node.children) {
        queue.push(joinPath(current, childName));
      }
    }

    return {
      count: nodes.length,
      json: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          server: `${this.host}:${this.port}`,
          root,
          count: nodes.length,
          nodes
        },
        null,
        2
      )
    };
  }

  async serverStats() {
    if (!this.host) {
      throw Object.assign(new Error('尚未连接到 ZooKeeper'), { code: 'DISCONNECTED' });
    }
    const [srvr, mntr] = await Promise.all([
      fourLetterWord(this.host, this.port, 'srvr'),
      fourLetterWord(this.host, this.port, 'mntr')
    ]);
    return { srvr, mntr };
  }
}

module.exports = { ZkService, normalizePath, joinPath, parentPath };
