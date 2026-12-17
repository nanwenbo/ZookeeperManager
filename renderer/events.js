(function () {
  'use strict';

  const App = window.App;

  const EVENT_META = {
    NODE_CREATED: { label: '节点创建', className: 'created' },
    NODE_DELETED: { label: '节点删除', className: 'deleted' },
    NODE_DATA_CHANGED: { label: '数据变更', className: 'data' },
    NODE_CHILDREN_CHANGED: { label: '子节点变更', className: 'children' }
  };

  App.pushEvent = function (event) {
    App.state.events.push(event);
    if (App.state.events.length > App.MAX_EVENTS) {
      App.state.events.splice(0, App.state.events.length - App.MAX_EVENTS);
    }
    App.renderEvents();
    if (App.state.tab !== 'events') {
      const badge = App.$('#eventBadge');
      if (badge) {
        badge.textContent = String(App.state.events.length);
        badge.classList.remove('hidden');
      }
    }
  };

  App.renderEvents = function () {
    const list = App.$('#eventList');
    if (!list) return;
    if (!App.state.events.length) {
      list.innerHTML = '<div class="empty">暂无事件</div>';
      return;
    }
    const items = App.state.events.slice().reverse();
    list.innerHTML = items
      .map((event) => {
        const meta = EVENT_META[event.type] || { label: event.type, className: '' };
        return `<div class="event-item" data-path="${App.escapeAttr(event.path || '')}">
          <span class="event-time">${App.formatClock(event.at)}</span>
          <span class="event-type ${meta.className}">${meta.label}</span>
          <span class="event-path" title="${App.escapeAttr(event.path || '')}">${App.escapeHtml(
            event.path || ''
          )}</span>
        </div>`;
      })
      .join('');
  };

  App.clearEventBadge = function () {
    const badge = App.$('#eventBadge');
    if (badge) badge.classList.add('hidden');
  };

  App.handleZkEvent = async function (event) {
    App.pushEvent(event);

    const path = event.path || '/';
    const nodes = App.state.nodes;

    // 比较 selectedPath 时始终读取实时值：await 期间选中节点可能已被切换
    if (event.type === 'NODE_CHILDREN_CHANGED') {
      const node = nodes.get(path);
      if (node && node.expanded) {
        await App.loadChildren(path, { watch: true });
      }
      if (path === App.state.selectedPath) {
        await App.loadNode(path, { watch: true });
      }
      return;
    }

    if (event.type === 'NODE_DATA_CHANGED') {
      if (path === App.state.selectedPath) {
        await App.loadNode(path, { watch: true });
      }
      return;
    }

    if (event.type === 'NODE_DELETED') {
      nodes.delete(path);
      const parent = App.parentPath(path);
      const parentNode = nodes.get(parent);
      if (parentNode && parentNode.expanded) {
        await App.loadChildren(parent, { watch: true });
      }
      if (path === App.state.selectedPath) {
        await App.selectPath(parent, { ensure: false });
      } else {
        App.renderTree();
      }
      return;
    }

    if (event.type === 'NODE_CREATED') {
      const parent = App.parentPath(path);
      const parentNode = nodes.get(parent);
      if (parentNode && parentNode.expanded) {
        await App.loadChildren(parent, { watch: true });
      }
    }
  };

  App.bindEvents = function () {
    App.$('#clearEventsBtn').addEventListener('click', () => {
      App.state.events = [];
      App.renderEvents();
      App.clearEventBadge();
    });

    App.$('#eventList').addEventListener('click', (event) => {
      const item = event.target.closest('.event-item');
      if (!item) return;
      const path = item.getAttribute('data-path');
      if (path) App.jumpToPath(path);
    });
  };
})();
