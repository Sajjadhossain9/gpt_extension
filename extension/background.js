// Only job: make the toolbar icon open the side panel. All quiz logic lives in the panel.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((e) => console.error('setPanelBehavior failed', e));
