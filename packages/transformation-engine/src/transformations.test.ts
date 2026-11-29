// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { parse as parseYaml } from "yaml";

import {
	applyTransformation,
	applyTransformations,
	buildPlaceholders,
	compileRegex,
	describeTransformation,
	expandTemplate,
	findUndeclaredImageLinks,
	findUnmappedDocs,
	generateNav,
	parseConfig,
	prependFrontmatter,
	removeLine,
	rewriteDocsDirLinks,
	rewriteIntraDocsLinks,
	rewriteReadmeLinks,
	substitutePlaceholders,
	transformContent,
	type FileEntry,
	type NavConfig,
	type Placeholders,
	type RemoveLineTransformation,
	type Transformation,
} from "./transformations.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FIXED_TIMESTAMP = "2026-04-20T05:00:00.123Z";
const PLACEHOLDERS: Placeholders = { $timestamp: FIXED_TIMESTAMP };

function fileEntry(overrides: Partial<FileEntry> = {}): FileEntry {
	return {
		source: "README.md",
		target: "path/to/output.md",
		title: "Test Title",
		description: "Test description.",
		transformations: [],
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// buildPlaceholders / substitutePlaceholders
// ---------------------------------------------------------------------------

describe("buildPlaceholders", () => {
	it("uses toISOString formatting for the given Date", () => {
		const now = new Date("2026-01-02T03:04:05.678Z");
		const p = buildPlaceholders(now);
		assert.equal(p.$timestamp, "2026-01-02T03:04:05.678Z");
	});

	it("defaults to the current time when no Date is provided", () => {
		const before = Date.now();
		const p = buildPlaceholders();
		const after = Date.now();
		const parsed = Date.parse(p.$timestamp);
		assert.ok(parsed >= before && parsed <= after, `timestamp ${p.$timestamp} out of range`);
	});
});

describe("substitutePlaceholders", () => {
	it("replaces every occurrence of every key with its literal value", () => {
		const out = substitutePlaceholders("A $timestamp B $timestamp C", PLACEHOLDERS);
		assert.equal(out, `A ${FIXED_TIMESTAMP} B ${FIXED_TIMESTAMP} C`);
	});

	it("treats placeholder keys as literal strings (no regex specials)", () => {
		const p: Placeholders = { $timestamp: FIXED_TIMESTAMP, "$foo.bar": "OK" };
		assert.equal(substitutePlaceholders("x$foo.bary", p), "xOKy");
	});

	it("returns the input unchanged when no placeholders match", () => {
		assert.equal(substitutePlaceholders("nothing here", PLACEHOLDERS), "nothing here");
	});
});

// ---------------------------------------------------------------------------
// compileRegex
// ---------------------------------------------------------------------------

describe("compileRegex", () => {
	it("always sets the global flag so replace-all semantics match Python's re.sub", () => {
		const r = compileRegex("a");
		assert.ok(r.flags.includes("g"));
	});

	it("maps declared long flag names to JS single-letter flags", () => {
		const r = compileRegex("^foo$", ["multiline", "ignorecase"]);
		assert.ok(r.flags.includes("m"));
		assert.ok(r.flags.includes("i"));
	});

	it("supports dotall", () => {
		const r = compileRegex("a.b", ["dotall"]);
		assert.equal(r.test("a\nb"), true);
	});

	it("throws on unknown flag names", () => {
		assert.throws(() => compileRegex("x", ["nope"]), /unknown regex flag "nope"/);
	});

	it("lifts leading inline flags like (?s) into the RegExp flags", () => {
		const r = compileRegex("(?s)a.b");
		assert.equal(r.test("a\nb"), true);
	});

	it("lifts combined inline flags", () => {
		const r = compileRegex("(?ims)^foo.bar$");
		assert.ok(r.flags.includes("m"));
		assert.ok(r.flags.includes("s"));
		assert.ok(r.flags.includes("i"));
	});

	it("does not strip inline groups that aren't a leading recognised flag block", () => {
		// `(?:...)` is a non-capturing group, not an inline flag block.
		const r = compileRegex("(?:foo)bar");
		assert.equal(r.test("foobar"), true);
	});

	it("rejects the verbose flag (?x)", () => {
		assert.throws(() => compileRegex("(?x)a\n b"), /verbose regex flag/);
	});

	it("deduplicates flags added from both inline and declared sources", () => {
		const r = compileRegex("(?s)a.b", ["dotall"]);
		// Only one `s`.
		const sCount = [...r.flags].filter((c) => c === "s").length;
		assert.equal(sCount, 1);
	});
});

// ---------------------------------------------------------------------------
// expandTemplate
// ---------------------------------------------------------------------------

describe("expandTemplate", () => {
	it("expands \\1 .. \\9 to the corresponding capture group", () => {
		assert.equal(
			expandTemplate("[\\1](url/\\2)", "[label](url)", ["label", "url"]),
			"[label](url/url)",
		);
	});

	it("expands \\0 to the whole match", () => {
		assert.equal(expandTemplate("[\\0]", "hello", []), "[hello]");
	});

	it("treats missing groups as empty strings", () => {
		assert.equal(expandTemplate("[\\1][\\2]", "match", ["only"]), "[only][]");
	});

	it("treats \\\\ as a literal backslash", () => {
		assert.equal(expandTemplate("path\\\\here", "match", []), "path\\here");
	});

	it("passes through non-backreference escapes", () => {
		assert.equal(expandTemplate("\\a", "match", []), "\\a");
	});

	it("does not touch $ characters (they are only special in JS's replace, not in our template)", () => {
		assert.equal(expandTemplate("price is $5", "m", []), "price is $5");
	});
});

// ---------------------------------------------------------------------------
// applyTransformation — prepend
// ---------------------------------------------------------------------------

describe("applyTransformation: prepend", () => {
	it("prepends the given content to the document", () => {
		const t: Transformation = { type: "prepend", content: "HEAD\n" };
		assert.equal(applyTransformation("body", t, 1, PLACEHOLDERS), "HEAD\nbody");
	});

	it("substitutes placeholders inside the prepended content", () => {
		const t: Transformation = { type: "prepend", content: "at $timestamp\n" };
		assert.equal(applyTransformation("x", t, 1, PLACEHOLDERS), `at ${FIXED_TIMESTAMP}\nx`);
	});
});

// ---------------------------------------------------------------------------
// applyTransformation — replace-regex
// ---------------------------------------------------------------------------

describe("applyTransformation: replace-regex", () => {
	it("replaces every match by default", () => {
		const t: Transformation = { type: "replace-regex", find: "a", replace: "b" };
		assert.equal(applyTransformation("banana", t, 1, PLACEHOLDERS), "bbnbnb");
	});

	it("supports Python-style backreferences in the replacement", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "\\[([^\\]]+)\\]\\((?!https?://|/)([^)]+)\\)",
			replace: "[\\1](https://github.com/example/repo/blob/main/\\2)",
			required: false,
		};
		const input = "See [docs](docs/foo.md) and [external](https://example.com).";
		const out = applyTransformation(input, t, 1, PLACEHOLDERS);
		assert.equal(
			out,
			"See [docs](https://github.com/example/repo/blob/main/docs/foo.md) and [external](https://example.com).",
		);
	});

	it("substitutes placeholders in the replacement before regex expansion", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "TS",
			replace: "$timestamp",
		};
		assert.equal(applyTransformation("TS", t, 1, PLACEHOLDERS), FIXED_TIMESTAMP);
	});

	it("supports the multiline flag", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "^X",
			replace: "Y",
			flags: ["multiline"],
		};
		assert.equal(applyTransformation("X\nX\nX", t, 1, PLACEHOLDERS), "Y\nY\nY");
	});

	it("supports the dotall flag", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "a.c",
			replace: "Z",
			flags: ["dotall"],
		};
		assert.equal(applyTransformation("a\nc", t, 1, PLACEHOLDERS), "Z");
	});

	it("supports the ignorecase flag", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "hello",
			replace: "hi",
			flags: ["ignorecase"],
		};
		assert.equal(applyTransformation("Hello HELLO hello", t, 1, PLACEHOLDERS), "hi hi hi");
	});

	it("throws when a required transformation matches nothing", () => {
		const t: Transformation = { type: "replace-regex", find: "zzz", replace: "yyy" };
		assert.throws(() => applyTransformation("abc", t, 1, PLACEHOLDERS), /matched nothing/);
	});

	it("returns input unchanged when a non-required transformation matches nothing", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "zzz",
			replace: "yyy",
			required: false,
		};
		assert.equal(applyTransformation("abc", t, 1, PLACEHOLDERS), "abc");
	});

	it("includes the description in required-match errors", () => {
		const t: Transformation = {
			type: "replace-regex",
			find: "zzz",
			replace: "yyy",
			description: "strip zzz",
		};
		assert.throws(() => applyTransformation("abc", t, 1, PLACEHOLDERS), /strip zzz/);
	});
});

