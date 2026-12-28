'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wikiApi', {
  platform: process.platform,
  getMeta: () => ipcRenderer.invoke('wiki:get-meta'),
  getData: (slotId) => ipcRenderer.invoke('wiki:get-data', slotId),
  getSchedule: (slotId) => ipcRenderer.invoke('wiki:get-schedule', slotId),
  getGachaDetail: (slotId, gachaId) => ipcRenderer.invoke('wiki:get-gacha-detail', slotId, gachaId),
  getNoticeDetail: (slotId, noticeId, fallbackUrl) => ipcRenderer.invoke('wiki:get-notice-detail', slotId, noticeId, fallbackUrl),
  locate: (slotId) => ipcRenderer.invoke('wiki:locate', slotId),
  getDetail: (slotId, kind, id) => ipcRenderer.invoke('wiki:get-detail', slotId, kind, id),
  searchEffect: (slotId, query) => ipcRenderer.invoke('wiki:search-effect', slotId, query),
  findDrops: (slotId, itemType, itemId) => ipcRenderer.invoke('wiki:find-drops', slotId, itemType, itemId),
  translateTexts: (texts, options) => ipcRenderer.invoke('wiki:translate-texts', texts, options),
  getIcon: (url, slotId) => ipcRenderer.invoke('wiki:get-icon', url, slotId),
  quickMine: (slotId) => ipcRenderer.invoke('wiki:quick-mine', slotId),
  previewUpgrade: (slotId, kind, unitId, expectedAccountFingerprint) =>
    ipcRenderer.invoke('wiki:preview-upgrade', slotId, kind, unitId, expectedAccountFingerprint),
  previewBreakthrough: (slotId, kind, unitId, expectedAccountFingerprint) =>
    ipcRenderer.invoke('wiki:preview-breakthrough', slotId, kind, unitId, expectedAccountFingerprint),
  upgradeUnit: (slotId, kind, unitId, expectedAccountFingerprint) =>
    ipcRenderer.invoke('wiki:upgrade-unit', slotId, kind, unitId, expectedAccountFingerprint),
  breakthroughUnit: (slotId, kind, unitId, expectedAccountFingerprint) =>
    ipcRenderer.invoke('wiki:breakthrough-unit', slotId, kind, unitId, expectedAccountFingerprint),
  breakthroughAll: (slotId, list, expectedAccountFingerprint) =>
    ipcRenderer.invoke('wiki:breakthrough-all', slotId, list, expectedAccountFingerprint),
});
