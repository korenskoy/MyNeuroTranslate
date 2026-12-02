# MyNeuroTranslate Privacy Policy

Current as of November 28, 2026. [Русская версия](privacy-policy.md).

## What gets sent

When you translate a page or an auto-translation rule you enabled runs, the extension sends text from the current viewport and nearby blocks. The request also includes the site domain, page title, description from page metadata, page language, and matching glossary entries. When you translate text in the extension popup, the request contains the text you entered and the target language. The extension uses these data to produce a translation.

With a direct API connection, the browser sends the request to the provider you select. It sends your API key to that provider for authentication. With Codex or OpenCode, a bridge on your computer gives the request to the local engine. The engine uses your existing authentication and forwards the request to its provider. Each provider handles data under its own terms and privacy policy.

## What stays on your device

The extension stores provider profiles, API keys, site rules, glossary entries, cached translations, and usage totals locally. By default, cache entries expire 30 days after their last use, and the cache limit is 50 MB. Private windows can read the cache. The extension does not add translations from private windows to it. The extension retains aggregated usage for up to one year and the last popup input and result until you close the browser.

You can disable or clear the cache and remove profiles and site rules in Settings. Your browser lets you revoke permissions and remove the extension and its data.

## Server, bridge, and telemetry

MyNeuroTranslate has no server of its own. The extension does not collect telemetry or download remote executable code. The bridge passes requests to the local engine and keeps no log of the text. You can uninstall the bridge with `npm run bridge:uninstall`.

We use data only for translation and related features. We do not sell data, use it for advertising, or transfer it for creditworthiness decisions. Our use of data follows the Chrome Web Store User Data Policy, including its Limited Use requirements. [Chrome Web Store policies](https://developer.chrome.com/docs/webstore/program-policies/policies).
