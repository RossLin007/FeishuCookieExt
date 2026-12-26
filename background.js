// Helper function to write to extension logs in storage
async function logToStorage(type, message, details = null) {
  const timestamp = new Date().toISOString();
  const logEntry = { timestamp, type, message, details };
  
  const data = await chrome.storage.local.get(['logs']);
  let logs = data.logs || [];
  logs.unshift(logEntry);
  if (logs.length > 50) {
    logs = logs.slice(0, 50);
  }
  await chrome.storage.local.set({ logs });
  
  // Broadcast log update to the popup if it is open
  chrome.runtime.sendMessage({ type: 'LOGS_UPDATED', logs }).catch(() => {
    // Ignore error if popup is not open
  });
}



// Parse user input into a concrete Feishu target URL and webhook user identifier.
// Supports:
// - Full URL: https://kcn6t4zbspjg.user.feishu.cn/minutes/obcn19j92nw5o3bw3r9n49zb
// - Domain (+ optional path): kcn6t4zbspjg.user.feishu.cn/minutes/...
// - Multi-level subdomain: kcn6t4zbspjg.user
// - Single-level subdomain: bytedance (or kcn6t4zbspjg with *.user.feishu.cn fallback)
function resolveFeishuTarget(rawInput) {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Feishu subdomain or URL is not configured.');
  }

  let parsedUrl = null;
  if (/^https?:\/\//i.test(trimmed)) {
    parsedUrl = new URL(trimmed);
  } else if (/(^|\.)feishu\.cn(\/|$)/i.test(trimmed)) {
    parsedUrl = new URL(`https://${trimmed}`);
  }

  if (parsedUrl) {
    const hostname = parsedUrl.hostname.toLowerCase();
    if (hostname !== 'feishu.cn' && !hostname.endsWith('.feishu.cn')) {
      throw new Error(`Unsupported domain "${hostname}". Please enter a feishu.cn subdomain or URL.`);
    }

    const targetUrl =
      parsedUrl.pathname && parsedUrl.pathname !== '/'
        ? `${parsedUrl.origin}${parsedUrl.pathname}${parsedUrl.search}`
        : `${parsedUrl.origin}/minutes/me`;

    const user = hostname.endsWith('.feishu.cn')
      ? hostname.slice(0, -'.feishu.cn'.length)
      : hostname;

    return {
      user,
      hostname,
      targetUrl,
      allowUserFallback: false
    };
  }

  const cleanedSubdomain = trimmed.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(cleanedSubdomain)) {
    throw new Error(`Invalid Feishu subdomain or URL: "${trimmed}"`);
  }

  const hostname = `${cleanedSubdomain}.feishu.cn`;
  return {
    user: cleanedSubdomain,
    hostname,
    targetUrl: `https://${hostname}/minutes/me`,
    allowUserFallback: !cleanedSubdomain.includes('.')
  };
}

