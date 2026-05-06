# Shadow Pricing Tracker - AI Agent Instructions

This Actor logs in to authorized accounts and scrapes account-specific price views. Only use for accounts you own or with explicit written authorization.

Do:
- Use the official API when possible instead of automating browsers.
- Store credentials securely (Key-Value store or environment variables).
- Respect Terms of Service, robots.txt (if required), and applicable law.
- Limit concurrency and implement backoff.
- Keep screenshots and raw HTML retention under policy controls.

Don't:
- Do not use this Actor to access accounts or data you are not authorized to access.
- Do not share credentials in plaintext or commit them into source control.
- Do not bypass authentication, MFA, or app protections without explicit authorization.

Run:
- Install deps: `npm install`
- Test locally: `apify run`
- Authenticate & push: `apify login` then `apify push`