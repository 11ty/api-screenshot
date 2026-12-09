import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

// Fluid compute runs concurrent requests in one instance, and parallel browsers there crash each other.
let queue = Promise.resolve();

export default function screenshot(url, options) {
  let result = queue.then(() => launchAndCapture(url, options));
  queue = result.catch(() => {});
  return result;
}

async function launchAndCapture(url, options = {}) {
	let { format = "jpeg", viewport = [375, 375], dpr = 1, withJs = true, wait, timeout = 10000, referer, dark = false, nomotion = false } = options;

  // Must be between 500 and 13000
  timeout = Math.min(Math.max(timeout, 500), 13000);

  let puppeteerOptions = {
    defaultViewport: {
      width: viewport[0],
      height: viewport[1],
      deviceScaleFactor: parseFloat(dpr),
    },
    ignoreHTTPSErrors: true,
  };

  let puppeteerWrapper;

  if(process?.env?.LOCAL_DEV) {
    puppeteerWrapper = await import("puppeteer");
  } else {
    puppeteerWrapper = puppeteer;

    chromium.setHeadlessMode = true;
    chromium.setGraphicsMode = false;

    puppeteerOptions.executablePath = await chromium.executablePath();
    // Concurrent browsers in one instance can exhaust the small shared /dev/shm.
    puppeteerOptions.args = [...chromium.args, "--disable-dev-shm-usage"];
    puppeteerOptions.headless = chromium.headless;
  }

  let browser = await puppeteerWrapper.launch(puppeteerOptions);

  // A browser left open on error lingers in a warm function instance.
  try {
    return await capture(browser, url, { format, viewport, withJs, wait, timeout, referer, dark, nomotion });
  } finally {
    await browser.close();
  }
}

async function capture(browser, url, { format, viewport, withJs, wait, timeout, referer, dark, nomotion }) {
  // A second tab is another renderer inside the --single-process browser.
  let [page] = await browser.pages();
  page ??= await browser.newPage();

  if(!withJs) {
    await page.setJavaScriptEnabled(false);
  }

  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
    { name: "prefers-reduced-motion", value: nomotion ? "reduce" : "no-preference" },
  ]);

  let navigation = page.goto(url, {
    waitUntil: wait || ["load"],
    timeout,
    referer,
  });
  // After a timeout the navigation is abandoned, and closing the browser rejects it.
  navigation.catch(() => {});

  let response = await Promise.race([
    navigation,
    new Promise(resolve => {
      setTimeout(() => {
        resolve(false); // false is expected below
      }, Math.max(timeout, 0)); // we need time to execute the window.stop before the top level timeout hits
    }),
  ]);

  if(response === false) { // timed out, resolved false
    await page.evaluate(() => window.stop());
  }

  // let statusCode = response.status();
  // TODO handle 4xx/5xx status codes better

  let screenshotOptions = {
    type: format,
    encoding: "binary",
    fullPage: false,
    captureBeyondViewport: false,
  };

  // A document-relative clip would miss the viewport after scrolling to an #anchor (#4).
  if(!URL.parse(url)?.hash) {
    screenshotOptions.clip = {
      x: 0,
      y: 0,
      width: viewport[0],
      height: viewport[1],
    };
  }

  if(format === "jpeg") {
    screenshotOptions.quality = 90;
  }

  return page.screenshot(screenshotOptions);
}