// Retrieve both unpartitioned and same-site partitioned (CHIPS) cookies for a URL
async function getCookiesForUrl(targetUrl) {
  let cookies = [];
  try {
    cookies = await chrome.cookies.getAll({ url: targetUrl, partitionKey: {} });
  } catch (err) {
    // Fallback for Chromium versions that don't support partitionKey in cookies.getAll
    cookies = await chrome.cookies.getAll({ url: targetUrl });
  }

  const filtered = cookies.filter((c) => {
    if (!c.partitionKey || !c.partitionKey.topLevelSite) return true;
    try {
      const siteHost = new URL(c.partitionKey.topLevelSite).hostname.toLowerCase();
      return siteHost === 'feishu.cn' || siteHost.endsWith('.feishu.cn');
    } catch {
      return false;
    }
  });

  // Order most-specific path and domain first, unpartitioned before partitioned
  filtered.sort((a, b) => {
    const pathDiff = (b.path?.length || 0) - (a.path?.length || 0);
    if (pathDiff !== 0) return pathDiff;
    const domainDiff = (b.domain?.length || 0) - (a.domain?.length || 0);
    if (domainDiff !== 0) return domainDiff;
    return (a.partitionKey ? 1 : 0) - (b.partitionKey ? 1 : 0);
  });

  const seen = new Set();
  return filtered.filter((c) => {
    const key = `${c.name}=${c.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasTenantSpecificCookies(cookies) {
  return cookies.some((c) => {
    const normalizedDomain = (c.domain || '').replace(/^\./, '').toLowerCase();
    return normalizedDomain !== '' && normalizedDomain !== 'feishu.cn';
  });
}

// Primary sync logic
async function runSync() {
  await logToStorage('info', 'Starting cookie synchronization...');
  
  try {
    // 1. Get configurations from storage
    const { config } = await chrome.storage.local.get(['config']);
    const rawTarget = config?.subdomain?.trim();
    const apiUrl = config?.apiUrl?.trim() || 'https://linatai008-n8n.hf.space/form/79319c3e-265d-4a25-a8c0-6e737bdfa53f';
    
    if (!rawTarget) {
      await logToStorage('error', 'Sync failed: Feishu subdomain or URL is not configured. Please enter it in settings.');
      await chrome.storage.local.set({
        lastSyncSuccess: false
      });
      return;
    }
    
    const resolvedTarget = resolveFeishuTarget(rawTarget);
    let { user, targetUrl } = resolvedTarget;
    await logToStorage('info', `Resolved target: ${targetUrl} (user: ${user})`);
    
    // 2. Retrieve cookies for target URL (with *.user.feishu.cn auto-fallback for single-label input)
    let successCount = 0;
    try {
      let targetCookies = await getCookiesForUrl(targetUrl);

      if (resolvedTarget.allowUserFallback && !hasTenantSpecificCookies(targetCookies)) {
        const userHostUrl = `https://${user}.user.feishu.cn/minutes/me`;
        const userHostCookies = await getCookiesForUrl(userHostUrl);
        if (hasTenantSpecificCookies(userHostCookies) || (targetCookies.length === 0 && userHostCookies.length > 0)) {
          user = `${user}.user`;
          targetUrl = userHostUrl;
          targetCookies = userHostCookies;
          await logToStorage('info', `Auto-detected *.user.feishu.cn tenant: ${targetUrl}`);
        }
      }
      
      if (targetCookies.length === 0) {
        await logToStorage('warning', `No cookies retrieved for: ${targetUrl}. Please open this link in Chrome and log in first.`);
      } else {
        const cookieDomains = [...new Set(targetCookies.map(c => c.domain))];
        const cookieNames = [...new Set(targetCookies.map(c => c.name))];

        if (!hasTenantSpecificCookies(targetCookies)) {
          await logToStorage('warning', `Only root .feishu.cn cookies found (${targetCookies.length}); tenant cookies for ${user}.feishu.cn may be missing.`, {
            targetUrl,
            cookieCount: targetCookies.length,
            domains: cookieDomains,
            cookieNames
          });
        }

        // Format cookies as "key1=val1; key2=val2"
        const cookieHeaderStr = targetCookies.map(c => `${c.name}=${c.value}`).join('; ');
        
        await logToStorage('info', `Uploading ${targetCookies.length} cookies for "${user}" to Webhook`, {
          targetUrl,
          user,
          cookieCount: targetCookies.length,
          domains: cookieDomains,
          cookieNames
        });
        
        // n8n Form trigger v2 expects inputs to be submitted with key names
        // matching the field IDs (field-0, field-1, etc.) generated by the frontend.
        // It then maps these back to the configured labels ('user' and 'cookies') on the server.
        const formData = new FormData();
        formData.append('field-0', user);
        formData.append('field-1', cookieHeaderStr);
        
        const response = await fetch(apiUrl, {
          method: 'POST',
          body: formData
        });
        
        const respText = await response.text();
        
        if (response.ok) {
          successCount++;
          await logToStorage('success', `Successfully synced ${targetCookies.length} cookies for "${user}"`, {
            targetUrl,
            status: response.status,
            cookieCount: targetCookies.length,
            domains: cookieDomains,
            response: respText.substring(0, 200)
          });
        } else {
          await logToStorage('error', `Failed to upload cookies for "${user}"`, {
            targetUrl,
            status: response.status,
            statusText: response.statusText,
            response: respText.substring(0, 500)
          });
        }
      }
    } catch (err) {
      await logToStorage('error', `Failed sync for "${user}" due to exception`, {
        targetUrl,
        message: err.message,
        stack: err.stack
      });
    }
    
    // Record execution state
    const syncTime = new Date().toISOString();
    await chrome.storage.local.set({
      lastSyncTime: syncTime,
      lastSyncSuccess: successCount > 0
    });
    
  } catch (error) {
    await logToStorage('error', 'Sync failed with an uncaught exception', {
      message: error.message,
      stack: error.stack
    });
    await chrome.storage.local.set({
      lastSyncSuccess: false
    });
  }
}

// Startup & Installation Listener
chrome.runtime.onInstalled.addListener(async (details) => {
  await logToStorage('info', `Extension initialized. Action: ${details.reason}`);
  
  // Clear any legacy alarms and nextSyncTime state
  if (chrome.alarms) {
    await chrome.alarms.clearAll();
  }
  await chrome.storage.local.remove('nextSyncTime');
  
  const { config } = await chrome.storage.local.get(['config']);
  if (!config) {
    await chrome.storage.local.set({
      config: {
        subdomain: '',
        apiUrl: 'https://linatai008-n8n.hf.space/form/79319c3e-265d-4a25-a8c0-6e737bdfa53f'
      }
    });
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await logToStorage('info', 'Extension background service worker started.');
  if (chrome.alarms) {
    await chrome.alarms.clearAll();
  }
  await chrome.storage.local.remove('nextSyncTime');
});

// Listener for force sync from popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'FORCE_SYNC') {
    runSync().then(() => {
      sendResponse({ success: true });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true; // asynchronous response
  }
});
