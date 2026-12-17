(function () {
  'use strict';

  const MAX_TEXT_CHARS = 200000;
  const MAX_EVENTS = 300;

  const App = {
    MAX_TEXT_CHARS,
    MAX_EVENTS,
    state: {
      status: null,
      connected: false,
      nodes: new Map(),
      selectedPath: '/',
      pathFilter: '',
      filterMatches: 0,
      currentNode: null,
      tab: 'overview',
      dataView: 'text',
      editing: false,
      editBaseVersion: null,
      editOriginal: '',
      editDirty: false,
      editConflict: false,
      search: { query: '', results: [], truncated: false, visited: 0 },
      events: [],
      serverLoadedAt: 0,
      wasConnected: false
    }
  };
  window.App = App;

  // 将 preload 暴露的原始结果 { ok, data | error } 封装为抛出带 code 的 Error
  (function wrapZk() {
    const bridge = window.zkBridge || {};
    const wrapped = {};
    Object.keys(bridge).forEach((key) => {
      const fn = bridge[key];
      if (typeof fn !== 'function' || key.indexOf('on') === 0) {
        wrapped[key] = fn;
        return;
      }
      wrapped[key] = async function callZk() {
        const result = await fn.apply(null, arguments);
        if (!result || !result.ok) {
          const info = (result && result.error) || {};
          const error = new Error(info.message || '未知错误');
          error.code = info.code;
          throw error;
        }
        return result.data;
      };
    });
    window.zk = wrapped;
  })();

  App.$ = (selector, root) => (root || document).querySelector(selector);
  App.$$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  App.escapeHtml = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  App.escapeAttr = App.escapeHtml;

  App.normalizePath = function (input) {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) return '/';
    const withSlash = raw.startsWith('/') ? raw : '/' + raw;
    if (withSlash === '/') return '/';
    const parts = withSlash
      .replace(/\/+$/, '')
      .split('/')
      .slice(1)
      .filter((part) => part && part !== '.' && part !== '..');
    return '/' + parts.join('/');
  };

  App.joinPath = function (parent, name) {
    return parent === '/' ? '/' + name : parent + '/' + name;
  };

  App.parentPath = function (path) {
    if (!path || path === '/') return '/';
    const index = path.lastIndexOf('/');
    return index <= 0 ? '/' : path.slice(0, index);
  };

  App.baseName = function (path) {
    if (!path || path === '/') return '/';
    return path.slice(path.lastIndexOf('/') + 1);
  };

  App.base64ToBytes = function (base64) {
    const binary = atob(base64 || '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  };

  App.bytesToBase64 = function (bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  };

  App.bytesToHex = function (bytes, limit) {
    const length = Math.min(bytes.length, limit == null ? bytes.length : limit);
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return out;
  };

  App.formatTime = function (ms) {
    if (!ms) return '—';
    const date = new Date(ms);
    const pad = (value) => String(value).padStart(2, '0');
    return (
      date.getFullYear() +
      '-' +
      pad(date.getMonth() + 1) +
      '-' +
      pad(date.getDate()) +
      ' ' +
      pad(date.getHours()) +
      ':' +
      pad(date.getMinutes()) +
      ':' +
      pad(date.getSeconds())
    );
  };

  App.formatClock = function (ms) {
    const date = new Date(ms);
    const pad = (value) => String(value).padStart(2, '0');
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  };

  App.formatSize = function (bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    return (index === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)) + ' ' + units[index];
  };

  App.copyText = async function (text) {
    const value = String(text == null ? '' : text);
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (error) {
      try {
        const area = document.createElement('textarea');
        area.value = value;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        return ok;
      } catch (fallbackError) {
        return false;
      }
    }
  };

  App.toast = function (message, type) {
    const root = App.$('#toastRoot');
    if (!root) return;
    const node = document.createElement('div');
    node.className = 'toast ' + (type || 'info');
    node.textContent = message;
    root.appendChild(node);
    setTimeout(() => {
      node.style.transition = 'opacity 0.25s ease';
      node.style.opacity = '0';
      setTimeout(() => node.remove(), 260);
    }, type === 'error' ? 5200 : 3200);
  };

  App.showNotice = function (message, type) {
    const notice = App.$('#notice');
    if (!notice) return;
    notice.className = 'notice ' + (type === 'error' ? 'error' : '');
    notice.innerHTML =
      '<span class="notice-text"></span><button class="notice-close" title="关闭">×</button>';
    notice.querySelector('.notice-text').textContent = message;
    notice.querySelector('.notice-close').addEventListener('click', () => App.hideNotice());
  };

  App.hideNotice = function () {
    const notice = App.$('#notice');
    if (!notice) return;
    notice.classList.add('hidden');
  };

  App.isEphemeral = function (stat) {
    return !!(stat && stat.ephemeralOwner && stat.ephemeralOwner !== '0x0000000000000000');
  };
})();
