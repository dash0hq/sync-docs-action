# Transformation engine

`@dash0hq/transformation-engine` applies transformations declared in a source repo's `transformations.yaml` to its documentation files and writes the results to an output directory.
The composite action invokes it via `node packages/transformation-engine/src/apply-transformations.ts …`.

## Modules

- `src/transformations.ts` — **pure logic**, no I/O.
  Types, config parsing, individual transformation application, link rewrites, frontmatter generation, and the full per-file pipeline (`transformContent`).
  Every function is testable in isolation without touching the filesystem.
- `src/apply-transformations.ts` — **CLI + I/O**.
  Parses `argv`, reads the YAML, walks the source tree, invokes `transformContent`, writes the outputs, copies the declared assets, and (when configured) writes a generated `nav.json`.

The split matters: it lets the pipeline be exercised end-to-end from tests without a filesystem, and it keeps I/O concerns in one place.

## `transformations.yaml` schema

Top-level shape:

```yaml
common:
  - <transformation>
  - <transformation>
files:
  - source: README.md
    target: dash0/miscellaneous/manage-as-code/manage-foo-as-code.md
    title: Manage Foo as Code
    description: One-line frontmatter description.
    transformations:
      - <transformation>
coverage:
  include:
    - "docs/*.md"
  ignore:
    - docs/internal-notes.md
assets:
  - source: docs/images/architecture.svg
    target: dash0/miscellaneous/manage-as-code/images/architecture.svg
```

- `common` — optional list applied to every file, in order, before file-specific ones.
- `files` — required non-empty list. Each entry declares one output page.
  `source` is relative to the source root; `target` is relative to `target-directory` in the docs repo.
  `files` is the opt-in list: any file in the source repo that is not declared here is ignored by the sync (unless a `coverage` block makes that an error — see below).
- `title`, `description` — rendered into the emitted frontmatter.
- `tags` (per file) — optional list of tags rendered into the emitted frontmatter.
  Values are passed through as-is; the target site owns the tag vocabulary.
  Declare tags here instead of adding them to the synced pages in the target repository, where the next sync would overwrite them.
- `navTitle` (per file) — optional label for the file's entry in the generated `nav.json`.
  Defaults to `title`.
  Use it when the sidebar label should be shorter than the page title.
- `transformations` (per file) — optional list applied after `common`, in order.
- `coverage` — optional.
  When present, the run fails (before any transformation) if a file matching one of the `include` globs (resolved relative to the source root) neither appears as a `files[].source` nor is listed under `ignore`.
  Use it so a newly added docs page breaks CI instead of being silently skipped; `ignore` is the explicit, reviewable way to exclude a page from the sync.
  Without a `coverage` block, `files:` is pure opt-in and undeclared files are ignored without notice.
