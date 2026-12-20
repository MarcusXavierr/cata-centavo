---
name: writing-madrs
description: Use when recording an architectural decision, when asked to write or update an ADR/MADR, when a choice is being made whose rationale will be forgotten, or when an existing decision record needs to be reversed or revised.
---

# Writing and maintaining MADRs

MADR (Markdown Architectural Decision Records) is a template for recording one decision per file, in `docs/decisions/` or `docs/adr/`. Templates live in `resources/` next to this file. Format reference: https://adr.github.io/madr/

## The two rules that do the work

Everything else is formatting.

**Record the options you rejected, and why.** A decision without alternatives is an assertion. If the record only says what you chose, a future reader cannot tell whether you considered their idea and dismissed it or never thought of it, so they relitigate it.

**Record the bad consequences in the same breath as the good.** An ADR with only upsides is marketing. The negative consequences are the highest-value part of the document, because they are the things that will actually bite someone later, and the only place they are written down is here.

## One record per decision, and never edit an accepted one

Do not bundle several decisions into one file. Do not write one big ADR per project.

An accepted ADR is immutable. When the decision changes, write a new record and set the old one's status to `superseded by ADR-NNNN`. That status line is the only substantive edit an accepted record ever receives. Typo fixes are fine.

The reason: the value of the log is that it preserves the reasoning as it stood at the time, including reasoning that later turned out to be wrong. Editing the old record destroys exactly the information the log exists to keep.

## Is this decision worth a record?

Be parsimonious. The failure mode is not too few records, it is a directory full of trivial ones ("we chose Biome over ESLint") and cosmic ones ("we will be cloud-native") while the load-bearing decisions go unwritten. A log like that becomes noise and the team stops trusting it.

Nygard's original test still holds: a decision is architecturally significant if it affects *structure, non-functional characteristics, dependencies, interfaces, or construction techniques*. Then add the practical filters. Is it hard to reverse? Is there a genuine trade-off rather than an obvious pick? Would a reader six months from now ask why it works this way?

Skip it for choices you can undo in an afternoon, for library picks behind an interface you own, and for coding style. Those belong in CLAUDE.md or a linter config.

If you cannot name at least one option you rejected, you probably do not have a decision. You have a default.

Do not backfill records for decisions already made and already working. Write them going forward, while the options are still open. Keep each to one decision and one or two pages.

## Picking a template

| File in `resources/` | Use when |
| --- | --- |
| `adr-template.md` | Default. Full structure with placeholder text explaining every section. |
| `adr-template-minimal.md` | The decision is small but still worth recording. Drops drivers, confirmation, pros and cons. |
| `adr-template-bare.md` | You already know the format and want the headings without the explanatory noise. |
| `adr-template-bare-minimal.md` | Four headings, nothing else. |

Section order is fixed, and the outcome deliberately comes before the detailed pros and cons: a reader who only wants the answer should not have to scroll past the analysis to find it.

## Conventions from MADR's own decision log

* Filename `NNNN-title-with-dashes.md`, four digits, lowercase, dashes not underscores.
* Numbering is per directory and never reused, not even by a rejected or superseded record.
* No numbers in headings. The filename carries the number.
* Use `*` as the list marker.
* Do not bold the leading phrase of a list item.
* `Good, because` / `Bad, because` / `Neutral, because` prefixes in consequences and pros and cons. `Neutral` exists so you are not forced to score a genuinely two-sided argument.
* Status values: `proposed`, `rejected`, `accepted`, `deprecated`, `superseded by ADR-NNNN`.
* Curly braces mark placeholders in the templates. Delete every one before committing.

## Keep an index

Maintain a `README.md` in the decisions directory listing number, title, and status. `resources/index-template.md` has the shape. Update it in the same commit as the record, or it goes stale within a month.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Writing the ADR after implementing, as documentation | Write it while the options are still open, when the record can still change the outcome. |
| Listing straw-man alternatives | If no reasonable person would pick option B, it is padding. Give each option its real strongest argument. |
| Consequences section with only `Good, because` | You have not thought hard enough. Every real decision costs something. Name the cost. |
| Editing an accepted record when the decision changes | Write a new record. Mark the old one superseded. |
| Hard-wrapping the prose at 80 or 90 columns | Let the editor soft-wrap. One paragraph is one line. Wrapped Markdown produces unreadable diffs when a single word changes mid-paragraph. |
| Leaving `{placeholder}` text in the committed file | Grep for `{` and `<!--` before committing. |
