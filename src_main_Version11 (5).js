// Shadow Pricing Tracker (authorized accounts only)
// Automates login using Playwright, saves storageState to Key-Value store, then crawls startUrls
// Extracts price/title/productId, stores items in Dataset and optional screenshots to KVS.
// IMPORTANT: Only use for accounts you own or have explicit written permission to automate.

import { Actor } from 'apify';
import { PlaywrightCrawler, Dataset, KeyValueStore } from 'crawlee';
import { chromium } from 'playwright';
import fetch from 'node-fetch';

await Actor.init();

const input = (await Actor.getInput()) ?? {};

const {
  startUrls,
  loginUrl,
  credentialsKvKey = 'SHADOW_PRICING_CREDENTIALS',
  loginSelectors = { username: 'input[name="username"]', password: 'input[name="password"]', submit: 'button[type="submit"]' },
  priceSelectors = { price: '.price, .product-price, .account-price', title: 'h1.product-title, .product-name', productId: '[data-product-id], .sku, .product-sku' },
  maxRequestsPerCrawl = 200,
  concurrency = 2,
  useMobileUserAgent = false,
  screenshot = true,
  webhookUrl = '',
  storagePrefix = 'shadow-pricing',
  respectRobots = true
} = input;

// KeyValue store for credentials and artifacts
const kvStore = await KeyValueStore.open();

async function loadCredentials() {
  // Try KVS key first
  const raw = await kvStore.getValue(credentialsKvKey);
  if (raw) {
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw);
      } catch {
        // maybe it's just a token string
        return { token: raw };
      }
    }
    return raw;
  }
  // Fallback to environment variables (do NOT paste secrets in repo)
  if (process.env.SHADOW_PRICING_USERNAME && process.env.SHADOW_PRICING_PASSWORD) {
    return { username: process.env.SHADOW_PRICING_USERNAME, password: process.env.SHADOW_PRICING_PASSWORD };
  }
  throw new Error(`Credentials not found in KVS key "${credentialsKvKey}" or environment variables.`);
}

async function ensureLoggedInAndSaveState(creds, kvPrefix) {
  // If storage state already present in KVS, reuse it
  const stateKey = `${kvPrefix}/storageState.json`;
  const existing = await kvStore.getValue(stateKey);
  if (existing) {
    // return parsed state object (if stored as JSON) or raw string
    return existing;
  }

  // Perform login in a headless browser to produce storageState
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ userAgent: useMobileUserAgent ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X)' : undefined });
  const page = await context.newPage();

  try {
    await page.goto(loginUrl, { waitUntil: 'load', timeout: 60000 });

    // Fill username/password if provided
    if (creds.username && loginSelectors.username) {
      await page.fill(loginSelectors.username, String(creds.username));
    }
    if (creds.password && loginSelectors.password) {
      await page.fill(loginSelectors.password, String(creds.password));
    }

    // If token-based login is required, user should adapt this part
    // Submit
    if (loginSelectors.submit) {
      try {
        await Promise.all([
          page.click(loginSelectors.submit),
          page.waitForNavigation({ waitUntil: 'load', timeout: 45000 }).catch(() => null)
        ]);
      } catch {
        // fallback: try pressing Enter in password field
        try { await page.press(loginSelectors.password, 'Enter'); } catch {}
      }
    }

    // Optionally wait for known post-login indicator (user should customize if needed)
    // e.g., await page.waitForSelector('.account-home', { timeout: 30000 });

    // Save storage state (cookies + localStorage)
    const storageState = await context.storageState();
    await kvStore.setValue(stateKey, storageState, { contentType: 'application/json' });
    await browser.close();
    return storageState;
  } catch (err) {
    await browser.close();
    throw new Error('Login failed: ' + err.message);
  }
}

function parsePrice(text) {
  if (!text) return { price: null, currency: null };
  // Keep common characters and split
  const cleaned = text.replace(/\u00A0/g, ' ').replace(/[, ](?=\d{3}\b)/g, '').trim();
  const m = cleaned.match(/([^\d.,\s]*)([\d,.]+)/);
  if (!m) return { price: cleaned, currency: null };
  const currency = m[1] ? m[1].trim() : null;
  const rawNum = m[2].replace(/,/g, '');
  const price = parseFloat(rawNum);
  return { price: Number.isFinite(price) ? price : null, currency };
}

async function postWebhook(item) {
  if (!webhookUrl || webhookUrl.trim() === '') return;
  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item),
      redirect: 'follow'
    });
  } catch (err) {
    // ignore webhook errors but log
    console.warn('Webhook post failed', err.message);
  }
}

async function main() {
  const creds = await loadCredentials();
  // Ensure we have a saved storage state
  const storageState = await ensureLoggedInAndSaveState(creds, storagePrefix);

  // Create a PlaywrightCrawler that reuses the saved storageState
  const crawler = new PlaywrightCrawler({
    launchContext: {
      launchOptions: {
        headless: true,
        storageState // Playwright accepts object or path
      }
    },
    maxRequestsPerCrawl,
    maxConcurrency: concurrency,
    preNavigationHooks: [
      async ({ page, request, log }) => {
        // Optional mobile UA already set in storageState, but ensure if requested:
        if (useMobileUserAgent) {
          await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X)');
        }
      }
    ],
    requestHandler: async ({ page, request, log }) => {
      try {
        const url = request.loadedUrl;
        log.info('Visiting', { url });

        // Optionally wait for dynamic content or stable selector — site-specific tuning recommended
        await page.waitForTimeout(1000);

        // Extract title
        let title = '';
        try {
          const titleEl = await page.$(priceSelectors.title);
          if (titleEl) title = (await titleEl.textContent())?.trim() || '';
        } catch {}

        // Extract productId
        let productId = '';
        try {
          const pidEl = await page.$(priceSelectors.productId);
          if (pidEl) productId = (await pidEl.getAttribute('data-product-id')) || (await pidEl.textContent()) || '';
          productId = (productId || '').trim();
        } catch {}

        // Extract price element text
        let priceText = '';
        try {
          const priceEl = await page.$(priceSelectors.price);
          if (priceEl) priceText = (await priceEl.textContent())?.trim() || '';
        } catch {}

        const { price, currency } = parsePrice(priceText);

        // Optionally save screenshot
        let screenshotKey = null;
        if (screenshot) {
          try {
            const buffer = await page.screenshot({ fullPage: false });
            const key = `${storagePrefix}/screenshots/${encodeURIComponent(new URL(url).hostname)}_${Date.now()}.png`;
            await kvStore.setValue(key, buffer, { contentType: 'image/png' });
            screenshotKey = key;
          } catch (err) {
            log.warning('Screenshot failed', { error: err.message });
          }
        }

        const item = {
          productId: productId || null,
          title: title || null,
          price: price,
          currency: currency || null,
          rawPriceText: priceText || null,
          source: url,
          screenshotKey,
          timestamp: new Date().toISOString()
        };

        await Dataset.pushData(item);
        await postWebhook(item);
        log.info('Saved price item', { url, productId, price, currency });
      } catch (err) {
        log.warning('Request handler error', { url: request.url, error: err.message });
      }
    },
    failedRequestHandler: async ({ request, error, log }) => {
      log.warning('Request failed', { url: request.url, error: error?.message });
    },
    // Respect robots? PlaywrightCrawler doesn't auto-skip by robots.txt; implement check externally if required.
  });

  // Run
  await crawler.run(startUrls);
  console.log('Crawl finished.');
}

try {
  await main();
} catch (err) {
  console.error('Actor failed:', err);
  throw err;
} finally {
  await Actor.exit();
}