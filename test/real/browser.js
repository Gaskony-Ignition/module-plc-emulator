// One place that launches Chromium. A maintainer machine runs `npx playwright install chromium` once;
// CHROMIUM_PATH points at an existing Chromium instead (for a sandbox that has one pre-installed).
const { chromium } = require('playwright');
const launch = () => chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {});
module.exports = { launch };