// ---------------------------------------------------------------------------
// applyTransformation — remove-line & removeLine
// ---------------------------------------------------------------------------

describe("applyTransformation: remove-line", () => {
	it("removes the whole line containing the literal marker", () => {
		const t: Transformation = { type: "remove-line", line: "REMOVE" };
		const input = "keep 1\nprefix REMOVE suffix\nkeep 2\n";
		assert.equal(applyTransformation(input, t, 1, PLACEHOLDERS), "keep 1\nkeep 2\n");
	});

	it("collapses resulting runs of blank lines to a single blank line", () => {
		const t: RemoveLineTransformation = { type: "remove-line", line: "GONE" };
		const input = "before\n\nGONE\n\nafter";
		assert.equal(removeLine(input, t, "d"), "before\n\nafter");
	});

	it("removes only the first occurrence", () => {
		const t: Transformation = { type: "remove-line", line: "MARK" };
		const input = "MARK\nsomething\nMARK\n";
		assert.equal(applyTransformation(input, t, 1, PLACEHOLDERS), "something\nMARK\n");
	});

	it("removes the last line when it has no trailing newline", () => {
		const t: Transformation = { type: "remove-line", line: "tail" };
		assert.equal(applyTransformation("head\ntail", t, 1, PLACEHOLDERS), "head\n");
	});

	it("throws when a required marker is not found", () => {
		const t: Transformation = {
			type: "remove-line",
			line: "not-there",
			description: "strip banner",
		};
		assert.throws(() => applyTransformation("abc", t, 1, PLACEHOLDERS), /strip banner/);
	});

	it("returns input unchanged when a non-required marker is not found", () => {
		const t: Transformation = {
			type: "remove-line",
			line: "missing",
			required: false,
		};
		assert.equal(applyTransformation("abc", t, 1, PLACEHOLDERS), "abc");
	});
});

// ---------------------------------------------------------------------------
// applyTransformations (sequence)
// ---------------------------------------------------------------------------

describe("applyTransformations", () => {
	it("applies transformations left-to-right", () => {
		const list: Transformation[] = [
			{ type: "replace-regex", find: "a", replace: "b" },
			{ type: "replace-regex", find: "b", replace: "c" },
		];
		assert.equal(applyTransformations("aaa", list, PLACEHOLDERS), "ccc");
	});

	it("returns input unchanged when list is empty", () => {
		assert.equal(applyTransformations("x", [], PLACEHOLDERS), "x");
	});
});

// ---------------------------------------------------------------------------
// describeTransformation
// ---------------------------------------------------------------------------

