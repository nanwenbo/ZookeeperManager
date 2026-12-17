(function () {
  'use strict';

  const App = window.App;

  const STORAGE_CONNECTION = 'zk-manager.connection';
  const STORAGE_HISTORY = 'zk-manager.history';
  const DEFAULT_HOST = '10.10.100.12';
  const DEFAULT_PORT = 2182;
  const SESSION_TIMEOUT = 8000;

  let loadNodeSeq = 0;

  App.loadNode = async function (path, options) {
    const opts = options || {};
    const watch = opts.watch !== false;
    const target = App.normalizePath(path);
    // 仅应用最后一次请求的结果，避免较早发出的响应覆盖较新的节点
    const seq = ++loadNodeSeq;
    const previous = App.state.currentNode;
    if (!previous || previous.path !== target) {
      if (App.state.editing) App.exitEdit();
      App.state.currentNode = null;
      App.renderNode();
    }
    try {
      const node = await window.zk.node({ path: target, watchData: watch });
      // 响应到达时若已切换到其他节点，则丢弃，避免详情面板显示非选中节点的数据
      if (seq !== loadNodeSeq || target !== App.state.selectedPath) return;
      App.state.currentNode = node;
      const treeNode = App.ensureNode(target);
      treeNode.stat = node.stat;
      if (node.stat && node.stat.numChildren === 0 && treeNode.children === null) {
        treeNode.children = [];
      }
      App.renderNode();
      // 未处于编辑状态时（新选中或刷新后）自动进入编辑，点击节点即可直接修改数据
      if (!App.state.editing && App.enterEdit({ silent: true }) && opts.focusEditor) {
        const editor = App.$('#dataEditor');
        if (editor) editor.focus({ preventScroll: true });
      }
      App.renderTree();
      App.updateButtons();
    } catch (error) {
      if (seq !== loadNodeSeq || target !== App.state.selectedPath) return;
      if (error.code === -101) {
        App.handleNodeDeleted(target);
        return;
      }
      App.toast(error.message, 'error');
      const sub = App.$('#nodeSub');
      if (sub) sub.textContent = '加载失败: ' + error.message;
    }
  };

  App.refreshAll = async function () {
    if (!App.state.connected) return;
    try {
      await App.loadChildren('/', { watch: true });
    } catch (error) {
      /* handled by loadChildren */
    }
    if (App.state.selectedPath) {
      await App.loadNode(App.state.selectedPath, { watch: true });
    } else {
      await App.selectPath('/', { ensure: false });
    }
    App.updateSelectedText();
    loadServerMeta();
    if (App.state.tab === 'server') {
      App.loadServerStats();
    }
  };

  async function loadServerMeta() {
    if (Date.now() - (App.state.serverMetaAt || 0) < 5000) return;
    try {
      const data = await window.zk.serverStats();
      App.state.serverMetaAt = Date.now();
      renderServerMeta(data.srvr);
    } catch (error) {
      /* 服务器信息仅用于头部展示，获取失败不打扰用户 */
    }
  }

  App.loadServerStats = async function () {
    const srvrOut = App.$('#srvrOut');
    const mntrOut = App.$('#mntrOut');
    if (!srvrOut || !mntrOut) return;
    if (Date.now() - App.state.serverLoadedAt < 5000) return;

    srvrOut.textContent = '加载中…';
    mntrOut.textContent = '加载中…';
    try {
      const data = await window.zk.serverStats();
      srvrOut.textContent = data.srvr || '（空）';
      mntrOut.textContent = data.mntr || '（空）';
      App.state.serverLoadedAt = Date.now();
      renderServerMeta(data.srvr);
    } catch (error) {
      srvrOut.textContent = '加载失败: ' + error.message;
      mntrOut.textContent = '加载失败';
    }
  };

  function renderServerMeta(srvr) {
    const meta = App.$('#serverMeta');
    if (!meta) return;
    const version = /Zookeeper version:\s*([^,\s]+)/i.exec(srvr || '');
    const mode = /Mode:\s*(\S+)/i.exec(srvr || '');
    const nodes = /Node count:\s*(\d+)/i.exec(srvr || '');
    const parts = [];
    if (version) parts.push('ZK ' + version[1]);
    if (mode) parts.push(mode[1]);
    if (nodes) parts.push(nodes[1] + ' 节点');
    meta.textContent = parts.join(' · ');
  }

  App.updateConnectionUi = function () {
    const status = App.state.status || { state: 'DISCONNECTED', connected: false };
    const stateName = status.state || 'DISCONNECTED';
    const connected = stateName === 'SYNC_CONNECTED';
    App.state.connected = connected;

    let label = '未连接';
    let className = '';
    if (stateName === 'SYNC_CONNECTED') {
      label = '已连接';
      className = 'connected';
    } else if (stateName === 'CONNECTING') {
      label = '连接中…';
      className = 'connecting';
    } else if (stateName === 'DISCONNECTED') {
      label = '连接断开';
      className = 'error';
    } else if (stateName === 'AUTH_FAILED') {
      label = '认证失败';
      className = 'error';
    } else if (stateName === 'SESSION_EXPIRED') {
      label = '会话过期';
      className = 'error';
    } else if (stateName === 'CLOSED') {
      label = '已关闭';
      className = 'error';
    } else {
      label = stateName;
    }

    const pill = App.$('#statusPill');
    pill.className = 'pill ' + className;
    pill.innerHTML = `<i></i><span>${App.escapeHtml(label)}</span>`;

    const statusText = App.$('#statusText');
    if (statusText) statusText.textContent = label;

    const sessionText = App.$('#sessionText');
    if (sessionText) {
      const session = status.sessionId ? '0x' + status.sessionId : '—';
      sessionText.textContent =
        status.host && status.port ? `会话 ${session} · ${status.host}:${status.port}` : `会话 ${session}`;
    }

    const connectBtn = App.$('#connectBtn');
    if (connectBtn && !connectBtn.dataset.busy) {
      connectBtn.textContent = connected ? '断开' : '连接';
    }

    App.updateButtons();
    App.renderTree();
  };

  function saveConnection(host, port) {
    try {
      localStorage.setItem(STORAGE_CONNECTION, JSON.stringify({ host, port }));
      const raw = localStorage.getItem(STORAGE_HISTORY);
      const history = raw ? JSON.parse(raw) : [];
      const next = [host].concat(history.filter((item) => item !== host)).slice(0, 8);
      localStorage.setItem(STORAGE_HISTORY, JSON.stringify(next));
      fillHistory(next);
    } catch (error) {
      /* ignore storage errors */
    }
  }

  function fillHistory(history) {
    const datalist = App.$('#hostHistory');
    if (!datalist) return;
    datalist.innerHTML = history.map((host) => `<option value="${App.escapeAttr(host)}"></option>`).join('');
  }

  function loadSavedConnection() {
    let connection = null;
    try {
      const raw = localStorage.getItem(STORAGE_CONNECTION);
      connection = raw ? JSON.parse(raw) : null;
    } catch (error) {
      connection = null;
    }
    App.$('#hostInput').value = (connection && connection.host) || DEFAULT_HOST;
    App.$('#portInput').value = (connection && connection.port) || DEFAULT_PORT;
    let history = [];
    try {
      history = JSON.parse(localStorage.getItem(STORAGE_HISTORY) || '[]');
    } catch (error) {
      history = [];
    }
    fillHistory(history);
  }

  App.doConnect = async function () {
    const host = App.$('#hostInput').value.trim();
    const port = Number(App.$('#portInput').value);
    const button = App.$('#connectBtn');
    if (!host) {
      App.toast('请输入主机地址', 'error');
      App.$('#hostInput').focus();
      return;
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      App.toast('请输入有效端口', 'error');
      App.$('#portInput').focus();
      return;
    }

    button.dataset.busy = '1';
    button.disabled = true;
    button.textContent = '连接中…';
    try {
      const status = await window.zk.connect({ host, port, sessionTimeout: SESSION_TIMEOUT });
      App.state.status = status;
      App.state.wasConnected = true;
      App.state.serverLoadedAt = 0;
      App.updateConnectionUi();
      App.hideNotice();
      saveConnection(host, port);
      App.toast(`已连接 ${host}:${port}`, 'success');
      await App.refreshAll();
    } catch (error) {
      App.state.status = { connected: false, state: 'DISCONNECTED', host, port, sessionId: null };
      App.updateConnectionUi();
      App.showNotice(error.message, 'error');
      App.toast(error.message, 'error');
    } finally {
      delete button.dataset.busy;
      button.disabled = false;
      App.updateConnectionUi();
    }
  };

  App.doDisconnect = async function () {
    try {
      await window.zk.disconnect();
    } catch (error) {
      /* ignore */
    }
    App.state.wasConnected = false;
    App.exitEdit();
    App.state.currentNode = null;
    App.hideNotice();
    App.updateConnectionUi();
    App.renderNode();
    App.renderTree();
    App.toast('已断开连接', 'info');
  };

  App.doExport = async function () {
    const node = App.state.currentNode;
    if (!node) return;
    const button = App.$('#exportBtn');
    button.disabled = true;
    button.textContent = '导出中…';
    try {
      const result = await window.zk.exportTree({ path: node.path, maxNodes: 5000 });
      if (!result.canceled) {
        App.toast(`已导出 ${result.count} 个节点到 ${result.filePath}`, 'success');
      }
    } catch (error) {
      App.toast(error.message, 'error');
    } finally {
      button.textContent = '导出';
      button.disabled = false;
      App.updateButtons();
    }
  };

  function onState(status) {
    const wasConnected = App.state.wasConnected;
    App.state.status = status;
    App.updateConnectionUi();

    if (status.connected) {
      App.hideNotice();
      if (!wasConnected) {
        App.state.wasConnected = true;
        App.refreshAll();
      }
      return;
    }

    if (wasConnected && (status.state === 'DISCONNECTED' || status.state === 'CONNECTING')) {
      App.showNotice('与 ZooKeeper 的连接已断开，正在尝试自动重连…');
    } else if (status.state === 'SESSION_EXPIRED' || status.state === 'AUTH_FAILED') {
      App.state.wasConnected = false;
      App.showNotice(
        status.state === 'AUTH_FAILED'
          ? '认证失败，请检查 ZooKeeper 的 ACL 配置。'
          : '会话已过期，请重新连接。',
        'error'
      );
    }
  }

  function bind() {
    App.$('#connectBtn').addEventListener('click', () => {
      if (App.state.connected) {
        App.doDisconnect();
      } else {
        App.doConnect();
      }
    });

    [App.$('#hostInput'), App.$('#portInput')].forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          App.doConnect();
        }
      });
    });

    App.$$('.tab').forEach((tab) => {
      tab.addEventListener('click', () => App.switchTab(tab.getAttribute('data-tab')));
    });

    App.$('#refreshBtn').addEventListener('click', () => App.refreshAll());
    App.$('#createBtn').addEventListener('click', () => App.openCreateModal());
    App.$('#deleteBtn').addEventListener('click', () => App.openDeleteModal());
    App.$('#exportBtn').addEventListener('click', () => App.doExport());
    App.$('#refreshServerBtn').addEventListener('click', () => {
      App.state.serverLoadedAt = 0;
      App.loadServerStats();
    });

    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        App.$('#pathInput').focus();
        App.$('#pathInput').select();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        App.$('#searchInput').focus();
        App.$('#searchInput').select();
      } else if (event.key === 'F5') {
        event.preventDefault();
        App.refreshAll();
      }
    });
  }

  function init() {
    App.initTree();
    App.bindNodeView();
    App.bindSearch();
    App.bindEvents();
    bind();
    loadSavedConnection();
    App.updateConnectionUi();
    window.zk.onState(onState);
    window.zk.onEvent((event) => App.handleZkEvent(event));
    App.doConnect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
