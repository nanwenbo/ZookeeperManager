(function () {
  'use strict';

  const App = window.App;

  let activeModal = null;
  let keydownHandler = null;

  App.closeModal = function () {
    const root = App.$('#modalRoot');
    if (!root) return;
    const onClose = activeModal ? activeModal._onClose : null;
    root.innerHTML = '';
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler);
      keydownHandler = null;
    }
    activeModal = null;
    if (onClose) onClose();
  };

  App.showModal = function (html) {
    const root = App.$('#modalRoot');
    if (!root) return null;
    App.closeModal();
    root.innerHTML = `<div class="modal-overlay">${html}</div>`;
    const overlay = root.querySelector('.modal-overlay');
    const modal = root.querySelector('.modal');
    activeModal = modal;

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) App.closeModal();
    });

    keydownHandler = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        App.closeModal();
      }
    };
    document.addEventListener('keydown', keydownHandler);

    const focusTarget = modal.querySelector('input, textarea');
    if (focusTarget) {
      setTimeout(() => focusTarget.focus(), 30);
    }
    return modal;
  };

  // 通用确认框，resolve(true) 表示确认；通过 Esc / 点击遮罩关闭视为取消
  App.confirmDialog = function (message, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      const modal = App.showModal(`
        <div class="modal" role="dialog" aria-modal="true">
          <h2>请确认</h2>
          <div class="alert"><span>${App.escapeHtml(message)}</span></div>
          <div class="modal-actions">
            <button class="btn" data-modal-cancel>取消</button>
            <button class="btn ${opts.danger ? 'danger' : 'primary'}" id="confirmSubmit">${App.escapeHtml(opts.confirmText || '继续')}</button>
          </div>
        </div>
      `);
      if (!modal) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        App.closeModal();
        resolve(value);
      };
      modal._onClose = () => finish(false);
      modal.querySelector('[data-modal-cancel]').addEventListener('click', () => finish(false));
      const submit = modal.querySelector('#confirmSubmit');
      submit.addEventListener('click', () => finish(true));
      submit.focus();
    });
  };

  const MODE_OPTIONS = [
    ['PERSISTENT', '持久节点', 'PERSISTENT'],
    ['PERSISTENT_SEQUENTIAL', '持久有序', 'PERSISTENT_SEQUENTIAL'],
    ['EPHEMERAL', '临时节点', 'EPHEMERAL'],
    ['EPHEMERAL_SEQUENTIAL', '临时有序', 'EPHEMERAL_SEQUENTIAL']
  ];

  App.openCreateModal = function () {
    if (!App.state.connected) {
      App.toast('请先连接 ZooKeeper', 'error');
      return;
    }
    const parentPath = App.state.selectedPath || '/';

    const modal = App.showModal(`
      <div class="modal" role="dialog" aria-modal="true">
        <h2>新建节点</h2>
        <div class="modal-sub">父节点: ${App.escapeHtml(parentPath)}</div>
        <div class="form-row">
          <label for="createName">节点名称</label>
          <input id="createName" type="text" spellcheck="false" autocomplete="off" placeholder="例如: my-node" />
          <div class="field-error" id="createNameError"></div>
        </div>
        <div class="form-row">
          <label for="createData">初始数据（可选，UTF-8 文本）</label>
          <textarea id="createData" spellcheck="false" placeholder="留空表示空数据"></textarea>
        </div>
        <div class="form-row">
          <label>节点类型</label>
          <div class="mode-grid" id="modeGrid">
            ${MODE_OPTIONS.map(
              ([value, label], index) => `
              <label class="mode-option ${index === 0 ? 'checked' : ''}">
                <input type="radio" name="createMode" value="${value}" ${index === 0 ? 'checked' : ''} />
                ${label}
              </label>`
            ).join('')}
          </div>
        </div>
        <div class="info">节点将以 ACL <b>world:anyone (cdrwa)</b> 创建；临时节点在会话断开后自动删除。</div>
        <div class="modal-actions">
          <button class="btn" data-modal-cancel>取消</button>
          <button class="btn primary" id="createSubmit">创建</button>
        </div>
      </div>
    `);

    if (!modal) return;

    modal.querySelector('[data-modal-cancel]').addEventListener('click', () => App.closeModal());

    modal.querySelector('#modeGrid').addEventListener('change', (event) => {
      if (event.target.name !== 'createMode') return;
      App.$$('.mode-option', modal).forEach((label) => {
        label.classList.toggle('checked', label.querySelector('input').checked);
      });
    });

    const nameInput = modal.querySelector('#createName');
    const errorEl = modal.querySelector('#createNameError');
    const dataInput = modal.querySelector('#createData');
    const submit = modal.querySelector('#createSubmit');

    const submitCreate = async () => {
      const name = nameInput.value.trim();
      errorEl.textContent = '';

      if (!name) {
        errorEl.textContent = '节点名不能为空';
        nameInput.focus();
        return;
      }
      if (name === '.' || name === '..') {
        errorEl.textContent = '节点名不能为 . 或 ..';
        nameInput.focus();
        return;
      }
      if (name.includes('/')) {
        errorEl.textContent = '节点名不能包含 /';
        nameInput.focus();
        return;
      }
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(name)) {
        errorEl.textContent = '节点名不能包含控制字符';
        nameInput.focus();
        return;
      }

      const mode = (modal.querySelector('input[name="createMode"]:checked') || {}).value || 'PERSISTENT';
      const bytes = new TextEncoder().encode(dataInput.value);
      submit.disabled = true;
      try {
        const result = await window.zk.create({
          parentPath,
          name,
          dataBase64: App.bytesToBase64(bytes),
          mode
        });
        App.closeModal();
        App.toast(`已创建节点 ${result.path}`, 'success');
        const parentNode = App.ensureNode(parentPath);
        parentNode.expanded = true;
        await App.loadChildren(parentPath, { watch: true });
        await App.selectPath(result.path, { ensure: false });
      } catch (error) {
        errorEl.textContent = error.message;
        if (error.code === -110) {
          errorEl.textContent = `节点已存在: ${App.joinPath(parentPath, name)}`;
        }
        submit.disabled = false;
      }
    };

    submit.addEventListener('click', submitCreate);
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitCreate();
      }
    });
    dataInput.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        submitCreate();
      }
    });
  };

  App.openDeleteModal = function () {
    const node = App.state.currentNode;
    const path = App.state.selectedPath;
    if (!App.state.connected || !node || path === '/') {
      App.toast('根节点不可删除', 'error');
      return;
    }
    const childCount = node.stat ? node.stat.numChildren : 0;

    const modal = App.showModal(`
      <div class="modal" role="dialog" aria-modal="true">
        <h2>删除节点</h2>
        <div class="modal-sub">${App.escapeHtml(path)}</div>
        <div class="alert">
          <span>删除操作不可恢复，请确认节点及数据不再需要。${
            childCount > 0 ? '该节点包含 ' + childCount + ' 个子节点。' : ''
          }</span>
        </div>
        <div class="form-row">
          <label class="checkbox-row">
            <input type="checkbox" id="deleteRecursive" ${childCount > 0 ? 'checked' : ''} />
            <span>递归删除全部子节点</span>
          </label>
        </div>
        <div class="hint">使用 version = -1 删除，不校验数据版本。</div>
        <div class="modal-actions">
          <button class="btn" data-modal-cancel>取消</button>
          <button class="btn danger" id="deleteSubmit">确认删除</button>
        </div>
      </div>
    `);

    if (!modal) return;

    modal.querySelector('[data-modal-cancel]').addEventListener('click', () => App.closeModal());

    const submit = modal.querySelector('#deleteSubmit');
    submit.addEventListener('click', async () => {
      const recursive = modal.querySelector('#deleteRecursive').checked;
      submit.disabled = true;
      try {
        const result = await window.zk.remove({ path, version: -1, recursive });
        App.closeModal();
        App.toast(`已删除 ${result.deleted} 个节点`, 'success');
        App.state.nodes.delete(path);
        const parent = App.parentPath(path);
        const parentNode = App.ensureNode(parent);
        parentNode.expanded = true;
        await App.loadChildren(parent, { watch: true });
        await App.selectPath(parent, { ensure: false });
      } catch (error) {
        if (error.code === -111) {
          modal.querySelector('#deleteRecursive').checked = true;
          App.toast('节点下还有子节点，已勾选"递归删除"，确认后请再次点击删除', 'warn');
        } else {
          App.toast(error.message, 'error');
        }
        submit.disabled = false;
      }
    });
  };
})();
