/**
 * Keeps the claims made in AGENTS.md true: every datapoint value in its DPT
 * table, the documented pitfalls, and the example files it points to.
 * If one of these fails, either the code or AGENTS.md has to change.
 *
 * Written in Italy with love, sun and passion, by Massimo Saccani.
 *
 * Released under the MIT License.
 * Use at your own risk; the author assumes no liability for damages.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

import * as dptlib from '../../src/dptlib'

const root = path.resolve(__dirname, '../..')
const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')

function encode(value: any, dpt: string, strict = false) {
	const apdu: any = {}
	dptlib.populateAPDU(value, apdu, dpt, strict ? { strict: true } : undefined)
	return apdu as { data: Buffer; bitlength: number }
}

const roundTrip = (value: any, dpt: string) =>
	dptlib.fromBuffer(encode(value, dpt).data, dptlib.resolve(dpt))

describe('AGENTS.md claims', () => {
	it('DPT table: value formats encode and decode as documented', () => {
		assert.equal(roundTrip(true, '1.001'), true)
		assert.deepEqual(roundTrip({ priority: 1, data: 0 }, '2.001'), {
			priority: true,
			data: false,
		})
		assert.deepEqual(roundTrip({ decr_incr: 1, data: 3 }, '3.007'), {
			decr_incr: 1,
			data: 3,
		})
		assert.equal(encode(50, '5.001').data.toString('hex'), '80')
		assert.equal(roundTrip(50, '5.001'), 50)
		assert.equal(roundTrip(180, '5.003'), 179)
		assert.equal(roundTrip(200, '5.010'), 200)
		assert.equal(roundTrip(-5, '6.001'), -5)
		assert.equal(roundTrip(1000, '7.001'), 1000)
		assert.equal(roundTrip(-1000, '8.001'), -1000)
		assert.equal(roundTrip(21.5, '9.001'), 21.5)
		assert.equal(roundTrip(100000, '12.001'), 100000)
		assert.equal(roundTrip(-100000, '13.001'), -100000)
		assert.equal(roundTrip(1234.5, '14.056'), 1234.5)
		assert.equal(roundTrip('Ciao KNX', '16.001'), 'Ciao KNX')
		assert.ok(roundTrip(new Date(), '10.001') instanceof Date)
		assert.ok(roundTrip(new Date(), '11.001') instanceof Date)
		assert.ok(roundTrip(new Date(), '19.001') instanceof Date)
		assert.equal(roundTrip(1, '20.102'), 1)
		assert.deepEqual(
			roundTrip({ red: 255, green: 0, blue: 0 }, '232.600'),
			{
				red: 255,
				green: 0,
				blue: 0,
			},
		)
		const rgbw = {
			red: 255,
			green: 0,
			blue: 0,
			white: 0,
			mR: 1,
			mG: 1,
			mB: 1,
			mW: 1,
		}
		assert.deepEqual(roundTrip(rgbw, '251.600'), rgbw)
	})

	it('scenes: 17.001 is 0-based, 18.001 is 1-based', () => {
		assert.equal(encode(5, '17.001').data.toString('hex'), '05')
		assert.equal(
			encode({ save_recall: 0, scenenumber: 5 }, '18.001').data.toString(
				'hex',
			),
			'04',
		)
	})

	it('pitfall: non-strict 5.001 sends an out-of-range value as a raw byte', () => {
		assert.equal(encode(128, '5.001').data.toString('hex'), '80')
		assert.throws(() => encode(128, '5.001', true), /out of range/)
	})

	it('every example file mentioned exists', () => {
		const files = new Set(
			agents.match(/(?<![\w.])[A-Za-z0-9]+\.ts\b/g) ?? [],
		)
		for (const f of files) {
			if (f === 'index.ts') continue
			assert.ok(
				fs.existsSync(path.join(root, 'examples', f)),
				`AGENTS.md mentions examples/${f}, which does not exist`,
			)
		}
	})
})
