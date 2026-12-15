# [BE] Add planning tools: cash-flow forecast and cash-vs-instalments

**Type:** Story
**Priority:** Low
**Tracker:** GitHub
**Size:** 1 week

## Goal

Move the server from "what did I spend" to "what is coming and what should I do": project the month's balance and price instalment offers.

One PR per part. The forecast needs the recurring-payments detection and `getLoans`.

## Parts

- [ ] Add a getCashflowForecast tool that projects the balance to the end of the month
- [ ] Add a compareCashVsInstalments tool that prices paying upfront against paying in instalments

---

### Add a getCashflowForecast tool that projects the balance to the end of the month

#### Goal

Answer "will I end the month in the black?" by projecting the cash balance through a chosen date.

#### Context

Every input already has a tool: cash balance (`getBalance`), what the open card bills will charge (`getBillSummary`), instalments still to post (`listInstalmentPlans`), loan instalments (`getLoans`) and expected recurring charges and income (`listRecurringPayments`). Combining five tool calls and their date logic is exactly the arithmetic a model gets wrong, and `getBillSummary` deliberately answers with a range, which a forecast has to carry through rather than collapse.

#### What needs to happen

New tool taking an end date (default: end of the current month). It starts from cash balance and lists every expected inflow and outflow up to that date with its source and date, then the projected balance. Where an input is a range (the bill estimate), the projection is a range too.

#### Acceptance criteria

* Every line in the forecast names its source (card bill, instalment, loan, recurring) and expected date.
* The projected balance equals the starting balance plus the listed movements.
* An open card bill estimated as a range yields a projected balance range, never a single invented figure.

---

### Add a compareCashVsInstalments tool that prices paying upfront against paying in instalments

#### Goal

Answer "should I take 5% off for paying upfront or split it in 10 interest-free instalments?" with the present value of each option, using the current CDI.

#### Context

A generic calculator tool doesn't fit this server: totals should come pre-computed from the domain tools, and clients that run code already have arithmetic. Financial math is different, because models routinely get the time value of money wrong (treating "10x interest-free" as free, ignoring what the money earns meanwhile). The CDI, the benchmark rate Brazilian savings track, is public and keyless through the Banco Central SGS API (series 12, daily), so the comparison can use a real rate instead of a guessed one.

#### What needs to happen

New tool taking the upfront price, the instalment count and value, and optionally the yield as a percentage of CDI (default 100%). It discounts the instalments at that rate and returns both present values, the difference in reais, and the implicit monthly rate of the instalment plan. The CDI value and its date are cached and returned so the answer is auditable; if the BCB call fails, the tool asks for a rate rather than inventing one.

#### Acceptance criteria

* For a known case (R$ 1.000 upfront vs 10 × R$ 105 at a fixed rate), the present values match a spreadsheet to the cent.
* The response states the CDI value used and its reference date.
* With the BCB API unreachable and no rate given, the tool returns a readable error instead of a number.
