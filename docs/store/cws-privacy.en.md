# Chrome Web Store · Privacy practices

## Single purpose

Translate web pages and user-entered text with a language model selected by the user.

## Permission justifications

| Permission                              | Justification                                                                                                                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                               | Keep provider settings, glossary, site rules and usage totals on the device. Restore popup input and output for the current browser session.                                                               |
| `activeTab`                             | Temporarily access the current page when the user starts translation from the extension or context menu.                                                                                                   |
| `scripting`                             | Inject the packaged translation script and styles to read translatable text, display results, and restore the original. Register the script for sites where the user enables automatic translation.        |
| `contextMenus`                          | Add a Translate page or Show original action to the page context menu.                                                                                                                                     |
| `alarms`                                | Clean up expired cached translations and usage records once per day.                                                                                                                                       |
| `optional_host_permissions: <all_urls>` | Request the applicable site origin for a per-site auto-translation rule or the API origin when the chosen endpoint requires it. Request access to all sites when the user enables global auto-translation. |
| `nativeMessaging` (optional)            | Send translation requests to the separately installed bridge only for local Codex or OpenCode profiles.                                                                                                    |

## Data disclosures

- **Website content** · Page text and metadata are sent for translation. This also covers text users enter for translation, translations in local storage, and matching glossary terms sent with a page request.
- **Web history** · A page translation sends the domain and page title as context. Site rules store origins locally. The extension does not read the browser history database.
- **Authentication information** · API keys stay in local extension storage and are sent to the chosen endpoint for authentication. The local engine handles its existing credentials for a bridge profile.
- The selected translation provider, or the provider used by the selected local engine, receives translation requests. MyNeuroTranslate has no collection server or telemetry.
- Data supports translation and its user-facing features. The extension does not use remote code or sell data. It does not use or transfer data for advertising, unrelated purposes, or creditworthiness decisions.

Use the published privacy policy URL in the CWS form. [Policy draft](../privacy-policy.en.md) · [CWS privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy).
