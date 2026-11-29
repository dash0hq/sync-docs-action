// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { run } from "./apply-transformations.ts";

// ---------------------------------------------------------------------------
// Filesystem test harness
// ---------------------------------------------------------------------------

let workDir: string;

beforeEach(() => {
	workDir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-docs-test-"));
});

afterEach(() => {
	fs.rmSync(workDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): string {
	const abs = path.join(workDir, relPath);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content);
	return abs;
}

const FIXED_NOW = new Date("2026-04-20T05:00:00.123Z");
const FIXED_TIMESTAMP = "2026-04-20T05:00:00.123Z";

// ---------------------------------------------------------------------------
// run — full pipeline through filesystem
// ---------------------------------------------------------------------------

describe("run", () => {
	it("transforms README.md and writes it to the output directory", () => {
		write("README.md", "# Big Title\n\nHello world.\n");
		const yamlPath = write(
			"transformations.yaml",
			`
common:
  - description: strip top-level heading
    type: replace-regex
    find: "^# [^\\n]*\\n"
    replace: ""
    flags: [multiline]
files:
  - source: README.md
    target: dash0/foo/manage-x-as-code.md
    title: Manage X as Code
    description: Do X the declarative way.
`,
		);
		const outDir = path.join(workDir, "out");

		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });

		const outFile = path.join(outDir, "dash0/foo/manage-x-as-code.md");
		const content = fs.readFileSync(outFile, "utf-8");
		assert.equal(
			content,
			[
				"---",
				"title: Manage X as Code",
				"description: Do X the declarative way.",
				`lastUpdated: ${FIXED_TIMESTAMP}`,
				"---",
				"Hello world.",
				"",
			].join("\n"),
		);
	});

	it("creates nested output directories as needed", () => {
		write("README.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: README.md
    target: a/b/c/deep.md
    title: T
    description: D
`,
		);
		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });
		assert.ok(fs.existsSync(path.join(outDir, "a/b/c/deep.md")));
	});

	it("processes multiple files in order", () => {
		write("README.md", "readme body\n");
		write("docs/one.md", "one body\n");
		write("docs/two.md", "two body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: README.md
    target: overview.md
    title: Overview
    description: The overview.
  - source: docs/one.md
    target: one.md
    title: One
    description: The one.
  - source: docs/two.md
    target: two.md
    title: Two
    description: The two.
`,
		);
		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });
		assert.ok(fs.existsSync(path.join(outDir, "overview.md")));
		assert.ok(fs.existsSync(path.join(outDir, "one.md")));
		assert.ok(fs.existsSync(path.join(outDir, "two.md")));
	});

	it("ignores docs/*.md files that are not declared in files", () => {
		write("docs/covered.md", "body\n");
		write("docs/ignored.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: docs/covered.md
    target: covered.md
    title: T
    description: D
`,
		);
		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });
		assert.ok(fs.existsSync(path.join(outDir, "covered.md")));
		assert.ok(!fs.existsSync(path.join(outDir, "ignored.md")));
	});

	it("propagates errors from a required transformation that matches nothing", () => {
		write("README.md", "just text\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    transformations:
      - type: replace-regex
        find: not-here
        replace: x
`,
		);
		assert.throws(
			() => run(workDir, yamlPath, path.join(workDir, "out"), { now: FIXED_NOW, log: () => {} }),
			/matched nothing/,
		);
	});

	it("uses the injected `now` for the lastUpdated frontmatter field", () => {
		write("README.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`,
		);
		const custom = new Date("2000-01-01T00:00:00.000Z");
		run(workDir, yamlPath, path.join(workDir, "out"), { now: custom, log: () => {} });
		const content = fs.readFileSync(path.join(workDir, "out/out.md"), "utf-8");
		assert.match(content, /^lastUpdated: 2000-01-01T00:00:00\.000Z$/m);
	});

	it("emits log messages for each applied transformation via the log callback", () => {
		write("README.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
common:
  - description: keep-body
    type: prepend
    content: "H\\n"
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    transformations:
      - description: file-specific
        type: prepend
        content: "F\\n"
`,
		);
		const logs: string[] = [];
		run(workDir, yamlPath, path.join(workDir, "out"), {
			now: FIXED_NOW,
			log: (m) => logs.push(m),
		});
		assert.deepEqual(logs, [
			"[README.md] applied (common): keep-body",
			"[README.md] applied: file-specific",
			`[README.md] wrote transformed document to ${path.join(workDir, "out/out.md")}`,
		]);
	});

	it("writes a generated nav.json when the nav block is set", () => {
		write("docs/overview.md", "body\n");
		write("docs/access-control.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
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
    description: D
  - source: docs/access-control.md
    target: dash0/miscellaneous/glossary/access-control.md
    title: Access Control
    description: D
`,
		);
		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });

		const navPath = path.join(outDir, "dash0/miscellaneous/glossary/nav.json");
		const nav = JSON.parse(fs.readFileSync(navPath, "utf-8"));
		assert.deepEqual(nav, {
			order: 74,
			id: "glossary",
			parentPath: "Miscellaneous",
			items: [
				{
					title: "Glossary",
					children: [
						{ title: "About the Glossary", path: "dash0/miscellaneous/glossary/overview.md" },
						{ title: "Access Control", path: "dash0/miscellaneous/glossary/access-control.md" },
					],
				},
			],
		});
	});

	it("does not emit nav.json when the nav block is absent", () => {
		write("README.md", "body\n");
		const yamlPath = write(
			"transformations.yaml",
			`
files:
  - source: README.md
    target: overview.md
    title: T
    description: D
`,
		);
		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });
		assert.ok(!fs.existsSync(path.join(outDir, "nav.json")));
	});
});

