/** Pure User-Agent classification for push subscription device labels. */

export interface ParsedUserAgent {
  browser: string;
  os: string;
  deviceLabel: string;
}

const BROWSER_RULES: Array<{ pattern: RegExp; browser: string }> = [
  { pattern: /edg/i, browser: "Edge" },
  { pattern: /opr|opera/i, browser: "Opera" },
  { pattern: /chrome|crios/i, browser: "Chrome" },
  { pattern: /firefox|fxios/i, browser: "Firefox" },
  { pattern: /safari/i, browser: "Safari" },
];

const OS_RULES: Array<{ pattern: RegExp; os: string }> = [
  { pattern: /windows nt 10/i, os: "Windows 10/11" },
  { pattern: /windows/i, os: "Windows" },
  { pattern: /android/i, os: "Android" },
  { pattern: /iphone|ipad|ipod/i, os: "iOS" },
  { pattern: /mac os x/i, os: "macOS" },
  { pattern: /linux/i, os: "Linux" },
];

/** Classifies a User-Agent string into browser, OS and a human-readable device label. */
export function parseUserAgent(ua: string = ""): ParsedUserAgent {
  let browser = "Navegador Web";
  for (const rule of BROWSER_RULES) {
    if (rule.pattern.test(ua)) {
      // Extra Safari guard: Chrome/Chromium UAs include "Safari".
      if (rule.browser === "Safari" && /chrome|crios/i.test(ua)) continue;
      browser = rule.browser;
      break;
    }
  }

  let os = "Dispositivo";
  for (const rule of OS_RULES) {
    if (rule.pattern.test(ua)) {
      os = rule.os;
      break;
    }
  }

  return { browser, os, deviceLabel: `${browser} en ${os}` };
}
