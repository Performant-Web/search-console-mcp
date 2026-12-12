import { describe, expect, it } from 'vitest';
import { addDays, dataDate, historyStart, missing, propertyFolder, sample } from '../src/pull/plan';

describe( 'dates', () => {
	it( 'pulls the day two days before the run', () => {
		expect( dataDate( Date.parse( '2026-12-12T11:07:00Z' ) ) ).toBe( '2026-12-10' );
		expect( dataDate( Date.parse( '2027-01-01T11:07:00Z' ) ) ).toBe( '2026-12-30' );
	} );

	it( 'adds days across months and years', () => {
		expect( addDays( '2026-03-01', -1 ) ).toBe( '2026-02-28' );
		expect( addDays( '2026-12-31', 1 ) ).toBe( '2027-01-01' );
	} );

	it( 'starts history 16 months back, on the 1st', () => {
		expect( historyStart( '2026-12-10' ) ).toBe( '2025-08-01' );
		expect( historyStart( '2026-03-31' ) ).toBe( '2024-11-01' );
	} );
} );

describe( 'missing', () => {
	it( 'lists days with numbers and no folder, newest first, up to the limit', () => {
		const withData = [ '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04' ];
		expect( missing( withData, [ '2026-12-03' ], 2 ) ).toEqual( [ '2026-12-04', '2026-12-02' ] );
		expect( missing( withData, withData, 6 ) ).toEqual( [] );
	} );

	it( 'ignores anything that is not a date', () => {
		expect( missing( [ '', 'README.md', '2026-12-01' ], [], 6 ) ).toEqual( [ '2026-12-01' ] );
	} );
} );

describe( 'sample', () => {
	const urls = Array.from( { length: 50 }, ( _, i ) => `https://example.com/p${ String( i ).padStart( 2, '0' ) }` );

	it( 'takes every URL when there are few', () => {
		expect( sample( [ 'b', 'a', 'a' ], '2026-12-12', 20 ) ).toEqual( [ 'a', 'b' ] );
	} );

	it( 'covers every URL within a few days', () => {
		const seen = new Set<string>();
		for ( let d = 0; d < 3; d++ ) {
			const day = sample( urls, addDays( '2026-12-12', d ), 20 );
			expect( day ).toHaveLength( 20 );
			day.forEach( ( u ) => seen.add( u ) );
		}
		expect( seen.size ).toBe( 50 );
	} );

	it( 'inspects nothing when the count is zero', () => {
		expect( sample( urls, '2026-12-12', 0 ) ).toEqual( [] );
	} );
} );

describe( 'propertyFolder', () => {
	it( 'names the folder after the property', () => {
		expect( propertyFolder( 'sc-domain:performantweb.com' ) ).toBe( 'performantweb.com' );
		expect( propertyFolder( 'https://Example.com/' ) ).toBe( 'example.com' );
		expect( propertyFolder( 'https://example.com/blog/' ) ).toBe( 'example.com_blog' );
	} );

	it( 'never produces a path that climbs out', () => {
		expect( propertyFolder( 'https://../../etc' ) ).not.toMatch( /^\.|\// );
		expect( () => propertyFolder( '' ) ).toThrow();
	} );
} );
