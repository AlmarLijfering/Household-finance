# Household Finance

A personal finance app for the two of you: accounts and day-to-day spending, monthly and annual budgets, recurring bills and income, the yearly-expenses fund, forecasts with scenarios, and Excel reports. It replaces the Budget 2026 / budget 2027 workbooks and keeps their logic.

It runs as an installable web app (PWA) on Windows, macOS, iPhone and iPad. There is no server. Data is stored on each device and synced through one encrypted file in a shared OneDrive Personal folder.

## Everyday and Planning

Open **Overview** to switch modes. The dashboard shows the bank balance in current accounts today, available funds for the budget month, the projected closing balance, bills and subscriptions due through seven days from today, and the lowest projected everyday balance before the next income. The bank figure excludes cash. The budget includes cash and uses each transaction's assigned month. The closing projection adds remaining budgeted income and subtracts open costs and reservations. The seven-day total includes all matching bills, even when the preview shows only eight rows.

- **Everyday** includes recent transactions, payments and exceptions. **Daily cash flow** uses bank dates for the next 35 days. Select an account to set its minimum balance. Scheduled transfers affect both accounts. The calendar excludes overdue and undated commitments. Check overdue payments separately. The low point includes today's opening figure and daily closes before the next non-transfer inflow, or the whole window when no inflow is scheduled.
- **Household review** lists bank differences, unclassified entries, month assignments, unpaid bills and budget exceptions. Save a projection to compare changes before sign-off. Signing off stores the current comparison and reviewer. Later changes can reopen the review. This does not close the year.
- **Planning** links to the spreadsheet budget, scenarios, reports and **Reserve planner**. The planner tests a top-up and monthly contributions on the first of each remaining month after the current month. Each year starts with today's linked balance. The preview does not move money or change settings.
- **Subscription monitor** compares the latest charge with the scheduled price. Check suggested payee matches before accepting a new amount. Mark an unusual charge as a one-off. Renewal and cancellation reminders use the dates entered on the subscription and appear within 30 days or when overdue.

## Recovery and imports

A sync upload acknowledges only the edits captured with that snapshot. Unlocking the same household keeps pending changes. A shared restore requires sync to finish first, checks a separate encrypted safety copy in OneDrive and replaces the shared file conditionally. A local restore replaces pending edits and keeps one previous download under **Settings → Export & backup**. A local JSON download is unencrypted.

Keep **Skip already imported** enabled when repeating a plan import. Undo can restore the budget and annual rows replaced by imports made with this version. Undo the latest overlapping import first. Earlier duplicates are left untouched. Older imports have no saved history of replaced rows.

## Try it locally

```bash
npm install
npm run dev        # http://localhost:5173
```

On the first screen you can import your workbook, start fresh with your usual accounts and categories, or load sample data to look around. Without OneDrive sync, everything stays in that browser.

```bash
npm test           # unit tests; the import tests also run against your workbooks:
WORKBOOK_DIR="/path/to/folder/with/the/xlsx" npm test
npm run build      # production build in dist/
```

To turn on sync and sharing, follow **SETUP.md**. That covers the Microsoft app registration, free hosting and inviting your partner.

## What's in it

