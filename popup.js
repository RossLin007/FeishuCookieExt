document.addEventListener('DOMContentLoaded', () => {
  // Elements
  const lastSyncTimeEl = document.getElementById('last-sync-time');
  const syncModeEl = document.getElementById('sync-mode');
  const activeSubdomainEl = document.getElementById('active-subdomain');
  const syncStatusBadge = document.getElementById('sync-status-badge');
  
  const syncBtn = document.getElementById('sync-btn');
  const syncSpinner = document.getElementById('sync-spinner');
  const settingsToggleBtn = document.getElementById('settings-toggle-btn');
  const settingsSection = document.getElementById('settings-section');
  
  const subdomainInput = document.getElementById('subdomain-input');
  const useCurrentTabBtn = document.getElementById('use-current-tab-btn');
  const apiUrlInput = document.getElementById('api-url-input');
  const saveSettingsBtn = document.getElementById('save-settings-btn');

  // Parse Feishu subdomain or full URL for display and validation
  function parseFeishuInput(rawInput) {
    const trimmed = (rawInput || '').trim();
    if (!trimmed) return null;

    let parsedUrl = null;
    if (/^https?:\/\//i.test(trimmed)) {
      parsedUrl = new URL(trimmed);
    } else if (/(^|\.)feishu\.cn(\/|$)/i.test(trimmed)) {
      parsedUrl = new URL(`https://${trimmed}`);
    }

    if (parsedUrl) {
      const hostname = parsedUrl.hostname.toLowerCase();
      if (hostname !== 'feishu.cn' && !hostname.endsWith('.feishu.cn')) {
        throw new Error('Only *.feishu.cn URLs or subdomains are supported.');
      }
      const user = hostname.endsWith('.feishu.cn')
        ? hostname.slice(0, -'.feishu.cn'.length)
        : hostname;
      return { user, targetUrl: parsedUrl.href };
    }

    const cleaned = trimmed.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(cleaned)) {
      throw new Error('Please enter a valid Feishu subdomain (e.g. kcn6t4zbspjg.user) or full Feishu URL.');
    }
    return {
      user: cleaned,
      targetUrl: `https://${cleaned}.feishu.cn/minutes/me`
    };
  }
  
  const logListEl = document.getElementById('log-list');
  const logEmptyEl = document.getElementById('log-empty');
  const clearLogsBtn = document.getElementById('clear-logs-btn');

  // Load configuration and sync history
  async function loadData() {
    try {
      const data = await chrome.storage.local.get([
        'config', 'logs', 'lastSyncTime', 'lastSyncSuccess'
      ]);

      // 1. Populate configuration fields
      const config = data.config || {};
      subdomainInput.value = config.subdomain || '';
      apiUrlInput.value = config.apiUrl || 'https://linatai008-n8n.hf.space/form/79319c3e-265d-4a25-a8c0-6e737bdfa53f';

      // 2. Display subdomain status
      if (config.subdomain) {
        try {
          const parsed = parseFeishuInput(config.subdomain);
          activeSubdomainEl.textContent = parsed ? parsed.user : config.subdomain;
          activeSubdomainEl.title = parsed ? parsed.targetUrl : config.subdomain;
        } catch {
          activeSubdomainEl.textContent = config.subdomain;
          activeSubdomainEl.title = config.subdomain;
        }
      } else {
        activeSubdomainEl.textContent = 'Not Configured';
        activeSubdomainEl.title = '';
      }

      // 3. Display sync state and badge
      if (data.lastSyncTime) {
        lastSyncTimeEl.textContent = formatDateTime(data.lastSyncTime);
        if (data.lastSyncSuccess) {
          syncStatusBadge.textContent = 'Active';
          syncStatusBadge.className = 'status-badge status-active';
        } else {
          syncStatusBadge.textContent = 'Error';
          syncStatusBadge.className = 'status-badge status-error';
        }
      } else {
        lastSyncTimeEl.textContent = 'Never';
        syncStatusBadge.textContent = 'Idle';
        syncStatusBadge.className = 'status-badge status-idle';
      }

      // 4. Display sync mode
      if (syncModeEl) {
        syncModeEl.textContent = 'Manual';
      }

      // 5. Render Logs
      renderLogs(data.logs || []);

    } catch (e) {
      console.error('Error loading data in popup', e);
    }
  }

  // Render logs helper
  function renderLogs(logs) {
    // Clear list
    const existingItems = logListEl.querySelectorAll('.log-item');
    existingItems.forEach(item => item.remove());

    if (logs.length === 0) {
      logEmptyEl.classList.remove('hidden');
      return;
    }

    logEmptyEl.classList.add('hidden');

    logs.forEach(log => {
      const item = document.createElement('div');
      item.className = `log-item log-${log.type}`;
      
      const header = document.createElement('div');
      header.className = 'log-item-header';
      
      const msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = log.message;
      
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = formatTimeShort(log.timestamp);
      
      header.appendChild(msg);
      header.appendChild(time);
      item.appendChild(header);

      // If details exist, prepare collapsible panel
      if (log.details) {
        const details = document.createElement('pre');
        details.className = 'log-details hidden';
        details.textContent = typeof log.details === 'object' 
          ? JSON.stringify(log.details, null, 2) 
          : log.details;
        item.appendChild(details);

        // Click to toggle details
        item.addEventListener('click', () => {
          details.classList.toggle('hidden');
        });
      }

      logListEl.appendChild(item);
    });
  }



  // Toggle Settings section
  settingsToggleBtn.addEventListener('click', () => {
    settingsSection.classList.toggle('collapsed');
  });

  // Fill input from currently active Feishu tab
  if (useCurrentTabBtn) {
    useCurrentTabBtn.addEventListener('click', async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab?.url) {
          alert('Unable to read the current tab URL.');
          return;
        }
        parseFeishuInput(activeTab.url);
        subdomainInput.value = activeTab.url;
      } catch (e) {
        alert('Current tab is not a Feishu (*.feishu.cn) page.');
      }
    });
  }

  // Save configurations
  saveSettingsBtn.addEventListener('click', async () => {
    const subdomain = subdomainInput.value.trim();
    const apiUrl = apiUrlInput.value.trim();

    if (!subdomain) {
      alert('Please enter a Feishu subdomain or URL.');
      return;
    }

    try {
      parseFeishuInput(subdomain);
    } catch (e) {
      alert(e.message || 'Invalid Feishu subdomain or URL.');
      return;
    }

    if (apiUrl && !apiUrl.startsWith('http://') && !apiUrl.startsWith('https://')) {
      alert('Please enter a valid API URL starting with http:// or https://');
      return;
    }

    saveSettingsBtn.disabled = true;
    saveSettingsBtn.textContent = 'Saving...';

    try {
      await chrome.storage.local.set({
        config: { subdomain, apiUrl }
      });
      
      // Auto trigger a sync upon saving configuration to verify it immediately
      triggerSync();
      
      // Collapse settings section
      setTimeout(() => {
        settingsSection.classList.add('collapsed');
        saveSettingsBtn.disabled = false;
        saveSettingsBtn.textContent = 'Save Configurations';
      }, 500);
    } catch (e) {
      console.error(e);
      alert('Failed to save settings.');
      saveSettingsBtn.disabled = false;
      saveSettingsBtn.textContent = 'Save Configurations';
    }
  });

  // Trigger Sync function
  function triggerSync() {
    syncBtn.disabled = true;
    syncSpinner.classList.remove('hidden');
    const oldBadgeText = syncStatusBadge.textContent;
    const oldBadgeClass = syncStatusBadge.className;
    
    syncStatusBadge.textContent = 'Syncing';
    syncStatusBadge.className = 'status-badge status-syncing';

    chrome.runtime.sendMessage({ type: 'FORCE_SYNC' }, (response) => {
      syncBtn.disabled = false;
      syncSpinner.classList.add('hidden');
      
      if (chrome.runtime.lastError) {
        console.error('Runtime error:', chrome.runtime.lastError);
        syncStatusBadge.textContent = 'Error';
        syncStatusBadge.className = 'status-badge status-error';
        loadData();
        return;
      }

      loadData();
    });
  }

  // Bind Manual Sync Button
  syncBtn.addEventListener('click', triggerSync);

  // Clear Logs
  clearLogsBtn.addEventListener('click', async () => {
    if (confirm('Are you sure you want to clear sync logs?')) {
      await chrome.storage.local.set({ logs: [] });
      loadData();
    }
  });

  // Listen for logs updates from background in real-time
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'LOGS_UPDATED') {
      loadData();
    }
  });

  // Date utilities
  function formatDateTime(isoString) {
    if (!isoString) return 'Never';
    const date = new Date(isoString);
    const pad = (n) => String(n).padStart(2, '0');
    const y = date.getFullYear();
    const m = pad(date.getMonth() + 1);
    const d = pad(date.getDate());
    const hh = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  }

  function formatTimeShort(isoString) {
    if (!isoString) return '';
    const date = new Date(isoString);
    const pad = (n) => String(n).padStart(2, '0');
    const hh = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${hh}:${mm}:${ss}`;
  }

  // Load on start
  loadData();
});
