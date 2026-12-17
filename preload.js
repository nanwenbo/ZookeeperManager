'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 注意：通过 contextBridge 抛出的 Error 只能保留 message，自定义的 code 字段会丢失，
// 因此这里返回原始结果对象，由渲染进程的 utils.js 封装成带 code 的 Error。
async function call(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('zkBridge', {
  connect: (payload) => call('zk:connect', payload),
  disconnect: () => call('zk:disconnect'),
  status: () => call('zk:status'),
  children: (payload) => call('zk:children', payload),
  node: (payload) => call('zk:node', payload),
  setData: (payload) => call('zk:setData', payload),
  create: (payload) => call('zk:create', payload),
  remove: (payload) => call('zk:remove', payload),
  search: (payload) => call('zk:search', payload),
  serverStats: () => call('zk:serverStats'),
  exportTree: (payload) => call('zk:export', payload),
  onState: (callback) => subscribe('zk:state', callback),
  onEvent: (callback) => subscribe('zk:event', callback)
});
