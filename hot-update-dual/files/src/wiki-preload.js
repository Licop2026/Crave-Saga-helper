'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wikiApi', {
  platform: process.platform,
  getMeta: () => ipcRenderer.invoke('wiki:get-meta'),
  getData: (slotId) => ipcRenderer.invoke('wiki:get-data', slotId),
  getDetail: (slotId, kind, id) => ipcRenderer.invoke('wiki:get-detail', slotId, kind, id),
  searchEffect: (slotId, query) => ipcRenderer.invoke('wiki:search-effect', slotId, query),
  findDrops: (slotId, itemType, itemId) => ipcRenderer.invoke('wiki:find-drops', slotId, itemType, itemId),
  translateTexts: (texts, options) => ipcRenderer.invoke('wiki:translate-texts', texts, options),
  getIcon: (url, slotId) => ipcRenderer.invoke('wiki:get-icon', url, slotId),
  quickMine: (slotId) => ipcRenderer.invoke('wiki:quick-mine', slotId),
  upgradeUnit: (slotId, kind, unitId) => ipcRenderer.invoke('wiki:upgrade-unit', slotId, kind, unitId),
  breakthroughUnit: (slotId, kind, unitId) => ipcRenderer.invoke('wiki:breakthrough-unit', slotId, kind, unitId),
  breakthroughAll: (slotId, list) => ipcRenderer.invoke('wiki:breakthrough-all', slotId, list),
});
