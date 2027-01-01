'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('smartDeckApi', {
  platform: process.platform,
  getMeta: () => ipcRenderer.invoke('smart-deck:get-meta'),
  loadRoster: (slotId, deckId, eventId) => ipcRenderer.invoke('smart-deck:load-roster', slotId, deckId, eventId),
  recommend: (slotId, options) => ipcRenderer.invoke('smart-deck:recommend', slotId, options),
  evaluateCustom: (slotId, customSelection, options) =>
    ipcRenderer.invoke('smart-deck:evaluate-custom', slotId, customSelection, options),
  compareDraft: (slotId, draftSelection, baselineSelection, options) =>
    ipcRenderer.invoke('smart-deck:compare-draft', slotId, draftSelection, baselineSelection, options),
  suggestSpeedFixes: (slotId, plan, lockedEquipCds) =>
    ipcRenderer.invoke('smart-deck:suggest-speed', slotId, plan, lockedEquipCds),
  optimizeTurns: (plan, bossConfig) => ipcRenderer.invoke('smart-deck:optimize-turns', plan, bossConfig),
  simulateBoss: (plan, bossConfig) => ipcRenderer.invoke('smart-deck:simulate-boss', plan, bossConfig),
  applyPlan: (slotId, payload) => ipcRenderer.invoke('smart-deck:apply-plan', slotId, payload),
  getIcon: (url, slotId) => ipcRenderer.invoke('wiki:get-icon', url, slotId),
});