describe("describeTransformation", () => {
	it("returns the declared description when present", () => {
		const t: Transformation = { type: "prepend", content: "x", description: "add header" };
		assert.equal(describeTransformation(t, 3), "add header");
	});

	it("falls back to a positional label when description is missing", () => {
		const t: Transformation = { type: "prepend", content: "x" };
		assert.equal(describeTransformation(t, 3), "transformation #3");
	});
});

// ---------------------------------------------------------------------------
// Link rewrites
// ---------------------------------------------------------------------------

describe("rewriteReadmeLinks", () => {
	it("rewrites ./README.md, ../README.md, and README.md", () => {
		const input = "[a](README.md) [b](./README.md) [c](../README.md)";
		assert.equal(rewriteReadmeLinks(input), "[a](overview) [b](overview) [c](overview)");
	});

	it("preserves anchors and queries", () => {
		assert.equal(
			rewriteReadmeLinks("[a](../README.md#supported-runtimes)"),
			"[a](overview#supported-runtimes)",
		);
		assert.equal(rewriteReadmeLinks("[a](README.md?foo=1)"), "[a](overview?foo=1)");
	});

	it("does not touch absolute URLs that happen to end in README.md", () => {
		const input = "[a](https://github.com/example/repo/blob/main/README.md)";
		assert.equal(rewriteReadmeLinks(input), input);
	});
});

describe("rewriteDocsDirLinks", () => {
	it("rewrites docs/foo.md and ./docs/foo.md to foo", () => {
		const input = "[a](docs/foo.md) [b](./docs/bar.md)";
		assert.equal(rewriteDocsDirLinks(input), "[a](foo) [b](bar)");
	});

	it("preserves nested paths under docs/", () => {
		assert.equal(rewriteDocsDirLinks("[a](docs/sub/thing.md#x)"), "[a](sub/thing#x)");
	});

	it("handles docs/ links without an .md suffix", () => {
		assert.equal(rewriteDocsDirLinks("[a](docs/foo)"), "[a](foo)");
	});

	it("does not touch absolute URLs containing docs/", () => {
		const input = "[k8s](https://kubernetes.io/docs/reference)";
		assert.equal(rewriteDocsDirLinks(input), input);
	});
});

describe("rewriteIntraDocsLinks", () => {
	it("drops the .md suffix from same-directory links", () => {
		assert.equal(rewriteIntraDocsLinks("[a](configuration.md)"), "[a](configuration)");
	});

	it("preserves the ./ prefix and any anchor", () => {
		assert.equal(
			rewriteIntraDocsLinks("[a](./configuration.md#enable)"),
			"[a](./configuration#enable)",
		);
	});

	it("does not touch links with a path (../ or docs/…)", () => {
		assert.equal(rewriteIntraDocsLinks("[a](../foo.md)"), "[a](../foo.md)");
		assert.equal(rewriteIntraDocsLinks("[a](docs/foo.md)"), "[a](docs/foo.md)");
	});

	it("does not touch absolute URLs", () => {
		const input = "[a](https://example.com/thing.md)";
		assert.equal(rewriteIntraDocsLinks(input), input);
	});
});

// ---------------------------------------------------------------------------
// prependFrontmatter
// ---------------------------------------------------------------------------

describe("prependFrontmatter", () => {
	// Extract the frontmatter block from a rendered document so tests can parse it back with the
	// same YAML engine `gray-matter` uses on the website (yaml v2).
	function extractFrontmatter(rendered: string): Record<string, unknown> {
		const match = rendered.match(/^---\n([\s\S]*?)\n---\n/);
		assert.ok(match, `no frontmatter block found in:\n${rendered}`);
		return parseYaml(match[1]!) as Record<string, unknown>;
	}

	it("produces the expected block with title, description, and lastUpdated", () => {
		const out = prependFrontmatter("body", fileEntry(), PLACEHOLDERS);
		assert.equal(
			out,
			`---\ntitle: Test Title\ndescription: Test description.\nlastUpdated: ${FIXED_TIMESTAMP}\n---\nbody`,
		);
	});

	it("omits tags when the file entry does not declare them", () => {
		const out = prependFrontmatter("body", fileEntry(), PLACEHOLDERS);
		assert.ok(!("tags" in extractFrontmatter(out)));
	});

	it("emits declared tags as a YAML list after lastUpdated", () => {
		const entry = fileEntry({ tags: ["real-user-monitoring", "web"] });
		const out = prependFrontmatter("body", entry, PLACEHOLDERS);
		assert.equal(
			out,
			`---\ntitle: Test Title\ndescription: Test description.\nlastUpdated: ${FIXED_TIMESTAMP}\ntags:\n  - real-user-monitoring\n  - web\n---\nbody`,
		);
	});

	it("drops leading blank lines from the content before attaching the frontmatter", () => {
		const out = prependFrontmatter("\n\n\nHello", fileEntry(), PLACEHOLDERS);
		assert.ok(out.endsWith("---\nHello"));
	});

	it("safely encodes a title containing a colon", () => {
		const entry = fileEntry({ title: "Has: colon" });
		const out = prependFrontmatter("body", entry, PLACEHOLDERS);
		const parsed = extractFrontmatter(out);
		assert.equal(parsed.title, "Has: colon");
	});

	it("safely encodes a title containing YAML-significant leading characters", () => {
		for (const title of ["#Hashy", "- Dashy", "? Questiony", "@AtSign"]) {
			const entry = fileEntry({ title });
			const out = prependFrontmatter("body", entry, PLACEHOLDERS);
			const parsed = extractFrontmatter(out);
			assert.equal(parsed.title, title, `round-trip failed for title ${JSON.stringify(title)}`);
		}
	});

	it("safely encodes a description containing embedded newlines (e.g. from a YAML | block scalar)", () => {
		const entry = fileEntry({ description: "line one\nline two\nline three" });
		const out = prependFrontmatter("body", entry, PLACEHOLDERS);
		const parsed = extractFrontmatter(out);
		assert.equal(parsed.description, "line one\nline two\nline three");
	});

	it("safely encodes a description containing double quotes", () => {
		const entry = fileEntry({ description: 'Says "hi" to the reader' });
		const out = prependFrontmatter("body", entry, PLACEHOLDERS);
		const parsed = extractFrontmatter(out);
		assert.equal(parsed.description, 'Says "hi" to the reader');
	});

	it("keeps the body immediately after the frontmatter closing marker", () => {
		const entry = fileEntry({ title: "Has: colon" });
		const out = prependFrontmatter("body content", entry, PLACEHOLDERS);
		assert.ok(out.endsWith("---\nbody content"), `unexpected output:\n${out}`);
	});

	it("does not soft-wrap long descriptions (lineWidth disabled)", () => {
		const longWord = "word ".repeat(100).trimEnd();
		const entry = fileEntry({ description: longWord });
		const out = prependFrontmatter("body", entry, PLACEHOLDERS);
		const parsed = extractFrontmatter(out);
		assert.equal(parsed.description, longWord);
	});
});

