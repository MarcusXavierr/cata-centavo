---
status: accepted
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Let a deep module grow to 500 lines before the file-size sensor warns

## Context and Problem Statement

`eslint.config.js` runs six size and complexity rules as sensors: warnings that inform, never fail (design in `docs/plans/2026-07-26-eslint-and-logging-design.md`). `max-lines` warned at 250 lines of code per file, comments and blank lines skipped. The design document backed the function-level thresholds with the code's distribution (complexity p50 3 / p90 5, lines per function p50 11 / p90 22) but gave no distribution for the file limit.

In practice 250 turned into a budget that work is planned against. Plans say so outright: one piece of the transaction tools went into "its own file because `max-lines` warns at 250", the loan wire shapes into a new file "because `wire.ts` is already 266 lines", and the structured-match plan moved the SQL filter builders out of `storage/transactions.ts` partly to keep that file under its line budget. Some of those splits pulled out a cohesive piece. Others moved code into a new file whose only caller is the file it came from, which leaves two modules that share one subject and an interface between them that exists only to satisfy the count.

John Ousterhout's *A Philosophy of Software Design* names that result: a shallow module, whose interface is about as large as what it hides, and pass-through layers that add an interface without adding a decision. Its remedy is the deep module: a small interface over a large implementation. A file-size limit that is tight relative to the code pushes in the opposite direction.

What should the file-size sensor's threshold be?

## Decision Drivers

* The function-level sensors (`max-lines-per-function` 50, `complexity` 6, `max-statements` 16, `max-depth` 3, `max-params` 4) already bound what a reader holds in their head at once. The file limit's job is a different one: notice a file that has started to carry two subjects.
* A threshold should come from the code's distribution, as the other sensors' did, not from taste.
* Splitting should be a design decision taken because a file holds two subjects, not a reaction to a line count.
* The sensor stays a `warn`: it informs a reviewer, it does not block a commit.

## Considered Options

* Raise `max-lines` to 500 (chosen)
* Keep 250
* Remove the `max-lines` sensor
* Raise it to 400

## Decision Outcome

Chosen option: raise `max-lines` to 500, still `warn`, still with `skipComments` and `skipBlankLines`.

Measured on this commit (`eslint src` with the rule at 1 and the same options): 122 files in `src/`, a median of 79 lines of code, p90 165, p95 192, largest 223 (`src/bin/main.ts`). Nothing is over 250, and only four files are over 200. 500 is a bit over twice the largest file and about three times p90: far enough out that a module can deepen without anyone planning around the count, close enough that a file which has grown a second subject still trips it. One split this project made, `pluggy/client.ts` at 393 lines holding both the client and the HTTP transport, would be under 500. At this threshold the file sensor would not have flagged it; the function sensor did (`createPluggyClient` was 104 lines), and that warning is what led to the split. A second subject in one file usually shows up in its functions first.

Files already split to stay under 250 stay as they are. Merging them back is a separate judgement per file, made when someone is working in that code, not a consequence of this record.

### Consequences

* Good, because a cohesive module (one subject, a small exported surface) can grow without being cut into a shallow helper file and a pass-through.
* Good, because plans stop carrying per-file line budgets as a constraint, and an extraction has to justify itself by what it hides.
* Good, because the function-level sensors are unchanged, so no function gets longer or more complex than before.
* Bad, because a file that mixes two subjects can now grow to twice today's largest file before the sensor says anything. `pluggy/client.ts` at 393 lines is the precedent. Between 250 and 500 lines, noticing it depends on the function sensors and on review.
* Bad, because 500 is calibrated against today's distribution. If the codebase's files grow as a whole, the margin shrinks and the number needs measuring again.
* Neutral, because modules split earlier only to stay under 250 remain split. Nothing here says each of those splits was wrong.

### Confirmation

`eslint.config.js` sets `max-lines` to `{ max: 500, skipComments: true, skipBlankLines: true }` at `warn`, with a comment pointing here. `npm run lint` passes. A reviewer who sees a file split or merged for its line count alone should point to this record.

## Pros and Cons of the Options

### Raise `max-lines` to 500

* Good, because it leaves room for deep modules while still catching a file that keeps growing.
* Good, because about twice the current maximum is a margin read off the distribution.
* Bad, because a second subject can hide in a file for longer.

### Keep 250

* Good, because nothing changes and every file today already passes.
* Bad, because the limit sits close to the largest files (223, 213, 205, 203), so any feature that touches one of them has to plan a split first.
* Bad, because the splits it causes are by line count, not by subject, which is how shallow modules and pass-through layers get made.

### Remove the `max-lines` sensor

* Good, because size stops steering design at all, and the function-level sensors still bound complexity.
* Bad, because nothing would notice a file that slowly turns into a second module whose functions each stay small, and there would be no line at which the tooling asks the question.
* Bad, because it removes a sensor the design document kept on purpose, rather than recalibrating it.

### Raise it to 400

* Good, because it keeps a tighter check than 500 while still clearing today's files.
* Bad, because the number is a midpoint, not a reading of the code: it does not say anything 500 does not, apart from being smaller.
* Bad, because at under twice the largest file, the files most often changed would meet it again after a couple of features, and the planning-around-the-count would come back.

## More Information

* `docs/plans/2026-07-26-eslint-and-logging-design.md`, the sensors and why they are warnings. Not edited; this record changes one of its thresholds.
* John Ousterhout, *A Philosophy of Software Design*, chapter 4 ("Modules Should Be Deep") and chapter 7 on pass-through methods.
* The threshold should be measured again, the same way, if the largest files approach 400 lines.