// ---------------------------------------------------------------------------
// End-to-end scenario mirroring the otel-cicd-action transformations
// ---------------------------------------------------------------------------

describe("run — end-to-end scenario", () => {
	it("mirrors the otel-cicd-action sync from README to a docs page", () => {
		write(
			"README.md",
			[
				"# Dash0 GitHub Action",
				"",
				"> **📢 Deprecation notice**",
				"> This action was renamed; the old name will redirect.",
				"",
				"This action exports CI/CD workflows to OpenTelemetry.",
				"",
				"See [issues](https://github.com/dash0hq/otel-cicd-action/issues) if you hit a bug.",
				"",
				"Also [config](docs/config.md) covers the details.",
				"",
			].join("\n"),
		);

		const yamlPath = write(
			"transformations.yaml",
			`
common:
  - description: remove deprecation blockquote
    type: replace-regex
    find: '(?s)^>\\s*\\*\\*📢.*?redirect.*?\\n\\n'
    replace: ""
    flags: [multiline, dotall]
    required: false
  - description: strip top-level heading
    type: replace-regex
    find: '^\\#\\s+[^\\n]*\\n'
    replace: ""
    flags: [multiline]

files:
  - source: README.md
    target: dash0/miscellaneous/manage-as-code/manage-cicd-observability-as-code.md
    title: Manage CI/CD Observability as Code
    description: Add OpenTelemetry to your CI/CD pipelines.
    transformations:
      - description: add intro
        type: prepend
        content: |
          This GitHub Action instruments CI/CD pipelines with OpenTelemetry.
      - description: rewrite relative links to absolute GitHub URLs
        type: replace-regex
        find: '\\[([^\\]]+)\\]\\((?!https?://|/)([^)]+)\\)'
        replace: '[\\1](https://github.com/dash0hq/otel-cicd-action/blob/main/\\2)'
        required: false
      - description: update issue references
        type: replace-regex
        find: 'https://github\\.com/dash0hq/otel-cicd-action/issues'
        replace: 'https://github.com/dash0hq/otel-cicd-action/issues (or [contact support](https://www.dash0.com/support))'
        required: false
`,
		);

		const outDir = path.join(workDir, "out");
		run(workDir, yamlPath, outDir, { now: FIXED_NOW, log: () => {} });

		const outFile = path.join(
			outDir,
			"dash0/miscellaneous/manage-as-code/manage-cicd-observability-as-code.md",
		);
		const content = fs.readFileSync(outFile, "utf-8");

		// Frontmatter present.
		assert.match(content, /^---\n/);
		assert.match(content, /^title: Manage CI\/CD Observability as Code$/m);
		assert.match(content, new RegExp(`^lastUpdated: ${FIXED_TIMESTAMP}$`, "m"));

		// Deprecation blockquote gone.
		assert.doesNotMatch(content, /Deprecation notice/);

		// Top-level heading gone.
		assert.doesNotMatch(content, /^# Dash0 GitHub Action/m);

		// Intro added.
		assert.match(content, /This GitHub Action instruments CI\/CD pipelines with OpenTelemetry\./);

		// Issue reference augmented with the support link.
		assert.match(content, /contact support/);

		// Relative link rewritten to absolute GitHub URL, then had docs/ link rewriting apply after.
		// The transformations first make docs/config.md into an absolute URL, so the docs-dir
		// rewrite ignores it (correct behaviour).
		assert.match(
			content,
			/\[config\]\(https:\/\/github\.com\/dash0hq\/otel-cicd-action\/blob\/main\/docs\/config\.md\)/,
		);
	});
});

// ---------------------------------------------------------------------------
// run — coverage check
// ---------------------------------------------------------------------------

describe("run: coverage", () => {
	const COVERED_YAML = `
files:
  - source: README.md
    target: overview.md
    title: Overview
    description: D
  - source: docs/configuration.md
    target: configuration.md
    title: Configuration
    description: D
coverage:
  include:
    - "docs/*.md"
`;

	it("passes when every file matching coverage.include has a files entry", () => {
		write("README.md", "Hello.\n");
		write("docs/configuration.md", "Configure it.\n");
		const yamlPath = write("transformations.yaml", COVERED_YAML);
		const outDir = path.join(workDir, "out");

		run(workDir, yamlPath, outDir, { now: FIXED_NOW });

		assert.ok(fs.existsSync(path.join(outDir, "configuration.md")));
	});

	it("fails before writing anything when a matching file has no files entry", () => {
		write("README.md", "Hello.\n");
		write("docs/configuration.md", "Configure it.\n");
		write("docs/troubleshooting.md", "New page nobody mapped.\n");
		const yamlPath = write("transformations.yaml", COVERED_YAML);
		const outDir = path.join(workDir, "out");

		assert.throws(
			() => run(workDir, yamlPath, outDir, { now: FIXED_NOW }),
			/coverage check failed[^]*docs\/troubleshooting\.md/,
		);
		assert.ok(!fs.existsSync(outDir), "output directory must not be created on coverage failure");
	});

	it("allows a matching file to be excluded via coverage.ignore", () => {
		write("README.md", "Hello.\n");
		write("docs/configuration.md", "Configure it.\n");
		write("docs/internal-notes.md", "Not for the website.\n");
		const yamlPath = write(
			"transformations.yaml",
			COVERED_YAML + "  ignore:\n    - docs/internal-notes.md\n",
		);
		const outDir = path.join(workDir, "out");

		run(workDir, yamlPath, outDir, { now: FIXED_NOW });

		assert.ok(!fs.existsSync(path.join(outDir, "internal-notes.md")));
	});

	it("lists every unmapped file in the error message", () => {
		write("README.md", "Hello.\n");
		write("docs/configuration.md", "Configure it.\n");
		write("docs/one.md", "1\n");
		write("docs/two.md", "2\n");
		const yamlPath = write("transformations.yaml", COVERED_YAML);
		const outDir = path.join(workDir, "out");

		assert.throws(
			() => run(workDir, yamlPath, outDir, { now: FIXED_NOW }),
			/docs\/one\.md[^]*docs\/two\.md/,
		);
	});
});

// ---------------------------------------------------------------------------
// run — assets
// ---------------------------------------------------------------------------

describe("run: assets", () => {
	// Mirrors dash0-packages: the source root sits two levels below the repository root, and the
	// assets live outside it.
	const SOURCE_ROOT = "packaging/common";
	const PAGE = `
files:
  - source: README.md
    target: pages/overview.md
    title: Overview
    description: D
`;

	function setUpRepository(readme = "Hello.\n"): string {
		fs.mkdirSync(path.join(workDir, ".git"));
		write(`${SOURCE_ROOT}/README.md`, readme);
		return path.join(workDir, SOURCE_ROOT);
	}

	function runWith(sourceRoot: string, yaml: string, log: (m: string) => void = () => {}): string {
		const yamlPath = write("transformations.yaml", yaml);
		const outDir = path.join(workDir, "out");
		run(sourceRoot, yamlPath, outDir, { now: FIXED_NOW, log });
		return outDir;
	}

	it("copies a file from outside the source root byte for byte", () => {
		const sourceRoot = setUpRepository("![Diagram](./assets/diagram.svg?w=1400&h=330)\n");
		const bytes = Buffer.from([0x3c, 0x73, 0x76, 0x67, 0x00, 0xff, 0x0d, 0x0a, 0x2d, 0x2d, 0x2d]);
		fs.mkdirSync(path.join(workDir, "assets"));
		fs.writeFileSync(path.join(workDir, "assets/diagram.svg"), bytes);

		const logs: string[] = [];
		const outDir = runWith(
			sourceRoot,
			PAGE +
				"assets:\n  - source: ../../assets/diagram.svg\n    target: pages/assets/diagram.svg\n",
			(m) => logs.push(m),
		);

		const copied = path.join(outDir, "pages/assets/diagram.svg");
		assert.deepEqual(fs.readFileSync(copied), bytes);
		assert.ok(logs.includes(`[../../assets/diagram.svg] copied asset to ${copied}`));
	});

	it("copies every file of a directory source, keeping the layout", () => {
		const sourceRoot = setUpRepository();
		write(`${SOURCE_ROOT}/images/a.png`, "a");
		write(`${SOURCE_ROOT}/images/nested/b.png`, "b");

		const outDir = runWith(
			sourceRoot,
			PAGE + "assets:\n  - source: images\n    target: pages/img\n",
		);

		assert.equal(fs.readFileSync(path.join(outDir, "pages/img/a.png"), "utf-8"), "a");
		assert.equal(fs.readFileSync(path.join(outDir, "pages/img/nested/b.png"), "utf-8"), "b");
	});

	it("follows a symlink inside the repository", () => {
		const sourceRoot = setUpRepository();
		write("assets/real.png", "real");
		fs.symlinkSync(path.join(workDir, "assets/real.png"), path.join(sourceRoot, "link.png"));

		const outDir = runWith(sourceRoot, PAGE + "assets:\n  - source: link.png\n    target: p.png\n");

		assert.equal(fs.readFileSync(path.join(outDir, "p.png"), "utf-8"), "real");
	});

	it("fails before writing anything when a source does not exist", () => {
		const sourceRoot = setUpRepository();
		assert.throws(
			() => runWith(sourceRoot, PAGE + "assets:\n  - source: missing.png\n    target: m.png\n"),
			/assets\[0\]: source missing\.png does not exist/,
		);
		assert.ok(!fs.existsSync(path.join(workDir, "out")));
	});

	it("fails when a source resolves outside the source repository", () => {
		fs.mkdirSync(path.join(workDir, "repo/.git"), { recursive: true });
		write("repo/README.md", "Hello.\n");
		write("outside.png", "secret");
		assert.throws(
			() =>
				runWith(
					path.join(workDir, "repo"),
					PAGE + "assets:\n  - source: ../outside.png\n    target: o.png\n",
				),
			/assets\[0\]: source \.\.\/outside\.png resolves to .*outside\.png, which is outside the source repository/,
		);
	});

	it("fails when a symlink in a directory source escapes the repository", () => {
		fs.mkdirSync(path.join(workDir, "repo/.git"), { recursive: true });
		write("repo/README.md", "Hello.\n");
		write("repo/images/ok.png", "ok");
		write("outside.png", "secret");
		fs.symlinkSync(path.join(workDir, "outside.png"), path.join(workDir, "repo/images/evil.png"));
		assert.throws(
			() =>
				runWith(
					path.join(workDir, "repo"),
					PAGE + "assets:\n  - source: images\n    target: img\n",
				),
			/assets\[0\]: source images resolves to .*outside\.png, which is outside the source repository/,
		);
	});

	it("uses the source root as the boundary when no repository is found", () => {
		write("root/README.md", "Hello.\n");
		write("sibling.png", "x");
		assert.throws(
			() =>
				runWith(
					path.join(workDir, "root"),
					PAGE + "assets:\n  - source: ../sibling.png\n    target: s.png\n",
				),
			/outside the source repository at .*root/,
		);
	});

	it("fails on an empty directory source", () => {
		const sourceRoot = setUpRepository();
		fs.mkdirSync(path.join(sourceRoot, "empty"));
		assert.throws(
			() => runWith(sourceRoot, PAGE + "assets:\n  - source: empty\n    target: e\n"),
			/assets\[0\]: source directory empty contains no files/,
		);
	});

	it("fails on a symlinked directory inside a directory source", () => {
		const sourceRoot = setUpRepository();
		write(`${SOURCE_ROOT}/images/a.png`, "a");
		write("other/b.png", "b");
		fs.symlinkSync(path.join(workDir, "other"), path.join(sourceRoot, "images/linked"));
		assert.throws(
			() => runWith(sourceRoot, PAGE + "assets:\n  - source: images\n    target: img\n"),
			/symlinked directories are not supported/,
		);
	});

	it("fails when an asset would overwrite a page", () => {
		const sourceRoot = setUpRepository();
		write(`${SOURCE_ROOT}/overview.md`, "x");
		assert.throws(
			() =>
				runWith(
					sourceRoot,
					PAGE + "assets:\n  - source: overview.md\n    target: pages/./overview.md\n",
				),
			/asset overview\.md and files entry README\.md both write pages\/overview\.md/,
		);
	});

	it("fails when two assets write the same file", () => {
		const sourceRoot = setUpRepository();
		write(`${SOURCE_ROOT}/a.png`, "a");
		write(`${SOURCE_ROOT}/images/a.png`, "b");
		assert.throws(
			() =>
				runWith(
					sourceRoot,
					PAGE +
						"assets:\n" +
						"  - source: a.png\n    target: img/a.png\n" +
						"  - source: images\n    target: img\n",
				),
			/asset images and asset a\.png both write img\/a\.png/,
		);
	});

	it("fails when a page links to an image that no asset ships", () => {
		const sourceRoot = setUpRepository(
			"![Missing](./missing.png)\n\n![Fine](https://example.com/x.png)\n",
		);
		assert.throws(
			() => runWith(sourceRoot, PAGE),
			/image check failed[^]*\[README\.md\] \.\/missing\.png \(resolves to pages\/missing\.png\)/,
		);
	});

	it("checks image links after the transformations have rewritten them", () => {
		const sourceRoot = setUpRepository("![Diagram](../../assets/diagram.svg)\n");
		write("assets/diagram.svg", "<svg/>");
		const outDir = runWith(
			sourceRoot,
			`
files:
  - source: README.md
    target: pages/overview.md
    title: Overview
    description: D
    transformations:
      - type: replace-regex
        find: '\\]\\(\\.\\./\\.\\./assets/'
        replace: '](./assets/'
assets:
  - source: ../../assets/diagram.svg
    target: pages/assets/diagram.svg
`,
		);
		assert.match(
			fs.readFileSync(path.join(outDir, "pages/overview.md"), "utf-8"),
			/!\[Diagram\]\(\.\/assets\/diagram\.svg\)/,
		);
		assert.ok(fs.existsSync(path.join(outDir, "pages/assets/diagram.svg")));
	});
});
