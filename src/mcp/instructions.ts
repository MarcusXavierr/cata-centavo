/**
 * What a client reads once, at initialize, before any tool description: how
 * to read the numbers, how spending groups are meant to be used and where
 * card names come from. Kept
 * under 250 words because it is sent every session.
 */
export const SERVER_INSTRUCTIONS = `cata-centavo answers questions about the user's own Brazilian bank accounts and credit cards, read through Open Finance: balances, transactions, spending totals, card bills, instalments, recurring payments, investments and loans.

Amounts are in reais, as decimal strings. Transfers between the user's own accounts and credit card bill payments are not spending. Money put into investments or savings pots comes back as \`saved\`, never as spending or income. Bank data can lag by days: read \`dataThrough\`, check \`listSources\` when in doubt, and tell the user when a bank is behind or stale.

\`getAccounts\` gives each account a \`holder\`: \`person\` (PF) or \`company\` (PJ). When both are connected, answer money questions per holder, filtering with \`match\` on the accounts' \`accountId\`, and say which is which.

A spending group is a saved \`match\` with a name, a purpose and an optional monthly limit, such as delivery or the car. Call \`listSpendingGroups\` before creating one, try the match with \`previewSpendingGroup\`, then save it with \`saveSpendingGroup\`. For limits and periodic checks, call \`getSpendingGroupsStatus\` once: it reports what was spent, what is scheduled, and a projection built from the group's own history. Don't work out a linear pace yourself. To read a group's rows or totals, pass \`group\` to \`summarizeTransactions\`, \`listTransactions\` or \`compareSpending\`. Groups count card purchases by purchase date.

Card purchases can be grouped or filtered by card. Call \`listCards\` to see the numbers and the names the user gave them, and save a name with \`saveCard\` when the user says whose a card is.`;
