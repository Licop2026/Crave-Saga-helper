'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wikiApi', {
  platform: process.platform,
  getMeta: () => ipcRenderer.invoke('wiki:get-meta'),
  getData: (slotId) => ipcRenderer.invoke('wiki:get-data', slotId),
  getSchedule: (slotId) => ipcRenderer.invoke('wiki:get-schedule', slotId),
  getDualCompare: (slotId, options) => ipcRenderer.invoke('wiki:get-dual-compare', slotId, options),
  syncDualSnapshots: (preferredSlotId) => ipcRenderer.invoke('wiki:sync-dual-snapshots', preferredSlotId),
  getLedgerAndGacha: (slotId) => ipcRenderer.invoke('wiki:get-ledger-and-gacha', slotId),
  addManualGacha: (slotId, payload) => ipcRenderer.invoke('wiki:add-manual-gacha', slotId, payload),
  deleteGachaRecord: (slotId, recordId) => ipcRenderer.invoke('wiki:delete-gacha-record', slotId, recordId),
  exportGachaCsv: (slotId) => ipcRenderer.invoke('wiki:export-gacha-csv', slotId),
  previewEventExchange: (slotId, exchangeId, itemsReq, expectedAccountFingerprint, reserveTokens) =>
    ipcRenderer.invoke('wiki:preview-event-exchange', slotId, exchangeId, itemsReq, expectedAccountFingerprint, reserveTokens),
  runEventExchange: (slotId, payload) => ipcRenderer.invoke('wiki:run-event-exchange', slotId, payload),
  getGachaDetail: (slotId, gachaId) => ipcRenderer.invoke('wiki:get-gacha-detail', slotId, gachaId),
  getNoticeDetail: (slotId, noticeId, fallbackUrl) => ipcRenderer.invoke('wiki:get-notice-detail', slotId, noticeId, fallbackUrl),
  locate: (slotId) => ipcRenderer.invoke('wiki:locate', slotId),
  getDetail: (slotId, kind, id) => ipcRenderer.invoke('wiki:get-detail', slotId, kind, id),
  searchEffect: (slotId, query) => ipcRenderer.invoke('wiki:search-effect', slotId, query),
  findDrops: (slotId, itemType, itemId) => ipcRenderer.invoke('wiki:find-drops', slotId, itemType, itemId),
  translateTexts: (texts, options) => ipcRenderer.invoke('wiki:translate-texts', texts, options),
  getIcon: (url, slotId, regionHint) => ipcRenderer.invoke('wiki:get-icon', url, slotId, regionHint),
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