// ---------------------------------------------------------------------------
// transformContent — full per-file pipeline
// ---------------------------------------------------------------------------

describe("transformContent", () => {
	it("applies common, then file-specific, then link rewrites, then frontmatter", () => {
		const common: Transformation[] = [
			// Strip the leading heading; the frontmatter title replaces it.
			{
				type: "replace-regex",
				find: "^# [^\\n]*\\n",
				replace: "",
				flags: ["multiline"],
			},
		];
		const entry = fileEntry({
			transformations: [
				{
					type: "prepend",
					content: "Intro paragraph.\n\n",
				},
			],
		});
		const input = "# Big Title\n[home](./README.md#top) and [conf](configuration.md)";
		const out = transformContent(input, entry, common, PLACEHOLDERS);
		assert.equal(
			out,
			[
				"---",
				"title: Test Title",
				"description: Test description.",
				`lastUpdated: ${FIXED_TIMESTAMP}`,
				"---",
				"Intro paragraph.",
				"",
				"[home](overview#top) and [conf](configuration)",
			].join("\n"),
		);
	});

	it("calls the log callback for each applied transformation", () => {
		const logs: string[] = [];
		transformContent(
			"body",
			fileEntry({
				source: "README.md",
				transformations: [{ type: "prepend", content: "X\n", description: "add X" }],
			}),
			[{ type: "prepend", content: "Y\n", description: "add Y" }],
			PLACEHOLDERS,
			(m) => logs.push(m),
		);
		assert.deepEqual(logs, ["[README.md] applied (common): add Y", "[README.md] applied: add X"]);
	});

	it("propagates errors from required transformations", () => {
		assert.throws(
			() =>
				transformContent(
					"body",
					fileEntry({
						transformations: [{ type: "replace-regex", find: "zzz", replace: "y" }],
					}),
					[],
					PLACEHOLDERS,
				),
			/matched nothing/,
		);
	});
});

// ---------------------------------------------------------------------------
// parseConfig
// ---------------------------------------------------------------------------

