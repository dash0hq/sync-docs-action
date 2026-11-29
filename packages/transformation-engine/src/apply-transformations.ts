#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright 2026 Dash0 Inc.
// SPDX-License-Identifier: Apache-2.0

/**
 * Apply the transformations declared in transformations.yaml to a source repository's documentation
 * files, writing the results into an output directory. Used by the sync-docs composite action to
 * adapt documentation from a source repository (README.md and, optionally, topic files under
 * docs/) into pages ready to drop into the dash0-website documentation.
 *
 * The transformation declarations themselves live in the caller's transformations.yaml, which is
 * the first-class source of truth for how the docs are modified. This script only knows how to
 * apply them; the pure logic sits in `transformations.ts`.
 *
 * Usage:
 *   apply-transformations.ts <source-root> <transformations.yaml> <output-dir>
 *
 *   source-root           Directory containing the source docs; the `source` paths in
 *                         transformations.yaml are resolved relative to it.
 *   transformations.yaml  The transformation declarations.
 *   output-dir            Directory the transformed files are written into (created if necessary),
 *                         using each entry's `target` path. Files declared under `assets:` are
 *                         copied into it unchanged.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
	buildPlaceholders,
	findUndeclaredImageLinks,
	findUnmappedDocs,
	generateNav,
	parseConfig,
	transformContent,
	type Config,
	type FileEntry,
} from "./transformations.ts";

export function run(
	sourceRoot: string,
	transformationsPath: string,
	outputDir: string,
	options: {
		now?: Date;
		log?: (message: string) => void;
	} = {},
): void {
	const log = options.log ?? ((msg: string) => console.log(msg));

	const yamlText = fs.readFileSync(transformationsPath, "utf-8");
	const config = parseConfig(yamlText);

	checkCoverage(config, sourceRoot);
	const assetCopies = resolveAssets(config, sourceRoot);
	const assetTargets = new Set(assetCopies.map((copy) => copy.target));

	const placeholders = buildPlaceholders(options.now);

	const undeclaredImageLinks: string[] = [];
	for (const fileEntry of config.files) {
		const transformed = processFile(fileEntry, config, sourceRoot, outputDir, placeholders, log);
		for (const { link, resolved } of findUndeclaredImageLinks(
			transformed,
			fileEntry.target,
			assetTargets,
		)) {
			undeclaredImageLinks.push(`  - [${fileEntry.source}] ${link} (resolves to ${resolved})`);
		}
	}
	if (undeclaredImageLinks.length > 0) {
		throw new Error(
			`image check failed — the following image links point at files that no 'assets:' entry ` +
				`copies to the target directory, so they would render as broken images; declare the ` +
				`file under assets:, or link to it with an absolute URL or a root-relative path:\n` +
				undeclaredImageLinks.join("\n"),
		);
	}

	for (const copy of assetCopies) {
		const outputPath = path.join(outputDir, copy.target);
		fs.mkdirSync(path.dirname(outputPath), { recursive: true });
		fs.copyFileSync(copy.source, outputPath);
		log(`[${copy.label}] copied asset to ${outputPath}`);
	}

	if (config.nav !== undefined) {
		const nav = generateNav(config.nav, config.files);
		const navPath = path.join(outputDir, config.nav.target);
		fs.mkdirSync(path.dirname(navPath), { recursive: true });
		fs.writeFileSync(navPath, JSON.stringify(nav, null, 2) + "\n");
		log(`wrote generated nav.json to ${navPath}`);
	}
}

/**
 * Fail the run when a file matching `coverage.include` is neither declared in `files:` nor listed
 * under `coverage.ignore`. Runs before any transformation so a drifted configuration fails fast.
 * The glob expansion happens here (I/O); the set arithmetic lives in `findUnmappedDocs`.
 */
function checkCoverage(config: Config, sourceRoot: string): void {
	if (config.coverage === undefined) {
		return;
	}
	const candidates = fs
		.globSync(config.coverage.include, { cwd: sourceRoot })
		.map((p) => p.split(path.sep).join("/"));
	const unmapped = findUnmappedDocs(candidates, config);
	if (unmapped.length > 0) {
		throw new Error(
			`coverage check failed — the following files match coverage.include but have no 'files:' ` +
				`entry; add one, or list the file under coverage.ignore to exclude it deliberately:\n` +
				unmapped.map((f) => `  - ${f}`).join("\n"),
		);
	}
}

interface AssetCopy {
	/** Absolute, symlink-free path of the file to copy. */
	source: string;
	/** Output path relative to the output directory, `/`-separated. */
	target: string;
	/** The declaring `assets[].source`, for log and error messages. */
	label: string;
}

/**
 * Expand the `assets:` entries into the individual file copies, failing when a source is missing,
 * resolves outside the source repository, or would overwrite another output. Runs before any
 * transformation, so these errors fail dry runs too.
 */
