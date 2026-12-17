(function () {
  'use strict';

  const App = window.App;

  function highlight(name, query) {
    const safeName = App.escapeHtml(name);
    const index = name.toLowerCase().indexOf(query.toLowerCase());
    if (index === -1) return safeName;
    const before = App.escapeHtml(name.slice(0, index));
    const match = App.escapeHtml(name.slice(index, index + query.length));
    const after = App.escapeHtml(name.slice(index + query.length));
    return `${before}<mark>${match}</mark>${after}`;
  }

  App.runSearch = async function () {
    const input = App.$('#searchInput');
    const query = (input.value || '').trim();
    if (!query) {
      App.toast('请输入搜索关键字', 'error');
      return;
    }
    if (!App.state.connected) {
      App.toast('请先连接 ZooKeeper', 'error');
      return;
    }

    const summary = App.$('#searchSummary');
    const resultsEl = App.$('#searchResults');
    summary.classList.remove('hidden');
    summary.textContent = '正在搜索…';
    resultsEl.classList.add('hidden');
    App.$('#clearSearchBtn').classList.remove('hidden');

    try {
      const result = await window.zk.search({
        root: '/',
        query,
        maxResults: 200,
        maxVisited: 5000
      });
      App.state.search = { query, results: result.results, truncated: result.truncated, visited: result.visited };
      renderSearchResults();
    } catch (error) {
      summary.classList.add('hidden');
      App.toast(error.message, 'error');
    }
  };

  function renderSearchResults() {
    const search = App.state.search;
    const summary = App.$('#searchSummary');
    const resultsEl = App.$('#searchResults');

    if (!search.results.length) {
      summary.textContent = `未找到匹配节点（已扫描 ${search.visited} 个节点）`;
      resultsEl.classList.add('hidden');
      return;
    }

    summary.textContent =
      `找到 ${search.results.length} 个匹配节点` +
      (search.truncated ? '（结果已截断）' : '') +
      ` · 已扫描 ${search.visited} 个节点`;

    resultsEl.innerHTML = search.results
      .map(
        (item) => `
        <div class="search-result" data-path="${App.escapeAttr(item.path)}" title="${App.escapeAttr(item.path)}">
          <span class="sr-name">${highlight(item.name, search.query)}</span>
          <span class="sr-path">${App.escapeHtml(item.path)}</span>
        </div>`
      )
      .join('');
    resultsEl.classList.remove('hidden');
  }

  App.closeSearchResults = function () {
    App.$('#searchResults').classList.add('hidden');
  };

  App.clearSearch = function () {
    const input = App.$('#searchInput');
    input.value = '';
    input.focus();
    App.$('#searchSummary').classList.add('hidden');
    App.$('#searchResults').classList.add('hidden');
    App.$('#clearSearchBtn').classList.add('hidden');
    App.state.search = { query: '', results: [], truncated: false, visited: 0 };
  };

  App.bindSearch = function () {
    const input = App.$('#searchInput');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        App.runSearch();
      }
      if (event.key === 'Escape') {
        App.clearSearch();
      }
    });
    App.$('#clearSearchBtn').addEventListener('click', App.clearSearch);

    App.$('#searchResults').addEventListener('click', (event) => {
      const item = event.target.closest('.search-result');
      if (!item) return;
      const path = item.getAttribute('data-path');
      App.closeSearchResults();
      App.jumpToPath(path);
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest('.side-head')) {
        App.closeSearchResults();
      }
    });

    // 路径框：显示当前节点，回车跳转，不参与树过滤
    const pathInput = App.$('#pathInput');
    pathInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        App.jumpToPath(pathInput.value);
      }
    });
    App.$('#goBtn').addEventListener('click', () => App.jumpToPath(pathInput.value));

    // 过滤框：输入即过滤树，Esc 清除，回车选中第一个匹配项
    const filterInput = App.$('#filterInput');
    let filterTimer = null;
    filterInput.addEventListener('input', () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => App.applyPathFilter(filterInput.value), 150);
    });
    filterInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && filterInput.value) {
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(filterTimer);
        App.clearPathFilter();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(filterTimer);
        App.submitPathInput(filterInput.value);
      }
    });
    App.$('#filterClearBtn').addEventListener('click', App.clearPathFilter);

    App.$('#expandAllBtn').addEventListener('click', App.expandAllLoaded);
    App.$('#collapseAllBtn').addEventListener('click', App.collapseAll);
  };
})();