describe("parseConfig", () => {
	it("parses a minimal valid config", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		const cfg = parseConfig(yaml);
		assert.equal(cfg.files.length, 1);
		assert.equal(cfg.files[0]?.source, "README.md");
		assert.deepEqual(cfg.common, []);
		assert.equal(cfg.nav, undefined);
	});

	it("parses common and file-specific transformations", () => {
		const yaml = `
common:
  - type: prepend
    content: "hello\\n"
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    transformations:
      - type: replace-regex
        find: a
        replace: b
        flags: [multiline]
        required: false
      - type: remove-line
        line: DROP
`;
		const cfg = parseConfig(yaml);
		assert.equal(cfg.common.length, 1);
		assert.equal(cfg.common[0]?.type, "prepend");
		assert.equal(cfg.files[0]?.transformations?.length, 2);
		const t0 = cfg.files[0]?.transformations?.[0];
		assert.ok(t0 && t0.type === "replace-regex");
		assert.deepEqual(t0.flags, ["multiline"]);
		assert.equal(t0.required, false);
	});

	it("allows an empty replace string", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    transformations:
      - type: replace-regex
        find: "^#"
        replace: ""
`;
		const cfg = parseConfig(yaml);
		const t = cfg.files[0]?.transformations?.[0];
		assert.ok(t && t.type === "replace-regex");
		assert.equal(t.replace, "");
	});

	it("rejects a top-level array", () => {
		assert.throws(() => parseConfig("- foo\n- bar\n"), /must contain a top-level mapping/);
	});

	it("rejects an empty files list", () => {
		assert.throws(
			() => parseConfig("files: []\n"),
			/'files' in transformations.yaml must be a non-empty list/,
		);
	});

	it("rejects a common list that isn't a list", () => {
		assert.throws(
			() =>
				parseConfig(
					"common: nope\nfiles:\n  - source: a\n    target: b\n    title: t\n    description: d\n",
				),
			/'common' in transformations.yaml must be a list/,
		);
	});

	it("rejects a file entry missing required fields", () => {
		assert.throws(
			() => parseConfig("files:\n  - source: README.md\n    target: out.md\n    title: T\n"),
			/files\[0\]\.description/,
		);
	});

	it("rejects an unknown transformation type", () => {
		const yaml = `
files:
  - source: a
    target: b
    title: t
    description: d
    transformations:
      - type: teleport
        content: hi
`;
		assert.throws(() => parseConfig(yaml), /unknown transformation type "teleport"/);
	});

	it("rejects a replace-regex missing 'find'", () => {
		const yaml = `
files:
  - source: a
    target: b
    title: t
    description: d
    transformations:
      - type: replace-regex
        replace: hi
`;
		assert.throws(() => parseConfig(yaml), /files\[0\]\.transformations\[0\]\.find/);
	});

	it("rejects a remove-line missing 'line'", () => {
		const yaml = `
files:
  - source: a
    target: b
    title: t
    description: d
    transformations:
      - type: remove-line
`;
		assert.throws(() => parseConfig(yaml), /files\[0\]\.transformations\[0\]\.line/);
	});

	it("rejects a flags value that isn't a list of strings", () => {
		const yaml = `
files:
  - source: a
    target: b
    title: t
    description: d
    transformations:
      - type: replace-regex
        find: x
        replace: y
        flags: multiline
`;
		assert.throws(() => parseConfig(yaml), /flags must be a list of strings/);
	});

	it("parses a nav block", () => {
		const yaml = `
nav:
  target: dash0/miscellaneous/glossary/nav.json
  order: 74
  id: glossary
  parentPath: Miscellaneous
  title: Glossary
files:
  - source: README.md
    target: dash0/miscellaneous/glossary/foo.md
    title: T
    description: D
`;
		const cfg = parseConfig(yaml);
		assert.deepEqual(cfg.nav, {
			target: "dash0/miscellaneous/glossary/nav.json",
			order: 74,
			id: "glossary",
			parentPath: "Miscellaneous",
			title: "Glossary",
		});
	});

	it("parses a nav block without parentPath", () => {
		const yaml = `
nav:
  target: otelbin/nav.json
  order: 1
  id: otelbin
  title: OTelBin
files:
  - source: README.md
    target: otelbin/overview.md
    title: T
    description: D
`;
		const cfg = parseConfig(yaml);
		assert.equal(cfg.nav?.parentPath, undefined);
		assert.equal(cfg.nav?.id, "otelbin");
	});

	it("rejects a nav block missing required fields", () => {
		const yaml = `
nav:
  target: nav.json
  id: x
  title: X
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		assert.throws(() => parseConfig(yaml), /nav\.order must be a finite number/);
	});

	it("rejects a nav.parentPath that is empty", () => {
		const yaml = `
nav:
  target: nav.json
  order: 1
  id: x
  parentPath: ""
  title: X
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		assert.throws(() => parseConfig(yaml), /nav\.parentPath.*non-empty/);
	});

	it("parses a nav.groupTitles mapping", () => {
		const yaml = `
nav:
  target: nav.json
  order: 1
  id: x
  title: X
  groupTitles:
    github-actions: GitHub Actions
    advanced: Advanced Topics
files:
  - source: README.md
    target: a/b.md
    title: T
    description: D
`;
		const cfg = parseConfig(yaml);
		assert.deepEqual(cfg.nav?.groupTitles, {
			"github-actions": "GitHub Actions",
			advanced: "Advanced Topics",
		});
	});

	it("rejects a nav.groupTitles value that is not a non-empty string", () => {
		const yaml = `
nav:
  target: nav.json
  order: 1
  id: x
  title: X
  groupTitles:
    github-actions: ""
files:
  - source: README.md
    target: a/b.md
    title: T
    description: D
`;
		assert.throws(() => parseConfig(yaml), /nav\.groupTitles.*non-empty/);
	});

	it("parses a nav block without title, with pathPrefix", () => {
		const yaml = `
nav:
  target: dash0-operator/nav.json
  order: 52.5
  id: dash0-operator
  parentPath: Dash0 Operator for Kubernetes
  pathPrefix: dash0/monitoring/kubernetes
files:
  - source: README.md
    target: dash0-operator/overview.md
    title: T
    description: D
`;
		const cfg = parseConfig(yaml);
		assert.deepEqual(cfg.nav, {
			target: "dash0-operator/nav.json",
			order: 52.5,
			id: "dash0-operator",
			parentPath: "Dash0 Operator for Kubernetes",
			pathPrefix: "dash0/monitoring/kubernetes",
		});
	});

	it("rejects a nav.title that is empty", () => {
		const yaml = `
nav:
  target: nav.json
  order: 1
  id: x
  title: ""
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		assert.throws(() => parseConfig(yaml), /nav\.title.*non-empty/);
	});

	for (const prefix of ["/dash0/monitoring", "dash0/monitoring/"]) {
		it(`rejects a nav.pathPrefix with a leading or trailing slash (${prefix})`, () => {
			const yaml = `
nav:
  target: nav.json
  order: 1
  id: x
  pathPrefix: ${prefix}
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
			assert.throws(() => parseConfig(yaml), /nav\.pathPrefix must not start or end with '\/'/);
		});
	}

	it("parses a file navTitle", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: Dash0 SignalControl Edge
    navTitle: SignalControl Edge
    description: D
`;
		assert.equal(parseConfig(yaml).files[0]?.navTitle, "SignalControl Edge");
	});

	it("leaves navTitle unset on a file entry that does not declare it", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		assert.ok(!("navTitle" in parseConfig(yaml).files[0]!));
	});

	it("rejects a file navTitle that is empty", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    navTitle: ""
    description: D
`;
		assert.throws(() => parseConfig(yaml), /files\[0\]\.navTitle.*non-empty/);
	});

	it("parses file tags", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    tags:
      - real-user-monitoring
      - web
`;
		assert.deepEqual(parseConfig(yaml).files[0]?.tags, ["real-user-monitoring", "web"]);
	});

	it("leaves tags unset on a file entry that does not declare them", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
`;
		assert.ok(!("tags" in parseConfig(yaml).files[0]!));
	});

	for (const [label, tagsYaml] of [
		["a scalar", "tags: real-user-monitoring"],
		["an empty list", "tags: []"],
		["an empty string item", 'tags: [""]'],
		["a non-string item", "tags: [42]"],
	] as const) {
		it(`rejects file tags given as ${label}`, () => {
			const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    ${tagsYaml}
`;
			assert.throws(
				() => parseConfig(yaml),
				/files\[0\]\.tags.*non-empty list of non-empty strings/,
			);
		});
	}

	it("rejects duplicate file tags", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
    tags: [web, web]
`;
		assert.throws(() => parseConfig(yaml), /files\[0\]\.tags must not contain duplicates/);
	});
});

// ---------------------------------------------------------------------------
// generateNav
// ---------------------------------------------------------------------------

describe("generateNav", () => {
	const navConfig: NavConfig = {
		target: "dash0/miscellaneous/glossary/nav.json",
		order: 74,
		id: "glossary",
		parentPath: "Miscellaneous",
		title: "Glossary",
	};

	it("produces the expected nav.json shape from a file list", () => {
		const files: FileEntry[] = [
			fileEntry({
				target: "dash0/miscellaneous/glossary/overview.md",
				title: "About the Glossary",
			}),
			fileEntry({
				target: "dash0/miscellaneous/glossary/access-control.md",
				title: "Access Control",
			}),
		];
		const nav = generateNav(navConfig, files);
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

	it("omits parentPath from the output when not set on the config", () => {
		const cfg: NavConfig = { target: "nav.json", order: 1, id: "x", title: "X" };
		const nav = generateNav(cfg, [fileEntry({ target: "x/a.md", title: "A" })]);
		assert.ok(!("parentPath" in nav));
	});

	it("preserves the declaration order of files", () => {
		const files: FileEntry[] = [
			fileEntry({ target: "a/z.md", title: "Z" }),
			fileEntry({ target: "a/a.md", title: "A" }),
			fileEntry({ target: "a/m.md", title: "M" }),
		];
		const nav = generateNav(navConfig, files);
		const titles = nav.items[0]?.children?.map((c) => c.title);
		assert.deepEqual(titles, ["Z", "A", "M"]);
	});

	it("stays flat when every file shares the same directory (v0.2.0 compatibility)", () => {
		const files: FileEntry[] = [
			fileEntry({ target: "dash0-cli/about.md", title: "About" }),
			fileEntry({ target: "dash0-cli/installation.md", title: "Installation" }),
		];
		const nav = generateNav(navConfig, files);
		assert.deepEqual(nav.items[0]?.children, [
			{ title: "About", path: "dash0-cli/about.md" },
			{ title: "Installation", path: "dash0-cli/installation.md" },
		]);
	});

	it("groups files that sit in a subdirectory below the common prefix", () => {
		const cfg: NavConfig = {
			target: "dash0-cli/nav.json",
			order: 72.6,
			id: "dash0-cli",
			parentPath: "Tooling",
			title: "Dash0 CLI",
			groupTitles: { "github-actions": "GitHub Actions" },
		};
		const files: FileEntry[] = [
			fileEntry({ target: "dash0-cli/about.md", title: "About the Dash0 CLI" }),
			fileEntry({ target: "dash0-cli/commands.md", title: "Command Reference" }),
			fileEntry({
				target: "dash0-cli/github-actions/about.md",
				title: "About GitHub Actions",
			}),
			fileEntry({
				target: "dash0-cli/github-actions/setup.md",
				title: "Setup Dash0 CLI",
			}),
			fileEntry({ target: "dash0-cli/homebrew.md", title: "Homebrew" }),
		];
		const nav = generateNav(cfg, files);
		assert.deepEqual(nav.items[0]?.children, [
			{ title: "About the Dash0 CLI", path: "dash0-cli/about.md" },
			{ title: "Command Reference", path: "dash0-cli/commands.md" },
			{
				title: "GitHub Actions",
				children: [
					{ title: "About GitHub Actions", path: "dash0-cli/github-actions/about.md" },
					{ title: "Setup Dash0 CLI", path: "dash0-cli/github-actions/setup.md" },
				],
			},
			{ title: "Homebrew", path: "dash0-cli/homebrew.md" },
		]);
	});

	it("falls back to the directory slug as the group title when no mapping is set", () => {
		const files: FileEntry[] = [
			fileEntry({ target: "a/root.md", title: "Root" }),
			fileEntry({ target: "a/nested/leaf.md", title: "Leaf" }),
		];
		const nav = generateNav(navConfig, files);
		assert.deepEqual(nav.items[0]?.children, [
			{ title: "Root", path: "a/root.md" },
			{
				title: "nested",
				children: [{ title: "Leaf", path: "a/nested/leaf.md" }],
			},
		]);
	});

	it("supports arbitrary nesting depth", () => {
		const cfg: NavConfig = {
			target: "nav.json",
			order: 1,
			id: "x",
			title: "X",
			groupTitles: { l1: "Level 1", l2: "Level 2", l3: "Level 3" },
		};
		const files: FileEntry[] = [
			fileEntry({ target: "root/top.md", title: "Top" }),
			fileEntry({ target: "root/l1/one.md", title: "One" }),
			fileEntry({ target: "root/l1/l2/two.md", title: "Two" }),
			fileEntry({ target: "root/l1/l2/l3/three.md", title: "Three" }),
		];
		const nav = generateNav(cfg, files);
		assert.deepEqual(nav.items[0]?.children, [
			{ title: "Top", path: "root/top.md" },
			{
				title: "Level 1",
				children: [
					{ title: "One", path: "root/l1/one.md" },
					{
						title: "Level 2",
						children: [
							{ title: "Two", path: "root/l1/l2/two.md" },
							{
								title: "Level 3",
								children: [{ title: "Three", path: "root/l1/l2/l3/three.md" }],
							},
						],
					},
				],
			},
		]);
	});

	it("reuses an existing group when a later file references the same subdirectory", () => {
		const cfg: NavConfig = {
			target: "nav.json",
			order: 1,
			id: "x",
			title: "X",
			groupTitles: { sub: "Sub" },
		};
		const files: FileEntry[] = [
			fileEntry({ target: "root/sub/a.md", title: "A" }),
			fileEntry({ target: "root/top.md", title: "Top" }),
			fileEntry({ target: "root/sub/b.md", title: "B" }),
		];
		const nav = generateNav(cfg, files);
		assert.deepEqual(nav.items[0]?.children, [
			{
				title: "Sub",
				children: [
					{ title: "A", path: "root/sub/a.md" },
					{ title: "B", path: "root/sub/b.md" },
				],
			},
			{ title: "Top", path: "root/top.md" },
		]);
	});

	it("does not treat partial-segment overlap between siblings as a common prefix", () => {
		const files: FileEntry[] = [
			fileEntry({ target: "foo-a/page.md", title: "A" }),
			fileEntry({ target: "foo-b/page.md", title: "B" }),
		];
		const nav = generateNav(navConfig, files);
		assert.deepEqual(nav.items[0]?.children, [
			{ title: "foo-a", children: [{ title: "A", path: "foo-a/page.md" }] },
			{ title: "foo-b", children: [{ title: "B", path: "foo-b/page.md" }] },
		]);
	});

	it("emits entries directly as items when the config has no title", () => {
		const cfg: NavConfig = {
			target: "dash0-operator/nav.json",
			order: 52.5,
			id: "dash0-operator",
			parentPath: "Dash0 Operator for Kubernetes",
		};
		const files: FileEntry[] = [
			fileEntry({ target: "dash0-operator/overview.md", title: "Overview" }),
			fileEntry({ target: "dash0-operator/installation.md", title: "Installation" }),
		];
		assert.deepEqual(generateNav(cfg, files), {
			order: 52.5,
			id: "dash0-operator",
			parentPath: "Dash0 Operator for Kubernetes",
			items: [
				{ title: "Overview", path: "dash0-operator/overview.md" },
				{ title: "Installation", path: "dash0-operator/installation.md" },
			],
		});
	});

	it("prepends pathPrefix to every path, including nested ones", () => {
		const cfg: NavConfig = { ...navConfig, pathPrefix: "dash0/monitoring/kubernetes" };
		const files: FileEntry[] = [
			fileEntry({ target: "dash0-operator/overview.md", title: "Overview" }),
			fileEntry({ target: "dash0-operator/sub/page.md", title: "Page" }),
		];
		assert.deepEqual(generateNav(cfg, files).items[0]?.children, [
			{ title: "Overview", path: "dash0/monitoring/kubernetes/dash0-operator/overview.md" },
			{
				title: "sub",
				children: [
					{ title: "Page", path: "dash0/monitoring/kubernetes/dash0-operator/sub/page.md" },
				],
			},
		]);
	});

	it("uses navTitle over title for the entry label when set", () => {
		const files: FileEntry[] = [
			fileEntry({
				target: "a/x.md",
				title: "Dash0 SignalControl Edge",
				navTitle: "SignalControl Edge",
			}),
			fileEntry({ target: "a/y.md", title: "Troubleshooting" }),
		];
		const titles = generateNav(navConfig, files).items[0]?.children?.map((c) => c.title);
		assert.deepEqual(titles, ["SignalControl Edge", "Troubleshooting"]);
	});
});

// ---------------------------------------------------------------------------
// parseConfig — coverage block
// ---------------------------------------------------------------------------

describe("parseConfig: coverage", () => {
	it("parses a coverage block with include and ignore", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage:
  include:
    - "docs/*.md"
  ignore:
    - docs/internal-notes.md
`;
		const cfg = parseConfig(yaml);
		assert.deepEqual(cfg.coverage, {
			include: ["docs/*.md"],
			ignore: ["docs/internal-notes.md"],
		});
	});

	it("defaults ignore to an empty list", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage:
  include: ["docs/*.md"]
`;
		const cfg = parseConfig(yaml);
		assert.deepEqual(cfg.coverage, { include: ["docs/*.md"], ignore: [] });
	});

	it("leaves coverage undefined when the block is absent", () => {
		const cfg = parseConfig(
			"files:\n  - source: README.md\n    target: out.md\n    title: T\n    description: D\n",
		);
		assert.equal(cfg.coverage, undefined);
	});

	it("rejects a non-mapping coverage block", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage: ["docs/*.md"]
`;
		assert.throws(() => parseConfig(yaml), /'coverage' in transformations.yaml must be a mapping/);
	});

	it("rejects a coverage block without include patterns", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage:
  ignore: [docs/foo.md]
`;
		assert.throws(() => parseConfig(yaml), /coverage.include must be a non-empty list/);
	});

	it("rejects an empty include list", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage:
  include: []
`;
		assert.throws(() => parseConfig(yaml), /coverage.include must be a non-empty list/);
	});

	it("rejects non-string ignore entries", () => {
		const yaml = `
files:
  - source: README.md
    target: out.md
    title: T
    description: D
coverage:
  include: ["docs/*.md"]
  ignore: [42]
`;
		assert.throws(() => parseConfig(yaml), /coverage.ignore, when present, must be a list/);
	});
});

