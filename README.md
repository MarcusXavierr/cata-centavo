<div align="center">

<img src="https://github.com/user-attachments/assets/e990ea13-b266-4def-917f-afc15c1b4275" alt="cata-centavo" width="200" height="200">

# Cata-centavo
**Ask an agent about your own money.** Brazilian Open Finance data over [MCP](https://modelcontextprotocol.io), via [Pluggy](https://pluggy.ai).

<p>
  <a href="https://www.npmjs.com/package/cata-centavo"><img src="https://img.shields.io/npm/v/cata-centavo?logo=npm&logoColor=white&color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/cata-centavo"><img src="https://img.shields.io/npm/dm/cata-centavo?logo=npm&logoColor=white" alt="npm downloads"></a>
  <a href="https://github.com/MarcusXavierr/cata-centavo/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/MarcusXavierr/cata-centavo/ci.yml?branch=main&logo=githubactions&logoColor=white&label=CI" alt="CI"></a>
  <a href="https://github.com/MarcusXavierr/cata-centavo/blob/main/LICENSE"><img src="https://img.shields.io/github/license/MarcusXavierr/cata-centavo?color=blue" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13-5FA04E?logo=nodedotjs&logoColor=white" alt="node >= 22.13">
  <img src="https://img.shields.io/badge/MCP-server-0A7CFF" alt="MCP server">
</p>

<a href="#install">Install</a> ·
<a href="#commands">Commands</a> ·
<a href="#categories">Categories</a> ·
<a href="#what-it-cannot-see">Limits</a> ·
<a href="#tools">Tools</a> ·
<a href="#license">License</a>

</div>

<!-- Replace the placeholder below with the real screenshot: drag the PNG into a new GitHub issue, copy the user-attachments URL it gives you, and paste it into src. -->
<p align="center">
  <img width="855" height="352" alt="image" src="https://github.com/user-attachments/assets/ee489a5c-1024-4a93-b476-32dec8f6cad6" />
</p>

---

Cata-centavo lets you ask an agent about your own money. Point it at your bank, credit card and investment accounts and ask what you spent on food last month, how the current card statement is going, or where a strange charge came from.

You run it on your machine, against your own accounts, and the categories you correct stay there. There is no hosted version and nothing multi-user about it.

## Install

You need Node 22.13 or newer, and a Pluggy account with your banks already connected.

### Getting your Pluggy keys

The bank data comes from [Pluggy](https://pluggy.ai), the Open Finance provider that does the talking to the banks. Cata-centavo only reads connections that already exist, so make them first.



1. At [MeuPluggy](https://meu.pluggy.ai/en), create your account and connect your banks
<img width="1530" height="617" alt="image" src="https://github.com/user-attachments/assets/15bde1c7-dfd9-4f9e-9f6b-e254522afd58" />

2. Then go to the other [Pluggy portal](https://pluggy.ai/), log in, and connect your MeuPluggy accounts to the Demo app. Also copy your `PLUGGY_CLIENT_ID` and `PLUGGY_CLIENT_SECRET` from this page
<img width="1918" height="595" alt="image" src="https://github.com/user-attachments/assets/be7670e9-35fc-4ea3-98d3-115298cd488f" />

3. Then connect your MeuPluggy accounts one by one into the Demo App
<img width="1206" height="813" alt="image" src="https://github.com/user-attachments/assets/66402550-ebeb-43ba-962b-3d091242e807" />


4. And then copy the `PLUGGY_ITEM_IDS`, one by one
<img width="1851" height="627" alt="image" src="https://github.com/user-attachments/assets/16fc1d2a-39b2-4531-9ae6-487ade128006" />


That gives you three values, all required:

```
PLUGGY_CLIENT_ID        from your Pluggy dashboard
PLUGGY_CLIENT_SECRET    from your Pluggy dashboard
PLUGGY_ITEM_IDS         connection ids, separated by commas
```

The plain way is to export them from your `.zshrc` or `.bashrc`, and in the MCP configuration file write `"PLUGGY_CLIENT_ID": "${PLUGGY_CLIENT_ID}"`. That leaves your keys in a file every shell reads. If you would rather not, `secret-tool` keeps them in your keyring and a small wrapper script can pull them out right before the server starts. Setups differ enough that it is worth pointing your agent at this page and asking it which one fits your machine.

After configuring this, run `npx cata-centavo@latest doctor` to check that your environment variables are working

<img width="894" height="191" alt="image" src="https://github.com/user-attachments/assets/adc2bb35-a161-4241-a33a-42846aa507a1" />


### Adding it to Claude Code

```bash
claude mcp add cata-centavo \
  -e PLUGGY_CLIENT_ID=... \
  -e PLUGGY_CLIENT_SECRET=... \
  -e PLUGGY_ITEM_IDS=... \
  -- npx -y cata-centavo@latest
```

Drop the `-e` flags if the three variables are already exported in the shell you start Claude Code from, since the server inherits that environment.

The `@latest` is worth keeping. npm holds a cache for `npx`, and depending on which npm you have, a bare `npx cata-centavo` can be served out of that cache for months without ever asking the registry whether something newer exists. Naming the tag removes the doubt: your client checks on every start, and you get the current version.

Other clients take the same thing as JSON:

```json
{
  "mcpServers": {
    "cata-centavo": {
      "command": "npx",
      "args": ["-y", "cata-centavo@latest"],
      "env": {
        "PLUGGY_CLIENT_ID": "...",
        "PLUGGY_CLIENT_SECRET": "...",
        "PLUGGY_ITEM_IDS": "..."
      }
    }
  }
}
```

## Commands

- `cata-centavo` (no argument): runs the MCP server over stdio.
- `cata-centavo init`: checks that the credentials and every configured connection are readable, and reports which ones are not.
- `cata-centavo doctor`: a fuller diagnosis, covering connection status, consent state, what is cached locally, and whether the learned categorization map has anything in it yet.

## Categories

Categories come from your provider while your plan includes transaction enrichment. Every sync copies them into `data.db`, which is never dropped, so they survive the day the enrichment stops and the day the cache is rebuilt.

Alongside that, the server learns which categories go with which CNPJs from your own transactions. Only from a CNPJ, never from a CPF, and only when that merchant's transactions actually agree. A CNPJ has a line of business. A CPF is a person, and guessing that everything you send your sister is a "transfer" would then be applied backwards over everything you ever sent her.

That learned map is built from your data, on your machine, and is not shipped with the tool, because a CNPJ-to-category table is a line of somebody's bank statement. **So there is a real asymmetry: if you install this after your own enrichment has already stopped, the map starts empty and has nothing to learn from.** You still get merchant-code categorization on card purchases, plus whatever you correct by hand, and corrections apply retroactively. But you will be doing more of the work than someone who installed earlier.

Ask the agent to show you what is uncategorized and tell it what those merchants are; both kinds of correction stick.

Money you move between your own accounts is not spending, so it stays out of the totals. The server asks Pluggy for each connection's owner and keeps one thing from the answer: your CPF, stored in `data.db`. Name, email, address and the rest are dropped before they reach the disk. A PIX whose other side is that CPF is filed as a transfer to yourself, whichever bank it shows up in. If you correct one of those rows by hand, your correction wins.

Money you put into an investment or a savings pot (a caixinha) is reported as saved, and so is money you take back out. It counts as neither spending nor income. Interest and dividends still count as income. A correction moves a row in or out: correct an investment to another category and it counts as spending again.

Below the 22 groups, Pluggy often sends something finer, such as "Delivery de alimentos" under Food and drinks or "Táxi e transporte privado urbano" under Transportation. Those subcategories show up next to the group on every transaction, and you can filter on them, group by them and correct a transaction to one. When Pluggy goes quiet, the merchant-code fallback also reaches a subcategory, but only for codes where the evidence clearly agrees. A subcategory total can miss rows Pluggy left at the group level, and the tools say how many when that happens.

One side effect on what counts as spending: a credit card bill payment you recategorize counts as spending again, and anything you correct to "Pagamento de cartão de crédito" is left out, the same as a bill payment Pluggy recognized. A card bill payment is recognized by matching it to the connected card: the debit in your checking account and the credit on the card, same amount, at most three days apart, both stay out of the totals whatever the bank calls them. A payment to a card you haven't connected keeps counting, because it is the only record of that spending. A card credit that the card's own bill lists as a payment is left out too, even when the account that paid it isn't connected. Refunds still count as income.

## Spending groups

A spending group is a `match` you keep: delivery, the car, Uber and 99. It has a name, a line saying what it is for, and, if you want one, a monthly limit. Groups live in `data.db` next to your category corrections, so rebuilding the cache never loses them.

The usual way to make one is to ask for a total, let the agent build the `match`, check it with `previewSpendingGroup`, and save it with `saveSpendingGroup`. From then on `group: "Delivery"` gives the same rows and totals in `summarizeTransactions`, `listTransactions` and `compareSpending` that the saved match does.

Groups count card purchases by purchase date, not by bill: a delivery on 3 December is December's even if it lands on November's bill. Passing `group` switches `summarizeTransactions` and `compareSpending` to that by default, so their total for the month is the one `getSpendingGroupsStatus` reports. Pass `cardsBy: "bill"` to count by bill anyway.

`getSpendingGroupsStatus` is the call for limits and daily checks. The limit's status comes only from what was actually spent: `approaching` from 80%, `over` only past it. The projection is a separate figure: what was spent, plus instalments and recurring charges still due this month, plus what the group usually spends on everything else after the same day in earlier months (the median, with the smallest and largest). It never extrapolates a pace, because one purchase on the 5th is not a rate. It needs three earlier months whose data is complete, and says so when it has fewer.

A bank that has gone stale is never estimated. The projection is built from the banks that are up to date, and when a stale one holds rows of the group in the last seven months it is marked `incomplete`, naming that bank. A saved match that today's rules refuse, or that names an account you disconnected, shows up with a `problem` instead of numbers, and the other groups are unaffected.

## Cards

`groupBy: "card"` splits spending by card: one group per card number on each card account, plus a "sem cartão" group per account for rows with no card number, such as bill payments. The account owner's own card is marked `titular` (and `ownCard: true`) without any setup, because its last four digits match the account number Pluggy sends.

Pluggy can't tell you whose the other cards are, so you name them once: "Cartão da Ana", `adicional`, covering the numbers it has had. From then on that card is one group under its name, and `match` takes `{ "card": "Cartão da Ana" }` or its id from `listCards`, in any tool and in a saved spending group. When the card gets a new number, add it to the card and every group that uses it picks it up. Names live in `data.db`, next to the spending groups.

## What it cannot see

- Pluggy leaves somewhere between a fifth and a half of the rows each month without a subcategory, and categories learned from your own CNPJs stay at the group level. A total for one subcategory is therefore a floor, not the full figure.
- A bank linked in MeuPluggy whose UUID never reached `PLUGGY_ITEM_IDS` is invisible to this server. No endpoint lists the items on a Pluggy account, so this cannot be fixed in software. Compare `doctor`'s list against the banks you know you linked.
- Freshness is Pluggy's schedule, not this server's. There is no "sync now": on-demand refresh is refused outright. One of the author's own three connections went three days without syncing while still reporting itself up to date, with nothing in the response explaining why. `listSources` and `doctor` flag a connection that has not synced for 7 days, whatever status it reports.
- Payment method and CPF/CNPJ only exist on bank rows, and MCC only on card purchases, so a `match` condition on them never catches the other kind. `text` and `regex` read the cleaned-up description, not the raw one.
- A transfer to one of your own accounts is only recognised when the other side arrives with your CPF on it. Some banks send no counterparty document at all, and account numbers are not compared, so those transfers count as ordinary spending and income unless the bank's own category already says otherwise.
- A savings pot is only recognised when the bank marks the movement as a reserved-balance transfer, which Mercado Pago does. Nubank caixinhas arrive as investments and are covered that way. Another bank's pot that shows up as an ordinary transfer still counts as spending until you correct it.
- A credit card's `usedCredit` figure is not what the card owes this month. It mixes the current billing cycle with instalments that have not been charged yet, and will not match what a banking app shows. `getBillSummary` answers that question instead, and it answers with a range rather than one number.
- An instalment plan is put back together from the rows in the cache, so a purchase whose first instalments were never cached can say what is left to pay but not what it cost. `listInstalmentPlans` leaves that figure out instead of guessing at it.
- `listRecurringPayments` only counts a charge that repeats at the same exact amount. Bills that change every month, like electricity, or a salary that moves around, are not listed. A new price also has to show up twice before it counts as a price change; one charge at a new amount looks like a one-off.
- An investment position tells you what it is worth now. How it got there comes from `listInvestmentTransactions`, except for stocks and treasury bonds: Pluggy sends no history for them, so they come back named as having no history from the bank, not as zero. Pluggy returns fields that look like cost and profit, but they are not defined the same way across position types, so publishing one as a return would give a precise-looking wrong answer. `getInvestments` also leaves currencies apart: no conversion, and no total across them.
- Pluggy sent no merchant identity on any transaction measured in December 2026, so a transaction's `merchant` (registered name, CNPJ, CNAE) only shows up if that changes. The bank's raw description matched the normal description on every row, so `descriptionRaw` rarely appears either: it is shown only when the two differ.
- Pluggy doesn't say whose a card is, or whether a card that isn't the account owner's is an additional physical card or a virtual one. Its list of additional cards is wrong both ways, so it isn't used. Name the card with `saveCard`; a reissued card can join the same name. A bank that sends no card numbers puts all of that account's spending in "sem cartão".
- A loan says how much the next instalment is, but not when it falls due. The bank sends no such date, so `getLoans` gives the contract's end date and the next amount rather than a date it worked out itself. A CET of zero means the bank did not report one, and it comes back as unknown, not as free credit. Loans are also left out of `getBalance` for now.
- Some banks don't list payments on their bills. On those cards, a bill paid from an account you haven't connected still counts as income until you correct it.

## Tools

**Accounts and balances**
- `getAccounts`: lists every account across your configured connections, with balances, credit card limits and whose each account is: `person` (PF) or `company` (PJ).
- `getBalance`: consolidated cash and credit-used figures across all connections, reported separately because they are not the same kind of number.
- `getBalanceByAccount`: the current figures and details for one account.

**Spending**
- `summarizeTransactions`: totals spending and income over a date range, grouped by category, subcategory, month, merchant, counterparty, account or card. Every group reports what was spent and received in it.
- `compareSpending`: what changed between two periods, group by group: spending in each, the difference, which merchants are new or gone, and the days each period covers.
- `listTransactions`: individual transactions over a date range, paged.
- Both take an optional `search`: part of a description (accents and case don't matter) or a CPF/CNPJ.
- `summarizeTransactions` and `compareSpending` count credit card purchases by bill: a bill closing on the 16th or later counts in its closing month, and one closing earlier counts in the month before, so the bill from 9 November to 8 December is November's. This applies to whole calendar months; `cardsBy: "date"` counts cards by purchase date instead.
- `summarizeTransactions`, `compareSpending` and `listTransactions` also take `match`, for totals one filter cannot express: rules OR-ed together, the conditions inside a rule AND-ed (category, CPF/CNPJ, CNPJ root, text, regex, account, payment method, MCC, amount range, a card's last four, a named card by name or id), and rules that exclude. Delivery, say, is the delivery subcategory plus iFood and Rappi, minus iFood Mercado.
- `previewSpendingGroup`: what a `match` catches in each of the last six months and the current one, which rule caught what, and the rows it left out or nearly caught. Its months equal `summarizeTransactions` for the same month, but it counts card purchases by purchase date unless told otherwise.
- `getTransactionDetails`: full details for a bounded set of transaction ids, including the last four digits of the card a purchase was made with, and the merchant's registered name, CNPJ and CNAE when Pluggy sends them.

**Spending groups**
- `saveSpendingGroup`: keeps a `match` under a name, with what it is for and an optional monthly limit. A new group whose rows are mostly another group's is not created unless you insist.
- `updateSpendingGroup`: renames a group or changes its purpose, match or limit, and shows what each of the last seven months spent before and after a new match.
- `deleteSpendingGroup`: drops a group. No transaction is touched.
- `listSpendingGroups`: every saved group with its match and limit, without reading any transaction.
- `getSpendingGroupsStatus`: where every group stands this month (or a past one): spent against the limit, earlier months by the same day, and a projection for the month's end.
- `summarizeTransactions`, `listTransactions` and `compareSpending` take `group` with a group's name, in place of `match`.
- `saveCard`: names a card (whose it is, and whether it is `titular`, `adicional` or `virtual`) over one or more card numbers.
- `updateCard`: renames a card or changes its type or numbers. A rename also updates the spending groups that use the old name.
- `deleteCard`: drops a card's name. No transaction is touched; the groups that used it are listed and show a `problem` until updated.
- `listCards`: the named cards, and every card number seen on your card accounts, with how often and when it was used.
- `listRecurringPayments`: subscriptions, fixed bills and regular income found in the cached transactions, with each one's cadence, typical amount, the old price when it went up, and the date the next charge is due.

**Credit cards**
- `getBills`: statements for one card, newest first.
- `getBillSummary`: the cycle still in progress, as two independent estimates rather than one invented number.
- `listInstalmentPlans`: purchases still being paid in instalments, with what is left on each one and the month it finishes.
- `setClosingDay`: records a card's closing day locally, for banks that do not report it.
- `listClosingDays`: the closing days stored so far.
- `deleteClosingDay`: drops a stored closing day.

**Investments**
- `getInvestments`: active investment positions across your connections, with balances and totals per currency.
- `listInvestmentTransactions`: contributions, redemptions and tax withheld on your investments, with totals per type and the positions the bank sends no history for.

**Loans**
- `getLoans`: loan, financing and overdraft contracts across your connections, with outstanding balances, the next instalment amount, CET and totals per currency.

**Categories**
- `setCategory`: corrects the category of specific transactions.
- `setCounterpartyCategory`: assigns a category to everyone a CPF or CNPJ identifies, backwards and forwards.

**Diagnostics**
- `listSources`: lists every configured connection with its sync status, consent state and whether it has gone stale.

Each tool's exact parameters and return shape are published in its own MCP description, which is what a model actually reads and the one version that cannot drift out of sync with a signature.

## License

MIT. See [LICENSE](https://github.com/MarcusXavierr/cata-centavo/blob/main/LICENSE).
