# Architecture Decision Records

Each file records one architecturally significant decision, in [MADR](https://adr.github.io/madr/) format.

An accepted ADR is immutable. When a decision changes, do not edit the old record: write a new ADR and set the old one's `status` to `superseded by ADR-NNNN`. The value of the log is that it preserves why something was decided at the time, including reasoning that later turned out to be wrong.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-{title-with-dashes}.md) | {one-line summary of the decision} | accepted |

## Adding one

Copy a template from the `writing-madrs` skill, number it next in sequence, and add a row above in the same commit.

Two rules do most of the work:

* Record the options you rejected and why. A decision without alternatives is an assertion.
* Record the bad consequences alongside the good. An ADR with only upsides is marketing.