// ---------------------------------------------------------------------------
// findUnmappedDocs
// ---------------------------------------------------------------------------

describe("findUnmappedDocs", () => {
	function config(sources: string[], ignore: string[] = []) {
		return {
			common: [],
			files: sources.map((source) => fileEntry({ source })),
			coverage: { include: ["docs/*.md"], ignore },
		};
	}

	it("returns candidates that are neither declared nor ignored, sorted", () => {
		const cfg = config(["docs/a.md"]);
		const unmapped = findUnmappedDocs(["docs/c.md", "docs/a.md", "docs/b.md"], cfg);
		assert.deepEqual(unmapped, ["docs/b.md", "docs/c.md"]);
	});

	it("returns an empty list when every candidate is declared", () => {
		const cfg = config(["docs/a.md", "docs/b.md"]);
		assert.deepEqual(findUnmappedDocs(["docs/a.md", "docs/b.md"], cfg), []);
	});

	it("treats ignored files as covered", () => {
		const cfg = config(["docs/a.md"], ["docs/skipped.md"]);
		assert.deepEqual(findUnmappedDocs(["docs/a.md", "docs/skipped.md"], cfg), []);
	});

	it("treats a config without a coverage block as having no ignores", () => {
		const cfg = { common: [], files: [fileEntry({ source: "docs/a.md" })] };
		assert.deepEqual(findUnmappedDocs(["docs/a.md", "docs/b.md"], cfg), ["docs/b.md"]);
	});
});

