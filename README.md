# Epovest Logbook

Record a deploy, a release or any shipped change in your [Epovest](https://epovest.com) logbook,
**dated in front of your AI visibility curves**, so what moved the numbers can be read afterwards.

With Epovest, businesses make AIs recommend them. From the questions their customers ask to the
sources that shape the answers, everything is measured, dated and verifiable. And everything leads
to action: where to appear, what to fix, and proof of what changed.

## Usage

```yaml
- name: Record the deploy in Epovest
  uses: Epovest/logbook-action@v1
  with:
    api-key: ${{ secrets.EPOVEST_API_KEY }}
    project-id: ${{ vars.EPOVEST_PROJECT_ID }}
    label: Deployed ${{ github.ref_name }} to production
    category: technical
```

A complete workflow, recording every successful production deploy:

```yaml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      # ... your own deploy steps ...
      - name: Record the deploy in Epovest
        uses: Epovest/logbook-action@v1
        with:
          api-key: ${{ secrets.EPOVEST_API_KEY }}
          project-id: ${{ vars.EPOVEST_PROJECT_ID }}
          label: Production deploy
```

## Inputs

| Input | Required | Default | What it is |
| --- | --- | --- | --- |
| `api-key` | yes | | An Epovest API key with the `write` scope (`epo_...`). Store it as a repository secret. |
| `project-id` | yes | | The UUID of the Epovest project the entry belongs to. |
| `label` | yes | | Short wording of the action: it is what the annotation shows next to the curves. One line, 160 characters at most. |
| `category` | no | `technical` | One of `content`, `technical`, `translation`, `canon`, `press`, `other`. |
| `notes` | no | the repository, the commit and the run | Free notes, 2000 characters at most. |
| `occurred-at` | no | now | When the action happened: an ISO 8601 date or datetime, read as UTC without an offset. |
| `quest-id` | no | | The quest of the same project this action moves forward. |
| `api-base` | no | `https://api.epovest.com/v1` | Base URL of the API, over https. Only change it if you were told to. |

## Outputs

| Output | What it is |
| --- | --- |
| `entry-id` | The id of the logbook entry. Empty when Epovest could not be reached. |

## Where the key comes from

Create an API key with the `write` scope in your [Epovest account](https://app.epovest.com/account/api-keys),
then store it as a repository secret named `EPOVEST_API_KEY` (`Settings → Secrets and variables →
Actions`). The project id is the UUID in the address of the project's pages, also returned by
`GET /v1/projects`: store it next to the key, as a variable named `EPOVEST_PROJECT_ID`.

## When something goes wrong

Your deploy has already happened when this step runs, so an outage on our side leaves the job green:

- **Epovest cannot be reached**, or answers with an error of its own: the action tries three times,
  then leaves a warning on the run. Nothing is recorded and `entry-id` is empty.
- **Epovest refuses the entry** (a revoked key, a key without the `write` scope, an unknown project),
  or an input is missing or unusable: the step fails and says what to correct. Add
  `continue-on-error: true` to the step if you would rather have that leave the job green too.

A label or notes past their limit are cut, with a warning.

## Recording twice

With `occurred-at`, the same label on the same date is one entry, however many times the workflow
runs. Without it, the same label sent again within ten minutes returns the entry already recorded,
and later than that it is a new entry. If you ship more often than every ten minutes, put something
that changes in the label, such as `Production deploy ${{ github.run_number }}`.

The same label recorded against two quests stays two entries.

## Runners

The action runs on Node.js 24, which every GitHub-hosted runner carries. A self-hosted runner needs
version 2.327.1 or later.

## Reference

- API reference: <https://epovest.com/docs/api.md>
- OpenAPI description: <https://epovest.com/docs/openapi.json>
- MCP server: <https://mcp.epovest.com/mcp>
- SDKs generated from the same description: [npm](https://www.npmjs.com/package/epovest),
  [PyPI](https://pypi.org/project/epovest/),
  [Packagist](https://packagist.org/packages/epovest/epovest-php)

## License

MIT. Epovest is a brand operated by Sels de Rehy, LLC, a limited liability company incorporated in
the State of Delaware, United States.
