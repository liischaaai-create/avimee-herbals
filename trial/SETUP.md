# Avimee Address Validation Trial — Setup

## What this does
- Google Sign-In (OAuth 2.0) so only authorised users can run tests
- Calls **Google Address Validation API** on any Indian address
- Shows: granularity, completeness, per-component confidence, corrected/inferred fields, lat/lng

---

## Step 1 — Google Cloud Project

1. Go to https://console.cloud.google.com
2. Create a new project (e.g. `avimee-address-trial`) or use an existing one
3. Enable two APIs:
   - **Address Validation API** — for validating addresses
   - (Optionally) **Maps JavaScript API** — if you later want a map preview

---

## Step 2 — API Key (for Address Validation)

1. APIs & Services → Credentials → **Create Credentials → API key**
2. Click **Restrict key**:
   - Application restrictions: IP addresses (add your server IP) or HTTP referrers (localhost)
   - API restrictions: **Address Validation API** only
3. Copy the key → `GOOGLE_MAPS_API_KEY` in `.env`

> **Pricing**: Address Validation API costs ~$0.005/request (₹0.42). With a $200/month free credit from Google, you get ~40,000 free requests/month. More than enough for a trial.

---

## Step 3 — OAuth 2.0 Client (for Google Login)

1. APIs & Services → Credentials → **Create Credentials → OAuth client ID**
2. Application type: **Web application**
3. Authorised redirect URIs: `http://localhost:3000/auth/google/callback`
4. Copy Client ID and Client Secret → `.env`

---

## Step 4 — Configure `.env`

```
cp .env.example .env
# Then fill in:
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_MAPS_API_KEY=...
SESSION_SECRET=any-long-random-string
PORT=3000
```

---

## Step 5 — Install and run

```bash
cd trial
npm install
npm start
# Open http://localhost:3000
```

---

## Testing real RTO addresses with Excel

1. Open `RTO_Address_Test_Template.xlsx` and read the "How to use" sheet
2. Paste real addresses into the "Addresses" sheet (or use a Shopify orders CSV export as-is)
3. Run: `node check-excel.js "RTO_Address_Test_Template.xlsx"`
4. Open the new `... - RESULTS.xlsx`, fill "Was Google right?", then see the "Summary" sheet

Spreadsheets with customer addresses are git-ignored (except the empty template). Keep them inside the team.

---

## What to look for in accuracy testing

| Verdict field | What it means |
|---|---|
| `validationGranularity` | How precisely the address was resolved — `PREMISE` or `SUB_PREMISE` is best |
| `addressComplete` | Google considers all required parts present |
| `hasUnconfirmedComponents` | Some parts couldn't be confirmed against Google's data |
| `hasInferredComponents` | Google filled in a missing part from context |
| `hasReplacedComponents` | Google corrected/normalised a component (e.g. spelling, PIN code) |

For each address component, `confirmationLevel` tells you:
- `CONFIRMED` — matches Google's database
- `UNCONFIRMED_BUT_PLAUSIBLE` — not in database but looks valid
- `UNCONFIRMED_AND_SUSPICIOUS` — likely wrong

---

## Sample test cases included in the UI

| Test | Expected behaviour |
|---|---|
| Complete address | PREMISE granularity, `addressComplete: true` |
| Missing flat no. | ROUTE or BLOCK granularity, incomplete |
| Wrong PIN | Mismatch flagged, possibly corrected |
| Vague (landmark only) | Low granularity, unconfirmed |
| Missing locality | Inferred or incomplete |