// ---------------------------------------------------------------------------
// parseConfig — assets block
// ---------------------------------------------------------------------------

describe("parseConfig: assets", () => {
	const FILES =
		"files:\n  - source: README.md\n    target: out.md\n    title: T\n    description: D\n";

	it("parses asset entries, keeping a source that points outside the source root", () => {
		const cfg = parseConfig(
			FILES +
				"assets:\n" +
				"  - source: ../../assets/diagram.svg\n" +
				"    target: pages/assets/diagram.svg\n" +
				"  - source: docs/images\n" +
				"    target: pages/images\n",
		);
		assert.deepEqual(cfg.assets, [
			{ source: "../../assets/diagram.svg", target: "pages/assets/diagram.svg" },
			{ source: "docs/images", target: "pages/images" },
		]);
	});

	it("normalises the target", () => {
		const cfg = parseConfig(
			FILES + "assets:\n  - source: img.png\n    target: ./pages//a/../images/\n",
		);
		assert.deepEqual(cfg.assets, [{ source: "img.png", target: "pages/images" }]);
	});

	it("leaves assets undefined when the block is absent", () => {
		assert.equal(parseConfig(FILES).assets, undefined);
	});

	it("rejects an empty or non-list assets block", () => {
		assert.throws(() => parseConfig(FILES + "assets: []\n"), /'assets' .* non-empty list/);
		assert.throws(
			() => parseConfig(FILES + "assets:\n  source: a.png\n  target: a.png\n"),
			/'assets' .* non-empty list/,
		);
	});

	it("rejects a non-mapping asset entry", () => {
		assert.throws(
			() => parseConfig(FILES + "assets:\n  - a.png\n"),
			/assets\[0\]: asset entry must be a mapping/,
		);
	});

	it("rejects an entry without source or target", () => {
		assert.throws(
			() => parseConfig(FILES + "assets:\n  - target: a.png\n"),
			/assets\[0\]\.source must be a non-empty string/,
		);
		assert.throws(
			() => parseConfig(FILES + "assets:\n  - source: a.png\n"),
			/assets\[0\]\.target must be a non-empty string/,
		);
	});

	for (const target of ["/abs/a.png", "../a.png", "pages/../../a.png", ".", "pages/.."]) {
		it(`rejects the target ${JSON.stringify(target)}, which is not below target-directory`, () => {
			assert.throws(
				() => parseConfig(FILES + `assets:\n  - source: a.png\n    target: "${target}"\n`),
				/assets\[0\]\.target must be a relative path below target-directory/,
			);
		});
	}
});

