# Generated data (branch `data`)

Everything the bot workflows generate. The site serves it at `data/`: the Pages deploy workflow on `main`
(.github/workflows/pages.yml) checks this branch out into `data/` next to the code.

Do not edit by hand. To work with the data locally, run `scripts/data-checkout.sh` on `main`.
History is squashed weekly (.github/workflows/data-squash.yml), so this branch holds the current files, not their history.