function resolveAssets(config: Config, sourceRoot: string): AssetCopy[] {
	const entries = config.assets ?? [];
	if (entries.length === 0) {
		return [];
	}
	const repositoryRoot = findRepositoryRoot(sourceRoot);

	const copies: AssetCopy[] = [];
	entries.forEach((entry, i) => {
		const where = `assets[${i}]`;
		const sourcePath = path.resolve(sourceRoot, entry.source);
		if (!fs.existsSync(sourcePath)) {
			throw new Error(
				`${where}: source ${entry.source} does not exist (resolved to ${sourcePath})`,
			);
		}
		const realSource = resolveInsideRepository(sourcePath, repositoryRoot, where, entry.source);
		if (fs.statSync(realSource).isFile()) {
			copies.push({ source: realSource, target: entry.target, label: entry.source });
			return;
		}

		const files = fs
			.readdirSync(realSource, { recursive: true, withFileTypes: true })
			.filter((dirent) => !dirent.isDirectory())
			.map((dirent) => path.join(dirent.parentPath, dirent.name))
			.sort();
		if (files.length === 0) {
			throw new Error(`${where}: source directory ${entry.source} contains no files`);
		}
		for (const file of files) {
			const realFile = resolveInsideRepository(file, repositoryRoot, where, entry.source);
			if (!fs.statSync(realFile).isFile()) {
				throw new Error(
					`${where}: ${file} in source directory ${entry.source} is not a regular file; ` +
						`symlinked directories are not supported`,
				);
			}
			const relative = path.relative(realSource, file).split(path.sep).join("/");
			copies.push({
				source: realFile,
				target: `${entry.target}/${relative}`,
				label: entry.source,
			});
		}
	});

	checkOutputCollisions(config, copies);
	return copies;
}

/**
 * The closest ancestor of the source root (itself included) that contains a `.git` entry, which is
 * the checkout's root for a regular clone, a worktree, or a submodule. Without one, the source root
 * itself is the boundary assets must stay within.
 */
function findRepositoryRoot(sourceRoot: string): string {
	const realSourceRoot = fs.realpathSync(sourceRoot);
	for (let dir = realSourceRoot; ; dir = path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, ".git"))) {
			return dir;
		}
		if (path.dirname(dir) === dir) {
			return realSourceRoot;
		}
	}
}

function resolveInsideRepository(
	filePath: string,
	repositoryRoot: string,
	where: string,
	declaredSource: string,
): string {
	const real = fs.realpathSync(filePath);
	const relative = path.relative(repositoryRoot, real);
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
		throw new Error(
			`${where}: source ${declaredSource} resolves to ${real}, which is outside the source ` +
				`repository at ${repositoryRoot}`,
		);
	}
	return real;
}

function checkOutputCollisions(config: Config, copies: AssetCopy[]): void {
	const owners = new Map<string, string>();
	const claim = (target: string, owner: string): void => {
		const normalized = path.posix.normalize(target);
		const previous = owners.get(normalized);
		if (previous !== undefined) {
			throw new Error(`${owner} and ${previous} both write ${normalized} in the target directory`);
		}
		owners.set(normalized, owner);
	};
	for (const fileEntry of config.files) {
		claim(fileEntry.target, `files entry ${fileEntry.source}`);
	}
	if (config.nav !== undefined) {
		claim(config.nav.target, "nav");
	}
	for (const copy of copies) {
		claim(copy.target, `asset ${copy.label}`);
	}
}

function processFile(
	fileEntry: FileEntry,
	config: Config,
	sourceRoot: string,
	outputDir: string,
	placeholders: ReturnType<typeof buildPlaceholders>,
	log: (message: string) => void,
): string {
	const sourcePath = path.join(sourceRoot, fileEntry.source);
	const content = fs.readFileSync(sourcePath, "utf-8");

	const transformed = transformContent(content, fileEntry, config.common, placeholders, log);

	const outputPath = path.join(outputDir, fileEntry.target);
	fs.mkdirSync(path.dirname(outputPath), { recursive: true });
	fs.writeFileSync(outputPath, transformed);
	log(`[${fileEntry.source}] wrote transformed document to ${outputPath}`);
	return transformed;
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------

function isMain(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	return import.meta.url === pathToFileURL(entry).href;
}

if (isMain()) {
	const [, , sourceRoot, transformationsPath, outputDir] = process.argv;
	if (!sourceRoot || !transformationsPath || !outputDir) {
		const self = fileURLToPath(import.meta.url);
		console.error(`usage: ${self} <source-root> <transformations.yaml> <output-dir>`);
		process.exit(2);
	}
	try {
		run(sourceRoot, transformationsPath, outputDir);
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		console.error(`error: ${message}`);
		process.exit(1);
	}
}
