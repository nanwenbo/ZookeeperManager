(function () {
  'use strict';

  const App = window.App;

  const STAT_ROWS = [
    ['czxid', '创建事务 ID'],
    ['mzxid', '最后修改事务 ID'],
    ['pzxid', '最后子节点变更事务 ID'],
    ['ctime', '创建时间'],
    ['mtime', '最后修改时间'],
    ['version', '数据版本 (version)'],
    ['cversion', '子节点版本 (cversion)'],
    ['aversion', 'ACL 版本 (aversion)'],
    ['dataLength', '数据长度'],
    ['numChildren', '子节点数量'],
    ['ephemeralOwner', '临时节点所有者']
  ];

  App.switchTab = function (tab) {
    App.state.tab = tab;
    App.$$('.tab').forEach((button) => {
      button.classList.toggle('active', button.getAttribute('data-tab') === tab);
    });
    App.$$('.pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === 'pane-' + tab);
    });
    if (tab === 'server') {
      App.loadServerStats();
    }
    if (tab === 'events') {
      App.clearEventBadge();
    }
  };

  App.renderNode = function () {
    const node = App.state.currentNode;
    const pathEl = App.$('#nodePath');
    const subEl = App.$('#nodeSub');
    if (!pathEl || !subEl) return;

    if (!node) {
      pathEl.textContent = App.state.selectedPath;
      subEl.textContent = App.state.connected ? '加载中…' : '未连接';
      App.$('#dataView').textContent = '请选择节点';
      App.$('#dataView').classList.remove('hidden');
      App.$('#dataView').classList.add('empty');
      App.$('#dataEditor').classList.add('hidden');
      App.$('#editorBar').classList.add('hidden');
      App.$('#dataMeta').textContent = '—';
      App.$('#statTable tbody').innerHTML = '';
      App.$('#aclTable tbody').innerHTML = '';
      return;
    }

    pathEl.textContent = node.path;
    const tags = [];
    tags.push(`<span class="tag">${node.isText ? 'UTF-8 文本' : '二进制数据'}</span>`);
    tags.push(`<span class="tag">${App.escapeHtml(App.formatSize(node.dataLength))}</span>`);
    if (node.stat) {
      tags.push(`<span class="tag">版本 ${node.stat.version}</span>`);
      tags.push(`<span class="tag">子节点 ${node.stat.numChildren}</span>`);
      if (App.isEphemeral(node.stat)) {
        tags.push('<span class="tag ephemeral">临时节点</span>');
      }
    }
    subEl.innerHTML = tags.join('');

    App.renderDataView();
    App.renderStat(node.stat);
    App.renderAcl(node.acls);
    App.updateButtons();
  };

  App.renderStat = function (stat) {
    const tbody = App.$('#statTable tbody');
    if (!tbody) return;
    if (!stat) {
      tbody.innerHTML = '<tr><td colspan="2">无 Stat 信息</td></tr>';
      return;
    }
    const valueOf = (key) => {
      if (key === 'ctime' || key === 'mtime') {
        return stat[key] ? `${App.formatTime(stat[key])} (${stat[key]})` : '0';
      }
      if (key === 'ephemeralOwner') {
        if (!stat[key] || stat[key] === '0x0000000000000000') return '无（持久节点）';
        return stat[key];
      }
      if (key === 'dataLength') {
        return `${stat[key]} 字节 (${App.formatSize(stat[key])})`;
      }
      return String(stat[key]);
    };
    tbody.innerHTML = STAT_ROWS.map(([key, label]) => {
      const highlight = (key === 'version' || key === 'numChildren') ? ' class="highlight"' : '';
      return `<tr${highlight}><td>${label}</td><td data-copy="${App.escapeAttr(valueOf(key))}">${App.escapeHtml(
        valueOf(key)
      )}</td></tr>`;
    }).join('');
  };

  App.renderAcl = function (acls) {
    const tbody = App.$('#aclTable tbody');
    if (!tbody) return;
    if (!acls || !acls.length) {
      tbody.innerHTML = '<tr><td colspan="4">未获取到 ACL 信息（可能需要认证）</td></tr>';
      return;
    }
    tbody.innerHTML = acls
      .map((acl) => {
        const chips = (acl.permsText || 'NONE')
          .replace('ALL (cdrwa)', 'CREATE, DELETE, READ, WRITE, ADMIN')
          .split(',')
          .map((perm) => `<span class="perm-chip">${App.escapeHtml(perm.trim())}</span>`)
          .join('');
        return `<tr>
          <td>${App.escapeHtml(acl.scheme)}</td>
          <td>${App.escapeHtml(acl.id)}</td>
          <td><div class="perm-chips">${chips}</div></td>
          <td>${acl.perms}</td>
        </tr>`;
      })
      .join('');
  };

  App.getDataDisplay = function () {
    const node = App.state.currentNode;
    if (!node) return { text: '', truncated: false, binary: false };
    const limit = App.MAX_TEXT_CHARS;
    if (App.state.dataView === 'text') {
      if (!node.isText) {
        return { text: '二进制数据，请切换 Base64 或 HEX 视图查看', truncated: false, binary: true };
      }
      const text = node.dataText || '';
      return {
        text: text.length > limit ? text.slice(0, limit) : text,
        truncated: text.length > limit,
        binary: false,
        total: text.length
      };
    }
    if (App.state.dataView === 'base64') {
      const text = node.dataBase64 || '';
      return {
        text: text.length > limit ? text.slice(0, limit) : text,
        truncated: text.length > limit,
        binary: false,
        total: text.length
      };
    }
    const bytes = App.base64ToBytes(node.dataBase64 || '');
    const byteLimit = Math.floor(limit / 2);
    const text = App.bytesToHex(bytes, byteLimit);
    return {
      text,
      truncated: bytes.length > byteLimit,
      binary: false,
      total: bytes.length
    };
  };

  App.renderDataView = function () {
    const view = App.$('#dataView');
    const editor = App.$('#dataEditor');
    const meta = App.$('#dataMeta');
    const node = App.state.currentNode;
    if (!view || !editor || !meta) return;

    App.$$('#dataViewSeg button').forEach((button) => {
      button.classList.toggle('active', button.getAttribute('data-view') === App.state.dataView);
    });

    if (!node) {
      view.textContent = '请选择节点';
      view.classList.add('empty');
      meta.textContent = '—';
      return;
    }

    const display = App.getDataDisplay();
    meta.innerHTML = [
      `共 <b>${App.escapeHtml(App.formatSize(node.dataLength))}</b>`,
      node.isText ? 'UTF-8 可解码' : '二进制',
      `版本 ${node.stat ? node.stat.version : '—'}`,
      display.truncated
        ? `<span style="color:#e3b341">内容过大，仅显示前 ${App.MAX_TEXT_CHARS.toLocaleString()} 字符</span>`
        : '',
      App.state.editConflict
        ? '<span style="color:#f85149">版本冲突：节点已被其他客户端修改，可取消修改或强制覆盖</span>'
        : App.state.editing && node.stat && node.stat.version !== App.state.editBaseVersion
          ? '<span style="color:#e3b341">服务器数据已被修改，直接保存将提示版本冲突，可选择强制覆盖</span>'
          : ''
    ]
      .filter(Boolean)
      .join(' · ');

    if (display.binary) {
      view.textContent = display.text;
      view.classList.add('empty');
    } else {
      view.textContent = display.text === '' ? '（空数据）' : display.text;
      view.classList.toggle('empty', display.text === '');
    }
  };

  // 进入编辑状态。silent 为 true 时（选中节点后自动进入）当前视图不可编辑则静默停留在查看模式
  App.enterEdit = function (options) {
    const node = App.state.currentNode;
    const silent = !!(options && options.silent);
    if (!App.state.connected || !node) return false;
    if (App.state.dataView === 'text' && !node.isText) {
      if (!silent) App.toast('二进制数据请切换到 Base64 或 HEX 视图后再编辑', 'error');
      return false;
    }
    const display = App.getDataDisplay();
    if (display.truncated) {
      if (!silent) App.toast('数据内容过大，暂不支持编辑', 'error');
      return false;
    }
    App.state.editing = true;
    App.state.editBaseVersion = node.stat ? node.stat.version : -1;
    App.state.editOriginal = display.binary ? '' : display.text;
    App.state.editDirty = false;
    App.state.editConflict = false;
    const editor = App.$('#dataEditor');
    editor.value = App.state.editOriginal;
    editor.classList.remove('hidden', 'dirty');
    App.$('#dataView').classList.add('hidden');
    App.$('#editorBar').classList.add('hidden');
    App.$('#forceSaveBtn').classList.add('hidden');
    App.updateButtons();
    return true;
  };

  // 退出编辑状态（仅切换 UI，不触碰数据）
  App.exitEdit = function () {
    App.state.editing = false;
    App.state.editBaseVersion = null;
    App.state.editDirty = false;
    App.state.editConflict = false;
    const editor = App.$('#dataEditor');
    if (editor) {
      editor.classList.add('hidden');
      editor.classList.remove('dirty');
    }
    const view = App.$('#dataView');
    if (view) view.classList.remove('hidden');
    const bar = App.$('#editorBar');
    if (bar) bar.classList.add('hidden');
    const force = App.$('#forceSaveBtn');
    if (force) force.classList.add('hidden');
    App.updateButtons();
  };

  // 根据编辑框内容更新"是否有未保存修改"，仅在修改后显示保存栏
  App.updateEditState = function () {
    if (!App.state.editing) return;
    const editor = App.$('#dataEditor');
    const dirty = editor.value !== App.state.editOriginal;
    App.state.editDirty = dirty;
    editor.classList.toggle('dirty', dirty);
    App.$('#editorBar').classList.toggle('hidden', !dirty && !App.state.editConflict);
  };

  // 切换文本 / Base64 / HEX 视图；有未保存修改时拒绝切换以免丢失
  App.switchDataView = function (view) {
    if (view === App.state.dataView) return;
    if (App.state.editing && App.state.editDirty) {
      App.toast('有未保存的修改，请先保存或取消', 'error');
      return;
    }
    App.state.dataView = view;
    if (App.state.editing) App.exitEdit();
    App.renderDataView();
    App.enterEdit({ silent: true });
  };

  // 取消：放弃修改并重新从服务器加载当前节点（加载后自动回到编辑状态）
  App.cancelEdit = async function () {
    if (!App.state.editing) return;
    App.exitEdit();
    App.renderDataView();
    await App.loadNode(App.state.selectedPath, { watch: true });
  };

  // 切换节点前确认是否放弃未保存的修改
  App.confirmDiscardEdit = async function () {
    if (!App.state.editing || !App.state.editDirty) return true;
    return App.confirmDialog('当前节点有未保存的修改，切换后将丢失这些修改，是否继续？', {
      confirmText: '放弃修改'
    });
  };

  App.saveData = async function (force) {
    const node = App.state.currentNode;
    if (!node) return;
    const editor = App.$('#dataEditor');
    const raw = editor.value;
    let bytes;

    try {
      if (App.state.dataView === 'text') {
        bytes = new TextEncoder().encode(raw);
      } else if (App.state.dataView === 'base64') {
        const compact = raw.replace(/\s+/g, '');
        if (compact && !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
          throw new Error('Base64 格式不正确');
        }
        bytes = App.base64ToBytes(compact);
      } else {
        const compact = raw.replace(/[^0-9a-fA-F]/g, '');
        if (compact.length % 2 !== 0) {
          throw new Error('HEX 内容长度必须为偶数');
        }
        bytes = new Uint8Array(compact.length / 2);
        for (let i = 0; i < bytes.length; i += 1) {
          bytes[i] = parseInt(compact.substr(i * 2, 2), 16);
        }
      }
    } catch (error) {
      App.toast(error.message, 'error');
      return;
    }

    // 以进入编辑时的版本为准，后台刷新不会放宽并发校验
    const version = force ? -1 : App.state.editBaseVersion !== null && App.state.editBaseVersion !== undefined
      ? App.state.editBaseVersion
      : node.stat
        ? node.stat.version
        : -1;
    const button = App.$('#saveDataBtn');
    button.disabled = true;
    try {
      await window.zk.setData({
        path: node.path,
        dataBase64: App.bytesToBase64(bytes),
        version
      });
      App.toast('数据已保存', 'success');
      App.exitEdit();
      await App.loadNode(node.path, { watch: true });
    } catch (error) {
      if (error.code === -103) {
        App.state.editConflict = true;
        App.$('#forceSaveBtn').classList.remove('hidden');
        App.$('#editorBar').classList.remove('hidden');
        App.renderDataView();
        App.toast(error.message, 'error');
      } else {
        App.toast(error.message, 'error');
      }
    } finally {
      button.disabled = false;
    }
  };

  App.updateButtons = function () {
    const connected = App.state.connected;
    const hasNode = !!App.state.currentNode;
    const isRoot = App.state.selectedPath === '/';
    const refresh = App.$('#refreshBtn');
    const create = App.$('#createBtn');
    const remove = App.$('#deleteBtn');
    const exportBtn = App.$('#exportBtn');
    if (refresh) refresh.disabled = !connected;
    if (create) create.disabled = !connected;
    if (remove) remove.disabled = !connected || !hasNode || isRoot;
    if (exportBtn) exportBtn.disabled = !connected || !hasNode;
  };

  App.bindNodeView = function () {
    const statTable = App.$('#statTable');
    statTable.addEventListener('click', async (event) => {
      const cell = event.target.closest('td[data-copy]');
      if (!cell) return;
      const ok = await App.copyText(cell.getAttribute('data-copy'));
      if (ok) App.toast('已复制', 'success');
    });

    App.$('#dataViewSeg').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-view]');
      if (!button) return;
      App.switchDataView(button.getAttribute('data-view'));
    });

    App.$('#cancelEditBtn').addEventListener('click', () => App.cancelEdit());
    App.$('#saveDataBtn').addEventListener('click', () => App.saveData(false));
    App.$('#forceSaveBtn').addEventListener('click', () => App.saveData(true));

    App.$('#copyPathBtn').addEventListener('click', async () => {
      const ok = await App.copyText(App.state.selectedPath);
      if (ok) App.toast('路径已复制', 'success');
    });

    App.$('#copyDataBtn').addEventListener('click', async () => {
      const node = App.state.currentNode;
      if (!node) return;
      const ok = await App.copyText(node.isText ? node.dataText : node.dataBase64);
      if (ok) App.toast('数据已复制', 'success');
    });

    App.$('#copyAclBtn').addEventListener('click', async () => {
      const node = App.state.currentNode;
      if (!node || !node.acls) return;
      const ok = await App.copyText(JSON.stringify(node.acls, null, 2));
      if (ok) App.toast('ACL 已复制', 'success');
    });

    const editor = App.$('#dataEditor');
    editor.addEventListener('input', () => App.updateEditState());
    editor.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 's') {
        event.preventDefault();
        if (App.state.editDirty) App.saveData(false);
      }
      if (event.key === 'Escape' && App.state.editDirty) {
        event.preventDefault();
        App.cancelEdit();
      }
    });
  };
})();
