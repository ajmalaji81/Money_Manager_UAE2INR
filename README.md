# Money Manager – AED ⇄ INR

A Money Lover–style money manager that works on web and mobile (installable PWA, no build step, no server).

**Run:** open `index.html`, or serve the folder (`python3 -m http.server`) and use "Add to Home screen" on your phone.

## Features
- Transactions (income / expense) by month, grouped by day, with categories and wallets
- Wallets (AED and INR), person-wise Loans & Debts (who owes me / who I owe, with payback history), Reports, Backup (export/import JSON)
- **Category tree**: unlimited levels (category › sub › sub-sub), add/edit/move/delete
- **Icons**: ~400 emoji (incl. shopping sets), Indian & UAE bank colour badges, and import your own image
- Loans, debts and their payments also appear in the Transactions list
- **Design**: light / dark / auto mode, 12 accent colours + any custom colour, animated charts and numbers
- **AED / INR switch** in the header: show every value in either currency

## How the exchange rate works
Rate = INR for 1 AED. Fetched automatically once a day (can be set manually in Settings).

| Item | Rate used | Changes later? |
|---|---|---|
| Expense | Rate on the day you add it, saved with the entry | **Never** 🔒 |
| Income | Today's live rate | Yes, follows the rate ↻ |
| Loan / Debt (per person) | Stays in the currency lent/borrowed; its value in the other currency follows today's rate. Each loan has its own payments and a wallet. | Yes, daily |

Example: AED 1 expense on 29 Nov at 24.50 stays ₹24.50. On 1 Dec the rate is 26, so a new AED 1 expense is ₹26.00.

Data is stored in the browser (localStorage). Use Export to back it up.