| Area | What it does | Comes from |
|---|---|---|
| Overview | The month at a glance: free money at month end (your workbook's AC/Remainder row), cash flow, budget left, reserve funds, bills due, savings trend. Filter by account and period. | Rocket Money dashboard, "Balance" block |
| Accounts | Current accounts, cash and reserve funds (Taxes, Yearly expenses, Oxygen line, Holiday…). Registers with running balance and search. The balance shown is what the account holds today: bookings dated later (planned payments) are marked “Later than today” and shown apart. You type in the bank balance yourself; the app shows the difference with its own balance on that date and lets you add the missing transaction by hand. No clearing or automatic reconciliation. “Not counted in budgeting” leaves part of a balance out of the budget, forecast and cash planning. | Account sheets, "Actual Amount" column |
| Transactions | Income, expenses, transfers (linked pairs) and split transactions. Payee autocomplete fills in the last category used. Transfers can carry a reservation category so setting money aside counts in the budget. Filter by month, type, account and category. | Account sheets |
| Category end date | A category can have an "Active until" date. After it you cannot book on it (pickers leave it out for later dates; saving or mass updating a later-dated transaction is blocked or skipped), and budget months that start after it leave it out — even if a line was set up before — including totals, the year view, copying and the forecast. Earlier months keep it. |
| Mass update | Tick transactions in any list (or select all shown after filtering) → Edit selected: change account, category, budget month, payee and/or date. The type never changes; transfers keep both sides in step; transactions a change does not fit (e.g. an expense category on money in, a different currency) are skipped and listed; one-click Undo. | — |
| Categories | Add, edit, archive. Each category can be limited to account types (e.g. reserve funds) or to specific accounts, so pickers only show what belongs there. "Set scopes from history" proposes this from past use. New categories can also be created from any category picker. | Lookups / Category |
| Drill-down | Every month figure (budget Actual, Balance rows, report cells, cash-flow bars, top spending) opens the transactions behind it. | — |
| Booking for a month | A transaction can count for another budget month than its date ("Counts for budget month"), e.g. the salary advance received on 25 Nov counts for December. It then belongs only to that month: its budget, actuals and balance. Bookings are open up to the next budget month; later months are planning only. The date picker shows budget months (tinted), their weeks, and greys out days that cannot be booked yet. | Moving advances to next month by hand |
| Earmark check | Bills & income items can be set to count for the next budget month (e.g. Salary advance); recording them fills that in. Transactions that are late in their budget month and look like they belong to the next one — matching such an item, or a payee/category you moved forward before — are flagged "Not earmarked?" with one-click "Count for <next month>" or "It's right". A reminder shows on the overview and a filter on Transactions. | — |
| Budget months | Each budget month has its own first and last day. Default: whole weeks starting on the Monday nearest the 1st (as in the workbook); change any month on the Budget page or switch to calendar months in Settings. Weeks, actuals, reports and the forecast all follow these dates. The importer takes the dates from each budget sheet. | Week dates on the budget sheets |
| Budget | Month view with Baseline / Estimate / Actual / Remaining / Closed per line, all editable inline, grouped by your sections (Bucharest, Floresti, Joshua, Car…). The Balance block starts with the money the month has: for the current and past months everything booked for that month or earlier (never money meant for later months); for next month a "Carry over" line with this month's projected free money plus what is already booked for next month; two or more months ahead it starts at 0. Weekly food lines, per-category rollover, unbudgeted spending. Year view with annual totals and "spread an annual amount over the months". | Budget Jan…Dec sheets |
| Bills & income | Recurring bills, subscriptions, income and transfers. "Paid" / "Received" opens a prefilled transaction you can adjust before it is recorded. Each item shows its past payments, found by payee (or recorded from it), with last, average and year-to-date. Paused or ended items move to a separate Inactive list: nothing to pay, history still visible. Sort by next date or by category; “Open & overdue only” shows what is still to pay or receive in this budget month, late ones marked. | Digital_Subscriptions, Rocket Money recurring |
| Export | Settings → Data → Export everything to Excel (transactions, accounts with bank difference, categories, budgets, bills, yearly items, plans), and Export to Excel on the Transactions page for the filtered list. | — |
| Yearly expenses | Once-a-year costs with due dates, paid flags and the fund balance: fund + contributions still to come − remaining costs. Sort by due date or by (sub) category with the due date inside it, and toggle “Open & overdue only” to hide what is paid; both are remembered on the device. | Budget Yearly Expenses |
| Yearly expenses: linking | Each yearly item has its own category (YE001…; "Give every item a category" creates them for imported items). Open an item to link its payments: suggestions come from the yearly fund, "Yearly expenses (paid)" and the item's name; linking gives those transactions the item's category, and the actual comes from them (the amount typed in is only a fallback). | — |
| Forecast | Month-end balance projection for 6–24 months, everyday money or everything, with scenarios (income/spending % changes plus extra one-offs and recurring items) and planned entries kept apart from actuals. | budget 2027 workbook |
| Reports | Cash flow (monthly/annual), income and spending by category, account balances, budget vs actual, transaction detail. Download as Excel; published automatically to OneDrive after every sync. | Expenses per Month, Total_* tables |
| Import | Preview, mapping, validation, duplicate detection, reconciliation against the workbook's own balances, commit, undo. Repeatable. | — |
| Years & archive | Close a finished year: everything that counts for its budget months moves into its own encrypted archive on OneDrive, balances and report totals carry on. Open a closed year read-only (the whole app shows just that year, with Excel download); reopen the last closed year if needed. | Yearly workbooks (one file per year) |
| Reports: Income & spending, Category groups | Income stacked by source (your order and colours) against a line of spending plus reservations & savings; your own labelled groups of categories over time with their average. | Excel charts |

Stocks, investment funds and portfolios are deliberately out of scope. The importer skips those sheets.

## Project layout

```
src/
  lib/
    types.ts            data model
    db.ts               IndexedDB (Dexie) + the pending-edits queue
    calc/               budget rules, balances, recurring, forecast, reports, yearly fund
    importer/           workbook reader, parser for both workbook layouts, commit/undo
    excel/reports.ts    report workbook generation (structured Tables)
    sync/               Microsoft sign-in & Graph, encryption, sync engine
    seed.ts, structure.ts   your category/account structure and sample data
  pages/                one file per screen
  components/           shared UI (transaction editor, runway bar, charts, tables)
tests/                  calculation, encryption, import and two-device sync tests
```

See **DESIGN.md** for the architecture, the Excel mapping and the open release gates.