- `assets` — optional list of images and other files copied unchanged next to the pages.
  See [Assets](#assets) below.

### Transformation types

| Type            | Purpose                                                                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prepend`       | Insert `content` at the start of the document. Placeholder substitution applies.                                                                                                                                                                                                                                          |
| `replace-regex` | Replace matches of the regex `find` with `replace`. Optional `flags`: `multiline`, `dotall`, `ignorecase`. Backreferences use Python style (`\1`); leading inline flags (`(?s)`, `(?im)`) are lifted into the compiled regex. Python-style compatibility exists to preserve prior `transformations.yaml` files unchanged. |
| `remove-line`   | Remove the whole line containing the literal `line` marker. Collapses resulting runs of blank lines to one.                                                                                                                                                                                                               |

**Every `replace-regex` and `remove-line` must match at least once by default.**
Zero matches fails the run — guards against source docs drifting away from the transformations file (silently reducing a rule to a no-op).
Set `required: false` on an entry to allow zero matches.

### Placeholders

`prepend.content` and `replace-regex.replace` may reference `$timestamp`, expanded to the current UTC time (computed once per run so every occurrence renders identically).

## Automatic link rewrites

After the declared transformations run, the pipeline applies three rewrites in this order:

1. `](README.md#anchor)` → `](overview#anchor)` (relative links pointing at the renamed README).
2. `](docs/foo.md#anchor)` → `](foo#anchor)` (relative links into the source `docs/` directory).
3. `](configuration.md)` → `](configuration)` (drop `.md` from same-directory sibling links).

Only **relative** links are affected.
Absolute URLs (`https://…`) are untouched.
These rewrites exist because the website serves docs pages under extensionless URLs and because the README typically becomes an `overview` page.

## Assets

The optional top-level `assets` block declares files that the pages need but that are not pages themselves, such as images and diagrams.
The engine copies each one byte for byte into the output directory.
It applies no transformations, link rewrites, or frontmatter to them.

```yaml
assets:
  - source: ../../assets/package-relations.svg
    target: linux-packages/assets/package-relations.svg
  - source: docs/images
    target: linux-packages/images
```

Fields:

- `source` — a file or a directory, relative to the source root like `files[].source`.
  Unlike `files[].source`, it may point outside the source root, for example when everything under the source root is packaged and the images are kept elsewhere.
  It must stay inside the source repository's checkout: the closest ancestor of the source root that contains a `.git` entry.
  Without such an ancestor, the source root itself is the boundary.
  Symlinks are resolved before the check, so a symlink cannot smuggle a file in from outside the checkout.
- `target` — relative to `target-directory`, like `files[].target`.
  It must not be absolute and must not climb above `target-directory` with `..`.
  For a directory source, `target` is the directory the files are copied into.

A directory source copies every file below it and keeps the layout of its subdirectories.
A symlink to a file inside the checkout is followed.
A symlinked subdirectory or an empty directory fails the run.

The engine resolves and checks every asset before it transforms any page, so the following errors fail dry runs too:

- A `source` that does not exist.
- A `source` that resolves outside the source repository.
- A file that two outputs write: two assets, or an asset and a page or the `nav.json`.

### Image link check

After the transformations, the engine checks every image in every page.
The check always runs, whether or not `transformations.yaml` declares an `assets` block.
It looks at Markdown images (`![alt](path)`) and HTML `<img src="path">` tags.
It skips images inside code spans and fenced code blocks.
It resolves each relative link against the page's `target` directory and ignores any query or fragment, so `./assets/diagram.svg?w=1400&h=330` on `linux-packages/overview.md` resolves to `linux-packages/assets/diagram.svg`.
If no asset copies a file to that path, the run fails and lists every such link with the path it resolves to.

The check only covers relative links.
Absolute URLs (`https://…`), root-relative paths (`/images/…`), and `data:` URIs are skipped, because the target site resolves them without the sync.
To link to an image that already exists in the target repository, use a root-relative path.

The engine does not rewrite image links to follow the assets.
The source page usually links to the image where it sits in the source repository (`../../assets/diagram.svg`), so add a `replace-regex` transformation that points the link at the asset's target relative to the page (`./assets/diagram.svg`).
The check runs on the transformed page, so it confirms that the rewritten link matches a declared asset.

## Frontmatter

`prependFrontmatter` produces:

```markdown
---
title: <title>
description: <description>
lastUpdated: <ISO 8601 UTC timestamp>
tags: # only when the file entry declares `tags`
  - <tag>
---
```

Values are serialised through the `yaml` library's `stringify` (with `lineWidth: 0`), so titles containing colons, `#`, `?`, `-`, embedded newlines, or double quotes are quoted or block-scalared correctly.
This behavior is covered by round-trip tests: emit → parse → assert equality with the input.

## Nav.json generation

Add an optional top-level `nav` block to `transformations.yaml` to generate a `nav.json` alongside the synced pages:

```yaml
nav:
  target: dash0/miscellaneous/glossary/nav.json
  order: 74
  id: glossary
  parentPath: Miscellaneous
  title: Glossary
files:
  - source: docs/overview.md
    target: dash0/miscellaneous/glossary/overview.md
    title: About the Glossary
    description: One-line frontmatter description.
```

Fields:

- `target` — output path for the nav.json, relative to `target-directory` in the target repo.
- `order` — number used by `dash0-website` to sort sections.
- `id` — stable identifier for the section (matches `dash0-website`'s existing nav.json convention).
- `parentPath` — optional; parent section title shown in the nav breadcrumb.
- `title` — optional; the section title rendered as `items[0].title`.
  When omitted, the entries are emitted directly as `items` without a wrapping group (see [Attaching to a placeholder](#attaching-to-a-placeholder) below).
- `pathPrefix` — optional; prepended (with a `/`) to every entry's `path`.
  Must not start or end with `/`.
- `groupTitles` — optional map from directory slug to display title, used when the file targets nest below the common prefix (see [Nested groups](#nested-groups) below).

When `title` is set, the generator emits a single group under `items[0]` whose `children` reflect the on-disk hierarchy of the `target` paths.
Without `title`, that same list of entries becomes `items` itself.
Each leaf is a `{ title, path }` entry, in the order the files are declared.
Its `title` comes from the file's `navTitle`, falling back to `title`.
Its `path` is the file's `target`, prefixed with `pathPrefix` when set.

`dash0-website` resolves `path` against its docs content root, but `target` is relative to `target-directory`.
When the caller's `target-directory` is the content root, the two agree and `pathPrefix` is unnecessary.
When `target-directory` points below the content root (for example at `…/content/dash0/monitoring/kubernetes`), set `pathPrefix` to the missing segments (`dash0/monitoring/kubernetes`).

For a flat sync (every file lands in the same directory), this produces the same shape used across `dash0-website` (`items[0]` with a `title` and a `children` list of `{ title, path }` leaves).

### Nested groups

When some files sit in a subdirectory below the common directory prefix of every `target`, those subdirectories become **group** nodes in the emitted tree.
The engine walks each file's `target`, strips the longest directory prefix shared by every file, and inserts the remaining path segments as nested `{ title, children }` groups.

Given, for example:

```yaml
nav:
  target: dash0-cli/nav.json
  order: 72.6
  id: dash0-cli
  parentPath: Tooling
  title: Dash0 CLI
  groupTitles:
    github-actions: GitHub Actions

files:
  - source: docs/about.md
    target: miscellaneous/tooling/dash0-cli/about.md
    title: About the Dash0 CLI
    description: ...
  - source: docs/commands.md
    target: miscellaneous/tooling/dash0-cli/commands.md
    title: Command Reference
    description: ...
  - source: .github/actions/setup/README.md
    target: miscellaneous/tooling/dash0-cli/github-actions/setup.md
    title: Setup Dash0 CLI
    description: ...
  - source: .github/actions/send-log-event/README.md
    target: miscellaneous/tooling/dash0-cli/github-actions/send-log-event.md
    title: Send log event
    description: ...
```

The common prefix is `miscellaneous/tooling/dash0-cli`, so the first two files land as top-level leaves and the last two are grouped under a `"GitHub Actions"` node (title looked up in `groupTitles`; slugs not listed there fall back to using the slug itself).
Nesting can go arbitrarily deep — every additional directory segment produces another group level.
Groups are inserted at the position of the first file that references them; a later file reusing the same subdirectory joins the existing group instead of opening a new one.

### Attaching to a placeholder

`dash0-website` merges a fragment by appending its `items` to the children of the item whose title equals `parentPath`.
Appending means a generated group always lands after every sibling the parent already has.
To place synced entries in the middle of a hand-maintained list, the parent fragment declares a title-only placeholder item at the desired position.
The synced fragment then omits `title`, sets `parentPath` to the placeholder's exact title, and uses an `order` higher than the parent fragment's so the placeholder exists when the fragment is merged:

```yaml
nav:
  target: dash0-operator/nav.json
  order: 52.5
  id: monitoring-kubernetes-dash0-operator
  parentPath: Dash0 Operator for Kubernetes
  pathPrefix: dash0/monitoring/kubernetes
```

## Extension points

Adding a new transformation type:

1. Add the type shape to the `Transformation` union in `transformations.ts`.
2. Extend `validateTransformation` to parse it.
3. Handle it in `applyTransformation`'s `switch`.
4. Add tests: happy path, required-match failure (if applicable), and any edge cases.
5. Document the type in @docs/transformation-engine.md (this file).

Do not add engine features that only exist to serve a single caller.
The engine is shared across every source repo; per-caller behaviour belongs in that caller's `transformations.yaml`.