// ---------------------------------------------------------------------------
// findUndeclaredImageLinks
// ---------------------------------------------------------------------------

describe("findUndeclaredImageLinks", () => {
	const ASSETS = new Set(["pages/assets/diagram.svg", "pages/shot.png"]);

	it("accepts relative links that resolve to an asset target", () => {
		const content = [
			"![Diagram](./assets/diagram.svg?w=1400&h=330)",
			"![Shot](shot.png#top)",
			'![Titled](assets/diagram.svg "A title")',
			"![Angled](<./assets/diagram.svg>)",
			'<img alt="d" src="./assets/diagram.svg" width="100">',
		].join("\n");
		assert.deepEqual(findUndeclaredImageLinks(content, "pages/overview.md", ASSETS), []);
	});

	it("resolves links against the page's directory", () => {
		assert.deepEqual(
			findUndeclaredImageLinks("![x](../shot.png)", "pages/nested/page.md", ASSETS),
			[],
		);
		assert.deepEqual(findUndeclaredImageLinks("![x](shot.png)", "pages/nested/page.md", ASSETS), [
			{ link: "shot.png", resolved: "pages/nested/shot.png" },
		]);
	});

	it("reports undeclared Markdown and HTML images in document order", () => {
		const content = [
			"![one](./missing-one.png)",
			"text",
			"<IMG SRC='../outside.png'>",
			"![two](img/missing%20two.png)",
		].join("\n");
		assert.deepEqual(findUndeclaredImageLinks(content, "pages/overview.md", ASSETS), [
			{ link: "./missing-one.png", resolved: "pages/missing-one.png" },
			{ link: "../outside.png", resolved: "outside.png" },
			{ link: "img/missing%20two.png", resolved: "pages/img/missing two.png" },
		]);
	});

	it("skips absolute URLs, root-relative paths, data URIs, and fragment-only links", () => {
		const content = [
			"![a](https://example.com/a.png)",
			"![b](/images/documentation/b.png?w=10&h=10)",
			"![c](data:image/png;base64,AAAA)",
			"![d](#anchor)",
			'<img src="//cdn.example.com/e.png">',
		].join("\n");
		assert.deepEqual(findUndeclaredImageLinks(content, "pages/overview.md", ASSETS), []);
	});

	it("ignores image syntax inside code spans and fenced code blocks", () => {
		const content = [
			"Use `![alt](path.png)` to embed an image.",
			"",
			"```markdown",
			"![alt](fenced.png)",
			"```",
			"",
			"~~~",
			'<img src="tilde.png">',
			"~~~",
		].join("\n");
		assert.deepEqual(findUndeclaredImageLinks(content, "pages/overview.md", ASSETS), []);
	});

	it("does not treat ordinary links as images", () => {
		assert.deepEqual(
			findUndeclaredImageLinks("[guide](./guide.png)", "pages/overview.md", ASSETS),
			[],
		);
	});
});
