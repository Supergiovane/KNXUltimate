#!/usr/bin/env node
/**
 * Checks that AGENTS.md was reviewed after the last change to the public API.
 *
 * It fingerprints the parts of the source that AGENTS.md documents (client
 * options, secure config, events, public methods, exported entry points, DPT
 * list). Comments and whitespace are ignored, so only real API changes count.
 * The fingerprints are stored in a comment at the end of AGENTS.md.
 *
 *   node scripts/checkAgentsDoc.js           fail if the API changed since AGENTS.md was reviewed
 *   node scripts/checkAgentsDoc.js --update  after reviewing AGENTS.md, store the new fingerprints
 *
 * Written in Italy with love, sun and passion, by Massimo Saccani.
 *
 * Released under the MIT License.
 * Use at your own risk; the author assumes no liability for damages.
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const root = path.resolve(__dirname, '..')
const agentsPath = path.join(root, 'AGENTS.md')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const MARKER_RE = /<!-- agents-md-api-fingerprint\s+([\s\S]*?)-->\s*$/

/** Remove comments and collapse whitespace, so doc-only edits don't count */
function normalize(code) {
	return code
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
		.replace(/\s+/g, ' ')
		.trim()
}

/** Text from `start` up to the matching closing bracket */
function block(code, start, open = '{', close = '}') {
	const from = code.indexOf(start)
	if (from < 0) throw new Error(`checkAgentsDoc: "${start}" not found in source`)
	const first = code.indexOf(open, from)
	let depth = 0
	for (let i = first; i < code.length; i++) {
		if (code[i] === open) depth++
		else if (code[i] === close && --depth === 0) return code.slice(from, i + 1)
	}
	throw new Error(`checkAgentsDoc: unbalanced block after "${start}"`)
}

/** Signatures of the non-private methods declared directly in class KNXClient */
function publicMethods(code) {
	const body = block(code, 'export default class KNXClient')
	const sigs = []
	const re = /^\t(?:public\s+)?(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/gm
	let m
	while ((m = re.exec(body))) {
		const name = m[1]
		if (['if', 'for', 'while', 'switch', 'return', 'catch'].includes(name)) continue
		const open = m.index + m[0].length - 1
		const params = block(body.slice(open), '(', '(', ')')
		const after = body.slice(open + params.length, open + params.length + 300)
		const ret = (after.match(/^\s*(:[^{]*)\{/) || [, ''])[1]
		sigs.push(normalize(m[0].trim() + params.slice(1) + ret))
	}
	return sigs.sort().join('\n')
}

function sections() {
	const client = read('src/KNXClient.ts')
	const dptlib = read('src/dptlib/index.ts')
	return {
		options: normalize(block(client, 'export type KNXClientOptions')),
		secureConfig: normalize(block(client, 'export interface SecureConfig')),
		events: normalize(
			block(client, 'export enum KNXClientEvents') +
				block(client, 'export interface KNXClientEventCallbacks'),
		),
		methods: publicMethods(client),
		entryPoint: normalize(read('src/index.ts')),
		dptlib:
			fs
				.readdirSync(path.join(root, 'src/dptlib'))
				.filter((f) => /^dpt\d+\.ts$/.test(f))
				.sort()
				.join(',') +
			'|' +
			normalize(
				(dptlib.match(/^export (?:function|const|interface|type) [^\n]*/gm) || []).join('\n'),
			),
	}
}

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12)

function current() {
	return Object.fromEntries(Object.entries(sections()).map(([k, v]) => [k, hash(v)]))
}

function stored(doc) {
	const m = doc.match(MARKER_RE)
	if (!m) return null
	return Object.fromEntries(
		m[1]
			.trim()
			.split(/\s+/)
			.map((pair) => pair.split('='))
			.filter((p) => p.length === 2),
	)
}

function format(fp) {
	return `<!-- agents-md-api-fingerprint\n${Object.entries(fp)
		.map(([k, v]) => `${k}=${v}`)
		.join('\n')}\n-->\n`
}

function main() {
	const doc = fs.readFileSync(agentsPath, 'utf8')
	const now = current()

	if (process.argv.includes('--update')) {
		const body = doc.replace(MARKER_RE, '').replace(/\s*$/, '\n\n')
		fs.writeFileSync(agentsPath, body + format(now))
		console.log('AGENTS.md: API fingerprint updated.')
		return
	}

	const old = stored(doc)
	const changed = old
		? Object.keys(now).filter((k) => old[k] !== now[k])
		: Object.keys(now)

	if (changed.length === 0) {
		console.log('AGENTS.md: up to date with the public API.')
		return
	}

	console.error(
		[
			'',
			'AGENTS.md may be out of date: the public API changed since it was last reviewed.',
			`Changed: ${changed.join(', ')}`,
			'',
			'1. Review AGENTS.md (options, events, methods, DPT table, pitfalls) and fix what changed.',
			'2. Run: npm run agents:update',
			'3. Commit AGENTS.md.',
			'',
		].join('\n'),
	)
	process.exit(1)
}

if (require.main === module) main()

module.exports = { current, stored, sections }
