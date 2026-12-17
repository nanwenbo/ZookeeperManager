(function () {
  'use strict';

  const App = window.App;

  const ICONS = {
    caret:
      '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6 4.5v7l5-3.5-5-3.5Z"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3l2 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/></svg>',
    folderOpen:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3l2 2h8A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/><path d="M3 10h18"/></svg>',
    leaf:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7.5A1.5 1.5 0 0 0 6 4.5v15A1.5 1.5 0 0 0 7.5 21h9a1.5 1.5 0 0 0 1.5-1.5V7l-4-4Z"/><path d="M14 3v4h4"/></svg>'
  };

  App.ICONS = ICONS;

  App.ensureNode = function (path, name) {
    let node = App.state.nodes.get(path);
    if (!node) {
      node = {
        path,
        name: name != null ? name : App.baseName(path),
        children: null,
        stat: null,
        expanded: false,
        loading: false,
        loadError: null
      };
      App.state.nodes.set(path, node);
    }
    return node;
  };

  App.removeChildNodes = function (path) {
    const node = App.state.nodes.get(path);
    if (!node || !node.children) return;
    for (const childName of node.children) {
      const childPath = App.joinPath(path, childName);
      App.removeChildNodes(childPath);
      App.state.nodes.delete(childPath);
    }
  };

  App.loadChildren = async function (path, options) {
    const opts = options || {};
    const watch = opts.watch !== false;
    const node = App.ensureNode(path);
    if (node.loading) return;
    node.loading = true;
    node.loadError = null;
    App.renderTree();

    try {
      const result = await window.zk.children({ path, watch });
      const known = new Map();
      for (const childName of result.children) {
        const childPath = App.joinPath(path, childName);
        known.set(childPath, childName);
        App.ensureNode(childPath, childName);
      }
      if (node.children) {
        for (const oldName of node.children) {
          const oldPath = App.joinPath(path, oldName);
          if (!known.has(oldPath)) {
            App.removeChildNodes(oldPath);
            App.state.nodes.delete(oldPath);
          }
        }
      }
      node.children = result.children.slice();
      node.stat = result.stat || node.stat;
      node.loadedAt = Date.now();
    } catch (error) {
      if (error.code === -101) {
        App.handleNodeDeleted(path);
        return;
      }
      node.loadError = error.message;
      App.toast(error.message, 'error');
    } finally {
      node.loading = false;
      App.renderTree();
      App.updateNodeCount();
    }
  };

  App.toggleNode = async function (path) {
    const node = App.state.nodes.get(path);
    if (!node) return;
    if (node.expanded) {
      node.expanded = false;
      App.renderTree();
      return;
    }
    node.expanded = true;
    if (node.children === null) {
      await App.loadChildren(path, { watch: true });
    } else {
      App.renderTree();
    }
  };

  App.renderTree = function () {
    const tree = App.$('#tree');
    const empty = App.$('#treeEmpty');
    if (!tree || !empty) return;

    if (!App.state.connected) {
      const root = App.state.nodes.get('/');
      if (!root || !root.children) {
        tree.innerHTML = '';
        empty.classList.remove('hidden');
        const text = App.$('#treeEmptyText');
        if (text) {
          text.textContent = App.state.status && App.state.status.state === 'CONNECTING'
            ? '正在连接 ZooKeeper…'
            : '未连接，请先在上方填写地址并连接';
        }
        App.updateNodeCount();
        return;
      }
    }

    empty.classList.add('hidden');
    const root = App.state.nodes.get('/');
    if (!root) {
      tree.innerHTML = '';
      return;
    }

    // 路径过滤：以 / 开头按路径前缀匹配，否则按关键字在已加载节点中匹配
    const filter = App.state.pathFilter;
    const keyword = filter && filter.charAt(0) !== '/' ? filter.toLowerCase() : null;
    const prefix = filter && !keyword ? filter.toLowerCase() : null;
    let matchCount = 0;

    const lines = [];
    // 返回节点是否可见；可见的行按顺序写入 out
    const walk = (node, out) => {
      let match = true;
      let onPath = false;
      if (keyword) {
        match = node.path.toLowerCase().includes(keyword);
      } else if (prefix) {
        onPath = node.path === '/' || prefix.indexOf(node.path + '/') === 0;
        match = !onPath && node.path.toLowerCase().startsWith(prefix);
      }
      if (match) matchCount += 1;

      const descend = !!node.children && (filter ? (keyword ? true : match || onPath) : node.expanded);
      const childLines = [];
      if (descend) {
        const names = node.children.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        for (const name of names) {
          const child = App.state.nodes.get(App.joinPath(node.path, name));
          if (child) walk(child, childLines);
        }
      }
      if (!(match || onPath || childLines.length > 0)) return false;

      const showChildren = filter
        ? onPath || (keyword ? childLines.length > 0 : node.expanded && childLines.length > 0)
        : node.expanded && childLines.length > 0;
      out.push(rowHtml(node, filter ? showChildren : undefined, filter ? match : undefined));
      if (showChildren) out.push(...childLines);
      return true;
    };
    walk(root, lines);
    App.state.filterMatches = matchCount;

    // 过滤后没有匹配项时，在树区域居中提示（根节点行仍保留）
    if (filter && matchCount === 0) {
      tree.innerHTML = lines.join('');
      empty.classList.remove('hidden');
      const text = App.$('#treeEmptyText');
      if (text) text.textContent = '没有匹配的节点';
      App.updateNodeCount();
      return;
    }

    const wrap = App.$('#treeWrap');
    const scrollTop = wrap ? wrap.scrollTop : 0;
    tree.innerHTML = lines.join('');
    if (wrap) wrap.scrollTop = scrollTop;
    App.updateNodeCount();
  };

  function rowHtml(node, expandedOverride, match) {
    const depth = node.path === '/' ? 0 : node.path.slice(1).split('/').length - 1;
    const selected = node.path === App.state.selectedPath;
    const expanded = expandedOverride === undefined ? node.expanded : expandedOverride;
    const hasStat = !!node.stat;
    const childCount = hasStat ? node.stat.numChildren : null;
    const hasChildren = hasStat ? childCount > 0 : node.children !== null ? node.children.length > 0 : true;
    const loading = node.loading;
    const ephemeral = App.isEphemeral(node.stat);

    // 关键字过滤时高亮名称中命中的部分
    let nameHtml = App.escapeHtml(node.name === '/' ? '/' : node.name);
    const filter = App.state.pathFilter;
    if (filter && filter.charAt(0) !== '/' && node.path !== '/') {
      const index = node.name.toLowerCase().indexOf(filter.toLowerCase());
      if (index !== -1) {
        nameHtml =
          App.escapeHtml(node.name.slice(0, index)) +
          '<mark>' +
          App.escapeHtml(node.name.slice(index, index + filter.length)) +
          '</mark>' +
          App.escapeHtml(node.name.slice(index + filter.length));
      }
    }

    const caret = hasChildren
      ? `<button class="caret ${expanded ? 'open' : ''} ${loading ? 'loading' : ''}" data-caret="1" tabindex="-1" title="${expanded ? '折叠' : '展开'}">${ICONS.caret}</button>`
      : '<span class="caret-placeholder"></span>';

    const icon = hasChildren
      ? expanded
        ? ICONS.folderOpen
        : ICONS.folder
      : ICONS.leaf;

    const badges = [];
    if (ephemeral) {
      badges.push('<span class="node-badge ephemeral" title="临时节点">临时</span>');
    }
    if (hasChildren && node.children !== null && node.children.length > 0) {
      badges.push(`<span class="node-badge count" title="子节点数量">${node.children.length}</span>`);
    }

    return `<div class="tree-row ${selected ? 'selected' : ''} ${match ? 'match' : ''} ${loading ? 'loading' : ''}" data-path="${App.escapeAttr(
      node.path
    )}" style="--depth:${depth}">
      ${caret}
      <span class="node-icon">${icon}</span>
      <span class="node-name" title="${App.escapeAttr(node.path)}">${nameHtml}</span>
      ${badges.join('')}
    </div>`;
  }

  App.selectPath = async function (path, options) {
    const opts = options || {};
    const target = App.normalizePath(path);
    if (opts.ensure !== false) {
      try {
        await App.ensureExpanded(target);
      } catch (error) {
        App.toast(error.message, 'error');
      }
    }
    const previous = App.state.selectedPath;
    App.state.selectedPath = target;
    App.ensureNode(target);
    // 路径框始终显示当前节点；树过滤由独立的过滤框控制，不随选中节点变化
    const input = App.$('#pathInput');
    if (input) input.value = target;
    App.updateSelectedText();
    App.renderTree();
    if (opts.load !== false) {
      await App.loadNode(target, { watch: true, focusEditor: !!opts.focusEditor });
    }
    App.updateButtons();
  };

  App.ensureExpanded = async function (path) {
    const target = App.normalizePath(path);
    if (target === '/') {
      const root = App.ensureNode('/');
      root.expanded = true;
      if (!root.children) {
        await App.loadChildren('/', { watch: true });
      }
      return;
    }
    const parent = App.parentPath(target);
    await App.ensureExpanded(parent);
    const parentNode = App.ensureNode(parent);
    if (parentNode.children === null) {
      await App.loadChildren(parent, { watch: true });
    }
    parentNode.expanded = true;
    if (parentNode.children && !parentNode.children.includes(App.baseName(target))) {
      throw Object.assign(new Error('节点不存在: ' + target), { code: -101 });
    }
    App.renderTree();
  };

  App.jumpToPath = async function (path) {
    const target = App.normalizePath(path);
    if (!App.state.connected) {
      App.toast('请先连接 ZooKeeper', 'error');
      return;
    }
    if (target !== App.state.selectedPath && !(await App.confirmDiscardEdit())) return;
    try {
      await App.ensureExpanded(target);
    } catch (error) {
      if (error.code === -101) {
        // 路径不完整时，回车选中过滤结果中的第一个匹配节点
        const first = App.$('#tree .tree-row.match');
        if (App.state.pathFilter && first) {
          await App.selectPath(first.getAttribute('data-path'), { ensure: false });
          App.renderTree();
          const row = App.$('#tree .tree-row.selected');
          if (row) row.scrollIntoView({ block: 'nearest' });
          return;
        }
        App.toast('节点不存在: ' + target, 'error');
      } else {
        App.toast(error.message, 'error');
      }
      return;
    }
    await App.selectPath(target, { ensure: false });
    App.renderTree();
    // 跳转的目标被过滤条件隐藏时，清除过滤以便看到选中节点
    if (App.state.pathFilter && !App.$('#tree .tree-row.selected')) {
      App.clearPathFilter();
    }
    const selectedRow = App.$(`.tree-row[data-path="${cssEscape(target)}"]`);
    if (selectedRow) selectedRow.scrollIntoView({ block: 'nearest' });
  };

  let filterSeq = 0;

  // 根据路径输入框内容过滤树；以 / 开头时逐级加载输入路径上已存在的节点，使匹配项可见
  App.applyPathFilter = async function (raw) {
    const seq = ++filterSeq;
    const value = String(raw == null ? '' : raw).trim();
    let filter = '';
    if (value) {
      if (value.charAt(0) === '/') {
        const normalized = App.normalizePath(value);
        filter = normalized === '/' ? '' : normalized;
      } else {
        filter = value;
      }
    }
    App.state.pathFilter = filter;
    App.renderTree();
    if (!filter || filter.charAt(0) !== '/' || !App.state.connected) return;

    const parts = filter.slice(1).split('/');
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      const node = App.state.nodes.get(current);
      if (!node) break;
      if (node.children === null) {
        await App.loadChildren(current, { watch: true });
        if (seq !== filterSeq) return;
      }
      node.expanded = true;
    }
    if (seq === filterSeq) App.renderTree();
  };

  // 路径输入框回车：关键字过滤时选中第一个匹配项，否则跳转到输入的路径
  App.submitPathInput = async function (raw) {
    await App.applyPathFilter(raw);
    const filter = App.state.pathFilter;
    if (filter && filter.charAt(0) !== '/') {
      const first = App.$('#tree .tree-row.match');
      if (!first) {
        App.toast('没有匹配的节点', 'error');
        return;
      }
      await App.selectPath(first.getAttribute('data-path'), { ensure: false });
      App.renderTree();
      return;
    }
    await App.jumpToPath(raw);
  };

  App.clearPathFilter = function () {
    const input = App.$('#filterInput');
    if (input) input.value = '';
    App.applyPathFilter('');
  };

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, '\\$&');
  }

  App.handleNodeDeleted = async function (path) {
    const parent = App.parentPath(path);
    App.state.nodes.delete(path);
    const parentNode = App.state.nodes.get(parent);
    if (parentNode) {
      parentNode.children = null;
      if (parentNode.expanded) {
        await App.loadChildren(parent, { watch: true });
      }
    }
    if (App.state.selectedPath === path) {
      await App.selectPath(parent, { ensure: false });
    } else {
      App.renderTree();
    }
  };

  App.updateNodeCount = function () {
    const el = App.$('#nodeCount');
    if (!el) return;
    const filter = App.state.pathFilter;
    const clearBtn = App.$('#filterClearBtn');
    if (clearBtn) clearBtn.classList.toggle('hidden', !filter);
    if (filter) {
      el.textContent = '已过滤 · ' + (App.state.filterMatches || 0) + ' 个匹配 / 已加载 ' + App.state.nodes.size + ' 个节点';
      return;
    }
    el.textContent = '已加载 ' + App.state.nodes.size + ' 个节点';
  };

  App.updateSelectedText = function () {
    const el = App.$('#selectedText');
    if (el) el.textContent = App.state.selectedPath;
    // 路径框同步显示当前节点（用户正在输入时不覆盖）
    const input = App.$('#pathInput');
    if (input && document.activeElement !== input) input.value = App.state.selectedPath;
  };

  App.expandAllLoaded = function () {
    for (const node of App.state.nodes.values()) {
      if (node.children !== null && node.children.length > 0) {
        node.expanded = true;
      }
    }
    App.renderTree();
  };

  App.collapseAll = function () {
    for (const node of App.state.nodes.values()) {
      node.expanded = node.path === '/';
    }
    App.renderTree();
  };

  App.initTree = function () {
    App.ensureNode('/', '/');
    App.state.nodes.get('/').expanded = true;
    App.renderTree();

    const tree = App.$('#tree');
    tree.addEventListener('click', async (event) => {
      const row = event.target.closest('.tree-row');
      if (!row) return;
      const path = row.getAttribute('data-path');
      if (event.target.closest('[data-caret]')) {
        App.toggleNode(path);
        return;
      }
      if (path !== App.state.selectedPath && !(await App.confirmDiscardEdit())) return;
      // 点击节点即可直接编辑数据
      App.selectPath(path, { focusEditor: true });
    });

    tree.addEventListener('dblclick', (event) => {
      const row = event.target.closest('.tree-row');
      if (!row) return;
      if (event.target.closest('[data-caret]')) return;
      App.toggleNode(row.getAttribute('data-path'));
    });
  };
})();
