# Shadow Pricing Tracker (authorized accounts only)

Tracks prices visible to logged-in accounts by automating login and scraping account-specific price pages.

IMPORTANT: Only run this for accounts you own or for which you have explicit written authorization.

## Setup

1. Create directories:
```bash
mkdir -p shadow-pricing-tracker/{.actor,src,storage/key_value_stores,storage/datasets,storage/request_queues}
cd shadow-pricing-tracker